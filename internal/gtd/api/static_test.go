package api

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

func get(t *testing.T, h http.Handler, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func firstEmbeddedAsset(t *testing.T) string {
	t.Helper()
	var found string
	_ = fs.WalkDir(gtdweb.FS(), "assets", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || found != "" {
			return nil
		}
		found = p
		return nil
	})
	if found == "" {
		t.Fatal("no file under assets/ in the embed — was make build-web run?")
	}
	return found
}

func TestIndexServedNoCache(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", cc)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Errorf("Content-Type = %q, want text/html prefix", ct)
	}
	if et := rec.Header().Get("ETag"); !strings.HasPrefix(et, `"`) || len(et) < 4 {
		t.Errorf("ETag = %q, want non-empty quoted", et)
	}
}

func TestServiceWorkerServedNoCache(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/sw.js", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", cc)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Errorf("Content-Type = %q, want to contain javascript", ct)
	}
}

func TestManifestServedNoCacheAndCorrectType(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/manifest.webmanifest", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", cc)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/manifest+json" {
		t.Errorf("Content-Type = %q, want application/manifest+json", ct)
	}
	var v any
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Errorf("body is not JSON: %v", err)
	}
}

func TestHashedAssetsImmutable(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/"+firstEmbeddedAsset(t), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
		t.Errorf("Cache-Control = %q, want immutable", cc)
	}
}

func TestIconsAreNotImmutable(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/icons/icon-512.png", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", cc)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("Content-Type = %q, want image/png", ct)
	}
}

func TestSPAFallbackServesShell(t *testing.T) {
	h := newTestServer(t)
	shell := get(t, h, http.MethodGet, "/", nil).Body.Bytes()

	for _, target := range []string{"/capture", "/share?title=a&url=https%3A%2F%2Fx"} {
		rec := get(t, h, http.MethodGet, target, nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: status = %d, want 200", target, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Errorf("%s: Content-Type = %q, want text/html", target, ct)
		}
		if rec.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s: Cache-Control = %q, want no-cache", target, rec.Header().Get("Cache-Control"))
		}
		if string(rec.Body.Bytes()) != string(shell) {
			t.Errorf("%s: body not byte-identical to GET /", target)
		}
	}
}

func TestSPAFallbackDeepPath(t *testing.T) {
	h := newTestServer(t)
	shell := get(t, h, http.MethodGet, "/", nil).Body.String()
	rec := get(t, h, http.MethodGet, "/a/b/c", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if rec.Body.String() != shell {
		t.Error("body not identical to GET /")
	}
}

func TestUnknownAPIPathIs404JSON(t *testing.T) {
	h := newTestServer(t)
	cases := []struct{ method, target string }{
		{http.MethodGet, "/api/nope"},
		{http.MethodGet, "/api/"},
		{http.MethodPost, "/api/nope/deep"},
	}
	for _, c := range cases {
		rec := get(t, h, c.method, c.target, nil)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s %s: status = %d, want 404", c.method, c.target, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
			t.Errorf("%s %s: Content-Type = %q, want application/json", c.method, c.target, ct)
		}
		if body := strings.TrimSpace(rec.Body.String()); body != `{"error":"not found"}` {
			t.Errorf("%s %s: body = %q, want {\"error\":\"not found\"}", c.method, c.target, body)
		}
		if strings.Contains(rec.Body.String(), `<div id="root"`) {
			t.Errorf("%s %s: served the SPA shell", c.method, c.target)
		}
	}
}

func TestKnownAPIRoutesStillWork(t *testing.T) {
	rec := get(t, newTestServer(t), http.MethodGet, "/api/items", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401 (the /api/ catch-all must not shadow real routes)", rec.Code)
	}
}

func TestMissingFileWithExtension404s(t *testing.T) {
	h := newTestServer(t)
	for _, target := range []string{"/assets/does-not-exist.js", "/nope.png", "/favicon.zzz"} {
		rec := get(t, h, http.MethodGet, target, nil)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", target, rec.Code)
		}
		if strings.Contains(rec.Body.String(), `<div id="root"`) {
			t.Errorf("%s: served the SPA shell instead of 404", target)
		}
	}
}

func TestNoDirectoryListing(t *testing.T) {
	h := newTestServer(t)
	shell := get(t, h, http.MethodGet, "/", nil).Body.String()
	for _, target := range []string{"/assets/", "/assets"} {
		rec := get(t, h, http.MethodGet, target, nil)
		// A directory must be either a hard 404 or the SPA shell — never an
		// auto-generated listing of the real files under assets/.
		if rec.Code == http.StatusNotFound {
			continue
		}
		if rec.Body.String() != shell {
			t.Errorf("%s: status %d, body is neither 404 nor the shell (likely a directory listing)", target, rec.Code)
		}
	}
}

func TestETagRevalidation(t *testing.T) {
	h := newTestServer(t)
	first := get(t, h, http.MethodGet, "/", nil)
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("no ETag on GET /")
	}

	rec := get(t, h, http.MethodGet, "/", map[string]string{"If-None-Match": etag})
	if rec.Code != http.StatusNotModified {
		t.Errorf("matching If-None-Match: status = %d, want 304", rec.Code)
	}
	if rec.Body.Len() != 0 {
		t.Errorf("304 body length = %d, want 0", rec.Body.Len())
	}

	rec = get(t, h, http.MethodGet, "/", map[string]string{"If-None-Match": `"bogus"`})
	if rec.Code != http.StatusOK {
		t.Errorf("bogus If-None-Match: status = %d, want 200", rec.Code)
	}
	if rec.Body.Len() == 0 {
		t.Error("200 with empty body")
	}
}

func TestHeadRequestOnIndex(t *testing.T) {
	h := newTestServer(t)
	g := get(t, h, http.MethodGet, "/", nil)
	rec := get(t, h, http.MethodHead, "/", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if rec.Body.Len() != 0 {
		t.Errorf("HEAD body length = %d, want 0", rec.Body.Len())
	}
	if rec.Header().Get("Cache-Control") != g.Header().Get("Cache-Control") {
		t.Error("HEAD Cache-Control differs from GET")
	}
	if rec.Header().Get("ETag") != g.Header().Get("ETag") {
		t.Error("HEAD ETag differs from GET")
	}
}

func TestPathTraversalRejected(t *testing.T) {
	h := newTestServer(t)
	for _, target := range []string{"/../go.mod", "/%2e%2e/go.mod", "/assets/../../go.mod"} {
		rec := get(t, h, http.MethodGet, target, nil)
		if rec.Code == http.StatusOK && strings.Contains(rec.Body.String(), "module gitea") {
			t.Errorf("%s: served Go source (status 200)", target)
		}
	}
}

func TestNilWebFSDoesNotPanic(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	h := Handler(Config{DB: db})
	rec := get(t, h, http.MethodGet, "/", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	_, _ = io.Copy(io.Discard, rec.Body)
}
