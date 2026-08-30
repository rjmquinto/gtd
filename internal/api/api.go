// Package api wires the HTTP surface: JSON endpoints under /api and the
// embedded PWA for everything else. Handlers stay thin — domain rules live in
// internal/domain, persistence in internal/store.
package api

import (
	"encoding/json"
	"io/fs"
	"net/http"

	"gitea.internal.joshquinto.com/josh/gtd/internal/store"
)

// Config carries the dependencies a Server needs.
type Config struct {
	DB     *store.DB
	WebFS  fs.FS  // built PWA, served at /
	Commit string // build revision, reported by /healthz
}

// Handler returns the root http.Handler for gtdd.
func Handler(cfg Config) http.Handler {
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

	// The PWA. A SPA fallback (serve index.html for unknown non-/api paths)
	// arrives with the real frontend in M3.
	mux.Handle("GET /", http.FileServerFS(cfg.WebFS))

	return mux
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
