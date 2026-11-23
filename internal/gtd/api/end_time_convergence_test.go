package api

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

const minute = time.Minute

// --- M17 §9.6: an end time across a mint and two devices --------------------
//
// Every case here asserts assertMirrorsAgree and both outboxes empty, per the
// design's binding rule for this block.

// C1: an end time round-trips both ways — A creates a dated task with 90
// minutes and syncs; B pulls; B re-pushes as a no-op duplicate.
func TestConvergeAnEndTimeRoundTripsBothWays(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "meet", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
		"occurrence_date": "2026-03-09T14:00", "occurrence_minutes": float64(90),
	})
	a.Sync()
	b.Sync()

	if v, _ := b.get("item", "I")["occurrence_minutes"].(float64); v != 90 {
		t.Fatalf("B occurrence_minutes = %v, want 90", b.get("item", "I")["occurrence_minutes"])
	}

	// Re-push B's unchanged copy: zero server writes, a duplicate rejection.
	before := serverState(t, h, tok)["item|I"]["server_seq"]
	b.outbox["item|I"] = b.mirror["item|I"]["updated_at"].(string)
	b.Push()
	if b.rejectionFor("item", "I") != "duplicate" {
		t.Fatalf("B re-push reason = %q, want duplicate", b.rejectionFor("item", "I"))
	}
	after := serverState(t, h, tok)["item|I"]["server_seq"]
	if fmt.Sprint(before) != fmt.Sprint(after) {
		t.Fatalf("server_seq moved on a duplicate re-push: %v -> %v", before, after)
	}

	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C2: a calendar-mode mint carries occurrence_minutes verbatim — "every
// Monday 2-3pm" keeps its 2-3pm on the next instance.
func TestConvergeAMintCarriesTheOccurrenceMinutes(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "team sync", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"occurrence_minutes": float64(60)})
	a.Sync()
	b.Sync()

	minted := a.completeInstance("I", "2026-03-02")
	if minted == "" {
		t.Fatal("expected a minted instance")
	}
	a.Sync()
	b.Sync()

	open := a.openInstancesOf("S")
	if len(open) != 1 {
		t.Fatalf("open instances in S = %d, want 1", len(open))
	}
	row := a.mirror["item|"+minted]
	if row["occurrence_date"] != "2026-03-09T14:00" {
		t.Fatalf("occurrence_date = %v, want 2026-03-09T14:00", row["occurrence_date"])
	}
	if v, ok := row["occurrence_minutes"].(float64); !ok || v != 60 {
		t.Fatalf("occurrence_minutes = %v, want 60", row["occurrence_minutes"])
	}
	bRow := b.mirror["item|"+minted]
	if bRow == nil || bRow["occurrence_date"] != row["occurrence_date"] || bRow["occurrence_minutes"] != row["occurrence_minutes"] {
		t.Fatalf("B disagrees on the minted row: %v vs %v", bRow, row)
	}

	itemRows := 0
	srv := serverState(t, h, tok)
	for k := range srv {
		if strings.HasPrefix(k, "item|") {
			itemRows++
		}
	}
	if itemRows != 2 {
		t.Fatalf("item rows = %d, want 2 (I + the successor)", itemRows)
	}

	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C3: a completion-mode mint carries occurrence_minutes too — the asymmetry
// between the modes changes nothing about the length.
func TestConvergeACompletionModeMintCarriesTheOccurrenceMinutes(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "water plants", "S",
		"AFTER=14;UNIT=DAY", "2026-03-02T09:00",
		map[string]any{"occurrence_minutes": float64(30)})
	a.Sync()
	b.Sync()

	// Completed 5 days late.
	minted := a.completeInstance("I", "2026-03-07")
	if minted == "" {
		t.Fatal("expected a minted instance")
	}
	a.Sync()
	b.Sync()

	row := a.mirror["item|"+minted]
	if row["occurrence_date"] != "2026-03-21T09:00" {
		t.Fatalf("occurrence_date = %v, want 2026-03-21T09:00 (completion + 14 days)", row["occurrence_date"])
	}
	if v, ok := row["occurrence_minutes"].(float64); !ok || v != 30 {
		t.Fatalf("occurrence_minutes = %v, want 30", row["occurrence_minutes"])
	}
	bRow := b.mirror["item|"+minted]
	if bRow["occurrence_minutes"] != row["occurrence_minutes"] {
		t.Fatalf("B disagrees on occurrence_minutes: %v vs %v", bRow["occurrence_minutes"], row["occurrence_minutes"])
	}

	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C4 (mandatory): two devices complete the same minutes-bearing recurring
// instance offline. Two valid instances, both carrying the same
// occurrence_minutes, no data loss, no lost tombstone.
func TestConvergeTwoDevicesCompleteTheSameRecurringTaskWithAnEnd(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "water plants", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"occurrence_minutes": float64(60)})
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	x := a.completeInstance("I", "2026-03-02")
	y := b.completeInstance("I", "2026-03-02")
	if x == "" || y == "" || x == y {
		t.Fatalf("expected two distinct minted ids, got %q and %q", x, y)
	}
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	itemRows := 0
	for k := range srv {
		if strings.HasPrefix(k, "item|") {
			itemRows++
		}
	}
	if itemRows != 3 {
		t.Fatalf("item rows = %d, want 3 (I + two twins) — no data loss, no lost tombstone", itemRows)
	}
	for _, id := range []string{x, y} {
		r := srv["item|"+id]
		if r == nil || r["deleted_at"] != nil {
			t.Fatalf("twin %s missing/tombstoned: %v", id, r)
		}
		if v, ok := r["occurrence_minutes"].(float64); !ok || v != 60 {
			t.Fatalf("twin %s occurrence_minutes = %v, want 60", id, r["occurrence_minutes"])
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C5 (mandatory, both HLC orders): A deletes the row; B changes its minutes
// 60->90. A tombstone is ordered, not privileged: the later write wins
// whole-row whichever side it is.
func TestNoLostTombstoneWhenTheOtherDeviceEditsTheEndTime(t *testing.T) {
	seed := func(t *testing.T) (*fakeClient, *fakeClient, string) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)
		a.create("item", map[string]any{
			"id": "I", "title": "meet", "note": "", "status": "next_action",
			"project_id": nil, "completed_at": nil,
			"occurrence_date": "2026-03-09T14:00", "occurrence_minutes": float64(60),
		})
		a.Sync()
		b.Sync()
		return a, b, tok
	}

	t.Run("the tombstone is later", func(t *testing.T) {
		a, b, tok := seed(t)
		h := a.h
		a.GoOffline()
		b.GoOffline()
		b.SetItemFields("I", map[string]any{"occurrence_minutes": float64(90)})
		a.advanceWall(2 * minute)
		a.DeleteItem("I") // later HLC
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["item|I"]["deleted_at"] == nil {
			t.Fatalf("I not tombstoned: %v", srv["item|I"])
		}
		if b.outboxLen() != 0 {
			t.Fatalf("B outbox = %d — B kept retrying its lost edit", b.outboxLen())
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	})

	t.Run("the edit is later", func(t *testing.T) {
		a, b, tok := seed(t)
		h := a.h
		a.GoOffline()
		b.GoOffline()
		a.DeleteItem("I")
		b.advanceWall(2 * minute)
		b.SetItemFields("I", map[string]any{"occurrence_minutes": float64(90)}) // later HLC
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["item|I"]["deleted_at"] != nil {
			t.Fatalf("I should be live: %v", srv["item|I"])
		}
		if v, ok := srv["item|I"]["occurrence_minutes"].(float64); !ok || v != 90 {
			t.Fatalf("occurrence_minutes = %v, want 90", srv["item|I"]["occurrence_minutes"])
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	})
}

// C6 (both orders): A edits the end (60->90) while B completes the same
// instance. Whole-row LWW on the source; B's mint carries the value B saw
// (60) — the accepted limit, pinned rather than left to be discovered,
// regardless of which write carries the later HLC (the mint is a separate
// row that neither write touches).
func TestConvergeEndTimeEditVersusCompletionOfTheSameInstance(t *testing.T) {
	seed := func(t *testing.T) (*fakeClient, *fakeClient, string) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)
		a.createRecurringInstance("I", "team sync", "S",
			"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
			map[string]any{"occurrence_minutes": float64(60)})
		a.Sync()
		b.Sync()
		return a, b, tok
	}

	check := func(t *testing.T, a, b *fakeClient, tok, minted string) {
		t.Helper()
		h := a.h
		successor := serverState(t, h, tok)["item|"+minted]
		if v, ok := successor["occurrence_minutes"].(float64); !ok || v != 60 {
			t.Fatalf("successor occurrence_minutes = %v, want 60 (the value B saw at completion)", successor["occurrence_minutes"])
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	}

	t.Run("the edit is later", func(t *testing.T) {
		a, b, tok := seed(t)
		a.GoOffline()
		b.GoOffline()
		minted := b.completeInstance("I", "2026-03-02")
		if minted == "" {
			t.Fatal("expected a minted instance")
		}
		a.advanceWall(2 * minute)
		a.SetItemFields("I", map[string]any{"occurrence_minutes": float64(90)}) // later HLC
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)
		check(t, a, b, tok, minted)
	})

	t.Run("the completion is later", func(t *testing.T) {
		a, b, tok := seed(t)
		a.GoOffline()
		b.GoOffline()
		a.SetItemFields("I", map[string]any{"occurrence_minutes": float64(90)})
		b.advanceWall(2 * minute)
		minted := b.completeInstance("I", "2026-03-02") // later HLC
		if minted == "" {
			t.Fatal("expected a minted instance")
		}
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)
		check(t, a, b, tok, minted)
	})
}

// C7: a stale (simulated pre-M17) client pushes its copy of a 90-minute row
// with the occurrence_minutes key omitted entirely, at a strictly greater
// HLC. Applied; the row ends with no end time — E12's accepted cost, stated
// executably.
func TestConvergeAStaleClientPushesARowWithNoMinutesKey(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "meet", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
		"occurrence_date": "2026-03-09T14:00", "occurrence_minutes": float64(90),
	})
	a.Sync()
	b.Sync()
	b.advanceWall(minute)

	// B "upgrades" its own copy at a fresh, strictly greater HLC but — as a
	// pre-M17 client would — never learned the key exists, so its JSON omits
	// it entirely.
	ts := b.now()
	row := cloneRow(b.mirror["item|I"])
	row["title"] = "meet (edited on the old build)"
	row["updated_at"] = ts
	delete(row, "occurrence_minutes")
	b.mirror["item|I"] = row
	b.outbox["item|I"] = ts
	b.Push()

	if b.rejectionFor("item", "I") != "" {
		t.Fatalf("B's push was rejected: %q", b.rejectionFor("item", "I"))
	}
	srv := serverState(t, h, tok)
	if srv["item|I"]["title"] != "meet (edited on the old build)" {
		t.Fatalf("title = %v, want the stale client's edit applied", srv["item|I"]["title"])
	}
	if srv["item|I"]["occurrence_minutes"] != nil {
		t.Fatalf("occurrence_minutes = %v, want nil (the key was never on the wire)", srv["item|I"]["occurrence_minutes"])
	}

	a.Sync()
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C8: undo-delete of a row with an end time restores it live with its
// minutes intact.
func TestConvergeUndoDeleteOfARowWithAnEndTime(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "meet", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
		"occurrence_date": "2026-03-09T14:00", "occurrence_minutes": float64(90),
	})
	a.Sync()

	a.advanceWall(1)
	a.DeleteItem("I")
	a.Sync()

	a.advanceWall(1)
	a.RestoreItem("I")
	a.Sync()
	b.Sync()

	srv := serverState(t, h, tok)
	if srv["item|I"]["deleted_at"] != nil {
		t.Fatalf("I still tombstoned after undo-delete: %v", srv["item|I"])
	}
	if v, ok := srv["item|I"]["occurrence_minutes"].(float64); !ok || v != 90 {
		t.Fatalf("occurrence_minutes = %v, want 90 intact", srv["item|I"]["occurrence_minutes"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

// C9: an orphan occurrence_minutes value (no occurrence_date) survives a sync
// push and is not rejected — U8's whole point — and the row remains
// deletable afterwards.
func TestConvergeAnOrphanMinutesValueSurvivesAndIsNotRejected(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "meet", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil,
		"occurrence_date": "2026-03-09T14:00", "occurrence_minutes": float64(60),
	})
	a.Sync()

	// Clear the occurrence directly on the row, out of band with the normal
	// client rule that always clears both together — the way an orphan can
	// arise on a real server (a legacy row, or a foreign write).
	a.SetItemFields("I", map[string]any{"occurrence_date": nil})
	a.Sync()

	srv := serverState(t, h, tok)
	if srv["item|I"]["occurrence_date"] != nil {
		t.Fatalf("occurrence_date = %v, want nil", srv["item|I"]["occurrence_date"])
	}
	if v, ok := srv["item|I"]["occurrence_minutes"].(float64); !ok || v != 60 {
		t.Fatalf("occurrence_minutes = %v, want 60 (the orphan survives)", srv["item|I"]["occurrence_minutes"])
	}
	if a.rejectionFor("item", "I") != "" {
		t.Fatalf("the orphan write was rejected: %q", a.rejectionFor("item", "I"))
	}

	// The orphan row is deletable — the whole point of not rejecting it.
	a.advanceWall(1)
	a.DeleteItem("I")
	a.Sync()
	if a.rejectionFor("item", "I") != "" {
		t.Fatalf("the tombstone was rejected: %q", a.rejectionFor("item", "I"))
	}
	b.Sync()
	if serverState(t, h, tok)["item|I"]["deleted_at"] == nil {
		t.Fatal("I was not deletable")
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}
