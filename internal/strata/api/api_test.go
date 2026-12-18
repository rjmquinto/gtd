package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	gtdapi "gitea.internal.joshquinto.com/josh/gtd/internal/gtd/api"
	gtdstore "gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

var shell = fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>Strata</title>")}}

type rig struct {
	t      *testing.T
	strata http.Handler
	gtd    http.Handler
	db     *store.DB
}

// newRig: one shared auth.db, a gtd server and a Strata server over it.
func newRig(t *testing.T) *rig {
	t.Helper()
	dir := t.TempDir()
	adb, err := auth.Open(filepath.Join(dir, "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { adb.Close() })
	if err := auth.EnsureAccount(t.Context(), adb, "me", "correct horse"); err != nil {
		t.Fatal(err)
	}
	sdb, err := store.Open(filepath.Join(dir, "strata.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sdb.Close() })
	gdb, err := gtdstore.Open(filepath.Join(dir, "gtd.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gdb.Close() })
	// Each process builds its own Store over the same file, as in production.
	return &rig{
		t:      t,
		strata: Handler(Config{DB: sdb, Auth: auth.NewStore(adb), Limiter: auth.NewLimiter(), WebFS: shell, Commit: "test", Now: fixedNow}),
		gtd:    gtdapi.Handler(gtdapi.Config{DB: gdb, Auth: auth.NewStore(adb), Limiter: auth.NewLimiter(), Commit: "test"}),
		db:     sdb,
	}
}

// fixedNow pins the export's date (the server's date), so no test spans midnight.
func fixedNow() time.Time { return time.Date(2026, 12, 17, 23, 59, 59, 0, time.UTC) }

func do(h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	if body != nil {
		json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func (r *rig) login(h http.Handler, device string) (token, id string) {
	r.t.Helper()
	rec := do(h, http.MethodPost, "/api/auth/login", "", map[string]string{"username": "me", "password": "correct horse", "device_name": device})
	if rec.Code != http.StatusOK {
		r.t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	var out map[string]string
	json.NewDecoder(rec.Body).Decode(&out)
	return out["token"], out["id"]
}

func stamp(offset time.Duration) string {
	return hlc.HLC{Physical: time.Now().Add(offset).UnixMilli(), Node: "00000000000000C1"}.String()
}

func blockEnv(id, text, ua string) map[string]any {
	return map[string]any{"kind": "block", "row": map[string]any{
		"id": id, "page_id": "daily-2026-11-24", "parent_id": nil, "sort_key": "a0", "text": text,
		"collapsed": 0, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}}
}

func TestSyncRequiresATokenFromTheSharedAuthDb(t *testing.T) {
	r := newRig(t)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		if rec := do(r.strata, m, "/api/sync", "", map[string]any{"changes": []any{}}); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s /api/sync without a token: %d", m, rec.Code)
		}
	}
	tok, _ := r.login(r.strata, "Strata · Pixel")
	if rec := do(r.strata, http.MethodGet, "/api/sync?since=0", tok, nil); rec.Code != http.StatusOK {
		t.Fatalf("with a token: %d", rec.Code)
	}
}

func TestATokenIssuedByGtdWorksInStrata(t *testing.T) {
	r := newRig(t)
	tok, _ := r.login(r.gtd, "Laptop")
	rec := do(r.strata, http.MethodPost, "/api/sync", tok, map[string]any{"changes": []any{blockEnv("b1", "hello", stamp(0))}})
	if rec.Code != http.StatusOK {
		t.Fatalf("a gtd token in Strata: %d %s", rec.Code, rec.Body)
	}
	var out postSyncResponse
	json.NewDecoder(rec.Body).Decode(&out)
	if len(out.Applied) != 1 {
		t.Fatalf("applied %v rejected %v", out.Applied, out.Rejected)
	}
	// And the device a Strata login creates shows in gtd's device list.
	r.login(r.strata, "Strata · Pixel")
	list := do(r.gtd, http.MethodGet, "/api/auth/tokens", tok, nil).Body.String()
	if !strings.Contains(list, "Strata · Pixel") {
		t.Fatalf("gtd's device list lacks the Strata device: %s", list)
	}
}

func TestRevokingInGtdSignsOutStrataImmediately(t *testing.T) {
	r := newRig(t)
	gtdTok, _ := r.login(r.gtd, "Laptop")
	strataTok, strataID := r.login(r.strata, "Strata · Pixel")
	if rec := do(r.gtd, http.MethodDelete, "/api/auth/tokens/"+strataID, gtdTok, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke in gtd: %d", rec.Code)
	}
	if rec := do(r.strata, http.MethodGet, "/api/sync?since=0", strataTok, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("Strata still accepts a token revoked in gtd: %d", rec.Code)
	}
}

func TestCursorAheadTriggersReset(t *testing.T) {
	r := newRig(t)
	tok, _ := r.login(r.strata, "x")
	do(r.strata, http.MethodPost, "/api/sync", tok, map[string]any{"changes": []any{blockEnv("b1", "a", stamp(0))}})
	rec := do(r.strata, http.MethodGet, "/api/sync?since="+strconv.Itoa(99), tok, nil)
	var out getSyncResponse
	json.NewDecoder(rec.Body).Decode(&out)
	if !out.Reset || out.Cursor != 0 || !out.HasMore {
		t.Fatalf("cursor ahead: %+v", out)
	}
}

func TestHealthzPingsBothDatabases(t *testing.T) {
	r := newRig(t)
	if rec := do(r.strata, http.MethodGet, "/healthz", "", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok"`) {
		t.Fatalf("healthz: %d %s", rec.Code, rec.Body)
	}
	r.db.Close()
	if rec := do(r.strata, http.MethodGet, "/healthz", "", nil); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("healthz with a closed db: %d", rec.Code)
	}
}

func TestStaticServesTheStrataShellAndAPIMissesAreJSON(t *testing.T) {
	r := newRig(t)
	if rec := do(r.strata, http.MethodGet, "/", "", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>Strata") {
		t.Fatalf("shell: %d", rec.Code)
	}
	// A page title with a dot is a route, not a missing file.
	for _, p := range []string{"/p/Node.js", "/p/Dr.%20Smith", "/b/a.b"} {
		if rec := do(r.strata, http.MethodGet, p, "", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>Strata") {
			t.Fatalf("%s: %d, want the shell", p, rec.Code)
		}
	}
	if rec := do(r.strata, http.MethodGet, "/missing.js", "", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("missing.js: %d, want 404", rec.Code)
	}
	rec := do(r.strata, http.MethodGet, "/api/nope", "", nil)
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), `"error"`) {
		t.Fatalf("unknown /api path: %d %s", rec.Code, rec.Body)
	}
}

func TestExportNeedsATokenAndSendsAZip(t *testing.T) {
	r := newRig(t)
	if rec := do(r.strata, http.MethodGet, "/api/export", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("without a token: %d", rec.Code)
	}
	tok, _ := r.login(r.strata, "Strata · Pixel")
	ua := stamp(0)
	push := do(r.strata, http.MethodPost, "/api/sync", tok, map[string]any{"changes": []any{
		map[string]any{"kind": "page", "row": map[string]any{"id": "daily-2026-11-24", "title": "2026-11-24",
			"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		blockEnv("b1", "hello [[World]]", ua),
		// A live block whose page was never written: left out, and counted.
		map[string]any{"kind": "block", "row": map[string]any{
			"id": "b2", "page_id": "t-missing", "parent_id": nil, "sort_key": "a0", "text": "lost",
			"collapsed": 0, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
	}})
	if push.Code != http.StatusOK {
		t.Fatalf("push: %d %s", push.Code, push.Body)
	}
	rec := do(r.strata, http.MethodGet, "/api/export", tok, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("export: %d %s", rec.Code, rec.Body)
	}
	h := rec.Header()
	day := "2026-12-17"
	for k, want := range map[string]string{
		"Content-Type":            "application/zip",
		"Content-Disposition":     `attachment; filename="strata-export-` + day + `.zip"`,
		"Cache-Control":           "no-store",
		"X-Strata-Skipped-Blocks": "1",
	} {
		if got := h.Get(k); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(zr.File) != 1 || zr.File[0].Name != "strata-export-"+day+"/2026-11-24.md" {
		t.Fatalf("entries: %v", zr.File)
	}
	rc, _ := zr.File[0].Open()
	body, _ := io.ReadAll(rc)
	rc.Close()
	if string(body) != "- hello [[World]]\n" {
		t.Errorf("body %q", body)
	}
}

func TestExportFailureIsAJSONError(t *testing.T) {
	r := newRig(t)
	tok, _ := r.login(r.strata, "Strata · Pixel")
	r.db.Close()
	rec := do(r.strata, http.MethodGet, "/api/export", tok, nil)
	if rec.Code != http.StatusInternalServerError || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("export on a closed db: %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
}
