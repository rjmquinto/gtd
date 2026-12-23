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
	// The marker only moves forward: a clear, an older pin_at, or a flipped
	// pinned at the same pin_at is 422; a newer unpin marker is accepted.
	assert422Patch(t, a, id, map[string]any{"pin_at": nil, "pinned": false})
	assert422Patch(t, a, id, map[string]any{"pin_at": clientHLC(-time.Minute, 0), "pinned": false})
	assert422Patch(t, a, id, map[string]any{"pinned": false})
	unpin := clientHLC(-time.Millisecond, 0)
	if out := patch(map[string]any{"pin_at": unpin, "pinned": false}, http.StatusOK); out["pin_at"] != unpin || out["pinned"] != false {
		t.Fatalf("unpin = %v/%v", out["pin_at"], out["pinned"])
	}
}

func pinRow(id, updated string, pinAt any, pinned bool) map[string]any {
	r := map[string]any{
		"id": id, "title": "t " + updated, "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
		"created_at": updated, "updated_at": updated, "deleted_at": nil, "server_seq": 0,
	}
	if pinAt != "omit" {
		r["pin_at"], r["pinned"] = pinAt, pinned
	}
	return r
}

// M38: the pin marker merges as a register apart from the row's LWW. A
// winning whole-row push that carries an older marker (a device that edited
// offline before it saw the unpin), or none at all (an older client), keeps
// the stored marker, and the applied echo and the feed carry the merged row.
func TestAWinningRowNeverLowersThePinMarker(t *testing.T) {
	a := newAPI(t)
	t1 := clientHLC(-4*time.Second, 0)
	t2 := clientHLC(-3*time.Second, 0)
	t3 := clientHLC(-2*time.Second, 0)
	t4 := clientHLC(-time.Second, 0)
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t1, t1, true)})
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t2, t2, false)})

	// The phone renames A at t3, still holding the t1 pin.
	out := postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t3, t1, true)})
	applied := out["applied"].([]any)
	if len(applied) != 1 {
		t.Fatalf("applied = %v", out)
	}
	echo := applied[0].(map[string]any)["row"].(map[string]any)
	if echo["pin_at"] != t2 || echo["pinned"] != false || echo["title"] != "t "+t3 {
		t.Fatalf("applied echo = %v", echo)
	}
	got := syncItemRowByID(t, a, "A")
	if got["pin_at"] != t2 || got["pinned"] != false || got["updated_at"] != t3 {
		t.Fatalf("feed row = %v", got)
	}

	// An older client sends no pin keys at all.
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t4, "omit", false)})
	got = syncItemRowByID(t, a, "A")
	if got["pin_at"] != t2 || got["pinned"] != false || got["updated_at"] != t4 {
		t.Fatalf("after a keyless push = %v", got)
	}
}

// A losing (stale) row whose marker is newer still lands its marker: the
// stored row keeps its other columns and updated_at, gets a fresh
// server_seq so other devices pull it, and the stale rejection carries it.
func TestAStaleRowStillLandsANewerPinMarker(t *testing.T) {
	a := newAPI(t)
	t1 := clientHLC(-3*time.Second, 0)
	t2 := clientHLC(-2*time.Second, 0)
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t2, nil, false)})
	before := syncItemRowByID(t, a, "A")

	out := postSync(t, a, envelope{Kind: "item", Row: pinRow("A", t1, t1, true)})
	rejected := out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "stale" {
		t.Fatalf("rejected = %v", out)
	}
	row := rejected[0].(map[string]any)["row"].(map[string]any)
	if row["pin_at"] != t1 || row["pinned"] != true {
		t.Fatalf("stale rejection row = %v", row)
	}
	got := syncItemRowByID(t, a, "A")
	if got["pin_at"] != t1 || got["pinned"] != true || got["updated_at"] != t2 || got["title"] != "t "+t2 {
		t.Fatalf("stored row = %v", got)
	}
	if got["server_seq"].(float64) <= before["server_seq"].(float64) {
		t.Fatalf("server_seq did not move: %v -> %v", before["server_seq"], got["server_seq"])
	}
}

// A pin_at further ahead of the server clock than the HLC max drift (10
// minutes) would outrank every later pin or unpin: it is a sync invalid
// (even with an ordinary updated_at) and a 422 on REST create and patch.
func TestAPinAtAheadOfTheServerClockIsRejected(t *testing.T) {
	a := newAPI(t)
	now := clientHLC(-time.Second, 0)
	future := clientHLC(time.Hour, 0)
	out := postSync(t, a, envelope{Kind: "item", Row: pinRow("F", now, future, true)})
	rejected := out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "invalid" {
		t.Fatalf("rejected = %v, want one invalid", out)
	}
	assert422(t, a, map[string]any{"title": "f", "pin_at": future, "pinned": true})
	id := createItem(t, a, map[string]any{"title": "plain"})["id"].(string)
	assert422Patch(t, a, id, map[string]any{"pin_at": future, "pinned": true})
	// A pinning device whose clock is fast stamps pin_at == updated_at, both
	// beyond the drift: that row is clock_drift (so the client shows its
	// clock warning), never invalid.
	out = postSync(t, a, envelope{Kind: "item", Row: pinRow("G", future, future, true)})
	rejected = out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "clock_drift" {
		t.Fatalf("rejected = %v, want one clock_drift", out)
	}
	// Within the drift window is fine.
	soon := clientHLC(time.Minute, 0)
	rec := a.auth(t, http.MethodPatch, "/api/items/"+id, map[string]any{"pin_at": soon, "pinned": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("a pin_at one minute ahead: %d %s", rec.Code, rec.Body)
	}
}
