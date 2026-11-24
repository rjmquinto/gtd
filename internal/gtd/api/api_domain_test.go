package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

type testAPI struct {
	h     http.Handler
	token string
}

func newAPI(t *testing.T) *testAPI {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	authStore := testAuthStore(t)
	h := Handler(Config{
		DB:      db,
		Auth:    authStore,
		Limiter: auth.NewLimiter(),
		WebFS:   gtdweb.FS(),
		Commit:  "test",
	})
	api := &testAPI{h: h}

	rec := api.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse", "device_name": "test-rig"})
	if rec.Code != http.StatusOK {
		t.Fatalf("bootstrap login: status %d body %s", rec.Code, rec.Body)
	}
	var out map[string]string
	mustDecode(t, rec, &out)
	api.token = out["token"]
	if api.token == "" {
		t.Fatal("bootstrap login returned no token")
	}
	return api
}

func (a *testAPI) req(t *testing.T, method, path, token string, body any) *http.Request {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func (a *testAPI) do(t *testing.T, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, a.req(t, method, path, token, body))
	return rec
}

// auth sends an authenticated request with the rig's default token.
func (a *testAPI) auth(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	return a.do(t, method, path, a.token, body)
}

func mustDecode(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode response %q: %v", rec.Body.String(), err)
	}
}

func createItem(t *testing.T, a *testAPI, body map[string]any) map[string]any {
	t.Helper()
	rec := a.auth(t, http.MethodPost, "/api/items", body)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: status %d body %s", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	return out
}

func TestHealthzUnaffected(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodGet, "/healthz", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body map[string]string
	mustDecode(t, rec, &body)
	if body["status"] != "ok" {
		t.Errorf("status = %q, want ok", body["status"])
	}
}

func TestLoginSuccess(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse", "device_name": "laptop"})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body)
	}
	var out map[string]string
	mustDecode(t, rec, &out)
	if out["token"] == "" || out["id"] == "" {
		t.Errorf("missing token/id in response: %v", out)
	}
	if out["device_name"] != "laptop" {
		t.Errorf("device_name = %q, want laptop", out["device_name"])
	}

	// The returned token authenticates.
	rec = a.do(t, http.MethodGet, "/api/items", out["token"], nil)
	if rec.Code != http.StatusOK {
		t.Errorf("new token rejected: status %d", rec.Code)
	}
}

func TestLoginWrongPassword(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "nope"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
	var out map[string]string
	mustDecode(t, rec, &out)
	if out["error"] == "" {
		t.Error("expected an error message")
	}
}

func TestLoginRateLimitPerUser(t *testing.T) {
	a := newAPI(t)
	// Vary the IP each attempt; the user key must still lock.
	for i := 0; i < 5; i++ {
		req := a.req(t, http.MethodPost, "/api/auth/login", "",
			map[string]string{"username": "me", "password": "wrong"})
		req.Header.Set("CF-Connecting-IP", fmt.Sprintf("203.0.113.%d", i+1))
		rec := httptest.NewRecorder()
		a.h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: status %d, want 401", i+1, rec.Code)
		}
	}
	req := a.req(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse"})
	req.Header.Set("CF-Connecting-IP", "203.0.113.254")
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("missing Retry-After header on 429")
	}
}

func TestLoginRateLimitPerIP(t *testing.T) {
	a := newAPI(t)
	// Vary the username each attempt; the IP key must still lock.
	for i := 0; i < 5; i++ {
		req := a.req(t, http.MethodPost, "/api/auth/login", "",
			map[string]string{"username": fmt.Sprintf("ghost%d", i), "password": "wrong"})
		req.Header.Set("CF-Connecting-IP", "198.51.100.7")
		rec := httptest.NewRecorder()
		a.h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: status %d, want 401", i+1, rec.Code)
		}
	}
	req := a.req(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse"})
	req.Header.Set("CF-Connecting-IP", "198.51.100.7")
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", rec.Code)
	}
}

func TestAuthRejectsMissingToken(t *testing.T) {
	a := newAPI(t)
	rec := a.do(t, http.MethodGet, "/api/items", "", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token: status %d, want 401", rec.Code)
	}
	rec = a.do(t, http.MethodGet, "/api/items", "garbage-token", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token: status %d, want 401", rec.Code)
	}
}

func TestAuthRejectsRevokedToken(t *testing.T) {
	a := newAPI(t)
	// Issue a second token, then revoke it via its id.
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse"})
	var out map[string]string
	mustDecode(t, rec, &out)
	victim := out["token"]

	rec = a.auth(t, http.MethodGet, "/api/auth/tokens", nil)
	var toks []map[string]any
	mustDecode(t, rec, &toks)
	var victimID string
	for _, tk := range toks {
		if id, _ := tk["id"].(string); id != "" && tk["device_name"] == "" {
			victimID = id
		}
	}
	if victimID == "" {
		t.Fatal("could not find the victim token id")
	}
	if rec := a.auth(t, http.MethodDelete, "/api/auth/tokens/"+victimID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: status %d", rec.Code)
	}
	if rec := a.do(t, http.MethodGet, "/api/items", victim, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token still works: status %d", rec.Code)
	}
	// Revoking an unknown id is a 404.
	if rec := a.auth(t, http.MethodDelete, "/api/auth/tokens/no-such-id", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown token delete: status %d, want 404", rec.Code)
	}
}

func TestRevokeAllTokens(t *testing.T) {
	a := newAPI(t)
	other := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse"})
	var out map[string]string
	mustDecode(t, other, &out)

	if rec := a.auth(t, http.MethodPost, "/api/auth/tokens/revoke-all", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke-all: status %d", rec.Code)
	}
	if rec := a.do(t, http.MethodGet, "/api/items", out["token"], nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("other token survived revoke-all: status %d", rec.Code)
	}
	if rec := a.auth(t, http.MethodGet, "/api/items", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("rig token survived revoke-all: status %d", rec.Code)
	}
}

func TestCreateItemDefaultsToInbox(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "Capture this"})
	if item["status"] != "inbox" {
		t.Errorf("status = %v, want inbox", item["status"])
	}
	if item["title"] != "Capture this" {
		t.Errorf("title = %v", item["title"])
	}
	if _, ok := item["server_seq"]; !ok {
		t.Error("response missing server_seq")
	}
	if _, ok := item["deleted_at"]; ok {
		t.Error("response should omit deleted_at")
	}
	if _, ok := item["contexts"].([]any); !ok {
		t.Errorf("contexts = %v, want array", item["contexts"])
	}
}

func TestCreateItemValidation(t *testing.T) {
	a := newAPI(t)
	// Missing title entirely -> 400.
	if rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{"note": "x"}); rec.Code != http.StatusBadRequest {
		t.Errorf("missing title: status %d, want 400", rec.Code)
	}
	// Whitespace-only title -> 422.
	if rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{"title": "   "}); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("blank title: status %d, want 422", rec.Code)
	}
	// Unknown status -> 422.
	if rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{"title": "ok", "status": "project"}); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("bad status: status %d, want 422", rec.Code)
	}
	// Over-length title -> 422.
	if rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{"title": strings.Repeat("a", 501)}); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("long title: status %d, want 422", rec.Code)
	}
	// Malformed JSON -> 400.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/items", strings.NewReader("{not json"))
	req.Header.Set("Authorization", "Bearer "+a.token)
	a.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("malformed JSON: status %d, want 400", rec.Code)
	}
}

func TestPatchItemStatusValid(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "do a thing"})
	id := item["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"status": "next_action"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status: %d body %s", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	if out["status"] != "next_action" {
		t.Errorf("status = %v, want next_action", out["status"])
	}

	rec = a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"status": "done"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch to done: %d body %s", rec.Code, rec.Body)
	}
	mustDecode(t, rec, &out)
	if out["completed_at"] == nil {
		t.Error("completed_at should be set after moving to done")
	}
}

func TestPatchItemStatusInvalidTransition(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "x"})
	id := item["id"].(string)

	if rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"status": "done"}); rec.Code != http.StatusOK {
		t.Fatalf("to done: %d", rec.Code)
	}
	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"status": "someday"})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("done -> someday: status %d, want 422", rec.Code)
	}
	var out map[string]string
	mustDecode(t, rec, &out)
	if out["error"] == "" {
		t.Error("expected an error message on invalid transition")
	}
}

func TestListItemsByStatus(t *testing.T) {
	a := newAPI(t)
	i1 := createItem(t, a, map[string]any{"title": "one"})
	createItem(t, a, map[string]any{"title": "two"})
	a.auth(t, http.MethodPatch, "/api/items/"+i1["id"].(string), map[string]any{"status": "next_action"})

	rec := a.auth(t, http.MethodGet, "/api/items?status=next_action", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d", rec.Code)
	}
	var got []map[string]any
	mustDecode(t, rec, &got)
	if len(got) != 1 || got[0]["title"] != "one" {
		t.Fatalf("filtered list = %v, want [one]", got)
	}

	rec = a.auth(t, http.MethodGet, "/api/items?status=inbox", nil)
	mustDecode(t, rec, &got)
	if len(got) != 1 || got[0]["title"] != "two" {
		t.Fatalf("inbox list = %v, want [two]", got)
	}

	if rec := a.auth(t, http.MethodGet, "/api/items?status=bogus", nil); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("bad status filter: %d, want 422", rec.Code)
	}
}

func TestDeleteItemSoftDeletes(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "trash me"})
	id := item["id"].(string)

	if rec := a.auth(t, http.MethodDelete, "/api/items/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", rec.Code)
	}
	if rec := a.auth(t, http.MethodGet, "/api/items/"+id, nil); rec.Code != http.StatusNotFound {
		t.Errorf("get after delete: %d, want 404", rec.Code)
	}
	if rec := a.auth(t, http.MethodDelete, "/api/items/"+id, nil); rec.Code != http.StatusNotFound {
		t.Errorf("double delete: %d, want 404", rec.Code)
	}
	rec := a.auth(t, http.MethodGet, "/api/items", nil)
	var got []map[string]any
	mustDecode(t, rec, &got)
	for _, it := range got {
		if it["id"] == id {
			t.Error("deleted item still listed")
		}
	}
}

func TestLinkUnlinkContext(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "call the plumber"})
	id := item["id"].(string)

	rec := a.auth(t, http.MethodPost, "/api/contexts", map[string]any{"name": "@phone"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create context: %d body %s", rec.Code, rec.Body)
	}
	var ctx map[string]any
	mustDecode(t, rec, &ctx)
	cid := ctx["id"].(string)

	if rec := a.auth(t, http.MethodPut, "/api/items/"+id+"/contexts/"+cid, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("link: %d", rec.Code)
	}
	// Idempotent.
	if rec := a.auth(t, http.MethodPut, "/api/items/"+id+"/contexts/"+cid, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("re-link: %d", rec.Code)
	}

	rec = a.auth(t, http.MethodGet, "/api/items/"+id, nil)
	var withCtx map[string]any
	mustDecode(t, rec, &withCtx)
	ctxs, _ := withCtx["contexts"].([]any)
	if len(ctxs) != 1 {
		t.Fatalf("contexts = %v, want one", withCtx["contexts"])
	}

	// Link against a missing item / context -> 404.
	if rec := a.auth(t, http.MethodPut, "/api/items/missing/contexts/"+cid, nil); rec.Code != http.StatusNotFound {
		t.Errorf("link missing item: %d, want 404", rec.Code)
	}
	if rec := a.auth(t, http.MethodPut, "/api/items/"+id+"/contexts/missing", nil); rec.Code != http.StatusNotFound {
		t.Errorf("link missing context: %d, want 404", rec.Code)
	}

	if rec := a.auth(t, http.MethodDelete, "/api/items/"+id+"/contexts/"+cid, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("unlink: %d", rec.Code)
	}
	rec = a.auth(t, http.MethodGet, "/api/items/"+id, nil)
	mustDecode(t, rec, &withCtx)
	if ctxs, _ := withCtx["contexts"].([]any); len(ctxs) != 0 {
		t.Errorf("contexts after unlink = %v, want empty", withCtx["contexts"])
	}
}

func TestProjectItemsEndpoint(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "Redo the kitchen"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d body %s", rec.Code, rec.Body)
	}
	var proj map[string]any
	mustDecode(t, rec, &proj)
	pid := proj["id"].(string)

	createItem(t, a, map[string]any{"title": "measure cabinets", "project_id": pid})
	createItem(t, a, map[string]any{"title": "buy paint", "project_id": pid})
	createItem(t, a, map[string]any{"title": "unrelated"})

	rec = a.auth(t, http.MethodGet, "/api/projects/"+pid+"/items", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("project items: %d", rec.Code)
	}
	var items []map[string]any
	mustDecode(t, rec, &items)
	if len(items) != 2 {
		t.Fatalf("project items = %d, want 2", len(items))
	}

	// Unknown project -> 404.
	if rec := a.auth(t, http.MethodGet, "/api/projects/nope/items", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown project items: %d, want 404", rec.Code)
	}

	// Deleting the project nulls project_id on its items.
	if rec := a.auth(t, http.MethodDelete, "/api/projects/"+pid, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete project: %d", rec.Code)
	}
	rec = a.auth(t, http.MethodGet, "/api/items", nil)
	mustDecode(t, rec, &items)
	for _, it := range items {
		if it["project_id"] != nil {
			t.Errorf("item %v still has project_id after project delete", it["title"])
		}
	}
}

func TestUnknownItemReturns404(t *testing.T) {
	a := newAPI(t)
	if rec := a.auth(t, http.MethodGet, "/api/items/does-not-exist", nil); rec.Code != http.StatusNotFound {
		t.Errorf("GET: %d, want 404", rec.Code)
	}
	if rec := a.auth(t, http.MethodPatch, "/api/items/does-not-exist", map[string]any{"title": "x"}); rec.Code != http.StatusNotFound {
		t.Errorf("PATCH: %d, want 404", rec.Code)
	}
	if rec := a.auth(t, http.MethodDelete, "/api/items/does-not-exist", nil); rec.Code != http.StatusNotFound {
		t.Errorf("DELETE: %d, want 404", rec.Code)
	}
}

func TestServerSeqExposedAndMonotonicOverAPI(t *testing.T) {
	a := newAPI(t)
	var seqs []float64

	seqOf := func(m map[string]any) float64 {
		v, ok := m["server_seq"].(float64)
		if !ok {
			t.Fatalf("no server_seq in %v", m)
		}
		return v
	}

	item := createItem(t, a, map[string]any{"title": "one"})
	seqs = append(seqs, seqOf(item))

	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "p"})
	var proj map[string]any
	mustDecode(t, rec, &proj)
	seqs = append(seqs, seqOf(proj))

	rec = a.auth(t, http.MethodPost, "/api/contexts", map[string]any{"name": "@home"})
	var ctx map[string]any
	mustDecode(t, rec, &ctx)
	seqs = append(seqs, seqOf(ctx))

	rec = a.auth(t, http.MethodPatch, "/api/items/"+item["id"].(string), map[string]any{"title": "one v2"})
	var patched map[string]any
	mustDecode(t, rec, &patched)
	seqs = append(seqs, seqOf(patched))

	for i := 1; i < len(seqs); i++ {
		if seqs[i] <= seqs[i-1] {
			t.Fatalf("server_seq not strictly increasing over API: %v", seqs)
		}
	}
}

// testAuthStore opens a fresh shared credentials database (M28: auth.db is its
// own file, never gtd.db) holding the test account "me" / "correct horse".
func testAuthStore(t *testing.T) *auth.Store {
	t.Helper()
	adb, err := auth.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("auth.Open: %v", err)
	}
	t.Cleanup(func() { adb.Close() })
	if err := auth.EnsureAccount(t.Context(), adb, "me", "correct horse"); err != nil {
		t.Fatalf("EnsureAccount: %v", err)
	}
	return auth.NewStore(adb)
}
