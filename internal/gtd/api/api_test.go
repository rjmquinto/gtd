package api

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

// newTestServer builds a handler with a real store but nil Auth/Limiter. It is
// for the static-serving and embed tests, which only ever hit unauthenticated
// routes (/, /healthz, /sw.js, and the /api 401 that requireAuth returns before
// touching the store). Anything that needs an authenticated route must use the
// newAPI(t) rig instead — see api_domain_test.go.
func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return Handler(Config{DB: db, WebFS: gtdweb.FS(), Commit: "test"})
}

func TestHealthz(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodGet, "/healthz", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body map[string]string
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body["status"] != "ok" {
		t.Errorf("status field = %q, want %q", body["status"], "ok")
	}
	if body["commit"] != "test" {
		t.Errorf("commit field = %q, want %q", body["commit"], "test")
	}
}

func TestServesEmbeddedIndex(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodGet, "/", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct == "" {
		t.Error("missing Content-Type on served index")
	}
}

// TestM0RigServesAnAuthenticatedRoute proves the M0 file's nil-Auth follow-up is
// closed: its tests now run on the real rig, so an authenticated route added
// here reaches the store instead of nil-dereferencing.
func TestM0RigServesAnAuthenticatedRoute(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodGet, "/api/items", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/items: status %d, want 200", rec.Code)
	}
	var items []any
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil {
		t.Fatalf("body is not a JSON array: %q (%v)", rec.Body.String(), err)
	}
}
