package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

// --- helpers -------------------------------------------------------------

const syncTestNode = "00000000000000C1"

func clientHLC(offset time.Duration, logical uint16) string {
	return hlc.HLC{
		Physical: time.Now().Add(offset).UnixMilli(),
		Logical:  logical,
		Node:     syncTestNode,
	}.String()
}

type envelope struct {
	Kind string `json:"kind"`
	Row  any    `json:"row"`
}

func postSync(t *testing.T, a *testAPI, envs ...envelope) map[string]any {
	t.Helper()
	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{"changes": envs})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: status %d body %s", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	return out
}

func getSync(t *testing.T, a *testAPI, query string) map[string]any {
	t.Helper()
	rec := a.auth(t, http.MethodGet, "/api/sync"+query, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/sync%s: status %d body %s", query, rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	return out
}

func doRaw(t *testing.T, a *testAPI, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+a.token)
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

func changeRows(m map[string]any) []map[string]any {
	var rows []map[string]any
	for _, c := range m["changes"].([]any) {
		env := c.(map[string]any)
		row := env["row"].(map[string]any)
		row["__kind"] = env["kind"]
		rows = append(rows, row)
	}
	return rows
}

// --- C1..C7: GET ------------------------------------------------------

func TestSyncRequiresAuth(t *testing.T) {
	a := newAPI(t)
	// A revoked token.
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse"})
	var out map[string]string
	mustDecode(t, rec, &out)
	revoked := out["token"]
	rec = a.auth(t, http.MethodGet, "/api/auth/tokens", nil)
	var toks []map[string]any
	mustDecode(t, rec, &toks)
	for _, tk := range toks {
		if tk["device_name"] == "" {
			a.auth(t, http.MethodDelete, "/api/auth/tokens/"+tk["id"].(string), nil)
		}
	}

	for _, tc := range []struct {
		name, method, path, token string
	}{
		{"get no header", http.MethodGet, "/api/sync?since=0", ""},
		{"get garbage", http.MethodGet, "/api/sync?since=0", "garbage"},
		{"get revoked", http.MethodGet, "/api/sync?since=0", revoked},
		{"post no header", http.MethodPost, "/api/sync", ""},
		{"post garbage", http.MethodPost, "/api/sync", "garbage"},
		{"post revoked", http.MethodPost, "/api/sync", revoked},
	} {
		rec := a.do(t, tc.method, tc.path, tc.token, map[string]any{"changes": []any{}})
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: status %d, want 401", tc.name, rec.Code)
		}
		var body map[string]string
		mustDecode(t, rec, &body)
		if body["error"] == "" {
			t.Errorf("%s: missing error body", tc.name)
		}
	}
}

func TestGetSyncShape(t *testing.T) {
	a := newAPI(t)
	seedOneOfEach(t, a)

	m := getSync(t, a, "?since=0")
	if _, ok := m["changes"].([]any); !ok {
		t.Fatalf("changes is not an array: %T", m["changes"])
	}
	if _, ok := m["cursor"].(float64); !ok {
		t.Fatalf("cursor is not numeric: %T", m["cursor"])
	}
	if _, ok := m["has_more"].(bool); !ok {
		t.Fatalf("has_more is not bool: %T", m["has_more"])
	}
	if _, ok := m["reset"].(bool); !ok {
		t.Fatalf("reset is not bool: %T", m["reset"])
	}
	serverHLC, _ := m["server_hlc"].(string)
	if len(serverHLC) != 34 {
		t.Fatalf("server_hlc = %q, want 34 chars", serverHLC)
	}
	if _, err := hlc.ParseHLC(serverHLC); err != nil {
		t.Fatalf("server_hlc does not parse: %v", err)
	}
	for _, row := range changeRows(m) {
		if _, ok := row["deleted_at"]; !ok {
			t.Errorf("row %v has no explicit deleted_at key", row["__kind"])
		}
		if _, ok := row["server_seq"]; !ok {
			t.Errorf("row %v has no server_seq", row["__kind"])
		}
	}
}

func TestGetSyncItemRowIsNotTheRESTDTO(t *testing.T) {
	a := newAPI(t)
	createItem(t, a, map[string]any{"title": "x"})

	m := getSync(t, a, "?since=0")
	foundSync := false
	for _, row := range changeRows(m) {
		if row["__kind"] != "item" {
			continue
		}
		foundSync = true
		if _, ok := row["contexts"]; ok {
			t.Error("sync item row must not have a contexts key")
		}
		if _, ok := row["deleted_at"]; !ok {
			t.Error("sync item row must have deleted_at")
		}
		// Both the sync row and the REST DTO carry the M4 detail fields and the
		// M5 scheduling fields.
		for _, f := range []string{"delegated_to", "sort_key", "source_item_id",
			"defer_date", "rrule", "series_id", "occurrence_date"} {
			if _, ok := row[f]; !ok {
				t.Errorf("sync item row missing %q", f)
			}
		}
		if _, ok := row["due_date"]; ok {
			t.Error("sync item row must not have a due_date key")
		}
	}
	if !foundSync {
		t.Fatal("sync item row not found — assertion did not run")
	}

	rec := a.auth(t, http.MethodGet, "/api/items", nil)
	var items []map[string]any
	mustDecode(t, rec, &items)
	foundREST := false
	for _, it := range items {
		foundREST = true
		if _, ok := it["deleted_at"]; ok {
			t.Error("REST item DTO must not have deleted_at")
		}
		if _, ok := it["contexts"]; !ok {
			t.Error("REST item DTO must have contexts")
		}
		for _, f := range []string{"delegated_to", "sort_key", "source_item_id"} {
			if _, ok := it[f]; !ok {
				t.Errorf("REST item DTO missing %q", f)
			}
		}
	}
	if !foundREST {
		t.Fatal("REST item DTO not found — assertion did not run")
	}
}

func TestGetSyncPaging(t *testing.T) {
	a := newAPI(t)
	for i := 0; i < 12; i++ {
		createItem(t, a, map[string]any{"title": fmt.Sprintf("i%d", i)})
	}
	seen := map[string]bool{}
	since := "0"
	sizes := []int{}
	for {
		m := getSync(t, a, "?since="+since+"&limit=5")
		rows := changeRows(m)
		sizes = append(sizes, len(rows))
		for _, r := range rows {
			seen[r["id"].(string)] = true
		}
		since = fmt.Sprintf("%d", int64(m["cursor"].(float64)))
		if !m["has_more"].(bool) {
			break
		}
	}
	if len(sizes) != 3 || sizes[0] != 5 || sizes[1] != 5 || sizes[2] != 2 {
		t.Fatalf("page sizes = %v, want [5 5 2]", sizes)
	}
	if len(seen) != 12 {
		t.Fatalf("distinct ids across pages = %d, want 12", len(seen))
	}
}

func TestGetSyncSinceDefaults(t *testing.T) {
	a := newAPI(t)
	seedOneOfEach(t, a)
	withParam := getSync(t, a, "?since=0")
	noParam := getSync(t, a, "")
	if len(changeRows(withParam)) != len(changeRows(noParam)) {
		t.Fatalf("no-since returned %d rows, since=0 returned %d", len(changeRows(noParam)), len(changeRows(withParam)))
	}
	if noParam["cursor"] != withParam["cursor"] {
		t.Fatalf("cursor differs: %v vs %v", noParam["cursor"], withParam["cursor"])
	}
}

func TestGetSyncBadParams(t *testing.T) {
	a := newAPI(t)
	for _, q := range []string{"?since=abc", "?since=-1", "?limit=abc"} {
		rec := a.auth(t, http.MethodGet, "/api/sync"+q, nil)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("GET /api/sync%s: status %d, want 400", q, rec.Code)
		}
	}
}

func TestGetSyncCursorAheadTriggersReset(t *testing.T) {
	a := newAPI(t)
	seedOneOfEach(t, a)
	m := getSync(t, a, "?since=0")
	n := int64(m["cursor"].(float64))

	r := getSync(t, a, fmt.Sprintf("?since=%d", n+1000))
	if r["reset"] != true {
		t.Fatalf("reset = %v, want true", r["reset"])
	}
	if int64(r["cursor"].(float64)) != 0 {
		t.Fatalf("cursor = %v, want 0", r["cursor"])
	}
	if len(r["changes"].([]any)) != 0 {
		t.Fatalf("changes = %v, want []", r["changes"])
	}
	if r["has_more"] != true {
		t.Fatalf("has_more = %v, want true", r["has_more"])
	}
}

// --- C8..C15: POST --------------------------------------------------

func TestPostSyncAppliesMixedBatch(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	ua2 := clientHLC(-time.Second, 1)
	pid, iid, cid := "c8-proj", "c8-item", "c8-ctx"
	// Dependency-violating order.
	out := postSync(t, a,
		envelope{Kind: "item_context", Row: map[string]any{"id": "c8-link", "item_id": iid, "context_id": cid, "created_at": ua2, "updated_at": ua2, "deleted_at": nil, "server_seq": 0}},
		envelope{Kind: "item", Row: map[string]any{"id": iid, "title": "I", "note": "", "status": "inbox", "project_id": pid, "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		envelope{Kind: "context", Row: map[string]any{"id": cid, "name": "@c8", "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		envelope{Kind: "project", Row: map[string]any{"id": pid, "title": "P", "outcome": "", "status": "active", "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
	)
	applied := out["applied"].([]any)
	rejected := out["rejected"].([]any)
	if len(applied) != 4 || len(rejected) != 0 {
		t.Fatalf("applied=%d rejected=%d\n%v", len(applied), len(rejected), out)
	}
	var seqs []float64
	for _, e := range applied {
		row := e.(map[string]any)["row"].(map[string]any)
		seqs = append(seqs, row["server_seq"].(float64))
	}
	for i := 1; i < len(seqs); i++ {
		if seqs[i] <= seqs[i-1] {
			t.Fatalf("applied server_seq not ascending: %v", seqs)
		}
	}
	rec := a.auth(t, http.MethodGet, "/api/items/"+iid, nil)
	var item map[string]any
	mustDecode(t, rec, &item)
	if ctxs, _ := item["contexts"].([]any); len(ctxs) != 1 {
		t.Fatalf("item contexts = %v, want one", item["contexts"])
	}
}

func TestPostSyncReturnsAuthoritativeAndRejected(t *testing.T) {
	a := newAPI(t)
	item := createItem(t, a, map[string]any{"title": "server title"})
	id := item["id"].(string)
	serverUA := item["updated_at"].(string)

	stale := clientHLC(-time.Hour, 0)
	out := postSync(t, a, envelope{Kind: "item", Row: map[string]any{
		"id": id, "title": "loser", "note": "", "status": "inbox",
		"project_id": nil, "completed_at": nil,
		"created_at": item["created_at"], "updated_at": stale, "deleted_at": nil, "server_seq": 0,
	}})
	if len(out["applied"].([]any)) != 0 {
		t.Fatalf("applied = %v, want []", out["applied"])
	}
	rej := out["rejected"].([]any)
	if len(rej) != 1 {
		t.Fatalf("rejected = %v, want one", rej)
	}
	r := rej[0].(map[string]any)
	if r["kind"] != "item" || r["id"] != id || r["reason"] != "stale" {
		t.Fatalf("rejection = %v", r)
	}
	row := r["row"].(map[string]any)
	if row["updated_at"] != serverUA || row["title"] != "server title" {
		t.Fatalf("authoritative row = %v", row)
	}
}

func TestPostSyncIdempotent(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	batch := []envelope{
		{Kind: "context", Row: map[string]any{"id": "ci-c1", "name": "@ci1", "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		{Kind: "context", Row: map[string]any{"id": "ci-c2", "name": "@ci2", "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		{Kind: "project", Row: map[string]any{"id": "ci-p1", "title": "P", "outcome": "", "status": "active", "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
		{Kind: "item", Row: map[string]any{"id": "ci-i1", "title": "I", "note": "", "status": "inbox", "project_id": nil, "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0}},
	}
	first := postSync(t, a, batch...)
	if len(first["applied"].([]any)) != 4 {
		t.Fatalf("first POST applied = %d, want 4", len(first["applied"].([]any)))
	}
	cursorAfter := int64(getSync(t, a, "?since=0")["cursor"].(float64))

	second := postSync(t, a, batch...)
	if len(second["applied"].([]any)) != 0 {
		t.Fatalf("second POST applied = %d, want 0", len(second["applied"].([]any)))
	}
	rej := second["rejected"].([]any)
	if len(rej) != 4 {
		t.Fatalf("second POST rejected = %d, want 4", len(rej))
	}
	for _, r := range rej {
		if r.(map[string]any)["reason"] != "duplicate" {
			t.Fatalf("reason = %v, want duplicate", r)
		}
	}
	after := getSync(t, a, fmt.Sprintf("?since=%d", cursorAfter))
	if len(after["changes"].([]any)) != 0 {
		t.Fatalf("re-broadcast %d changes, want 0", len(after["changes"].([]any)))
	}
}

func TestPostSyncEmptyBatch(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{"changes": []any{}})
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	// Assert the JSON literally has [] not null.
	var raw map[string]json.RawMessage
	mustDecode(t, rec, &raw)
	if string(raw["applied"]) != "[]" || string(raw["rejected"]) != "[]" {
		t.Fatalf("applied=%s rejected=%s, want [] []", raw["applied"], raw["rejected"])
	}
}

func TestPostSyncMalformedBody(t *testing.T) {
	a := newAPI(t)

	if rec := doRaw(t, a, "/api/sync", "not json"); rec.Code != http.StatusBadRequest {
		t.Errorf("non-JSON body: status %d, want 400", rec.Code)
	}
	if rec := doRaw(t, a, "/api/sync", `{"changes":"x"}`); rec.Code != http.StatusBadRequest {
		t.Errorf(`{"changes":"x"}: status %d, want 400`, rec.Code)
	}

	ua := clientHLC(-time.Second, 0)
	out := postSync(t, a, envelope{Kind: "widget", Row: map[string]any{"id": "w1", "updated_at": ua}})
	rej := out["rejected"].([]any)
	if len(rej) != 1 || rej[0].(map[string]any)["reason"] != "invalid" {
		t.Fatalf("unknown kind: rejected = %v, want one invalid", rej)
	}
	if len(out["applied"].([]any)) != 0 {
		t.Fatalf("unknown kind should not apply anything: %v", out["applied"])
	}
}

func TestPostSyncBatchTooLarge(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	var envs []envelope
	for i := 0; i < 1001; i++ {
		envs = append(envs, envelope{Kind: "item", Row: map[string]any{
			"id": fmt.Sprintf("big-%d", i), "title": "t", "note": "", "status": "inbox",
			"project_id": nil, "completed_at": nil, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}})
	}
	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{"changes": envs})
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status %d, want 413", rec.Code)
	}
	var body map[string]string
	mustDecode(t, rec, &body)
	if body["error"] == "" {
		t.Error("413 missing standard error body")
	}
	if n := len(changeRows(getSync(t, a, "?since=0"))); n != 0 {
		t.Fatalf("413 applied %d rows, want 0", n)
	}
}

func TestPostSyncRejectsClockDrift(t *testing.T) {
	a := newAPI(t)
	future := clientHLC(24*time.Hour, 0)
	out := postSync(t, a, envelope{Kind: "item", Row: map[string]any{
		"id": "drift-1", "title": "t", "note": "", "status": "inbox",
		"project_id": nil, "completed_at": nil, "created_at": future, "updated_at": future, "deleted_at": nil, "server_seq": 0,
	}})
	rej := out["rejected"].([]any)
	if len(rej) != 1 || rej[0].(map[string]any)["reason"] != "clock_drift" {
		t.Fatalf("rejected = %v, want one clock_drift", rej)
	}
	if n := len(changeRows(getSync(t, a, "?since=0"))); n != 0 {
		t.Fatalf("store changed after clock_drift: %d rows", n)
	}
	serverHLC := out["server_hlc"].(string)
	h, err := hlc.ParseHLC(serverHLC)
	if err != nil {
		t.Fatal(err)
	}
	if d := time.Since(h.Time()); d > time.Minute || d < -time.Minute {
		t.Fatalf("server_hlc %v not near real time (clock poisoned?)", h.Time())
	}
}

func TestSyncRowShapeRoundTrips(t *testing.T) {
	a := newAPI(t)
	createItem(t, a, map[string]any{"title": "roundtrip"})
	m := getSync(t, a, "?since=0")
	rows := changeRows(m)
	if len(rows) == 0 {
		t.Fatal("no rows to round-trip")
	}
	row := rows[0]
	kind := row["__kind"].(string)
	delete(row, "__kind")

	out := postSync(t, a, envelope{Kind: kind, Row: row})
	rej := out["rejected"].([]any)
	if len(rej) != 1 || rej[0].(map[string]any)["reason"] != "duplicate" {
		t.Fatalf("round-tripped row: rejected = %v, want one duplicate (not invalid)", rej)
	}
}

func TestTouchTokenThrottled(t *testing.T) {
	a := newAPI(t)
	lastUsed := func() string {
		rec := a.auth(t, http.MethodGet, "/api/auth/tokens", nil)
		var toks []map[string]any
		mustDecode(t, rec, &toks)
		for _, tk := range toks {
			if tk["device_name"] == "test-rig" {
				if v, ok := tk["last_used_at"].(string); ok {
					return v
				}
				return ""
			}
		}
		t.Fatal("rig token not found")
		return ""
	}

	var after2, after5 string
	for i := 1; i <= 5; i++ {
		if rec := a.auth(t, http.MethodGet, "/api/sync?since=0", nil); rec.Code != http.StatusOK {
			t.Fatalf("sync request %d: status %d", i, rec.Code)
		}
		if i == 2 {
			after2 = lastUsed()
		}
		if i == 5 {
			after5 = lastUsed()
		}
	}
	if after2 == "" {
		t.Fatal("last_used_at never written")
	}
	if after2 != after5 {
		t.Fatalf("last_used_at moved within the throttle window: %q -> %q", after2, after5)
	}
}

// --- restored-backup / reset ------------------------------------------

func openStoreAt(t *testing.T, path string) *store.DB {
	t.Helper()
	db, err := store.Open(path)
	if err != nil {
		t.Fatalf("store.Open(%s): %v", path, err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

// serverOn builds an authenticated rig around an already-open store, logging in
// as the seeded (or copied-in) account.
func serverOn(t *testing.T, db *store.DB) *testAPI {
	t.Helper()
	authStore := auth.NewStore(db.DB)
	if err := auth.EnsureAccount(t.Context(), db.DB, "me", "correct horse"); err != nil {
		t.Fatalf("EnsureAccount: %v", err)
	}
	h := Handler(Config{
		DB: db, Auth: authStore, Limiter: auth.NewLimiter(), WebFS: gtdweb.FS(), Commit: "test",
	})
	a := &testAPI{h: h}
	rec := a.do(t, http.MethodPost, "/api/auth/login", "",
		map[string]string{"username": "me", "password": "correct horse", "device_name": "rig"})
	if rec.Code != http.StatusOK {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	var out map[string]string
	mustDecode(t, rec, &out)
	a.token = out["token"]
	if a.token == "" {
		t.Fatal("login returned no token")
	}
	return a
}

func TestRestoredBackupServesResetToAnAheadClient(t *testing.T) {
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "gtd.db")
	src := openStoreAt(t, srcPath)
	a := serverOn(t, src)

	seedOneOfEach(t, a)
	extra := createItem(t, a, map[string]any{"title": "to be deleted"})
	if rec := a.auth(t, http.MethodDelete, "/api/items/"+extra["id"].(string), nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", rec.Code)
	}

	copyPath := filepath.Join(dir, "restore.db")
	if err := sqlitex.VacuumInto(context.Background(), srcPath, copyPath); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}

	// The live server races ahead of the snapshot: 20 more writes.
	for i := 0; i < 20; i++ {
		createItem(t, a, map[string]any{"title": fmt.Sprintf("post-snapshot %d", i)})
	}
	aheadCursor := int64(getSync(t, a, "?since=0")["cursor"].(float64))

	// Serve the restored copy to the now-ahead client.
	b := serverOn(t, openStoreAt(t, copyPath))
	r := getSync(t, b, fmt.Sprintf("?since=%d", aheadCursor))
	if r["reset"] != true {
		t.Fatalf("reset = %v, want true", r["reset"])
	}
	if int64(r["cursor"].(float64)) != 0 {
		t.Fatalf("cursor = %v, want 0", r["cursor"])
	}
	if len(r["changes"].([]any)) != 0 {
		t.Fatalf("changes = %v, want []", r["changes"])
	}

	full := getSync(t, b, "?since=0")
	rows := changeRows(full)
	if len(rows) == 0 {
		t.Fatal("copy returned no changes on since=0")
	}
	tomb := false
	for _, row := range rows {
		if row["deleted_at"] != nil {
			tomb = true
		}
	}
	if !tomb {
		t.Error("copy's full state carries no tombstone")
	}
}

func TestResetIsFalseWhenCursorEqualsMaxSeq(t *testing.T) {
	a := newAPI(t)
	seedOneOfEach(t, a)
	max := int64(getSync(t, a, "?since=0")["cursor"].(float64))

	r := getSync(t, a, fmt.Sprintf("?since=%d", max))
	if r["reset"] != false {
		t.Fatalf("reset = %v at since==MaxSeq, want false (ahead means strictly greater)", r["reset"])
	}
	if len(r["changes"].([]any)) != 0 {
		t.Fatalf("changes = %v at the boundary, want []", r["changes"])
	}
}

func TestRestoredBackupKeepsTheServerNodeID(t *testing.T) {
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "gtd.db")
	src := openStoreAt(t, srcPath)
	a := serverOn(t, src)
	seedOneOfEach(t, a)

	var srcNode string
	if err := src.QueryRow(`SELECT value FROM meta WHERE key='node_id'`).Scan(&srcNode); err != nil {
		t.Fatal(err)
	}
	srcMax, err := src.MaxHLC(context.Background())
	if err != nil {
		t.Fatal(err)
	}

	copyPath := filepath.Join(dir, "restore.db")
	if err := sqlitex.VacuumInto(context.Background(), srcPath, copyPath); err != nil {
		t.Fatal(err)
	}
	cp := openStoreAt(t, copyPath)

	var cpNode string
	if err := cp.QueryRow(`SELECT value FROM meta WHERE key='node_id'`).Scan(&cpNode); err != nil {
		t.Fatal(err)
	}
	if cpNode != srcNode {
		t.Fatalf("copy node_id %q != source %q — a restore must not regenerate identity", cpNode, srcNode)
	}
	cpMax, err := cp.MaxHLC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if cpMax.String() != srcMax.String() {
		t.Fatalf("MaxHLC floor diverged across the restore: source %s copy %s", srcMax, cpMax)
	}
}

// --- shared seed helpers ------------------------------------------------

func seedOneOfEach(t *testing.T, a *testAPI) {
	t.Helper()
	item := createItem(t, a, map[string]any{"title": "seed item"})
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "seed project"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("seed project: %d %s", rec.Code, rec.Body)
	}
	rec = a.auth(t, http.MethodPost, "/api/contexts", map[string]any{"name": "@seed"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("seed context: %d %s", rec.Code, rec.Body)
	}
	var ctx map[string]any
	mustDecode(t, rec, &ctx)
	if rec := a.auth(t, http.MethodPut, "/api/items/"+item["id"].(string)+"/contexts/"+ctx["id"].(string), nil); rec.Code != http.StatusNoContent {
		t.Fatalf("seed link: %d", rec.Code)
	}
}
