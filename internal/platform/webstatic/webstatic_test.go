package webstatic

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

var site = fstest.MapFS{
	"index.html":            {Data: []byte("<!doctype html><title>app</title>")},
	"sw.js":                 {Data: []byte("self.x=1")},
	"manifest.webmanifest":  {Data: []byte(`{"id":"/"}`)},
	"assets/index-abc12.js": {Data: []byte("console.log(1)")},
	"icons/icon-512.png":    {Data: []byte("png")},
}

func serve(h http.Handler, method, path string, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestCacheRules(t *testing.T) {
	h := New(site)
	for path, want := range map[string]string{
		"/":                      "no-cache",
		"/sw.js":                 "no-cache",
		"/icons/icon-512.png":    "no-cache",
		"/assets/index-abc12.js": "public, max-age=31536000, immutable",
	} {
		rec := serve(h, http.MethodGet, path)
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != want {
			t.Errorf("%s: %d Cache-Control %q, want 200 %q", path, rec.Code, rec.Header().Get("Cache-Control"), want)
		}
	}
	if ct := serve(h, http.MethodGet, "/manifest.webmanifest").Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/manifest+json") {
		t.Errorf("manifest Content-Type %q", ct)
	}
}

func TestSPAFallbackAndMisses(t *testing.T) {
	h := New(site)
	if rec := serve(h, http.MethodGet, "/daily/2026-11-24"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>app") {
		t.Errorf("deep link: %d, want the shell", rec.Code)
	}
	shell := serve(h, http.MethodGet, "/").Body.String()
	for _, p := range []string{"/assets/", "/icons/"} {
		// A directory is a hard 404 or the SPA shell — never a listing.
		if rec := serve(h, http.MethodGet, p); rec.Code != http.StatusNotFound && rec.Body.String() != shell {
			t.Errorf("directory %s: %d with a body that is neither 404 nor the shell", p, rec.Code)
		}
	}
	if rec := serve(h, http.MethodGet, "/missing.js"); rec.Code != http.StatusNotFound {
		t.Errorf("missing file with extension: %d, want 404", rec.Code)
	}
}

func TestETagRevalidation(t *testing.T) {
	h := New(site)
	etag := serve(h, http.MethodGet, "/").Header().Get("ETag")
	if etag == "" {
		t.Fatal("no ETag on index")
	}
	if rec := serve(h, http.MethodGet, "/", "If-None-Match", etag); rec.Code != http.StatusNotModified {
		t.Errorf("revalidation: %d, want 304", rec.Code)
	}
}

func TestNilFSDoesNotPanic(t *testing.T) {
	if rec := serve(New(nil), http.MethodGet, "/"); rec.Code != http.StatusNotFound {
		t.Errorf("nil FS: %d, want 404", rec.Code)
	}
}

func TestRoutePrefixesServeTheShellForDottedPaths(t *testing.T) {
	h := New(site, WithRoutes("/p/", "/b/"))
	for _, p := range []string{"/p/Node.js", "/p/Dr.%20Smith", "/p/2301.00001", "/b/x.y"} {
		if rec := serve(h, http.MethodGet, p); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>app") {
			t.Errorf("%s: %d, want the shell", p, rec.Code)
		}
	}
	// Outside the prefixes a missing file is still a hard 404, and real files
	// are still served as files.
	if rec := serve(h, http.MethodGet, "/missing.js"); rec.Code != http.StatusNotFound {
		t.Errorf("missing.js: %d, want 404", rec.Code)
	}
	if rec := serve(h, http.MethodGet, "/sw.js"); rec.Code != http.StatusOK || rec.Body.String() != "self.x=1" {
		t.Errorf("sw.js: %d %q", rec.Code, rec.Body)
	}
	// Without the option the old rule holds (gtd's behaviour).
	if rec := serve(New(site), http.MethodGet, "/p/Node.js"); rec.Code != http.StatusNotFound {
		t.Errorf("no routes: %d, want 404", rec.Code)
	}
}
