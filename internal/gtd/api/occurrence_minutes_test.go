package api

import (
	"net/http"
	"testing"
)

// P1: the sync item row carries occurrence_minutes; the project row has no
// such key.
func TestSyncItemRowCarriesOccurrenceMinutes(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	row := syncItemRowByID(t, a, created["id"].(string))
	if v, ok := row["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Errorf("occurrence_minutes = %v, want 90", row["occurrence_minutes"])
	}

	rec := a.auth(t, http.MethodPost, "/api/projects", map[string]any{"title": "P"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body)
	}
	var p map[string]any
	mustDecode(t, rec, &p)
	prow := syncProjectRowByID(t, a, p["id"].(string))
	if _, ok := prow["occurrence_minutes"]; ok {
		t.Errorf("project sync row has occurrence_minutes")
	}
}

// P3: a sync row with an end posts back as duplicate — the round trip is
// lossless.
func TestSyncItemRowWithAnEndPostsBackAsDuplicate(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	id := created["id"].(string)
	got := syncItemRowByID(t, a, id)

	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{
		"changes": []map[string]any{{"kind": "item", "row": got}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/sync: %d %s", rec.Code, rec.Body)
	}
	var out struct {
		Applied  []map[string]any `json:"applied"`
		Rejected []map[string]any `json:"rejected"`
	}
	mustDecode(t, rec, &out)
	if len(out.Applied) != 0 {
		t.Fatalf("applied = %+v, want zero server writes", out.Applied)
	}
	if len(out.Rejected) != 1 || out.Rejected[0]["reason"] != "duplicate" {
		t.Fatalf("rejected = %+v, want one duplicate", out.Rejected)
	}
}

// P4: POST /api/items accepts occurrence_minutes.
func TestCreateItemAcceptsOccurrenceMinutes(t *testing.T) {
	a := newAPI(t)
	dto := createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	if v, ok := dto["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Fatalf("DTO occurrence_minutes = %v, want 90", dto["occurrence_minutes"])
	}
}

// P5: an out-of-range occurrence_minutes is 422, never 400, never 500.
func TestCreateItemRejectsAnOutOfRangeOccurrenceMinutes(t *testing.T) {
	a := newAPI(t)
	for _, n := range []int{0, 1440} {
		assert422(t, a, recurringItemBody(map[string]any{"occurrence_minutes": n}))
	}
}

// P6: a non-integer occurrence_minutes is 400 — the decode boundary, stated
// executably. This is the whole-batch-400-shaped cost §3.1 names.
func TestCreateItemRejectsANonIntegerOccurrenceMinutes(t *testing.T) {
	a := newAPI(t)
	for _, v := range []any{"90", 90.5} {
		body := recurringItemBody(map[string]any{"occurrence_minutes": v})
		rec := a.auth(t, http.MethodPost, "/api/items", body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("occurrence_minutes=%v: status = %d body %s, want 400", v, rec.Code, rec.Body)
		}
	}
}

// P7: PATCH {"occurrence_minutes": null} clears it; the other scheduling
// fields are untouched.
func TestPatchClearsOccurrenceMinutesOnExplicitNull(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"occurrence_minutes": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch clear: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["occurrence_minutes"] != nil {
		t.Fatalf("occurrence_minutes = %v, want null", dto["occurrence_minutes"])
	}
	if dto["occurrence_date"] != "2026-03-09T14:00" {
		t.Fatalf("occurrence_date changed: %v", dto["occurrence_date"])
	}
	if dto["rrule"] != "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU" {
		t.Fatalf("rrule changed: %v", dto["rrule"])
	}
	if dto["series_id"] != created["series_id"] {
		t.Fatalf("series_id changed: %v", dto["series_id"])
	}
}

// P8: omitting occurrence_minutes on an unrelated PATCH does not clear it.
func TestPatchOmittingOccurrenceMinutesDoesNotClearIt(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"title": "x"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if v, ok := dto["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Fatalf("occurrence_minutes = %v, want unchanged 90", dto["occurrence_minutes"])
	}
}

// P9: occurrence_minutes on a dateless row is 200, stored, inert (U8's REST
// half).
func TestPatchAcceptsMinutesOnADatelessRow(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "no dates"})
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"occurrence_minutes": 90})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if v, ok := dto["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Fatalf("occurrence_minutes = %v, want 90", dto["occurrence_minutes"])
	}
	if dto["occurrence_date"] != nil {
		t.Fatalf("occurrence_date = %v, want nil", dto["occurrence_date"])
	}
}

// P10: clearing occurrence_date leaves the minutes — independent fields
// (E14).
func TestPatchClearingTheOccurrenceLeavesTheMinutes(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{
		"title": "one-off", "occurrence_date": "2026-03-09T14:00", "occurrence_minutes": 90,
	})
	id := created["id"].(string)

	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"occurrence_date": nil})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["occurrence_date"] != nil {
		t.Fatalf("occurrence_date = %v, want nil", dto["occurrence_date"])
	}
	if v, ok := dto["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Fatalf("occurrence_minutes = %v, want unchanged 90", dto["occurrence_minutes"])
	}
}

// P11: datePatchTouched includes the new key, so a bad combination is caught
// on a minutes-only PATCH.
func TestPatchValidatesMinutesAgainstThePostPatchCombination(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "no dates"})
	id := created["id"].(string)
	assert422Patch(t, a, id, map[string]any{"occurrence_minutes": 1440})
}

// P12: an unknown key (occurrence_end — the design's rejected alternative) is
// accepted and dropped, never rejected. Accept-and-drop is unchanged; no
// DisallowUnknownFields.
func TestSyncIgnoresAnUnknownKeyStill(t *testing.T) {
	a := newAPI(t)
	created := createItem(t, a, map[string]any{"title": "x", "occurrence_date": "2026-03-09T14:00"})
	id := created["id"].(string)
	row := syncItemRowByID(t, a, id)
	row["occurrence_end"] = "2026-03-09T15:00"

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
	if len(out.Rejected) != 1 || out.Rejected[0]["reason"] != "duplicate" {
		t.Fatalf("rejected = %+v, want one duplicate (the row is byte-identical, unknown key aside)", out.Rejected)
	}
	feed := syncItemRowByID(t, a, id)
	if _, ok := feed["occurrence_end"]; ok {
		t.Errorf("occurrence_end was stored: %v", feed["occurrence_end"])
	}
}

// P14: unknown duration-ish query params are ignored, not an error.
func TestListItemsHasNoDurationQueryParams(t *testing.T) {
	a := newAPI(t)
	createItem(t, a, recurringItemBody(map[string]any{"occurrence_minutes": 90}))
	createItem(t, a, map[string]any{"title": "plain"})

	base := a.auth(t, http.MethodGet, "/api/items", nil)
	var baseItems []map[string]any
	mustDecode(t, base, &baseItems)

	rec := a.auth(t, http.MethodGet, "/api/items?minutes=90&ends_before=2026-01-01", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("filtered list: %d %s", rec.Code, rec.Body)
	}
	var filtered []map[string]any
	mustDecode(t, rec, &filtered)
	if len(filtered) != len(baseItems) {
		t.Fatalf("unknown query params changed the result: %d vs %d", len(filtered), len(baseItems))
	}
}
