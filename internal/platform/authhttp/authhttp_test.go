package authhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
)

type rig struct {
	t     *testing.T
	h     http.Handler
	store *auth.Store
}

func newRig(t *testing.T) *rig {
	t.Helper()
	db, err := auth.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := auth.EnsureAccount(t.Context(), db, "me", "correct horse"); err != nil {
		t.Fatal(err)
	}
	store := auth.NewStore(db)
	h := New(store, auth.NewLimiter())
	mux := http.NewServeMux()
	h.Mount(mux)
	mux.Handle("GET /protected", h.RequireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"token_id": TokenID(r.Context())})
	})))
	return &rig{t: t, h: mux, store: store}
}

func (r *rig) do(method, path, token, body string, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	r.h.ServeHTTP(rec, req)
	return rec
}

func (r *rig) login(device string, hdr ...string) (string, string) {
	r.t.Helper()
	rec := r.do(http.MethodPost, "/api/auth/login", "",
		`{"username":"me","password":"correct horse","device_name":"`+device+`"}`, hdr...)
	if rec.Code != http.StatusOK {
		r.t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	var out map[string]string
	json.NewDecoder(rec.Body).Decode(&out)
	return out["token"], out["id"]
}

func errorOf(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var out map[string]string
	if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
		t.Fatalf("body is not JSON: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("error body %v: want exactly one key", out)
	}
	msg, ok := out["error"]
	if !ok {
		t.Fatalf("error body %v has no \"error\" key", out)
	}
	return msg
}

func TestLoginIssuesATokenAndRecordsDeviceName(t *testing.T) {
	r := newRig(t)
	tok, id := r.login("Pixel")
	if tok == "" || id == "" {
		t.Fatal("login returned no token or id")
	}
	got, err := r.store.LookupToken(t.Context(), auth.HashToken(tok))
	if err != nil || got.ID != id || got.DeviceName != "Pixel" {
		t.Fatalf("stored token = %+v, %v", got, err)
	}
}

func TestLoginRateLimitPerUserAndPerIP(t *testing.T) {
	r := newRig(t)
	bad := `{"username":"me","password":"wrong","device_name":"x"}`
	var last *httptest.ResponseRecorder
	for i := 0; i < 20; i++ {
		last = r.do(http.MethodPost, "/api/auth/login", "", bad, "CF-Connecting-IP", "203.0.113.9")
		if last.Code == http.StatusTooManyRequests {
			break
		}
	}
	if last.Code != http.StatusTooManyRequests || last.Header().Get("Retry-After") == "" {
		t.Fatalf("no lockout after repeated failures: %d", last.Code)
	}
	// The per-IP key is the CF-Connecting-IP value: another username from the
	// same address is still locked out.
	rec := r.do(http.MethodPost, "/api/auth/login", "",
		`{"username":"someone","password":"x","device_name":"x"}`, "CF-Connecting-IP", "203.0.113.9")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("same IP, other user: %d, want 429", rec.Code)
	}
}

func TestRequireAuthRejectsMissingRevokedAndMalformed(t *testing.T) {
	r := newRig(t)
	tok, id := r.login("x")
	if rec := r.do(http.MethodGet, "/protected", tok, ""); rec.Code != http.StatusOK {
		t.Fatalf("valid token: %d", rec.Code)
	}
	for name, hdr := range map[string]string{"missing": "", "not bearer": "Basic abc", "empty bearer": "Bearer  ", "unknown": "Bearer nope"} {
		req := httptest.NewRequest(http.MethodGet, "/protected", nil)
		if hdr != "" {
			req.Header.Set("Authorization", hdr)
		}
		rec := httptest.NewRecorder()
		r.h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: %d, want 401", name, rec.Code)
		}
	}
	if err := r.store.RevokeToken(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	rec := r.do(http.MethodGet, "/protected", tok, "")
	if rec.Code != http.StatusUnauthorized || errorOf(t, rec) != "invalid or revoked token" {
		t.Fatalf("revoked token: %d", rec.Code)
	}
}

func TestLogoutRevokesOnlyTheCallersToken(t *testing.T) {
	r := newRig(t)
	a, _ := r.login("a")
	b, _ := r.login("b")
	if rec := r.do(http.MethodPost, "/api/auth/logout", a, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("logout: %d", rec.Code)
	}
	if rec := r.do(http.MethodGet, "/protected", a, ""); rec.Code != http.StatusUnauthorized {
		t.Errorf("logged-out token still works: %d", rec.Code)
	}
	if rec := r.do(http.MethodGet, "/protected", b, ""); rec.Code != http.StatusOK {
		t.Errorf("another device was logged out too: %d", rec.Code)
	}
}

func TestTokensListRevokeAndRevokeAllShapes(t *testing.T) {
	r := newRig(t)
	a, _ := r.login("a")
	_, bID := r.login("b")
	rec := r.do(http.MethodGet, "/api/auth/tokens", a, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d", rec.Code)
	}
	var list []map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&list); err != nil || len(list) != 2 {
		t.Fatalf("list = %v, %v", list, err)
	}
	for _, row := range list {
		keys := []string{}
		for k := range row {
			keys = append(keys, k)
		}
		if len(row) != 4 || row["id"] == nil || row["device_name"] == nil || row["created_at"] == nil {
			t.Errorf("token row keys %v, want id, device_name, created_at, last_used_at", keys)
		}
		if _, ok := row["last_used_at"]; !ok {
			t.Errorf("token row lacks last_used_at: %v", row)
		}
	}
	if rec := r.do(http.MethodDelete, "/api/auth/tokens/"+bID, a, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d", rec.Code)
	}
	rec = r.do(http.MethodDelete, "/api/auth/tokens/"+bID, a, "")
	if rec.Code != http.StatusNotFound || errorOf(t, rec) != "not found" {
		t.Fatalf("revoke twice: %d", rec.Code)
	}
	if rec := r.do(http.MethodPost, "/api/auth/tokens/revoke-all", a, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke-all: %d", rec.Code)
	}
	if rec := r.do(http.MethodGet, "/protected", a, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("revoke-all left the caller signed in: %d", rec.Code)
	}
}

func TestErrorShapeIsErrorKey(t *testing.T) {
	r := newRig(t)
	for _, c := range []struct {
		body, want string
		code       int
	}{
		{`{`, "malformed JSON body", http.StatusBadRequest},
		{`{"username":"","password":""}`, "username and password are required", http.StatusBadRequest},
		{`{"username":"me","password":"nope"}`, "invalid credentials", http.StatusUnauthorized},
	} {
		rec := r.do(http.MethodPost, "/api/auth/login", "", c.body)
		if rec.Code != c.code || errorOf(t, rec) != c.want {
			t.Errorf("login %s: %d, want %d %q", c.body, rec.Code, c.code, c.want)
		}
	}
	rec := r.do(http.MethodGet, "/protected", "", "")
	if rec.Code != http.StatusUnauthorized || errorOf(t, rec) != "missing bearer token" {
		t.Errorf("no token: %d", rec.Code)
	}
}
