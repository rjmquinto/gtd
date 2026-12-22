package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
)

func (s *server) listItems(w http.ResponseWriter, r *http.Request) {
	var filter store.ItemFilter
	if v := r.URL.Query().Get("status"); v != "" {
		st := domain.Status(v)
		if !st.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		filter.Status = &st
	}
	if v := r.URL.Query().Get("project_id"); v != "" {
		filter.ProjectID = &v
	}
	items, err := s.items.List(r.Context(), filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	dtos, err := s.itemDTOs(r.Context(), items)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dtos)
}

type itemCreateReq struct {
	Title             *string  `json:"title"`
	Note              *string  `json:"note"`
	ProjectID         *string  `json:"project_id"`
	Status            *string  `json:"status"`
	DelegatedTo       *string  `json:"delegated_to"`
	SortKey           *float64 `json:"sort_key"`
	SourceItemID      *string  `json:"source_item_id"`
	DeferDate         *string  `json:"defer_date"`
	RRule             *string  `json:"rrule"`
	SeriesID          *string  `json:"series_id"`
	OccurrenceDate    *string  `json:"occurrence_date"`
	OccurrenceMinutes *int     `json:"occurrence_minutes"`
	PinAt             *string  `json:"pin_at"`
	Pinned            *bool    `json:"pinned"`
}

func (s *server) createItem(w http.ResponseWriter, r *http.Request) {
	var req itemCreateReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Title == nil {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	title := strings.TrimSpace(*req.Title)
	note := ""
	if req.Note != nil {
		note = strings.TrimSpace(*req.Note)
	}
	status := domain.StatusInbox
	if req.Status != nil {
		status = domain.Status(*req.Status)
		if !status.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+*req.Status)
			return
		}
	}
	if err := domain.ValidateItem(title, note); err != nil {
		writeDomainError(w, err)
		return
	}
	delegatedTo := ""
	if req.DelegatedTo != nil {
		delegatedTo = strings.TrimSpace(*req.DelegatedTo)
	}
	var sortKey float64
	if req.SortKey != nil {
		sortKey = *req.SortKey
	}
	if err := domain.ValidateItemDetail(delegatedTo, sortKey); err != nil {
		writeDomainError(w, err)
		return
	}
	if err := domain.ValidateItemDates(req.DeferDate, req.RRule,
		req.SeriesID, req.OccurrenceDate, req.OccurrenceMinutes); err != nil {
		writeDomainError(w, err)
		return
	}
	pinned := req.Pinned != nil && *req.Pinned
	if err := store.ValidatePin(req.PinAt, pinned); err != nil {
		writeDomainError(w, err)
		return
	}
	if req.ProjectID != nil {
		if _, err := s.projects.Get(r.Context(), *req.ProjectID); err != nil {
			if errors.Is(err, domain.ErrNotFound) {
				writeError(w, http.StatusUnprocessableEntity, "unknown project_id")
				return
			}
			writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
	}

	created, err := s.items.Create(r.Context(), domain.Item{
		Title:             title,
		Note:              note,
		Status:            status,
		ProjectID:         req.ProjectID,
		DelegatedTo:       delegatedTo,
		SortKey:           sortKey,
		SourceItemID:      req.SourceItemID,
		DeferDate:         req.DeferDate,
		Rrule:             req.RRule,
		SeriesID:          req.SeriesID,
		OccurrenceDate:    req.OccurrenceDate,
		OccurrenceMinutes: req.OccurrenceMinutes,
		PinAt:             req.PinAt,
		Pinned:            pinned,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), created)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, dto)
}

func (s *server) getItem(w http.ResponseWriter, r *http.Request) {
	it, err := s.items.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), it)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

func (s *server) patchItem(w http.ResponseWriter, r *http.Request) {
	var raw map[string]json.RawMessage
	if !decodeJSON(w, r, &raw) {
		return
	}
	cur, err := s.items.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}

	var patch store.ItemPatch
	newTitle, newNote := cur.Title, cur.Note

	if rm, ok := raw["title"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "title must be a string")
			return
		}
		v = strings.TrimSpace(v)
		newTitle = v
		patch.Title = &v
	}
	if rm, ok := raw["note"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "note must be a string")
			return
		}
		v = strings.TrimSpace(v)
		newNote = v
		patch.Note = &v
	}
	if patch.Title != nil || patch.Note != nil {
		if err := domain.ValidateItem(newTitle, newNote); err != nil {
			writeDomainError(w, err)
			return
		}
	}

	if rm, ok := raw["status"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "status must be a string")
			return
		}
		next := domain.Status(v)
		if !next.Valid() {
			writeError(w, http.StatusUnprocessableEntity, "unknown status: "+v)
			return
		}
		if next != cur.Status && !cur.Status.CanTransitionTo(next) {
			writeError(w, http.StatusUnprocessableEntity,
				"invalid status transition: "+string(cur.Status)+" -> "+string(next))
			return
		}
		patch.Status = &next
	}

	if rm, ok := raw["project_id"]; ok {
		if string(rm) == "null" {
			patch.ClearProjectID = true
		} else {
			var v string
			if err := json.Unmarshal(rm, &v); err != nil {
				writeError(w, http.StatusBadRequest, "project_id must be a string or null")
				return
			}
			if _, err := s.projects.Get(r.Context(), v); err != nil {
				if errors.Is(err, domain.ErrNotFound) {
					writeError(w, http.StatusUnprocessableEntity, "unknown project_id")
					return
				}
				writeError(w, http.StatusInternalServerError, "internal error")
				return
			}
			patch.ProjectID = &v
		}
	}

	if rm, ok := raw["delegated_to"]; ok {
		var v string
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "delegated_to must be a string")
			return
		}
		v = strings.TrimSpace(v)
		patch.DelegatedTo = &v
	}
	if rm, ok := raw["sort_key"]; ok {
		var v float64
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "sort_key must be a number")
			return
		}
		patch.SortKey = &v
	}
	if rm, ok := raw["source_item_id"]; ok {
		if string(rm) == "null" {
			patch.ClearSourceItemID = true
		} else {
			var v string
			if err := json.Unmarshal(rm, &v); err != nil {
				writeError(w, http.StatusBadRequest, "source_item_id must be a string or null")
				return
			}
			patch.SourceItemID = &v
		}
	}
	if patch.DelegatedTo != nil || patch.SortKey != nil {
		dt := cur.DelegatedTo
		if patch.DelegatedTo != nil {
			dt = *patch.DelegatedTo
		}
		sk := cur.SortKey
		if patch.SortKey != nil {
			sk = *patch.SortKey
		}
		if err := domain.ValidateItemDetail(dt, sk); err != nil {
			writeDomainError(w, err)
			return
		}
	}

	// M5/M10 scheduling fields. defer_date / rrule / occurrence_date follow the
	// "clear wins" convention (an explicit null clears); series_id has no
	// clear path, so null on it is ignored. A retired scheduling key a stale
	// client still sends is ignored entirely, not rejected — rejecting it
	// would make the row undeletable, since the validation above runs before
	// deleted_at is read.
	if rm, ok := raw["defer_date"]; ok {
		if string(rm) == "null" {
			patch.ClearDeferDate = true
		} else if !bindStringField(w, rm, "defer_date", &patch.DeferDate) {
			return
		}
	}
	if rm, ok := raw["rrule"]; ok {
		if string(rm) == "null" {
			patch.ClearRRule = true
		} else if !bindStringField(w, rm, "rrule", &patch.RRule) {
			return
		}
	}
	if rm, ok := raw["series_id"]; ok && string(rm) != "null" {
		if !bindStringField(w, rm, "series_id", &patch.SeriesID) {
			return
		}
	}
	if rm, ok := raw["occurrence_date"]; ok {
		if string(rm) == "null" {
			patch.ClearOccurrenceDate = true
		} else if !bindStringField(w, rm, "occurrence_date", &patch.OccurrenceDate) {
			return
		}
	}
	if rm, ok := raw["occurrence_minutes"]; ok {
		if string(rm) == "null" {
			patch.ClearOccurrenceMinutes = true
		} else if !bindIntField(w, rm, "occurrence_minutes", &patch.OccurrenceMinutes) {
			return
		}
	}
	// M38: the pin marker. pin_at is an HLC string or null; pinned is a
	// boolean. The post-patch pair is validated; the server checks shape only,
	// and one pin and Next membership are the client's read-time rules.
	_, pinAtSent := raw["pin_at"]
	_, pinnedSent := raw["pinned"]
	if rm, ok := raw["pin_at"]; ok {
		if string(rm) == "null" {
			patch.ClearPinAt = true
		} else {
			var v string
			if err := json.Unmarshal(rm, &v); err != nil {
				writeError(w, http.StatusBadRequest, "pin_at must be a string or null")
				return
			}
			patch.PinAt = &v
		}
	}
	if rm, ok := raw["pinned"]; ok {
		var v bool
		if err := json.Unmarshal(rm, &v); err != nil {
			writeError(w, http.StatusBadRequest, "pinned must be a boolean")
			return
		}
		patch.Pinned = &v
	}
	if pinAtSent || pinnedSent {
		pinAt := effectivePtr(cur.PinAt, patch.PinAt, patch.ClearPinAt)
		pinned := cur.Pinned
		if patch.Pinned != nil {
			pinned = *patch.Pinned
		}
		if err := store.ValidatePin(pinAt, pinned); err != nil {
			writeDomainError(w, err)
			return
		}
		// The marker only moves forward (the sync merge's register rule):
		// unchanged, or a strictly newer pin_at. Anything else would be
		// undone by the next sync of a device holding the newer marker.
		same := eqPin(pinAt, cur.PinAt) && pinned == cur.Pinned
		if !same && !store.PinMarkerNewer(pinAt, cur.PinAt) {
			writeError(w, http.StatusUnprocessableEntity, "pin_at may only move forward: send a newer HLC")
			return
		}
	}
	if datePatchTouched(raw) {
		defer1 := effectivePtr(cur.DeferDate, patch.DeferDate, patch.ClearDeferDate)
		rule := effectivePtr(cur.Rrule, patch.RRule, patch.ClearRRule)
		series := effectivePtr(cur.SeriesID, patch.SeriesID, false)
		occ := effectivePtr(cur.OccurrenceDate, patch.OccurrenceDate, patch.ClearOccurrenceDate)
		minutes := effectiveIntPtr(cur.OccurrenceMinutes, patch.OccurrenceMinutes, patch.ClearOccurrenceMinutes)
		if err := domain.ValidateItemDates(defer1, rule, series, occ, minutes); err != nil {
			writeDomainError(w, err)
			return
		}
	}

	updated, err := s.items.Update(r.Context(), cur.Id, patch)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	dto, err := s.itemDTOWithContexts(r.Context(), updated)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

// bindStringField unmarshals a raw JSON string into *dst, writing a 400 and
// returning false on a type mismatch.
func bindStringField(w http.ResponseWriter, rm json.RawMessage, field string, dst **string) bool {
	var v string
	if err := json.Unmarshal(rm, &v); err != nil {
		writeError(w, http.StatusBadRequest, field+" must be a string or null")
		return false
	}
	v = strings.TrimSpace(v)
	*dst = &v
	return true
}

// bindIntField unmarshals a raw JSON number into *dst, writing a 400 and
// returning false on a type mismatch (including a non-integer number such as
// 90.5 or a JSON string) — the same convention as bindStringField.
func bindIntField(w http.ResponseWriter, rm json.RawMessage, field string, dst **int) bool {
	var v int
	if err := json.Unmarshal(rm, &v); err != nil {
		writeError(w, http.StatusBadRequest, field+" must be an integer or null")
		return false
	}
	*dst = &v
	return true
}

// datePatchTouched reports whether any M5/M17 scheduling key is present in the
// body.
func datePatchTouched(raw map[string]json.RawMessage) bool {
	for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date", "occurrence_minutes"} {
		if _, ok := raw[k]; ok {
			return true
		}
	}
	return false
}

// effectivePtr resolves the post-patch value of a nullable string column:
// a clear wins, then an explicit set, then the current value.
func effectivePtr(cur, set *string, clear bool) *string {
	if clear {
		return nil
	}
	if set != nil {
		return set
	}
	return cur
}

// effectiveIntPtr is effectivePtr's int twin.
func effectiveIntPtr(cur, set *int, clear bool) *int {
	if clear {
		return nil
	}
	if set != nil {
		return set
	}
	return cur
}

func (s *server) deleteItem(w http.ResponseWriter, r *http.Request) {
	if err := s.items.SoftDelete(r.Context(), r.PathValue("id")); err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) linkContext(w http.ResponseWriter, r *http.Request) {
	err := s.links.Link(r.Context(), r.PathValue("id"), r.PathValue("context_id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) unlinkContext(w http.ResponseWriter, r *http.Request) {
	err := s.links.Unlink(r.Context(), r.PathValue("id"), r.PathValue("context_id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// eqPin reports whether two optional pin_at values are equal.
func eqPin(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}
