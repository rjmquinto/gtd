package api

import (
	"net/http"
	"testing"
	"time"
)

// M38: pinned_at travels the sync wire both ways. A pin pushed by one device
// is in the feed another device pulls; an unpin (null) pushed later replaces
// it; and a pulled row posts back as a duplicate, so the round trip is
// lossless.
func TestPinnedAtRoundTripsThroughSync(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-2*time.Second, 0)
	pin := clientHLC(-2*time.Second, 0)
	row := map[string]any{
		"id": "pin-item", "title": "pinned", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil, "pinned_at": pin,
		"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
	}
	out := postSync(t, a, envelope{Kind: "item", Row: row})
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1: %v", n, out)
	}
	got := syncItemRowByID(t, a, "pin-item")
	if got["pinned_at"] != pin {
		t.Fatalf("pulled pinned_at = %v, want %s", got["pinned_at"], pin)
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

	row["pinned_at"] = nil
	row["updated_at"] = clientHLC(-time.Second, 0)
	postSync(t, a, envelope{Kind: "item", Row: row})
	got = syncItemRowByID(t, a, "pin-item")
	if v, ok := got["pinned_at"]; !ok || v != nil {
		t.Fatalf("pinned_at after unpin = %v (present=%v), want explicit null", v, ok)
	}

	// The REST DTO renders it too.
	rec = a.auth(t, http.MethodGet, "/api/items/pin-item", nil)
	var dto map[string]any
	mustDecode(t, rec, &dto)
	if v, ok := dto["pinned_at"]; !ok || v != nil {
		t.Fatalf("REST pinned_at = %v (present=%v), want explicit null", v, ok)
	}
}

// A malformed pinned_at pushed through sync is that row's invalid, and the
// rest of the batch applies.
func TestSyncRejectsAMalformedPinnedAt(t *testing.T) {
	a := newAPI(t)
	ua := clientHLC(-time.Second, 0)
	out := postSync(t, a,
		envelope{Kind: "item", Row: map[string]any{
			"id": "bad-pin", "title": "x", "note": "", "status": "next_action",
			"pinned_at": "yesterday", "created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}},
		envelope{Kind: "item", Row: map[string]any{
			"id": "ok", "title": "y", "note": "", "status": "next_action",
			"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": 0,
		}},
	)
	rejected := out["rejected"].([]any)
	if len(rejected) != 1 || rejected[0].(map[string]any)["reason"] != "invalid" ||
		rejected[0].(map[string]any)["id"] != "bad-pin" {
		t.Fatalf("rejected = %v, want bad-pin invalid", rejected)
	}
	if n := len(out["applied"].([]any)); n != 1 {
		t.Fatalf("applied = %d, want 1", n)
	}
}

// REST: POST /api/items accepts pinned_at and renders it; a malformed one is
// 422; PATCH sets it, an explicit null clears it, an unrelated PATCH keeps it,
// and a non-string is 400.
func TestRESTAcceptsAndRendersPinnedAt(t *testing.T) {
	a := newAPI(t)
	pin := clientHLC(-time.Second, 0)
	dto := createItem(t, a, map[string]any{"title": "p", "status": "next_action", "pinned_at": pin})
	if dto["pinned_at"] != pin {
		t.Fatalf("created pinned_at = %v, want %s", dto["pinned_at"], pin)
	}
	assert422(t, a, map[string]any{"title": "bad", "pinned_at": "nope"})

	plain := createItem(t, a, map[string]any{"title": "plain"})
	if v, ok := plain["pinned_at"]; !ok || v != nil {
		t.Fatalf("unpinned DTO pinned_at = %v (present=%v), want explicit null", v, ok)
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
	if out := patch(map[string]any{"pinned_at": pin}, http.StatusOK); out["pinned_at"] != pin {
		t.Fatalf("patched pinned_at = %v", out["pinned_at"])
	}
	if out := patch(map[string]any{"title": "renamed"}, http.StatusOK); out["pinned_at"] != pin {
		t.Fatalf("unrelated patch changed pinned_at to %v", out["pinned_at"])
	}
	assert422Patch(t, a, id, map[string]any{"pinned_at": "nope"})
	patch(map[string]any{"pinned_at": 5}, http.StatusBadRequest)
	if out := patch(map[string]any{"pinned_at": nil}, http.StatusOK); out["pinned_at"] != nil {
		t.Fatalf("null did not clear pinned_at: %v", out["pinned_at"])
	}
}
