package api

import (
	"net/http"
	"testing"

	"gitea.internal.joshquinto.com/josh/gtd/internal/domain"
)

func recurringItemBody(extra map[string]any) map[string]any {
	b := map[string]any{
		"title":           "recurring",
		"status":          "next_action",
		"rrule":           "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU",
		"series_id":       domain.NewID(),
		"occurrence_date": "2026-03-09T14:00",
		"defer_date":      "2026-03-06",
	}
	for k, v := range extra {
		if v == nil {
			delete(b, k)
			continue
		}
		b[k] = v
	}
	return b
}

func TestSyncItemRowCarriesDateFields(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(nil))
	row := syncItemRowByID(t, a, created["id"].(string))

	want := map[string]string{
		"defer_date":      "2026-03-06",
		"rrule":           "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU",
		"occurrence_date": "2026-03-09T14:00",
	}
	for k, v := range want {
		if row[k] != v {
			t.Errorf("%s = %v, want %q", k, row[k], v)
		}
	}
	if row["series_id"] != created["series_id"] {
		t.Errorf("series_id = %v, want %v", row["series_id"], created["series_id"])
	}
}

// TestSyncItemRowHasNoDueDateKey pins that the wire drops due_date entirely —
// not even as an explicit null — while the four surviving scheduling fields
// stay explicit keys.
func TestSyncItemRowHasNoDueDateKey(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(nil))
	row := syncItemRowByID(t, a, created["id"].(string))
	if _, ok := row["due_date"]; ok {
		t.Errorf("sync item row still has a due_date key: %v", row["due_date"])
	}
	for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date"} {
		if _, ok := row[k]; !ok {
			t.Errorf("sync item row missing %q", k)
		}
	}
}

// TestRestItemDTOHasNoDueDateKey is the same pin on the REST surface.
func TestRestItemDTOHasNoDueDateKey(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(nil))
	rec := a.auth(t, http.MethodGet, "/api/items/"+created["id"].(string), nil)
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if _, ok := dto["due_date"]; ok {
		t.Errorf("REST item DTO still has a due_date key: %v", dto["due_date"])
	}
	for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date"} {
		if _, ok := dto[k]; !ok {
			t.Errorf("REST item DTO missing %q", k)
		}
	}
}

// TestSyncIgnoresADueDateFromAStaleClient pins §3.5: a stray due_date key on
// a pushed row is accepted and dropped, never rejected — a rejection is
// `invalid`, which never clears the outbox entry and (validateChange running
// before deleted_at is read) makes the row undeletable.
func TestSyncIgnoresADueDateFromAStaleClient(t *testing.T) {
	a := newAPI(t)
	id := domain.NewID()
	now := "0000000000C8-0000-0000000000000001"
	row := map[string]any{
		"id": id, "title": "stale push", "note": "", "status": "next_action",
		"project_id": nil, "delegated_to": "", "sort_key": 0, "source_item_id": nil,
		"defer_date": nil, "due_date": "2026-03-09", "rrule": nil, "series_id": nil,
		"occurrence_date": nil, "completed_at": nil,
		"created_at": now, "updated_at": now, "deleted_at": nil, "server_seq": 0,
	}
	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{
		"changes": []map[string]any{{"kind": "item", "row": row}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: %d %s", rec.Code, rec.Body)
	}
	var out struct {
		Applied  []map[string]any `json:"applied"`
		Rejected []map[string]any `json:"rejected"`
	}
	mustDecode(t, rec, &out)
	if len(out.Rejected) != 0 {
		t.Fatalf("rejected = %+v, want none", out.Rejected)
	}
	// Every field the client pushed, byte-identical on the round trip except
	// due_date (dropped) and server_seq (always server-assigned).
	wantFields := map[string]any{
		"id": id, "title": "stale push", "note": "", "status": "next_action",
		"project_id": nil, "delegated_to": "", "sort_key": float64(0), "source_item_id": nil,
		"defer_date": nil, "rrule": nil, "series_id": nil,
		"occurrence_date": nil, "completed_at": nil,
		"created_at": now, "updated_at": now, "deleted_at": nil,
	}
	checkFields := func(t *testing.T, label string, r map[string]any) {
		t.Helper()
		for k, want := range wantFields {
			if got := r[k]; got != want {
				t.Errorf("%s[%q] = %v, want %v", label, k, got, want)
			}
		}
		if _, ok := r["due_date"]; ok {
			t.Errorf("%s still has due_date: %v", label, r["due_date"])
		}
	}

	found := false
	for _, c := range out.Applied {
		r, _ := c["row"].(map[string]any)
		if r["id"] == id {
			found = true
			checkFields(t, "applied row", r)
		}
	}
	if !found {
		t.Fatal("row not in applied")
	}

	// The feed agrees.
	feed := syncItemRowByID(t, a, id)
	checkFields(t, "feed row", feed)
}

// TestRestIgnoresADueDateOnCreateAndPatch pins the same behaviour on the REST
// surface: no 400, no 422, nothing stored.
func TestRestIgnoresADueDateOnCreateAndPatch(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/items", map[string]any{"title": "x", "due_date": "2026-03-09"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	var created map[string]any
	mustDecode(t, rec, &created)
	if _, ok := created["due_date"]; ok {
		t.Errorf("created DTO has due_date: %v", created["due_date"])
	}

	rec = a.auth(t, http.MethodPatch, "/api/items/"+created["id"].(string), map[string]any{"due_date": "2026-04-01"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body)
	}
	var patched map[string]any
	mustDecode(t, rec, &patched)
	if _, ok := patched["due_date"]; ok {
		t.Errorf("patched DTO has due_date: %v", patched["due_date"])
	}
}

func TestSyncItemRowCarriesBothRuleGrammars(t *testing.T) {
	a := newAPI(t)
	for _, rule := range []string{"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "AFTER=14;UNIT=DAY"} {
		created := createItem(t, a, recurringItemBody(map[string]any{"rrule": rule}))
		row := syncItemRowByID(t, a, created["id"].(string))
		if row["rrule"] != rule {
			t.Errorf("rrule = %v, want %q byte-identical", row["rrule"], rule)
		}
		if _, ok := row["recurrence_mode"]; ok {
			t.Errorf("sync row carries a recurrence_mode key")
		}
	}
}

func TestDateFieldsAreExplicitNullNotAbsent(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "no dates"})
	keys := []string{"defer_date", "rrule", "series_id", "occurrence_date", "occurrence_minutes"}

	row := syncItemRowByID(t, a, created["id"].(string))
	for _, k := range keys {
		if v, ok := row[k]; !ok || v != nil {
			t.Errorf("sync row %s: ok=%v value=%v, want present null", k, ok, v)
		}
	}

	rec := a.auth(t, http.MethodGet, "/api/items", nil)
	var items []map[string]any
	mustDecode(t, rec, &items)
	found := false
	for _, it := range items {
		if it["id"] == created["id"] {
			found = true
			for _, k := range keys {
				if v, ok := it[k]; !ok || v != nil {
					t.Errorf("REST DTO %s: ok=%v value=%v, want present null", k, ok, v)
				}
			}
		}
	}
	if !found {
		t.Fatal("REST DTO row not found")
	}
}

func TestSyncProjectRowHasNoDateFields(t *testing.T) {
	a := newAPI(t)
	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "P"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body)
	}
	var p map[string]any
	mustDecode(t, rec, &p)
	row := syncProjectRowByID(t, a, p["id"].(string))
	for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date", "occurrence_minutes"} {
		if _, ok := row[k]; ok {
			t.Errorf("project sync row has %q — M5/M17 dates are items only", k)
		}
	}
}

func TestCreateItemAcceptsDateFields(t *testing.T) {
	a := newAPI(t)
	body := recurringItemBody(nil)
	dto := createItem(t, a, body)
	for _, k := range []string{"defer_date", "rrule", "series_id", "occurrence_date"} {
		if dto[k] != body[k] {
			t.Errorf("DTO %s = %v, want %v", k, dto[k], body[k])
		}
	}
}

func TestCreateItemAcceptsBothRuleGrammars(t *testing.T) {
	a := newAPI(t)
	for _, rule := range []string{"FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14", "AFTER=6;UNIT=WEEK"} {
		dto := createItem(t, a, recurringItemBody(map[string]any{"rrule": rule}))
		if dto["rrule"] != rule {
			t.Errorf("DTO rrule = %v, want %q", dto["rrule"], rule)
		}
	}
}

func assert422(t *testing.T, a *testAPI, body map[string]any) {
	t.Helper()
	rec := a.auth(t, http.MethodPost, "/api/items", body)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d body %s, want 422", rec.Code, rec.Body)
	}
	var out map[string]any
	mustDecode(t, rec, &out)
	if _, ok := out["error"].(string); !ok {
		t.Fatalf("body missing {\"error\": ...}: %s", rec.Body)
	}
}

func TestCreateItemRejectsMalformedDate(t *testing.T) {
	assert422(t, newAPI(t), map[string]any{"title": "x", "defer_date": "2026-13-01"})
}

func TestCreateItemRejectsBareDateOccurrence(t *testing.T) {
	assert422(t, newAPI(t), recurringItemBody(map[string]any{"occurrence_date": "2026-03-09"}))
}

func TestCreateItemRejectsMalformedRule(t *testing.T) {
	a := newAPI(t)
	for _, rule := range []string{
		"FREQ=YEARLY;INTERVAL=1",
		"AFTER=14",
		"FREQ=MONTHLY;INTERVAL=1;BYDAY=MO",
	} {
		assert422(t, a, recurringItemBody(map[string]any{"rrule": rule}))
	}
}

func TestCreateItemRejectsMixedGrammar(t *testing.T) {
	assert422(t, newAPI(t), recurringItemBody(map[string]any{"rrule": "AFTER=14;UNIT=DAY;BYDAY=MO"}))
}

func TestCreateItemRejectsRRuleWithoutAnchor(t *testing.T) {
	assert422(t, newAPI(t), recurringItemBody(map[string]any{"occurrence_date": nil}))
}

func TestPatchItemClearsDeferDate(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "x", "defer_date": "2026-04-01"})
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"defer_date": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch clear: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["defer_date"] != nil {
		t.Fatalf("defer_date = %v, want null", dto["defer_date"])
	}

	rec = a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"title": "x2"})
	mustDecode(t, rec, &dto)
	if dto["defer_date"] != nil {
		t.Fatalf("defer_date reappeared: %v", dto["defer_date"])
	}
	if dto["title"] != "x2" {
		t.Fatalf("title = %v, want x2", dto["title"])
	}
}

// TestPatchClearsOccurrenceDateOnExplicitNull pins the M10 clear path. The
// row is seeded as a FORMERLY recurring one-off (series_id set, rrule
// already cleared) rather than a plain one-off with both already null — a
// version of this test on an all-null row would pass even if the clear path
// zeroed series_id too (E12: that would silently destroy provenance).
func TestPatchClearsOccurrenceDateOnExplicitNull(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{
		"title": "one-off", "occurrence_date": "2026-03-09T14:00",
		"rrule": "AFTER=14;UNIT=DAY", "series_id": domain.NewID(),
	})
	id := created["id"].(string)
	seriesID := created["series_id"]

	// Clear the rule first — a formerly recurring row, series_id preserved.
	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"rrule": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch clear rrule: %d %s", rec.Code, rec.Body)
	}

	rec = a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"occurrence_date": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch clear: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["occurrence_date"] != nil {
		t.Fatalf("occurrence_date = %v, want null", dto["occurrence_date"])
	}
	if dto["rrule"] != nil {
		t.Fatalf("rrule = %v, want null (already cleared)", dto["rrule"])
	}
	if dto["series_id"] != seriesID {
		t.Fatalf("series_id = %v, want unchanged %v (provenance)", dto["series_id"], seriesID)
	}
}

// TestPatchOmittingOccurrenceDateDoesNotClearIt pins that the clear-wins
// convention only fires on an explicit null, never on an absent key.
func TestPatchOmittingOccurrenceDateDoesNotClearIt(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "one-off", "occurrence_date": "2026-03-09T14:00"})
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"note": "x"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["occurrence_date"] != "2026-03-09T14:00" {
		t.Fatalf("occurrence_date = %v, want unchanged", dto["occurrence_date"])
	}
}

// TestPatchARuleWithNoAnchorIsStill422 pins that post-patch validation still
// runs correctly after datePatchTouched lost its due_date key.
func TestPatchARuleWithNoAnchorIsStill422(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "x"})
	id := created["id"].(string)
	assert422Patch(t, a, id, map[string]any{"rrule": "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO"})
}

func assert422Patch(t *testing.T, a *testAPI, id string, body map[string]any) {
	t.Helper()
	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, body)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d body %s, want 422", rec.Code, rec.Body)
	}
}

// TestSyncAcceptsAOneOffOccurrenceWithNoRule pins the new feature at the wire
// level: an occurrence_date with no rrule/series_id round-trips and a
// re-push is a duplicate.
func TestSyncAcceptsAOneOffOccurrenceWithNoRule(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "one-off", "occurrence_date": "2026-03-09T14:00"})
	id := created["id"].(string)

	got := syncItemRowByID(t, a, id)
	if got["occurrence_date"] != "2026-03-09T14:00" || got["rrule"] != nil || got["series_id"] != nil {
		t.Fatalf("row = %+v, want occurrence_date set, rrule/series_id nil", got)
	}

	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{
		"changes": []map[string]any{{"kind": "item", "row": got}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: %d %s", rec.Code, rec.Body)
	}
	var out struct {
		Rejected []map[string]any `json:"rejected"`
	}
	mustDecode(t, rec, &out)
	if len(out.Rejected) != 1 || out.Rejected[0]["reason"] != "duplicate" {
		t.Fatalf("rejected = %+v, want one duplicate", out.Rejected)
	}
}

func TestPatchItemSwitchesRecurrenceMode(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(nil))
	id := created["id"].(string)

	for _, rule := range []string{"AFTER=14;UNIT=DAY", "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU"} {
		rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"rrule": rule})
		if rec.Code != http.StatusOK {
			t.Fatalf("patch to %q: %d %s", rule, rec.Code, rec.Body)
		}
		var dto map[string]any
		mustDecode(t, rec, &dto)
		if dto["rrule"] != rule {
			t.Fatalf("rrule = %v, want %q", dto["rrule"], rule)
		}
	}
}

func TestListItemsHasNoDateQueryParams(t *testing.T) {
	a := newAPI(t)
	createItem(t, a, recurringItemBody(nil))
	createItem(t, a, map[string]any{"title": "plain"})

	base := a.auth(t, http.MethodGet, "/api/items", nil)
	var baseItems []map[string]any
	mustDecode(t, base, &baseItems)

	rec := a.auth(t, http.MethodGet, "/api/items?due_before=2026-01-01&overdue=1&mode=completion", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("filtered list: %d %s", rec.Code, rec.Body)
	}
	var filtered []map[string]any
	mustDecode(t, rec, &filtered)
	if len(filtered) != len(baseItems) {
		t.Fatalf("unknown query params changed the result: %d vs %d", len(filtered), len(baseItems))
	}

	// A dated write with no bearer token is 401 — not 200, not 404.
	for _, m := range []string{http.MethodPost, http.MethodPatch} {
		path := "/api/items"
		if m == http.MethodPatch {
			path = "/api/items/" + baseItems[0]["id"].(string)
		}
		rec := a.do(t, m, path, "", map[string]any{"due_date": "2026-05-01"})
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s without token = %d, want 401", m, path, rec.Code)
		}
	}
}
