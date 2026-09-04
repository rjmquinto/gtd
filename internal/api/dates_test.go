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
		"due_date":        "2026-03-09",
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
		"due_date":        "2026-03-09",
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
	keys := []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"}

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
	for _, k := range []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"} {
		if _, ok := row[k]; ok {
			t.Errorf("project sync row has %q — M5 dates are items only", k)
		}
	}
}

func TestCreateItemAcceptsDateFields(t *testing.T) {
	a := newAPI(t)
	body := recurringItemBody(nil)
	dto := createItem(t, a, body)
	for _, k := range []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"} {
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
	assert422(t, newAPI(t), map[string]any{"title": "x", "due_date": "2026-13-01"})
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
	created := createItem(t, a, map[string]any{"title": "x", "defer_date": "2026-04-01", "due_date": "2026-04-10"})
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
	if dto["due_date"] != "2026-04-10" {
		t.Fatalf("due_date = %v, want untouched 2026-04-10", dto["due_date"])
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
