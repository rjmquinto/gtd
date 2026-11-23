// Package api wires the HTTP surface: JSON endpoints under /api and the
// embedded PWA for everything else. Handlers stay thin — domain rules live in
// internal/domain, persistence in internal/store.
package api

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
)

// Config carries the dependencies a Server needs.
type Config struct {
	DB      *store.DB
	Auth    *auth.Store
	Limiter *auth.Limiter
	WebFS   fs.FS  // built PWA, served at /
	Commit  string // build revision, reported by /healthz
	// NotesPoke (M26), when non-nil, is signalled — never blocking — after a
	// POST /api/sync that applied at least one item row, so the notes
	// exporter looks for references without waiting for its ticker.
	NotesPoke chan<- struct{}
}

type server struct {
	db       *store.DB
	items    *store.ItemStore
	projects *store.ProjectStore
	contexts *store.ContextStore
	links    *store.ItemContextStore
	auth     *auth.Store
	limiter  *auth.Limiter
	poke     chan<- struct{}
}

// Handler returns the root http.Handler for gtdd.
func Handler(cfg Config) http.Handler {
	s := &server{
		db:       cfg.DB,
		items:    store.NewItemStore(cfg.DB),
		projects: store.NewProjectStore(cfg.DB),
		contexts: store.NewContextStore(cfg.DB),
		links:    store.NewItemContextStore(cfg.DB),
		auth:     cfg.Auth,
		limiter:  cfg.Limiter,
		poke:     cfg.NotesPoke,
	}

	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		status := "ok"
		code := http.StatusOK
		if err := cfg.DB.PingContext(r.Context()); err != nil {
			status, code = "db unavailable", http.StatusServiceUnavailable
		}
		writeJSON(w, code, map[string]string{
			"status": status,
			"commit": cfg.Commit,
		})
	})

	// Auth.
	mux.HandleFunc("POST /api/auth/login", s.login)
	mux.Handle("POST /api/auth/logout", s.requireAuth(http.HandlerFunc(s.logout)))
	mux.Handle("GET /api/auth/tokens", s.requireAuth(http.HandlerFunc(s.listTokens)))
	mux.Handle("DELETE /api/auth/tokens/{id}", s.requireAuth(http.HandlerFunc(s.revokeToken)))
	mux.Handle("POST /api/auth/tokens/revoke-all", s.requireAuth(http.HandlerFunc(s.revokeAllTokens)))

	// Items.
	mux.Handle("GET /api/items", s.requireAuth(http.HandlerFunc(s.listItems)))
	mux.Handle("POST /api/items", s.requireAuth(http.HandlerFunc(s.createItem)))
	mux.Handle("GET /api/items/{id}", s.requireAuth(http.HandlerFunc(s.getItem)))
	mux.Handle("PATCH /api/items/{id}", s.requireAuth(http.HandlerFunc(s.patchItem)))
	mux.Handle("DELETE /api/items/{id}", s.requireAuth(http.HandlerFunc(s.deleteItem)))
	mux.Handle("PUT /api/items/{id}/contexts/{context_id}", s.requireAuth(http.HandlerFunc(s.linkContext)))
	mux.Handle("DELETE /api/items/{id}/contexts/{context_id}", s.requireAuth(http.HandlerFunc(s.unlinkContext)))

	// Projects.
	mux.Handle("GET /api/projects", s.requireAuth(http.HandlerFunc(s.listProjects)))
	mux.Handle("POST /api/projects", s.requireAuth(http.HandlerFunc(s.createProject)))
	mux.Handle("GET /api/projects/{id}", s.requireAuth(http.HandlerFunc(s.getProject)))
	mux.Handle("PATCH /api/projects/{id}", s.requireAuth(http.HandlerFunc(s.patchProject)))
	mux.Handle("DELETE /api/projects/{id}", s.requireAuth(http.HandlerFunc(s.deleteProject)))
	mux.Handle("GET /api/projects/{id}/items", s.requireAuth(http.HandlerFunc(s.listProjectItems)))

	// Sync.
	mux.Handle("GET /api/sync", s.requireAuth(http.HandlerFunc(s.getSync)))
	mux.Handle("POST /api/sync", s.requireAuth(http.HandlerFunc(s.postSync)))

	// Contexts.
	mux.Handle("GET /api/contexts", s.requireAuth(http.HandlerFunc(s.listContexts)))
	mux.Handle("POST /api/contexts", s.requireAuth(http.HandlerFunc(s.createContext)))
	mux.Handle("PATCH /api/contexts/{id}", s.requireAuth(http.HandlerFunc(s.patchContext)))
	mux.Handle("DELETE /api/contexts/{id}", s.requireAuth(http.HandlerFunc(s.deleteContext)))

	// Unknown API paths must never fall through to the SPA shell. Registered
	// per method (a bare "/api/" would conflict with "GET /" under the Go 1.22
	// ServeMux precedence rules) and after the real API routes, so
	// `GET /api/items` still wins over `GET /api/`. An unregistered method on a
	// known /api path now returns this 404 JSON rather than a bare 405.
	apiNotFound := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		mux.Handle(m+" /api/", apiNotFound)
	}

	// The PWA, with a SPA fallback for /capture, /share and any deep link, and
	// the two static cache rules. GET / also matches HEAD / per ServeMux.
	mux.Handle("GET /", newStaticHandler(cfg.WebFS))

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

// writeDomainError maps a domain sentinel error to its HTTP status.
func writeDomainError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, domain.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, domain.ErrInvalidTransition):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	case errors.Is(err, domain.ErrValidation):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "internal error")
	}
}

// decodeJSON reads a JSON body into dst, writing a 400 on failure.
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "malformed JSON body")
		return false
	}
	return true
}
