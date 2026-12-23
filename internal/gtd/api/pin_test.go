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

// REST (M38): the client sends only pinned; the server stamps pin_at from its
// own clock (the row's updated_at HLC). A client pin_at is 422 on create and
// patch (null is ignored), a wrong-typed pinned is 400, and an unrelated
// PATCH keeps the marker.
func TestRESTServerStampsThePinMarker(t *testing.T) {
	a := newAPI(t)
	dto := createItem(t, a, map[string]any{"title": "p", "status": "next_action", "pinned": true})
	if dto["pin_at"] != dto["updated_at"] || dto["pinned"] != true {
		t.Fatalf("created marker = %v/%v, want %v/true", dto["pin_at"], dto["pinned"], dto["updated_at"])
	}
	assert422(t, a, map[string]any{"title": "bad", "pin_at": clientHLC(-time.Second, 0), "pinned": true})
	assert422(t, a, map[string]any{"title": "bad", "pin_at": "nope"})

	plain := createItem(t, a, map[string]any{"title": "plain", "pin_at": nil})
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
	pinned := patch(map[string]any{"pinned": true}, http.StatusOK)
	if pinned["pin_at"] != pinned["updated_at"] || pinned["pinned"] != true {
		t.Fatalf("patched marker = %v/%v", pinned["pin_at"], pinned["pinned"])
	}
	if out := patch(map[string]any{"title": "renamed"}, http.StatusOK); out["pin_at"] != pinned["pin_at"] || out["pinned"] != true {
		t.Fatalf("unrelated patch changed the marker to %v/%v", out["pin_at"], out["pinned"])
	}
	assert422Patch(t, a, id, map[string]any{"pin_at": clientHLC(-time.Second, 0)})
	assert422Patch(t, a, id, map[string]any{"pin_at": "nope", "pinned": false})
	patch(map[string]any{"pinned": "yes"}, http.StatusBadRequest)
	patch(map[string]any{"pin_at": nil, "title": "again"}, http.StatusOK) // null is ignored
	unpinned := patch(map[string]any{"pinned": false}, http.StatusOK)
	if unpinned["pinned"] != false || unpinned["pin_at"].(string) <= pinned["pin_at"].(string) {
		t.Fatalf("unpin = %v/%v, want a newer server stamp", unpinned["pin_at"], unpinned["pinned"])
	}
}

// A REST pin's server stamp beats an earlier device marker — even one a
// fast device put ahead of the server's wall clock, since an accepted
// pin_at is folded into the server clock — and a later device unpin wins
// over the REST pin.
func TestARESTPinBeatsEarlierDeviceMarkersAndALaterDeviceUnpinWins(t *testing.T) {
	a := newAPI(t)
	ahead := clientHLC(5*time.Minute, 0) // a fast device, within drift
	now := clientHLC(-time.Second, 0)
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", now, ahead, false)})

	rec := a.auth(t, http.MethodPatch, "/api/items/A", map[string]any{"pinned": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("REST pin: %d %s", rec.Code, rec.Body)
	}
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if dto["pinned"] != true || dto["pin_at"].(string) <= ahead {
		t.Fatalf("REST pin = %v/%v, want a stamp newer than %s", dto["pin_at"], dto["pinned"], ahead)
	}

	// A device unpins later, with an HLC after the server's stamp.
	later := clientHLC(6*time.Minute, 0)
	postSync(t, a, envelope{Kind: "item", Row: pinRow("A", later, later, false)})
	got := syncItemRowByID(t, a, "A")
	if got["pin_at"] != later || got["pinned"] != false {
		t.Fatalf("after the device unpin = %v/%v, want %s/false", got["pin_at"], got["pinned"], later)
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
// minutes) would outrank every later pin or unpin: it is a sync invalid when
// updated_at is in range, and clock_drift when the whole row is ahead (a fast
// pinning device stamps pin_at == updated_at), so the client shows its clock
// warning.
func TestAPinAtAheadOfTheServerClockIsRejected(t *testing.T) {
	a := newAPI(t)
	now := clientHLC(-time.Second, 0)
	future := clientHLC(time.Hour, 0)
	out := postSync(t, a, envelope{Kind: "item", Row: pinRow("F", now, future, true)})
	rejected := out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "invalid" {
		t.Fatalf("rejected = %v, want one invalid", out)
	}
	out = postSync(t, a, envelope{Kind: "item", Row: pinRow("G", future, future, true)})
	rejected = out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "clock_drift" {
		t.Fatalf("rejected = %v, want one clock_drift", out)
	}
	// Within the drift window is fine.
	soon := clientHLC(time.Minute, 0)
	out = postSync(t, a, envelope{Kind: "item", Row: pinRow("H", now, soon, true)})
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("a pin_at one minute ahead: %v", out)
	}
}
