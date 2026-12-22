package api

import (
	"net/http"
	"testing"
	"time"
)

// M38: the pin marker travels the sync wire both ways. A pin pushed by one
// device is in the feed another pulls; an unpin marker pushed later
// replaces it; and a pulled row posts back as a duplicate (lossless).
func TestPinMarkerRoundTripsThroughSync(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-2*time.Second, 0)
	row := map[string]any{
		"id": "pin-item", "title": "pinned", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil, "pin_at": ua, "pinned": true,
		"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
	}
	out := postSync(t, a, envelope{Kind: "item", Row: row})
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1: %v", n, out)
	}
	got := syncItemRowByID(t, a, "pin-item")
	if got["pin_at"] != ua || got["pinned"] != true {
		t.Fatalf("pulled marker = %v/%v, want %s/true", got["pin_at"], got["pinned"], ua)
	}

	rec := a.auth(t, http.MethodPost, "/api/sync", map[string]any{
		"changes": []map[string]any{{"kind": "item", "row": got}},
	})
	var dup struct {
		Applied  []map[string]any `json:"applied"`
		Rejected []map[string]any `json:"rejected"`
	}
	mustDecode(t, rec, &dup)
	if len(dup.Applied) != 0 || len(dup.Rejected) != 1 || dup.Rejected[0]["reason"] != "duplicate" {
		t.Fatalf("re-push = %+v, want one duplicate", dup)
	}

	unpin := clientHLC(-time.Second, 0)
	row["pin_at"], row["pinned"], row["updated_at"] = unpin, false, unpin
	postSync(t, a, envelope{Kind: "item", Row: row})
	got = syncItemRowByID(t, a, "pin-item")
	if got["pin_at"] != unpin || got["pinned"] != false {
		t.Fatalf("after unpin = %v/%v, want %s/false", got["pin_at"], got["pinned"], unpin)
	}

	rec = a.auth(t, http.MethodGet, "/api/items/pin-item", nil)
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["pin_at"] != unpin || dto["pinned"] != false {
		t.Fatalf("REST marker = %v/%v", dto["pin_at"], dto["pinned"])
	}
}

// A malformed marker pushed through sync is that row's invalid, and the
// rest of the batch applies.
func TestSyncRejectsAMalformedPinMarker(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	out := postSync(t, a,
		envelope{Kind: "item", Row: map[string]any{
			"id": "bad-pin", "title": "x", "note": "", "status": "next_action",
			"pin_at": "yesterday", "pinned": true, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}},
		envelope{Kind: "item", Row: map[string]any{
			"id": "no-stamp", "title": "z", "note": "", "status": "next_action",
			"pin_at": nil, "pinned": true, "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}},
		envelope{Kind: "item", Row: map[string]any{
			"id": "ok", "title": "y", "note": "", "status": "next_action",
			"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}},
	)
	rejected := out["rejected"].([]any)
	ids := map[any]any{}
	for _, r := range rejected {
		ids[r.(map[string]any)["id"]] = r.(map[string]any)["reason"]
	}
	if len(rejected) != 2 || ids["bad-pin"] != "invalid" || ids["no-stamp"] != "invalid" {
		t.Fatalf("rejected = %v, want bad-pin and no-stamp invalid", rejected)
	}
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1", n)
	}
}

// REST: POST accepts and renders the marker; a malformed pair is 422; PATCH
// sets it, an unrelated PATCH keeps it, a null pin_at with pinned is 422, a
// wrong type is 400, and null pin_at with pinned false clears it.
func TestRESTAcceptsAndRendersThePinMarker(t *testing.T) {
	a := newAPI(t)
	pin := clientHLC(-time.Second, 0)
	dto := createItem(t, a, map[string]any{"title": "p", "status": "next_action", "pin_at": pin, "pinned": true})
	if dto["pin_at"] != pin || dto["pinned"] != true {
		t.Fatalf("created marker = %v/%v", dto["pin_at"], dto["pinned"])
	}
	assert422(t, a, map[string]any{"title": "bad", "pin_at": "nope"})
	assert422(t, a, map[string]any{"title": "bad", "pinned": true})

	plain := createItem(t, a, map[string]any{"title": "plain"})
	if v, ok := plain["pin_at"]; !ok || v != nil || plain["pinned"] != false {
		t.Fatalf("unpinned DTO marker = %v/%v (present=%v)", v, plain["pinned"], ok)
	}
	id := plain["id"].(string)
	patch := func(body map[string]any, want int) map[string]any {
		t.Helper()
		rec := a.auth(t, http.MethodPatch, "/api/items/"+id, body)
		if rec.Code != want {
			t.Fatalf("PATCH %v: %d %s, want %d", body, rec.Code, rec.Body, want)
		}
		var out map[string]any
		if want == http.StatusOK {
			mustDecode(t, rec, &out)
		}
		return out
	}
	assert422Patch(t, a, id, map[string]any{"pinned": true})
	if out := patch(map[string]any{"pin_at": pin, "pinned": true}, http.StatusOK); out["pin_at"] != pin || out["pinned"] != true {
		t.Fatalf("patched marker = %v/%v", out["pin_at"], out["pinned"])
	}
	if out := patch(map[string]any{"title": "renamed"}, http.StatusOK); out["pin_at"] != pin || out["pinned"] != true {
		t.Fatalf("unrelated patch changed the marker to %v/%v", out["pin_at"], out["pinned"])
	}
	assert422Patch(t, a, id, map[string]any{"pin_at": "nope"})
	assert422Patch(t, a, id, map[string]any{"pin_at": nil})
	patch(map[string]any{"pin_at": 5}, http.StatusBadRequest)
	patch(map[string]any{"pinned": "yes"}, http.StatusBadRequest)
	if out := patch(map[string]any{"pin_at": nil, "pinned": false}, http.StatusOK); out["pin_at"] != nil || out["pinned"] != false {
		t.Fatalf("clear = %v/%v", out["pin_at"], out["pinned"])
	}
}
