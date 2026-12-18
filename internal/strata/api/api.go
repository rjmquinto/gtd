// Package api is Strata's HTTP surface: /healthz, the shared auth routes
// (mounted from platform/authhttp), the authenticated GET/POST /api/sync pair,
// the authenticated GET /api/export (a Markdown zip, internal/strata/export),
// an /api/ 404, and the embedded PWA (platform/webstatic). The sync wire shape
// is gtd's, so the client's sync loop is the same design.
package api

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"strconv"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/authhttp"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/webstatic"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

// maxSyncBatch bounds one POST /api/sync, as in gtd.
const maxSyncBatch = 1000

// Config is everything the handler needs.
type Config struct {
	DB      *store.DB
	Auth    *auth.Store // over the shared auth.db
	Limiter *auth.Limiter
	WebFS   fs.FS
	Commit  string
	Now     func() time.Time // the export's date (the server's local date); time.Now when nil
}

type server struct {
	db  *store.DB
	now func() time.Time
}

// Handler returns the root http.Handler for stratad.
func Handler(cfg Config) http.Handler {
	s := &server{db: cfg.DB, now: cfg.Now}
	if s.now == nil {
		s.now = time.Now
	}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		status, code := "ok", http.StatusOK
		if err := cfg.DB.PingContext(r.Context()); err != nil {
			status, code = "db unavailable", http.StatusServiceUnavailable
		} else if cfg.Auth != nil {
			if err := cfg.Auth.Ping(r.Context()); err != nil {
				status, code = "db unavailable", http.StatusServiceUnavailable
			}
		}
		writeJSON(w, code, map[string]string{"status": status, "commit": cfg.Commit})
	})

	authH := authhttp.New(cfg.Auth, cfg.Limiter)
	authH.Mount(mux)
	mux.Handle("GET /api/sync", authH.RequireAuth(http.HandlerFunc(s.getSync)))
	mux.Handle("POST /api/sync", authH.RequireAuth(http.HandlerFunc(s.postSync)))
	mux.Handle("GET /api/export", authH.RequireAuth(http.HandlerFunc(s.getExport)))

	apiNotFound := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		mux.Handle(m+" /api/", apiNotFound)
	}
	// /p/<title> and /b/<id> carry free text: "/p/Node.js" is a page, not a file.
	mux.Handle("GET /", webstatic.New(cfg.WebFS, webstatic.WithRoutes("/p/", "/b/")))
	return mux
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

type envelope struct {
	Kind string `json:"kind"`
	Row  any    `json:"row"`
}

type envelopeIn struct {
	Kind string          `json:"kind"`
	Row  json.RawMessage `json:"row"`
}

type getSyncResponse struct {
	Changes   []envelope `json:"changes"`
	Cursor    int64      `json:"cursor"`
	HasMore   bool       `json:"has_more"`
	Reset     bool       `json:"reset"`
	ServerHLC string     `json:"server_hlc"`
}

type rejection struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Reason string `json:"reason"`
	Row    any    `json:"row"`
}

type postSyncResponse struct {
	Applied   []envelope  `json:"applied"`
	Rejected  []rejection `json:"rejected"`
	ServerHLC string      `json:"server_hlc"`
}

func encode(c store.Change) envelope {
	if c.Page != nil {
		return envelope{Kind: string(store.KindPage), Row: c.Page}
	}
	return envelope{Kind: string(store.KindBlock), Row: c.Block}
}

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
	resp := getSyncResponse{Changes: []envelope{}, Cursor: cs.Cursor, HasMore: cs.HasMore, ServerHLC: s.db.Clock().Now().String()}
	// Cursor ahead of the server (restored from a backup): tell the client to
	// reset and re-pull from 0.
	if since > 0 && since > cs.MaxSeq {
		resp.Reset, resp.Cursor, resp.HasMore = true, 0, true
		writeJSON(w, http.StatusOK, resp)
		return
	}
	for _, c := range cs.Changes {
		resp.Changes = append(resp.Changes, encode(c))
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *server) postSync(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Changes []envelopeIn `json:"changes"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "malformed JSON body")
		return
	}
	if len(req.Changes) > maxSyncBatch {
		writeError(w, http.StatusRequestEntityTooLarge, "batch too large")
		return
	}
	var in []store.Change
	var pre []rejection
	for _, env := range req.Changes {
		switch store.Kind(env.Kind) {
		case store.KindPage:
			var p store.Page
			if err := json.Unmarshal(env.Row, &p); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			in = append(in, store.Change{Kind: store.KindPage, Page: &p})
		case store.KindBlock:
			var b store.Block
			if err := json.Unmarshal(env.Row, &b); err != nil {
				writeError(w, http.StatusBadRequest, "malformed change row")
				return
			}
			in = append(in, store.Change{Kind: store.KindBlock, Block: &b})
		default:
			// Unknown kind is forward compatibility, not a request error.
			var probe struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal(env.Row, &probe)
			pre = append(pre, rejection{Kind: env.Kind, ID: probe.ID, Reason: "invalid"})
		}
	}
	res, err := s.db.Apply(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	resp := postSyncResponse{Applied: []envelope{}, Rejected: []rejection{}, ServerHLC: s.db.Clock().Now().String()}
	for _, c := range res.Applied {
		resp.Applied = append(resp.Applied, encode(c))
	}
	resp.Rejected = append(resp.Rejected, pre...)
	for _, rj := range res.Rejected {
		d := rejection{Kind: string(rj.Kind), ID: rj.ID, Reason: rj.Reason}
		if rj.Row != nil {
			d.Row = encode(*rj.Row).Row
		}
		resp.Rejected = append(resp.Rejected, d)
	}
	writeJSON(w, http.StatusOK, resp)
}

// getExport sends every live page as Markdown in one zip. The zip is built in
// memory first, so a failure is a clean JSON 500, never a half-sent download
// (the same cost model as the sync feed: the data is one person's notes).
func (s *server) getExport(w http.ResponseWriter, r *http.Request) {
	now := s.now()
	var buf bytes.Buffer
	skipped, err := export.Zip(r.Context(), s.db, &buf, now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/zip")
	h.Set("Content-Disposition", `attachment; filename="`+export.Root(now)+`.zip"`)
	h.Set("Cache-Control", "no-store")
	// Live blocks on a deleted or missing page are not exported; the
	// client says how many.
	h.Set("X-Strata-Skipped-Blocks", strconv.Itoa(skipped))
	h.Set("Content-Length", strconv.Itoa(buf.Len()))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
