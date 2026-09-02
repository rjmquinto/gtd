package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func syncItemRowByID(t *testing.T, a *testAPI, id string) map[string]any {
	t.Helper()
	m := getSync(t, a, "?since=0")
	for _, row := range changeRows(m) {
		if row["__kind"] == "item" && row["id"] == id {
			delete(row, "__kind")
			return row
		}
	}
	t.Fatalf("item %s not in sync feed", id)
	return nil
}

func syncProjectRowByID(t *testing.T, a *testAPI, id string) map[string]any {
	t.Helper()
	m := getSync(t, a, "?since=0")
	for _, row := range changeRows(m) {
		if row["__kind"] == "project" && row["id"] == id {
			delete(row, "__kind")
			return row
		}
	}
	t.Fatalf("project %s not in sync feed", id)
	return nil
}

func TestSyncItemRowCarriesNewFields(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{
		"title": "delegate me", "status": "waiting_for",
		"delegated_to": "Bob", "sort_key": 2.5,
	})
	row := syncItemRowByID(t, a, created["id"].(string))

	if row["delegated_to"] != "Bob" {
		t.Errorf("delegated_to = %v, want Bob", row["delegated_to"])
	}
	if row["sort_key"] != 2.5 {
		t.Errorf("sort_key = %v, want 2.5", row["sort_key"])
	}
	if _, ok := row["source_item_id"]; !ok {
		t.Errorf("source_item_id key missing")
	}
	for _, cut := range []string{"energy", "time_minutes"} {
		if _, ok := row[cut]; ok {
			t.Errorf("sync item row carries cut field %q", cut)
		}
	}
}

func TestSyncItemRowRoundTripsAsDuplicate(t *testing.T) {
	a := newAPI(t)
	// A dated, recurring row must POST back cleanly too (§M5).
	created := createItem(t, a, recurringItemBody(map[string]any{"sort_key": 1.0}))
	row := syncItemRowByID(t, a, created["id"].(string))

	resp := postSync(t, a, envelope{Kind: "item", Row: row})
	applied := resp["applied"].([]any)
	rejected := resp["rejected"].([]any)
	if len(applied) != 0 {
		t.Fatalf("re-post applied %d rows, want 0", len(applied))
	}
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "duplicate" {
		t.Fatalf("re-post rejected = %v, want one duplicate", rejected)
	}
}

func TestSyncProjectRowCarriesSourceItemID(t *testing.T) {
	a := newAPI(t)
	src := createItem(t, a, map[string]any{"title": "source"})
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{
		"title": "spawned", "source_item_id": src["id"],
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body)
	}
	var p map[string]any
	mustDecode(t, rec, &p)

	row := syncProjectRowByID(t, a, p["id"].(string))
	if row["source_item_id"] != src["id"] {
		t.Fatalf("project sync row source_item_id = %v, want %v", row["source_item_id"], src["id"])
	}
	resp := postSync(t, a, envelope{Kind: "project", Row: row})
	if len(resp["rejected"].([]any)) != 1 {
		t.Fatalf("re-post project not a single duplicate: %v", resp["rejected"])
	}
}

func TestSourceItemIDIsExplicitNullNotAbsent(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "no source"})

	row := syncItemRowByID(t, a, created["id"].(string))
	if v, ok := row["source_item_id"]; !ok || v != nil {
		t.Errorf("sync row source_item_id: ok=%v value=%v, want present null", ok, v)
	}

	rec := a.auth(t, http.MethodGet, "/api/items", nil)
	var items []map[string]any
	mustDecode(t, rec, &items)
	found := false
	for _, it := range items {
		if it["id"] == created["id"] {
			found = true
			if v, ok := it["source_item_id"]; !ok || v != nil {
				t.Errorf("REST DTO source_item_id: ok=%v value=%v, want present null", ok, v)
			}
		}
	}
	if !found {
		t.Fatal("REST DTO row not found — assertion did not run")
	}
}

func TestCreateItemAcceptsDetailFields(t *testing.T) {
	a := newAPI(t)
	src := createItem(t, a, map[string]any{"title": "source"})
	out := createItem(t, a, map[string]any{
		"title": "detailed", "status": "waiting_for",
		"delegated_to": "Carol", "sort_key": 4.0, "source_item_id": src["id"],
	})
	if out["delegated_to"] != "Carol" || out["sort_key"] != 4.0 || out["source_item_id"] != src["id"] {
		t.Fatalf("create DTO did not echo detail fields: %v", out)
	}
}

func TestCreateItemRejectsOverlongDelegatedTo(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{
		"title": "x", "status": "waiting_for", "delegated_to": strings.Repeat("z", 201),
	})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422 (body %s)", rec.Code, rec.Body)
	}
	var body map[string]any
	mustDecode(t, rec, &body)
	if _, ok := body["error"]; !ok {
		t.Errorf("body = %s, want {\"error\": ...}", rec.Body)
	}
}

func TestPatchItemRejectsOverlongDelegatedTo(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "x", "status": "waiting_for"})
	rec := a.auth(t, http.MethodPatch, "/api/items/"+created["id"].(string), map[string]any{
		"delegated_to": strings.Repeat("z", 201),
	})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422 (body %s)", rec.Code, rec.Body)
	}
}

func TestPatchItemClearsSourceItemID(t *testing.T) {
	a := newAPI(t)
	src := createItem(t, a, map[string]any{"title": "source"})
	created := createItem(t, a, map[string]any{"title": "child", "source_item_id": src["id"]})
	id := created["id"].(string)

	// Omitting the key leaves it untouched.
	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"note": "touched"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch note: %d %s", rec.Code, rec.Body)
	}
	var d1 map[string]any
	mustDecode(t, rec, &d1)
	if d1["source_item_id"] != src["id"] {
		t.Fatalf("omitted source_item_id was changed: %v", d1["source_item_id"])
	}

	// Explicit null clears it.
	rec = a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"source_item_id": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch null: %d %s", rec.Code, rec.Body)
	}
	var d2 map[string]any
	mustDecode(t, rec, &d2)
	if v, ok := d2["source_item_id"]; !ok || v != nil {
		t.Fatalf("source_item_id after null patch: ok=%v value=%v, want present null", ok, v)
	}
}

func TestListItemsQueryParamsUnchanged(t *testing.T) {
	a := newAPI(t)
	na := createItem(t, a, map[string]any{"title": "na", "status": "next_action"})
	createItem(t, a, map[string]any{"title": "inbox one"})

	list := func(q string) []map[string]any {
		rec := a.auth(t, http.MethodGet, "/api/items"+q, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/items%s: %d %s", q, rec.Code, rec.Body)
		}
		var out []map[string]any
		mustDecode(t, rec, &out)
		return out
	}

	byStatus := list("?status=next_action")
	if len(byStatus) != 1 || byStatus[0]["id"] != na["id"] {
		t.Fatalf("?status=next_action = %v, want [na]", byStatus)
	}
	all := list("")
	// Legacy filters must be ignored, not errors, and must not filter.
	if got := list("?energy=low"); len(got) != len(all) {
		t.Fatalf("?energy=low changed the result: %d vs %d", len(got), len(all))
	}
	if got := list("?max_minutes=15"); len(got) != len(all) {
		t.Fatalf("?max_minutes=15 changed the result: %d vs %d", len(got), len(all))
	}
}

func TestItemEndpointsStillRequireAuth(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "x"})

	rec := a.do(t, http.MethodPost, "/api/items", "",
		map[string]any{"title": "y", "delegated_to": "Bob", "sort_key": 1.0})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated POST /api/items = %d, want 401", rec.Code)
	}
	rec = a.do(t, http.MethodPatch, "/api/items/"+created["id"].(string), "",
		map[string]any{"sort_key": 2.0})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated PATCH /api/items = %d, want 401", rec.Code)
	}
}

func TestApplyOmittedNewFieldsDecodeToZero(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(0, 7)
	id := "0189abcd-0000-7000-8000-0000000000d1"
	// delegated_to, sort_key and source_item_id are OMITTED from the JSON —
	// not zero-valued. A v1 client push looks exactly like this.
	body := fmt.Sprintf(`{"changes":[{"kind":"item","row":{
		"id":%q,"title":"v1 client","note":"","status":"inbox","project_id":null,
		"completed_at":null,"created_at":%q,"updated_at":%q,"deleted_at":null,"server_seq":0}}]}`,
		id, ua, ua)

	rec := doRaw(t, a, "/api/sync", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: %d %s", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	if len(out["applied"].([]any)) != 1 {
		t.Fatalf("omitted-key row not applied: %v", out)
	}
	if len(out["rejected"].([]any)) != 0 {
		t.Fatalf("omitted-key row rejected: %v", out["rejected"])
	}

	row := syncItemRowByID(t, a, id)
	if row["delegated_to"] != "" {
		t.Errorf("delegated_to = %v, want empty string", row["delegated_to"])
	}
	if row["sort_key"] != 0.0 {
		t.Errorf("sort_key = %v, want 0", row["sort_key"])
	}
	if v, ok := row["source_item_id"]; !ok || v != nil {
		t.Errorf("source_item_id: ok=%v value=%v, want present null", ok, v)
	}
}

func TestApplyIgnoresUnknownRowFields(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(0, 5)
	id := "0189abcd-0000-7000-8000-000000000abc"
	body := fmt.Sprintf(`{"changes":[{"kind":"item","row":{
		"id":%q,"title":"stale build","note":"","status":"inbox","project_id":null,
		"delegated_to":"","sort_key":0,"source_item_id":null,
		"energy":"low","time_minutes":15,
		"completed_at":null,"created_at":%q,"updated_at":%q,"deleted_at":null,"server_seq":0}}]}`,
		id, ua, ua)

	rec := doRaw(t, a, "/api/sync", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: %d %s", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	if len(out["applied"].([]any)) != 1 {
		t.Fatalf("stray-key row not applied: %v", out)
	}
	if len(out["rejected"].([]any)) != 0 {
		t.Fatalf("stray-key row rejected: %v", out["rejected"])
	}
	row := syncItemRowByID(t, a, id)
	for _, cut := range []string{"energy", "time_minutes"} {
		if _, ok := row[cut]; ok {
			t.Errorf("stored row carries %q — the wire has no such field", cut)
		}
	}
}
