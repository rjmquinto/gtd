package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/auth"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

// --- M10 §8.3: the migration reaching a live client -------------------------

// preM10Row is the shape of a due-dated item exactly as a pre-M10 server
// would have served it — the client-side twin of migratedDueDateRig's seeded
// row.
func preM10Row(id, title, dueDate, ua string) map[string]any {
	return map[string]any{
		"id": id, "title": title, "note": "", "status": "next_action",
		"project_id": nil, "delegated_to": "", "sort_key": float64(0), "source_item_id": nil,
		"defer_date": nil, "due_date": dueDate, "rrule": nil, "series_id": nil,
		"occurrence_date": nil, "completed_at": nil,
		"created_at": ua, "updated_at": ua, "deleted_at": nil, "server_seq": float64(1),
	}
}

// downToV4 reverts a just-opened (head) store to the 00004 schema, where
// due_date still exists. store.Open already primes goose's global base FS
// and dialect as a side effect (the same mechanism internal/store's own
// gooseReset test helper relies on), so this needs no setup of its own.
func downToV4(t *testing.T, db *sql.DB) {
	t.Helper()
	for {
		v, err := goose.GetDBVersion(db)
		if err != nil {
			t.Fatalf("GetDBVersion: %v", err)
		}
		if v <= 4 {
			return
		}
		if err := goose.Down(db, "migrations"); err != nil {
			t.Fatalf("goose.Down from %d: %v", v, err)
		}
	}
}

// migratedDueDateRig builds a store at the 00004 schema, seeds one item with
// a due_date and no occurrence_date directly by SQL — exactly as a pre-M10
// server stored one — then a LATER write to a different table (a project),
// so the counter sits ABOVE the item's server_seq exactly as it would in any
// real deployment where the most recent write need not have touched items.
// It then closes and re-opens the SAME file, which runs migration 00005 the
// way a real deploy does. Returns the post-migration handler/token, the
// item's id, its (unchanged-by-the-migration) updated_at, the due_date it
// carried before the migration, and the pre-deploy cursor (the counter
// value) a fully-synced client would have been sitting at.
func migratedDueDateRig(t *testing.T) (h http.Handler, token, itemID, ua, dueDate string, preDeployCursor int64) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "gtd.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := auth.EnsureAccount(context.Background(), db.DB, "me", "correct horse"); err != nil {
		t.Fatalf("EnsureAccount: %v", err)
	}
	downToV4(t, db.DB)

	itemID = ids.NewID()
	dueDate = "2026-03-09"
	ua = hlc.HLC{
		Physical: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli(),
		Node:     "00000000000000A1",
	}.String()
	if _, err := db.Exec(
		`INSERT INTO items (id, title, note, status, project_id, completed_at, created_at, updated_at, deleted_at, server_seq, due_date)
		 VALUES (?, 'legacy due-dated task', '', 'next_action', NULL, NULL, ?, ?, NULL, 1, ?)`,
		itemID, ua, ua, dueDate); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// A later write to a different table — the everyday case that a
	// migration keying off MAX(items.server_seq) instead of the counter
	// would miss entirely.
	if _, err := db.Exec(
		`INSERT INTO projects (id, title, outcome, status, completed_at, created_at, updated_at, deleted_at, server_seq)
		 VALUES ('P', 'P', '', 'active', NULL, '0002', '0002', NULL, 10)`); err != nil {
		t.Fatal(err)
	}
	preDeployCursor = 10
	if _, err := db.Exec(`UPDATE counters SET value = ? WHERE name = 'server_seq'`, preDeployCursor); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Re-open the SAME file on the post-M10 binary: migration 00005 runs.
	db2, err := store.Open(path)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	t.Cleanup(func() { db2.Close() })

	h = Handler(Config{
		DB:      db2,
		Auth:    auth.NewStore(db2.DB),
		Limiter: auth.NewLimiter(),
		WebFS:   gtdweb.FS(),
		Commit:  "test",
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(
		`{"username":"me","password":"correct horse","device_name":"rig"}`))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	var out map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	token = out["token"]
	if token == "" {
		t.Fatal("no token")
	}
	return h, token, itemID, ua, dueDate, preDeployCursor
}

// TestConvergeMigratedRowReachesAClientAtAnOldCursor pins §3.2/E4/E21: a
// client that already pulled the pre-migration row adopts the migrated one
// on its next pull, unchanged updated_at, and enqueues nothing (a normal
// pull never enqueues).
func TestConvergeMigratedRowReachesAClientAtAnOldCursor(t *testing.T) {
	h, tok, id, ua, dueDate, preDeployCursor := migratedDueDateRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.mirror["item|"+id] = preM10Row(id, "legacy due-dated task", dueDate, ua)
	// A is fully synced before the deploy: its cursor sits at the counter,
	// which is ABOVE this row's own (pre-migration) server_seq because a
	// later project write bumped it. A migration keying off
	// MAX(items.server_seq) instead of the counter would assign this row a
	// seq at or below this cursor, and it would never arrive.
	a.cursor = preDeployCursor

	a.Pull()

	row := a.mirror["item|"+id]
	if row == nil {
		t.Fatal("row missing from A's mirror after pull")
	}
	if row["occurrence_date"] != dueDate+"T00:00" {
		t.Fatalf("occurrence_date = %v, want %s", row["occurrence_date"], dueDate+"T00:00")
	}
	if row["updated_at"] != ua {
		t.Fatalf("updated_at = %v, want unchanged %s", row["updated_at"], ua)
	}
	if a.outboxLen() != 0 {
		t.Fatalf("a normal pull must never enqueue: outbox = %d", a.outboxLen())
	}
}

// TestConvergeStaleClientPushesTheOldRowAndAdoptsTheMigratedOne pins §3.2's
// same-HLC-different-content window: a stale client's unchanged pre-
// migration copy (same HLC, still carrying due_date) is rejected duplicate
// with the server's row attached, zero writes server-side, and the client
// adopts it and clears the outbox entry.
func TestConvergeStaleClientPushesTheOldRowAndAdoptsTheMigratedOne(t *testing.T) {
	h, tok, id, ua, dueDate, _ := migratedDueDateRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	stale := preM10Row(id, "legacy due-dated task", dueDate, ua)
	a.mirror["item|"+id] = stale
	a.outbox["item|"+id] = ua // still enqueued from before the deploy

	before := fmt.Sprint(serverState(t, h, tok)["item|"+id]["server_seq"])
	a.Push()

	if a.rejectionFor("item", id) != "duplicate" {
		t.Fatalf("rejection = %q, want duplicate", a.rejectionFor("item", id))
	}
	got := a.mirror["item|"+id]
	if _, ok := got["due_date"]; ok {
		t.Fatalf("A did not adopt the server's row: still has due_date %v", got["due_date"])
	}
	if got["occurrence_date"] != dueDate+"T00:00" {
		t.Fatalf("occurrence_date = %v, want %s", got["occurrence_date"], dueDate+"T00:00")
	}
	if a.outboxLen() != 0 {
		t.Fatalf("outbox not cleared: %d", a.outboxLen())
	}
	after := fmt.Sprint(serverState(t, h, tok)["item|"+id]["server_seq"])
	if before != after {
		t.Fatalf("server_seq moved on a duplicate push: %v -> %v", before, after)
	}
}

// TestConvergeAPendingOfflineEditBeatsTheMigration pins the deliberate,
// accepted consequence of §3.2: a strictly-newer pending offline edit wins
// whole-row LWW against the migration, and the row ends with no date at all
// — no error, no rejection, and the outbox drains.
func TestConvergeAPendingOfflineEditBeatsTheMigration(t *testing.T) {
	h, tok, id, ua, dueDate, _ := migratedDueDateRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)

	a.mirror["item|"+id] = preM10Row(id, "legacy due-dated task", dueDate, ua)

	parsed, err := hlc.ParseHLC(ua)
	if err != nil {
		t.Fatal(err)
	}
	edited := hlc.HLC{Physical: parsed.Physical + 60_000, Node: "00000000000000AA"}.String()
	row := cloneRow(a.mirror["item|"+id])
	row["title"] = "renamed offline"
	row["updated_at"] = edited
	a.mirror["item|"+id] = row
	a.outbox["item|"+id] = edited

	a.Push()

	if r := a.rejectionFor("item", id); r != "" {
		t.Fatalf("rejected: %s", r)
	}
	if a.outboxLen() != 0 {
		t.Fatalf("outbox not drained: %d", a.outboxLen())
	}
	srv := serverState(t, h, tok)["item|"+id]
	if srv["title"] != "renamed offline" {
		t.Fatalf("title = %v, want renamed offline", srv["title"])
	}
	if srv["occurrence_date"] != nil {
		t.Fatalf("occurrence_date = %v, want nil (the offline edit's row never had one)", srv["occurrence_date"])
	}
	if _, ok := srv["due_date"]; ok {
		t.Fatalf("server row still has a due_date key: %v", srv["due_date"])
	}
}

// --- M10 §8.3: one-off completion, deletion and edit convergence -----------

// TestConvergeTwoDevicesCompleteTheSameOneOff pins E11/M10's headline
// convergence case, contrasted with the recurring one: exactly one item row,
// identical on both mirrors, zero rows minted on either side.
func TestConvergeTwoDevicesCompleteTheSameOneOff(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "dentist", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil, "sort_key": float64(1),
		"occurrence_date": "2026-03-09T14:00",
	})
	a.Sync()
	b.Sync()

	a.GoOffline()
	b.GoOffline()
	// completeInstance (not completeOneOff, which bypasses the fake client's
	// own mint guard and would make "zero minted" vacuous) mirrors the real
	// mintOps: rrule is nil, so it returns "" without ever reaching the mint.
	if got := a.completeInstance("I", "2026-03-09"); got != "" {
		t.Fatalf("A minted %q for a one-off, want none", got)
	}
	if got := b.completeInstance("I", "2026-03-09"); got != "" {
		t.Fatalf("B minted %q for a one-off, want none", got)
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
	if itemRows != 1 {
		t.Fatalf("item rows = %d, want 1 — a one-off mints nothing", itemRows)
	}
	if srv["item|I"]["status"] != "done" {
		t.Fatalf("I status = %v, want done", srv["item|I"]["status"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}

// TestNoLostTombstoneWhenTheOtherDeviceEditsAOneOffsDate pins that a
// tombstone is ordered, not privileged, over a one-off's occurrence_date —
// asserted in both HLC orders.
func TestNoLostTombstoneWhenTheOtherDeviceEditsAOneOffsDate(t *testing.T) {
	run := func(t *testing.T, deleteWins bool) {
		h, tok := convergeRig(t)
		a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
		b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

		a.create("item", map[string]any{
			"id": "I", "title": "dentist", "note": "", "status": "next_action",
			"project_id": nil, "completed_at": nil, "sort_key": float64(1),
			"occurrence_date": "2026-03-09T14:00",
		})
		a.Sync()
		b.Sync()

		a.GoOffline()
		b.GoOffline()
		if deleteWins {
			// The edit happens first (lower HLC), the delete happens later
			// (higher HLC): the tombstone wins and stays.
			b.SetItemFields("I", map[string]any{"occurrence_date": "2026-03-10T09:00"})
			a.advanceWall(2 * time.Minute)
			a.DeleteItem("I")
		} else {
			// The delete happens first (lower HLC), the edit happens later
			// (higher HLC): the edit legitimately resurrects the row — this
			// is ordering, not a lost tombstone.
			a.DeleteItem("I")
			b.advanceWall(2 * time.Minute)
			b.SetItemFields("I", map[string]any{"occurrence_date": "2026-03-10T09:00"})
		}
		a.GoOnline()
		b.GoOnline()
		reconcile(a, b)

		srv := serverState(t, h, tok)
		gotDeleted := srv["item|I"]["deleted_at"] != nil
		if gotDeleted != deleteWins {
			t.Fatalf("deleted = %v, want %v (the higher HLC must win)", gotDeleted, deleteWins)
		}
		assertMirrorsAgree(t, h, tok, a, b)
		if a.outboxLen() != 0 || b.outboxLen() != 0 {
			t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
		}
	}
	t.Run("earlier delete loses to a later edit", func(t *testing.T) { run(t, false) })
	t.Run("later delete beats an earlier edit", func(t *testing.T) { run(t, true) })
}

// TestConvergeUndoDeleteOfAOneOff pins that M8's un-tombstoning path is
// unaffected by a one-off carrying no rrule: A deletes, then undoes; B
// re-deletes at a higher HLC; both converge to tombstoned.
func TestConvergeUndoDeleteOfAOneOff(t *testing.T) {
	h, tok := convergeRig(t)
	a := newFakeClient(t, h, tok, "A", "00000000000000AA", 0)
	b := newFakeClient(t, h, tok, "B", "00000000000000BB", 0)

	a.create("item", map[string]any{
		"id": "I", "title": "dentist", "note": "", "status": "next_action",
		"project_id": nil, "completed_at": nil, "sort_key": float64(1),
		"occurrence_date": "2026-03-09T14:00",
	})
	a.Sync()
	b.Sync()

	a.DeleteItem("I")
	a.advanceWall(time.Minute)
	a.RestoreItem("I")
	a.Sync()
	b.Sync()

	b.advanceWall(2 * time.Minute)
	b.DeleteItem("I")
	b.Sync()
	a.Sync()

	srv := serverState(t, h, tok)
	if srv["item|I"]["deleted_at"] == nil {
		t.Fatalf("I not tombstoned after B's re-delete: %v", srv["item|I"])
	}
	assertMirrorsAgree(t, h, tok, a, b)
	if a.outboxLen() != 0 || b.outboxLen() != 0 {
		t.Fatalf("outboxes not empty: A=%d B=%d", a.outboxLen(), b.outboxLen())
	}
}
