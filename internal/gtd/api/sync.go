package api

import (
	"encoding/json"
	"net/http"
	"strconv"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
)

// maxSyncBatch is the largest POST /api/sync batch accepted; over it is 413.
const maxSyncBatch = 1000

// --- wire DTOs (distinct from the REST DTOs: these carry deleted_at and no
// embedded contexts array) ---------------------------------------------------

type syncItemRow struct {
	ID             string  `json:"id"`
	Title          string  `json:"title"`
	Note           string  `json:"note"`
	Status         string  `json:"status"`
	ProjectID      *string `json:"project_id"`
	DelegatedTo    string  `json:"delegated_to"`
	SortKey        float64 `json:"sort_key"`
	SourceItemID   *string `json:"source_item_id"`
	DeferDate      *string `json:"defer_date"`      // YYYY-MM-DD
	RRule          *string `json:"rrule"`           // FREQ=… (mode 1) or AFTER=… (mode 2)
	SeriesID       *string `json:"series_id"`       // soft grouping key, not a FK
	OccurrenceDate *string `json:"occurrence_date"` // YYYY-MM-DDTHH:MM, local wall time
	// OccurrenceMinutes (M17) is the occurrence's length in whole minutes,
	// 1..1439; NULL means no end. Explicit key, null when unset.
	OccurrenceMinutes *int `json:"occurrence_minutes"`
	// PinAt / Pinned (M38) are the Next-pin marker: the HLC of the row's
	// last pin or unpin (null if never), and which it was. Explicit keys.
	PinAt       *string `json:"pin_at"`
	Pinned      bool    `json:"pinned"`
	CompletedAt *string `json:"completed_at"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
	DeletedAt   *string `json:"deleted_at"`
	ServerSeq   int64   `json:"server_seq"`
}

type syncProjectRow struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Outcome      string  `json:"outcome"`
	Note         string  `json:"note"`
	Status       string  `json:"status"`
	SourceItemID *string `json:"source_item_id"`
	CompletedAt  *string `json:"completed_at"`
	CreatedAt    string  `json:"created_at"`
	UpdatedAt    string  `json:"updated_at"`
	DeletedAt    *string `json:"deleted_at"`
	ServerSeq    int64   `json:"server_seq"`
}

type syncContextRow struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	DeletedAt *string `json:"deleted_at"`
	ServerSeq int64   `json:"server_seq"`
}

type syncItemContextRow struct {
	ID        string  `json:"id"`
	ItemID    string  `json:"item_id"`
	ContextID string  `json:"context_id"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	DeletedAt *string `json:"deleted_at"`
	ServerSeq int64   `json:"server_seq"`
}

// syncProjectTemplateRow (M23). `actions` is a JSON array carried as RAW
// bytes: it is parsed and validated per row in store.validateChange, so a
// malformed list is that row's `invalid` and never a 400 for the whole batch.
// Absent or null is the empty list.
type syncProjectTemplateRow struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Outcome   string          `json:"outcome"`
	Note      string          `json:"note"`
	Actions   json.RawMessage `json:"actions"`
	CreatedAt string          `json:"created_at"`
	UpdatedAt string          `json:"updated_at"`
	DeletedAt *string         `json:"deleted_at"`
	ServerSeq int64           `json:"server_seq"`
}

// syncEnvelope is the {kind,row} wrapper used in both directions on responses.
type syncEnvelope struct {
	Kind string `json:"kind"`
	Row  any    `json:"row"`
}

// syncEnvelopeIn is the request-side wrapper: row stays raw until kind is known.
type syncEnvelopeIn struct {
	Kind string          `json:"kind"`
	Row  json.RawMessage `json:"row"`
}

type getSyncResponse struct {
	Changes   []syncEnvelope `json:"changes"`
	Cursor    int64          `json:"cursor"`
	HasMore   bool           `json:"has_more"`
	Reset     bool           `json:"reset"`
	ServerHLC string         `json:"server_hlc"`
}

type postSyncRequest struct {
	Changes []syncEnvelopeIn `json:"changes"`
}

type rejectionDTO struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Reason string `json:"reason"`
	Row    any    `json:"row"`
}

type postSyncResponse struct {
	Applied   []syncEnvelope `json:"applied"`
	Rejected  []rejectionDTO `json:"rejected"`
	ServerHLC string         `json:"server_hlc"`
}

// --- GET /api/sync ----------------------------------------------------------

func (s *server) getSync(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	var since int64
	if v := q.Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid since")
			return
		}
		since = n
	}

	limit := 500
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		if n > 0 {
			limit = n
		}
	}

	cs, err := s.db.Changes(r.Context(), since, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}

	resp := getSyncResponse{
		Changes:   []syncEnvelope{},
		Cursor:    cs.Cursor,
		HasMore:   cs.HasMore,
		ServerHLC: s.db.Clock().Now().String(),
	}

	// Cursor ahead of the server (restore-from-backup): tell the client to reset.
	if since > 0 && since > cs.MaxSeq {
		resp.Reset = true
		resp.Cursor = 0
		resp.HasMore = true
		writeJSON(w, http.StatusOK, resp)
		return
	}

	for _, c := range cs.Changes {
		resp.Changes = append(resp.Changes, encodeChange(c))
	}
	writeJSON(w, http.StatusOK, resp)
}

// --- POST /api/sync ---------------------------------------------------------

func (s *server) postSync(w http.ResponseWriter, r *http.Request) {
	var req postSyncRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if len(req.Changes) > maxSyncBatch {
		writeError(w, http.StatusRequestEntityTooLarge, "batch too large")
		return
	}

	var in []store.Change
	var preRejected []rejectionDTO

	for _, env := range req.Changes {
		switch store.Kind(env.Kind) {
		case store.KindItem:
			var row syncItemRow
			if err := json.Unmarshal(env.Row, &row); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			it := row.toDomain()
			in = append(in, store.Change{Kind: store.KindItem, Item: &it})
		case store.KindProject:
			var row syncProjectRow
			if err := json.Unmarshal(env.Row, &row); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			p := row.toDomain()
			in = append(in, store.Change{Kind: store.KindProject, Project: &p})
		case store.KindContext:
			var row syncContextRow
			if err := json.Unmarshal(env.Row, &row); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			c := row.toDomain()
			in = append(in, store.Change{Kind: store.KindContext, Context: &c})
		case store.KindItemContext:
			var row syncItemContextRow
			if err := json.Unmarshal(env.Row, &row); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			ic := row.toDomain()
			in = append(in, store.Change{Kind: store.KindItemContext, ItemContext: &ic})
		case store.KindProjectTemplate:
			var row syncProjectTemplateRow
			if err := json.Unmarshal(env.Row, &row); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			t := row.toDomain()
			in = append(in, store.Change{Kind: store.KindProjectTemplate, Template: &t})
		default:
			// Unknown kind is forward-compatibility, not a request error.
			preRejected = append(preRejected, rejectionDTO{
				Kind:   env.Kind,
				ID:     rawID(env.Row),
				Reason: "invalid",
				Row:    nil,
			})
		}
	}

	result, err := s.db.Apply(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	s.pokeNotes(result.Applied)

	resp := postSyncResponse{
		Applied:   []syncEnvelope{},
		Rejected:  []rejectionDTO{},
		ServerHLC: s.db.Clock().Now().String(),
	}
	for _, c := range result.Applied {
		resp.Applied = append(resp.Applied, encodeChange(c))
	}
	resp.Rejected = append(resp.Rejected, preRejected...)
	for _, rej := range result.Rejected {
		dto := rejectionDTO{
			Kind:   string(rej.Kind),
			ID:     rej.ID,
			Reason: rej.Reason,
		}
		if rej.Row != nil {
			dto.Row = encodeChange(*rej.Row).Row
		}
		resp.Rejected = append(resp.Rejected, dto)
	}

	writeJSON(w, http.StatusOK, resp)
}

// rawID best-effort extracts an "id" from an undecoded row for a rejection.
func rawID(raw json.RawMessage) string {
	var probe struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &probe)
	return probe.ID
}

// --- mapping ---------------------------------------------------------------

func encodeChange(c store.Change) syncEnvelope {
	switch c.Kind {
	case store.KindItem:
		return syncEnvelope{Kind: string(store.KindItem), Row: fromDomainItem(*c.Item)}
	case store.KindProject:
		return syncEnvelope{Kind: string(store.KindProject), Row: fromDomainProject(*c.Project)}
	case store.KindContext:
		return syncEnvelope{Kind: string(store.KindContext), Row: fromDomainContext(*c.Context)}
	case store.KindItemContext:
		return syncEnvelope{Kind: string(store.KindItemContext), Row: fromDomainItemContext(*c.ItemContext)}
	case store.KindProjectTemplate:
		return syncEnvelope{Kind: string(store.KindProjectTemplate), Row: fromDomainProjectTemplate(*c.Template)}
	}
	return syncEnvelope{Kind: string(c.Kind)}
}

func fromDomainItem(it domain.Item) syncItemRow {
	return syncItemRow{
		ID: it.Id, Title: it.Title, Note: it.Note, Status: string(it.Status),
		ProjectID: it.ProjectID, DelegatedTo: it.DelegatedTo, SortKey: it.SortKey,
		SourceItemID:      it.SourceItemID,
		DeferDate:         it.DeferDate,
		RRule:             it.Rrule,
		SeriesID:          it.SeriesID,
		OccurrenceDate:    it.OccurrenceDate,
		OccurrenceMinutes: it.OccurrenceMinutes,
		PinAt:             it.PinAt,
		Pinned:            it.Pinned,
		CompletedAt:       it.CompletedAt,
		CreatedAt:         it.CreatedAt, UpdatedAt: it.UpdatedAt, DeletedAt: it.DeletedAt,
		ServerSeq: it.ServerSeq,
	}
}

func (r syncItemRow) toDomain() domain.Item {
	return domain.Item{
		Id: r.ID, Title: r.Title, Note: r.Note, Status: domain.Status(r.Status),
		ProjectID: r.ProjectID, DelegatedTo: r.DelegatedTo, SortKey: r.SortKey,
		SourceItemID:      r.SourceItemID,
		DeferDate:         r.DeferDate,
		Rrule:             r.RRule,
		SeriesID:          r.SeriesID,
		OccurrenceDate:    r.OccurrenceDate,
		OccurrenceMinutes: r.OccurrenceMinutes,
		PinAt:             r.PinAt,
		Pinned:            r.Pinned,
		CompletedAt:       r.CompletedAt,
		CreatedAt:         r.CreatedAt, UpdatedAt: r.UpdatedAt, DeletedAt: r.DeletedAt,
		ServerSeq: r.ServerSeq,
	}
}

func fromDomainProject(p domain.Project) syncProjectRow {
	return syncProjectRow{
		ID: p.Id, Title: p.Title, Outcome: p.Outcome, Note: p.Note, Status: string(p.Status),
		SourceItemID: p.SourceItemID, CompletedAt: p.CompletedAt,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt, DeletedAt: p.DeletedAt,
		ServerSeq: p.ServerSeq,
	}
}

func (r syncProjectRow) toDomain() domain.Project {
	return domain.Project{
		Id: r.ID, Title: r.Title, Outcome: r.Outcome, Note: r.Note, Status: domain.ProjectStatus(r.Status),
		SourceItemID: r.SourceItemID, CompletedAt: r.CompletedAt,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, DeletedAt: r.DeletedAt,
		ServerSeq: r.ServerSeq,
	}
}

func fromDomainContext(c domain.Context) syncContextRow {
	return syncContextRow{
		ID: c.Id, Name: c.Name,
		CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt, DeletedAt: c.DeletedAt,
		ServerSeq: c.ServerSeq,
	}
}

func (r syncContextRow) toDomain() domain.Context {
	return domain.Context{
		Id: r.ID, Name: r.Name,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, DeletedAt: r.DeletedAt,
		ServerSeq: r.ServerSeq,
	}
}

func fromDomainItemContext(ic domain.ItemContext) syncItemContextRow {
	return syncItemContextRow{
		ID: ic.Id, ItemID: ic.ItemID, ContextID: ic.ContextID,
		CreatedAt: ic.CreatedAt, UpdatedAt: ic.UpdatedAt, DeletedAt: ic.DeletedAt,
		ServerSeq: ic.ServerSeq,
	}
}

func (r syncItemContextRow) toDomain() domain.ItemContext {
	return domain.ItemContext{
		Id: r.ID, ItemID: r.ItemID, ContextID: r.ContextID,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, DeletedAt: r.DeletedAt,
		ServerSeq: r.ServerSeq,
	}
}

func fromDomainProjectTemplate(t domain.ProjectTemplate) syncProjectTemplateRow {
	actions := json.RawMessage(t.Actions)
	if !json.Valid(actions) {
		// Unreachable for a row Apply stored (validateChange parsed it), but
		// an invalid RawMessage would fail the whole response's encoding.
		actions = json.RawMessage(`[]`)
	}
	return syncProjectTemplateRow{
		ID: t.Id, Name: t.Name, Outcome: t.Outcome, Note: t.Note, Actions: actions,
		CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt, DeletedAt: t.DeletedAt,
		ServerSeq: t.ServerSeq,
	}
}

func (r syncProjectTemplateRow) toDomain() domain.ProjectTemplate {
	actions := string(r.Actions)
	if actions == "" || actions == "null" {
		actions = "[]"
	}
	return domain.ProjectTemplate{
		Id: r.ID, Name: r.Name, Outcome: r.Outcome, Note: r.Note, Actions: actions,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, DeletedAt: r.DeletedAt,
		ServerSeq: r.ServerSeq,
	}
}

// pokeNotes signals the notes exporter (M26) when the batch applied an item
// row. The send never blocks: the channel holds one pending poke, and a poke
// already queued covers this one.
func (s *server) pokeNotes(applied []store.Change) {
	if s.poke == nil {
		return
	}
	for _, c := range applied {
		if c.Kind == store.KindItem {
			select {
			case s.poke <- struct{}{}:
			default:
			}
			return
		}
	}
}
