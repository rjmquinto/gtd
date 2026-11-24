package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestGtdRoutesStillRequireAuth: after M28 moved the bearer middleware into
// platform/authhttp, every gtd route registered through it must still answer
// 401 without a token. The routes are read from api.go itself, so a route
// added later is covered without editing this test.
func TestGtdRoutesStillRequireAuth(t *testing.T) {
	src, err := os.ReadFile("api.go")
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(`mux\.Handle\("(GET|POST|PUT|PATCH|DELETE) (/api/[^"]+)", authH\.RequireAuth\(`)
	matches := re.FindAllStringSubmatch(string(src), -1)
	if want := strings.Count(string(src), "authH.RequireAuth("); len(matches) != want || want == 0 {
		t.Fatalf("parsed %d protected routes but api.go wraps %d: the pattern no longer matches every route", len(matches), want)
	}
	h := Handler(Config{DB: openStoreAt(t, filepath.Join(t.TempDir(), "gtd.db")), Auth: testAuthStore(t)})
	for _, m := range matches {
		path := strings.NewReplacer("{id}", "x", "{context_id}", "y").Replace(m[2])
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(m[1], path, strings.NewReader("{}")))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without a token: %d, want 401", m[1], m[2], rec.Code)
		}
	}
}
