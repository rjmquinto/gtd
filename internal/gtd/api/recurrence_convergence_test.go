package api

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

// --- rig: the recurrence mint, matching web/src/db/mutate.ts mintOps ---------

func asStr(v any) string { s, _ := v.(string); return s }

func dateOf(occ string) string { return string(domain.DateTime(occ).Date()) }

// seriesUUID maps a short test name to a stable, valid v7-shaped UUID string —
// series_id must parse as UUID text (domain.ValidateItemDates).
func seriesUUID(name string) string {
	var b [16]byte
	copy(b[:], name)
	b[6] = (b[6] & 0x0f) | 0x70
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// createRecurringInstance seeds a live next_action instance carrying the M5
// scheduling fields. The first instance is its own series root.
func (c *fakeClient) createRecurringInstance(id, title, seriesName, rrule, occ string, extra map[string]any) {
	row := map[string]any{
		"id": id, "title": title, "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil, "sort_key": float64(1),
		"rrule": rrule, "series_id": seriesUUID(seriesName), "occurrence_date": occ,
	}
	for k, v := range extra {
		row[k] = v
	}
	c.create("item", row)
}

// completeInstance mirrors setItemStatus(id, 'done'): it marks the row done and,
// unless the soft guard fires, mints exactly one next instance with a plain
// UUIDv7 id. It returns the minted id, or "" when the guard suppressed the mint.
func (c *fakeClient) completeInstance(id, today string) string {
	c.t.Helper()
	cur := cloneRow(c.mirror["item|"+id])
	c.setItemStatus(id, "done")

	rrule, occ, series := asStr(cur["rrule"]), asStr(cur["occurrence_date"]), asStr(cur["series_id"])
	if rrule == "" || occ == "" || series == "" {
		return ""
	}

	// THE SOFT GUARD (both modes): suppress when the series already has ANOTHER
	// open instance scheduled on or after today. A stale overdue open instance
	// does NOT block.
	for k, r := range c.mirror {
		if !strings.HasPrefix(k, "item|") || asStr(r["id"]) == id {
			continue
		}
		if asStr(r["series_id"]) != series || r["deleted_at"] != nil {
			continue
		}
		if st := asStr(r["status"]); st == "done" || st == "trash" {
			continue
		}
		if od := asStr(r["occurrence_date"]); od != "" && od[:10] >= today {
			return ""
		}
	}

	rule, err := domain.ParseRule(rrule)
	if err != nil {
		c.t.Fatalf("%s: bad rrule %q: %v", c.name, rrule, err)
	}
	next, err := domain.NextOccurrence(rule, domain.DateTime(occ), domain.Date(today))
	if err != nil {
		c.t.Fatalf("%s: NextOccurrence(%q,%q,%q): %v", c.name, rrule, occ, today, err)
	}

	nextID := ids.NewID() // plain v7, both modes — no uuidv5, no namespace
	nextDate := dateOf(string(next))

	row := map[string]any{
		"id": nextID, "title": cur["title"], "note": cur["note"],
		"status": "next_action", "project_id": cur["project_id"],
		"sort_key": cur["sort_key"], "delegated_to": cur["delegated_to"],
		"rrule": rrule, "series_id": series,
		"occurrence_date": string(next),
		"source_item_id":  id,
		"completed_at":    nil,
		"defer_date":      nil,
	}
	// M17: occurrence_minutes is carried VERBATIM, with no offset — the mirror
	// of mintOps' carry-forward. The validOccurrenceMinutes guard is the same
	// self-heal ellipsize(title) already is: identity for a valid row, null for
	// a legacy/foreign row holding an out-of-range value.
	row["occurrence_minutes"] = nil
	if v, ok := cur["occurrence_minutes"].(float64); ok {
		if n := int(v); domain.ValidOccurrenceMinutes(n) {
			row["occurrence_minutes"] = n
		}
	}
	if d := asStr(cur["defer_date"]); d != "" {
		off := domain.Date(dateOf(occ)).DiffDays(domain.Date(d))
		row["defer_date"] = string(domain.Date(nextDate).AddDays(-off))
	}
	c.create("item", row)

	var ctxIDs []string
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item_context|") && asStr(r["item_id"]) == id && r["deleted_at"] == nil {
			ctxIDs = append(ctxIDs, asStr(r["context_id"]))
		}
	}
	for _, cid := range ctxIDs {
		c.create("item_context", map[string]any{"id": ids.NewID(), "item_id": nextID, "context_id": cid})
	}
	return nextID
}

func (c *fakeClient) openInstancesOf(seriesName string) []map[string]any {
	var out []map[string]any
	sid := seriesUUID(seriesName)
	for k, r := range c.mirror {
		if !strings.HasPrefix(k, "item|") || asStr(r["series_id"]) != sid || r["deleted_at"] != nil {
			continue
		}
		if st := asStr(r["status"]); st == "done" || st == "trash" {
			continue
		}
		out = append(out, r)
	}
	return out
}

func (c *fakeClient) liveLinkExists(itemID, contextID string) bool {
	for k, r := range c.mirror {
		if strings.HasPrefix(k, "item_context|") && asStr(r["item_id"]) == itemID &&
			asStr(r["context_id"]) == contextID && r["deleted_at"] == nil {
			return true
		}
	}
	return false
}

// --- §9.5 multi-client convergence -----------------------------------------

func TestTwoDevicesCompleteSameRecurringInstance(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("ctx", "@home")
	a.createRecurringInstance("I", "water plants", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"defer_date": "2026-02-28"})
	a.CreateLink("lI", "I", "ctx")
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
	if srv["item|I"]["status"] != "done" {
		t.Fatalf("I status = %v, want done", srv["item|I"]["status"])
	}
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
		if r["occurrence_date"] != "2026-03-09T14:00" {
			t.Fatalf("twin %s occurrence_date = %v, want 2026-03-09T14:00 (both roll to the same lattice point)", id, r["occurrence_date"])
		}
		if r["series_id"] != seriesUUID("S") || r["status"] != "next_action" {
			t.Fatalf("twin %s = %v", id, r)
		}
		if !a.liveLinkExists(id, "ctx") || !b.liveLinkExists(id, "ctx") {
			t.Fatalf("twin %s lacks its own context-link set on a client", id)
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

// TestConvergeRecurringMintCarriesTheDeferOffsetOnly pins the M10 amendment
// to completeInstance (and the real mintOps it mirrors): the due half of the
// carry-forward is deleted, the defer half is kept.
func TestConvergeRecurringMintCarriesTheDeferOffsetOnly(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.createRecurringInstance("I", "water plants", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00",
		map[string]any{"defer_date": "2026-02-28"}) // 2 days before the occurrence
	a.Sync()

	minted := a.completeInstance("I", "2026-03-02")
	if minted == "" {
		t.Fatal("expected a minted instance")
	}
	row := a.mirror["item|"+minted]
	if row == nil {
		t.Fatal("minted row missing from the mirror")
	}
	if row["occurrence_date"] != "2026-03-09T14:00" {
		t.Fatalf("occurrence_date = %v, want 2026-03-09T14:00", row["occurrence_date"])
	}
	// The defer offset (2 days before the occurrence) is carried forward from
	// the NEW occurrence, not the old one.
	if row["defer_date"] != "2026-03-07" {
		t.Fatalf("defer_date = %v, want 2026-03-07 (2 days before the new occurrence)", row["defer_date"])
	}
	if _, ok := row["due_date"]; ok {
		t.Fatalf("minted row still carries a due_date key: %v", row["due_date"])
	}
}

func TestTwoDevicesCompleteSameCompletionModeInstance(t *testing.T) {
	sameDay := func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)
		a.createRecurringInstance("I", "descale kettle", "S", "AFTER=14;UNIT=DAY", "2026-03-09T08:00", nil)
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		x := a.completeInstance("I", "2026-03-09")
		y := b.completeInstance("I", "2026-03-09")
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["item|"+x]["occurrence_date"] != "2026-03-23T08:00" ||
			srv["item|"+y]["occurrence_date"] != "2026-03-23T08:00" {
			t.Fatalf("same-day twins not byte-identical: %v vs %v",
				srv["item|"+x]["occurrence_date"], srv["item|"+y]["occurrence_date"])
		}
		assertMirrorsAgree(t, h, tok, a, b)
	}
	diffDay := func(t *testing.T) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)
		a.createRecurringInstance("I", "descale kettle", "S", "AFTER=14;UNIT=DAY", "2026-03-09T08:00", nil)
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		x := a.completeInstance("I", "2026-03-09")
		y := b.completeInstance("I", "2026-03-10")
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if srv["item|"+x]["occurrence_date"] != "2026-03-23T08:00" ||
			srv["item|"+y]["occurrence_date"] != "2026-03-24T08:00" {
			t.Fatalf("different-day twins not one day apart: %v vs %v",
				srv["item|"+x]["occurrence_date"], srv["item|"+y]["occurrence_date"])
		}
		if len(a.openInstancesOf("S")) != 2 {
			t.Fatalf("A sees %d open instances, want 2", len(a.openInstancesOf("S")))
		}
		assertMirrorsAgree(t, h, tok, a, b)
	}
	t.Run("same local day", sameDay)
	t.Run("different local days", diffDay)
}

func TestDuplicateInstancesAreUserResolvableInOneAction(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("ctx", "@home")
	a.createRecurringInstance("I", "rent", "S", "AFTER=14;UNIT=DAY", "2026-03-09T08:00", nil)
	a.CreateLink("lI", "I", "ctx")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	x := a.completeInstance("I", "2026-03-09")
	y := b.completeInstance("I", "2026-03-09")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	// Snapshot the survivor before the delete.
	before := serverState(t, h, tok)
	survivor := y
	survSeq, survUA := before["item|"+survivor]["server_seq"], before["item|"+survivor]["updated_at"]

	a.DeleteItem(x) // tombstone + its links
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|"+x]["deleted_at"] == nil {
		t.Fatal("deleted twin not tombstoned on the server")
	}
	if a.get("item", x)["deleted_at"] == nil || b.get("item", x)["deleted_at"] == nil {
		t.Fatal("deleted twin not tombstoned on a client")
	}
	if fmt.Sprint(srv["item|"+survivor]["server_seq"]) != fmt.Sprint(survSeq) ||
		srv["item|"+survivor]["updated_at"] != survUA {
		t.Fatalf("survivor was touched by the delete: seq %v->%v ua %v->%v",
			survSeq, srv["item|"+survivor]["server_seq"], survUA, srv["item|"+survivor]["updated_at"])
	}
	if len(a.openInstancesOf("S")) != 1 {
		t.Fatalf("A sees %d open instances after the one-tap fix, want 1", len(a.openInstancesOf("S")))
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestCompletingATwinDoesNotMintAThird(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "rent", "S", "AFTER=14;UNIT=DAY", "2026-03-09T08:00", nil)
	a.Sync()
	b.Sync()
	a.GoOffline()
	b.GoOffline()
	x := a.completeInstance("I", "2026-03-09")
	y := b.completeInstance("I", "2026-03-09")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	// Two open twins (x, y) both dated 2026-03-23. Complete one.
	minted := a.completeInstance(x, "2026-03-20")
	if minted != "" {
		t.Fatalf("the soft guard did not fire: minted %q while twin %s is still open", minted, y)
	}
	reconcile(a, b)
	if n := len(a.openInstancesOf("S")); n != 1 {
		t.Fatalf("open instances = %d, want 1 (y only) — no third instance", n)
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestSyncedFirstDeviceProducesNoDuplicate(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "water plants", "S", "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00", nil)
	a.Sync()

	x := a.completeInstance("I", "2026-03-02")
	a.Sync()

	b.Sync() // B comes online and pulls first: sees I done and X
	if b.get("item", "I")["status"] != "done" || b.get("item", x) == nil {
		t.Fatal("B did not pull the completed chain before acting")
	}
	z := b.completeInstance(x, "2026-03-09")
	if z == "" {
		t.Fatal("B's completion of X should mint Z — no open successor exists yet")
	}
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|I"]["status"] != "done" || srv["item|"+x]["status"] != "done" {
		t.Fatalf("chain head not done: I=%v X=%v", srv["item|I"]["status"], srv["item|"+x]["status"])
	}
	if n := len(a.openInstancesOf("S")); n != 1 {
		t.Fatalf("open instances = %d, want exactly 1 (Z)", n)
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestReopenAndRecompleteDoesNotDoubleAdvance(t *testing.T) {
	run := func(t *testing.T, rrule, occ, today string) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

		a.createRecurringInstance("I", "chore", "S", rrule, occ, nil)
		a.Sync()
		x := a.completeInstance("I", today)
		a.Sync()

		xSeqBefore := serverState(t, h, tok)["item|"+x]["server_seq"]
		xUABefore := a.get("item", x)["updated_at"]

		a.setItemStatus("I", "next_action") // reopen (done -> next_action)
		minted := a.completeInstance("I", today)
		if minted != "" {
			t.Fatalf("guard failed to suppress a re-complete mint: %q", minted)
		}
		a.Sync()

		srv := serverState(t, h, tok)
		if fmt.Sprint(srv["item|"+x]["server_seq"]) != fmt.Sprint(xSeqBefore) {
			t.Fatalf("X server_seq moved: %v -> %v", xSeqBefore, srv["item|"+x]["server_seq"])
		}
		if a.get("item", x)["updated_at"] != xUABefore {
			t.Fatalf("X updated_at moved: %v -> %v", xUABefore, a.get("item", x)["updated_at"])
		}
	}
	t.Run("calendar", func(t *testing.T) {
		run(t, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00", "2026-03-02")
	})
	t.Run("completion", func(t *testing.T) {
		run(t, "AFTER=14;UNIT=DAY", "2026-03-09T08:00", "2026-03-09")
	})
}

func TestStaleOverdueInstanceDoesNotBlockTheMint(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	// W: a forgotten, overdue open instance. I: the current instance.
	a.createRecurringInstance("W", "chore", "S", "AFTER=14;UNIT=DAY", "2026-01-05T09:00", nil)
	a.createRecurringInstance("I", "chore", "S", "AFTER=14;UNIT=DAY", "2026-03-02T09:00", nil)
	a.Sync()
	b.Sync()

	minted := a.completeInstance("I", "2026-03-02")
	if minted == "" {
		t.Fatal("mint suppressed by a stale overdue instance — a forgotten occurrence must not stall the series")
	}
	reconcile(a, b)

	if n := len(a.openInstancesOf("S")); n != 2 {
		t.Fatalf("open instances = %d, want 2 (W + the mint) — the honest state", n)
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestCalendarModeCatchUpSurvivesTheWire(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "team standup", "S", "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-02T14:00", nil)
	a.Sync()
	b.Sync()

	a.GoOffline()
	x := a.completeInstance("I", "2026-03-24") // offline for 22 days
	a.GoOnline()
	reconcile(a, b)

	for _, c := range []*fakeClient{a, b} {
		if c.get("item", x)["occurrence_date"] != "2026-03-30T14:00" {
			t.Fatalf("%s: minted occurrence_date = %v, want 2026-03-30T14:00 (missed Mondays skipped)",
				c.name, c.get("item", x)["occurrence_date"])
		}
	}
	if serverState(t, h, tok)["item|"+x]["deleted_at"] != nil {
		t.Fatal("minted row missing on the server")
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestCompletionModeLateCompletionSurvivesTheWire(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.createRecurringInstance("I", "descale kettle", "S", "AFTER=14;UNIT=DAY", "2026-03-09T08:00", nil)
	a.Sync()
	b.Sync()

	a.GoOffline()
	x := a.completeInstance("I", "2026-03-14") // 5 days late
	a.GoOnline()
	reconcile(a, b)

	for _, c := range []*fakeClient{a, b} {
		if c.get("item", x)["occurrence_date"] != "2026-03-28T08:00" {
			t.Fatalf("%s: minted occurrence_date = %v, want 2026-03-28T08:00 (14 days from the late completion)",
				c.name, c.get("item", x)["occurrence_date"])
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
}

func TestRecurringBatchOfflineAndRepushIsANoOp(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	seeds := []struct{ id, series, rrule, occ, today, wantOcc string }{
		{"m1", "S1", "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1", "2026-01-31T00:00", "2026-04-15", "2026-04-30T00:00"},
		{"m2", "S2", "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "2026-03-10T00:00", "2026-03-10", "2026-04-14T00:00"},
		{"m3", "S3", "FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29", "2024-02-29T00:00", "2025-01-01", "2025-02-28T00:00"},
		{"m4", "S4", "AFTER=6;UNIT=WEEK", "2026-03-09T00:00", "2026-03-09", "2026-04-20T00:00"},
	}
	for _, s := range seeds {
		a.createRecurringInstance(s.id, s.id, s.series, s.rrule, s.occ, nil)
	}
	a.Sync()
	b.Sync()

	a.GoOffline()
	minted := map[string]string{}
	for _, s := range seeds {
		minted[s.id] = a.completeInstance(s.id, s.today)
	}
	a.GoOnline()
	a.Sync()

	if a.outboxLen() != 0 {
		t.Fatalf("A outbox = %d after sync, want 0", a.outboxLen())
	}
	srv := serverState(t, h, tok)
	for _, s := range seeds {
		row := srv["item|"+minted[s.id]]
		if row == nil {
			t.Fatalf("mint for %s not applied", s.id)
		}
		if row["occurrence_date"] != s.wantOcc {
			t.Fatalf("%s minted occurrence_date = %v, want %v", s.id, row["occurrence_date"], s.wantOcc)
		}
	}
	for _, r := range mustRejections(a.repushEntireMirror(t)) {
		if r != "duplicate" {
			t.Fatalf("A re-push reason %q, want duplicate", r)
		}
	}
	b.Sync()
	before := serverState(t, h, tok)
	for _, r := range mustRejections(b.repushEntireMirror(t)) {
		if r != "duplicate" {
			t.Fatalf("B re-push reason %q, want duplicate", r)
		}
	}
	after := serverState(t, h, tok)
	if len(after) != len(before) {
		t.Fatalf("row count changed on re-push: %d -> %d", len(before), len(after))
	}
	for k, r := range before {
		if fmt.Sprint(r["server_seq"]) != fmt.Sprint(after[k]["server_seq"]) {
			t.Fatalf("%s server_seq moved on re-push: %v -> %v", k, r["server_seq"], after[k]["server_seq"])
		}
	}
}

func mustRejections(resp map[string]any) []string {
	var out []string
	for _, r := range resp["rejected"].([]any) {
		out = append(out, fmt.Sprint(r.(map[string]any)["reason"]))
	}
	return out
}

// ===========================================================================
// M11 — editItem versus the recurrence mint (§7.3, §2.11). The mint reads
// whatever the source row holds at the moment of completion, on that device's
// own mirror — so an edit racing a completion on another device behaves
// exactly like the pre-existing dates-edit-versus-completion race.
// ===========================================================================

func TestConvergeTitleEditVersusCompleteOfARecurringInstance(t *testing.T) {
	run := func(t *testing.T, aLater bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.createRecurringInstance("X", "water plants", "S",
			"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-09T09:00", nil)
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		var twin string
		if aLater {
			twin = b.completeInstance("X", "2026-03-09")
			a.advanceWall(time.Minute)
			a.EditItemTitle("X", "new")
			a.SetItemFields("X", map[string]any{"note": "n"})
		} else {
			a.EditItemTitle("X", "new")
			a.SetItemFields("X", map[string]any{"note": "n"})
			b.advanceWall(time.Minute)
			twin = b.completeInstance("X", "2026-03-09")
		}
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		if aLater {
			if srv["item|X"]["status"] != "next_action" {
				t.Fatalf("status = %v, want next_action (A's edit is later)", srv["item|X"]["status"])
			}
			if srv["item|X"]["title"] != "new" || srv["item|X"]["note"] != "n" {
				t.Fatalf("X = %v, want title=new note=n", srv["item|X"])
			}
			if srv["item|"+twin] == nil || srv["item|"+twin]["deleted_at"] != nil {
				t.Fatalf("twin %s should be live: %v", twin, srv["item|"+twin])
			}
			if srv["item|"+twin]["title"] != "water plants" || srv["item|"+twin]["note"] != "" {
				t.Fatalf("twin = %v, want the pre-edit title/note", srv["item|"+twin])
			}
			for name, c := range map[string]*fakeClient{"A": a, "B": b} {
				if open := c.openInstancesOf("S"); len(open) != 2 {
					t.Fatalf("%s openInstancesOf(S) = %d, want 2", name, len(open))
				}
			}
		} else {
			if srv["item|X"]["status"] != "done" {
				t.Fatalf("status = %v, want done (B's completion is later)", srv["item|X"]["status"])
			}
			if srv["item|X"]["title"] != "water plants" {
				t.Fatalf("title = %v, want water plants — A's edit is lost", srv["item|X"]["title"])
			}
			if srv["item|"+twin]["title"] != "water plants" {
				t.Fatalf("twin title = %v, want water plants", srv["item|"+twin]["title"])
			}
			for name, c := range map[string]*fakeClient{"A": a, "B": b} {
				if open := c.openInstancesOf("S"); len(open) != 1 {
					t.Fatalf("%s openInstancesOf(S) = %d, want 1", name, len(open))
				}
			}
		}
		assertMirrorsAgree(t, h, tok, a, b)
		assertOutboxesEmpty(t, a, b)
	}
	t.Run("A later", func(t *testing.T) { run(t, true) })
	t.Run("B later", func(t *testing.T) { run(t, false) })
}

func TestConvergeRetagVersusCompleteOfARecurringInstance(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("home", "@home")
	a.CreateContext("phone", "@phone")
	a.createRecurringInstance("X", "water plants", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-09T09:00", nil)
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.UnlinkContext("X", "home")
	a.CreateLink("LP", "X", "phone")
	twin := b.completeInstance("X", "2026-03-09")
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" {
		t.Fatalf("X status = %v, want done", srv["item|X"]["status"])
	}
	if srv["item_context|LH"]["deleted_at"] == nil {
		t.Fatal("LH should be tombstoned")
	}
	if srv["item_context|LP"] == nil || srv["item_context|LP"]["deleted_at"] != nil {
		t.Fatalf("LP should be live: %v", srv["item_context|LP"])
	}
	// The twin has exactly one live link, to @home — the OLD contexts, because
	// B minted it from B's own mirror, which never saw A's retag. Accepted by
	// the user (M11 §2.11, E32).
	twinLinks := liveContextIDsFor(srv, twin)
	if len(twinLinks) != 1 || twinLinks[0] != "home" {
		t.Fatalf("twin's live contexts = %v, want [home]", twinLinks)
	}
	seriesCount := 0
	for k, r := range srv {
		if strings.HasPrefix(k, "item|") && r["series_id"] == seriesUUID("S") {
			seriesCount++
		}
	}
	if seriesCount != 2 {
		t.Fatalf("series has %d items, want 2 (X and the twin)", seriesCount)
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}

func TestConvergeTwoDevicesCompleteARecurringTaskAfterOneEdited(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.CreateContext("home", "@home")
	a.CreateContext("phone", "@phone")
	a.createRecurringInstance("X", "water plants", "S",
		"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "2026-03-09T09:00", nil)
	a.CreateLink("LH", "X", "home")
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	a.EditItemTitle("X", "new")
	a.SetItemFields("X", map[string]any{"note": "n"})
	a.UnlinkContext("X", "home")
	a.CreateLink("LP", "X", "phone")
	xPrime := a.completeInstance("X", "2026-03-09")
	xDoublePrime := b.completeInstance("X", "2026-03-09")
	if xPrime == "" || xDoublePrime == "" || xPrime == xDoublePrime {
		t.Fatalf("expected two distinct minted ids, got %q and %q", xPrime, xDoublePrime)
	}
	a.GoOnline()
	b.GoOnline()
	reconcile(a, b)

	srv := serverState(t, h, tok)
	if srv["item|X"]["status"] != "done" {
		t.Fatalf("X status = %v, want done", srv["item|X"]["status"])
	}
	seriesLive := 0
	for k, r := range srv {
		if strings.HasPrefix(k, "item|") && r["series_id"] == seriesUUID("S") && r["deleted_at"] == nil {
			seriesLive++
		}
	}
	if seriesLive != 3 {
		t.Fatalf("series has %d live items, want 3 (X, X′, X″)", seriesLive)
	}
	if srv["item|"+xPrime]["status"] != "next_action" || srv["item|"+xDoublePrime]["status"] != "next_action" {
		t.Fatalf("both twins should be live next_action: %v / %v", srv["item|"+xPrime], srv["item|"+xDoublePrime])
	}

	if srv["item|"+xPrime]["title"] != "new" || srv["item|"+xPrime]["note"] != "n" {
		t.Fatalf("X' = %v, want title=new note=n", srv["item|"+xPrime])
	}
	primeLinks := liveContextIDsFor(srv, xPrime)
	if len(primeLinks) != 1 || primeLinks[0] != "phone" {
		t.Fatalf("X' live contexts = %v, want [phone]", primeLinks)
	}

	if srv["item|"+xDoublePrime]["title"] != "water plants" || srv["item|"+xDoublePrime]["note"] != "" {
		t.Fatalf("X'' = %v, want the old title/note", srv["item|"+xDoublePrime])
	}
	doublePrimeLinks := liveContextIDsFor(srv, xDoublePrime)
	if len(doublePrimeLinks) != 1 || doublePrimeLinks[0] != "home" {
		t.Fatalf("X'' live contexts = %v, want [home]", doublePrimeLinks)
	}

	for name, c := range map[string]*fakeClient{"A": a, "B": b} {
		if open := c.openInstancesOf("S"); len(open) != 2 {
			t.Fatalf("%s openInstancesOf(S) = %d, want 2", name, len(open))
		}
	}
	assertMirrorsAgree(t, h, tok, a, b)
	assertOutboxesEmpty(t, a, b)
}
