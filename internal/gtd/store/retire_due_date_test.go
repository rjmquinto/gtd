package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00005 (M10: retire due_date) --------------------------------

// m10Row is a raw items row seeded directly by SQL, at the 00004 schema
// (which still has due_date), so these tests exercise 00005's real UPDATE
// against real SQLite rather than the store layer, which no longer knows
// the column exists.
type m10Row struct {
	id, title, status      string
	createdAt, updatedAt   string
	deletedAt, completedAt *string
	serverSeq              int64
	dueDate, occurrence    *string
}

func seedM10Row(t *testing.T, db *DB, r m10Row) {
	t.Helper()
	if _, err := db.Exec(
		`INSERT INTO items (id, title, note, status, project_id, completed_at, created_at, updated_at, deleted_at, server_seq, due_date, occurrence_date)
		 VALUES (?, ?, '', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
		r.id, r.title, r.status, r.completedAt, r.createdAt, r.updatedAt, r.deletedAt, r.serverSeq, r.dueDate, r.occurrence,
	); err != nil {
		t.Fatalf("seed %s: %v", r.id, err)
	}
}

// atV4 opens a fresh store at head (so 00005 is embedded and known to goose)
// then reverts to the 00004 schema, where due_date still exists, so a test
// can seed a row exactly the way a pre-M10 server would have stored it.
func atV4(t *testing.T) *DB {
	t.Helper()
	db := testDB(t)
	downTo(t, db.DB, 4)
	return db
}

func readOccurrence(t *testing.T, db *DB, id string) sql.NullString {
	t.Helper()
	var v sql.NullString
	if err := db.QueryRow(`SELECT occurrence_date FROM items WHERE id = ?`, id).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestMigration00005MigratesDueDateIntoOccurrence(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }
	seedM10Row(t, db, m10Row{id: "a", title: "A", status: "next_action",
		createdAt: "0001", updatedAt: "0001", serverSeq: 1, dueDate: sp("2026-03-09")})
	seedM10Row(t, db, m10Row{id: "b", title: "B", status: "next_action",
		createdAt: "0002", updatedAt: "0002", serverSeq: 2,
		dueDate: sp("2026-04-01"), occurrence: sp("2026-04-05T09:00")})
	seedM10Row(t, db, m10Row{id: "c", title: "C", status: "next_action",
		createdAt: "0003", updatedAt: "0003", serverSeq: 3})

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00005: %v", err)
	}

	if got := readOccurrence(t, db, "a"); !got.Valid || got.String != "2026-03-09T00:00" {
		t.Errorf("a: occurrence_date = %v, want 2026-03-09T00:00", got)
	}
	if got := readOccurrence(t, db, "b"); !got.Valid || got.String != "2026-04-05T09:00" {
		t.Errorf("b: occurrence_date = %v, want unchanged 2026-04-05T09:00", got)
	}
	if got := readOccurrence(t, db, "c"); got.Valid {
		t.Errorf("c: occurrence_date = %v, want still NULL", got)
	}
	if itemColumns(t, db)["due_date"] {
		t.Error("items still has due_date after 00005")
	}
}

func TestMigration00005LeavesUpdatedAtAndCreatedAtByteIdentical(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }
	rows := []m10Row{
		{id: "migrated", title: "M", status: "next_action", createdAt: "0001", updatedAt: "0001", serverSeq: 1, dueDate: sp("2026-03-09")},
		{id: "untouched", title: "U", status: "next_action", createdAt: "0002", updatedAt: "0002", serverSeq: 2},
	}
	for _, r := range rows {
		seedM10Row(t, db, r)
	}

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}

	for _, r := range rows {
		var id, created, updated string
		var deleted sql.NullString
		var status string
		if err := db.QueryRow(
			`SELECT id, created_at, updated_at, deleted_at, status FROM items WHERE id = ?`, r.id).
			Scan(&id, &created, &updated, &deleted, &status); err != nil {
			t.Fatal(err)
		}
		if created != r.createdAt || updated != r.updatedAt || status != r.status || deleted.Valid {
			t.Errorf("%s mutated by 00005: created=%q updated=%q status=%q deleted=%v",
				r.id, created, updated, status, deleted)
		}
	}
}

func TestMigration00005GivesEachMigratedRowItsOwnServerSeq(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }

	// Three non-migrating item rows, with small server_seq values...
	nonMigrating := map[string]int64{"n-a": 1, "n-b": 2, "n-c": 3}
	for id, seq := range nonMigrating {
		seedM10Row(t, db, m10Row{id: id, title: id, status: "next_action",
			createdAt: "0002", updatedAt: "0002", serverSeq: seq})
	}
	// ...then a LATER write to a different table (a project), so the counter
	// sits ABOVE every items.server_seq — exactly the everyday case in
	// production, where the most recent write of any kind need not have
	// touched items at all. A migration that took its block from
	// MAX(items.server_seq) instead of the counter would assign seqs in
	// 4..8, all <= 10 — invisible to a fully-synced client pulling
	// `since=10`, which is exactly the state the deploy asks every device to
	// reach first. This is the regression this test exists to catch.
	if _, err := db.Exec(
		`INSERT INTO projects (id, title, outcome, status, completed_at, created_at, updated_at, deleted_at, server_seq)
		 VALUES ('P', 'P', '', 'active', NULL, '0003', '0003', NULL, 10)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE counters SET value = 10 WHERE name = 'server_seq'`); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)

	// Five migrating rows, lexically ordered ids so row_number() ordinals are
	// predictable. Their pre-migration server_seq values are placeholders —
	// the migration overwrites every one of them.
	migrating := []string{"m-a", "m-b", "m-c", "m-d", "m-e"}
	for _, id := range migrating {
		seedM10Row(t, db, m10Row{id: id, title: id, status: "next_action",
			createdAt: "0001", updatedAt: "0001", serverSeq: 0, dueDate: sp("2026-03-09")})
	}

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}

	seen := map[int64]bool{}
	var maxAssigned int64
	for _, id := range migrating {
		var seq int64
		if err := db.QueryRow(`SELECT server_seq FROM items WHERE id = ?`, id).Scan(&seq); err != nil {
			t.Fatal(err)
		}
		if seq <= counterBefore {
			t.Errorf("%s: server_seq %d not strictly greater than pre-migration counter %d", id, seq, counterBefore)
		}
		if seen[seq] {
			t.Errorf("%s: duplicate server_seq %d", id, seq)
		}
		seen[seq] = true
		if seq > maxAssigned {
			maxAssigned = seq
		}
	}
	for id, want := range nonMigrating {
		var seq int64
		if err := db.QueryRow(`SELECT server_seq FROM items WHERE id = ?`, id).Scan(&seq); err != nil {
			t.Fatal(err)
		}
		if seq != want {
			t.Errorf("%s: server_seq changed %d -> %d", id, want, seq)
		}
	}
	if got := counterValue(t, db); got != maxAssigned {
		t.Errorf("counter = %d, want the max assigned seq %d", got, maxAssigned)
	}
}

// itemColSnapshot is every surviving column of one items row (due_date is
// never part of it — it is gone after the Up, and these rows never carried
// one anyway).
type itemColSnapshot struct {
	id, title, note, status                                      string
	projectID, sourceItemID, deferDate, rrule, seriesID, occDate sql.NullString
	delegatedTo                                                  string
	sortKey                                                      float64
	completedAt, deletedAt                                       sql.NullString
	createdAt, updatedAt                                         string
	serverSeq                                                    int64
}

func snapshotItem(t *testing.T, db *DB, id string) itemColSnapshot {
	t.Helper()
	var s itemColSnapshot
	if err := db.QueryRow(
		`SELECT id, title, note, status, project_id, delegated_to, sort_key, source_item_id,
		        defer_date, rrule, series_id, occurrence_date, completed_at,
		        created_at, updated_at, deleted_at, server_seq
		 FROM items WHERE id = ?`, id).Scan(
		&s.id, &s.title, &s.note, &s.status, &s.projectID, &s.delegatedTo, &s.sortKey, &s.sourceItemID,
		&s.deferDate, &s.rrule, &s.seriesID, &s.occDate, &s.completedAt,
		&s.createdAt, &s.updatedAt, &s.deletedAt, &s.serverSeq); err != nil {
		t.Fatalf("snapshot %s: %v", id, err)
	}
	return s
}

// TestMigration00005DoesNotTouchTheCounterWhenNothingMigrates is the
// no-op property the user's deploy depends on when the pre-flight check
// (A1.3) reads zero: not just an unmoved counter, but every column of every
// existing row byte-identical, and the due_date column still gone. The
// counter is deliberately seeded ABOVE the items maximum (a later project
// write), matching TestMigration00005GivesEachMigratedRowItsOwnServerSeq —
// a version of this test that left the counter equal to the items max would
// pass even if the self-correcting statement quietly rewrote it to match
// something other than its own prior value.
func TestMigration00005DoesNotTouchTheCounterWhenNothingMigrates(t *testing.T) {
	db := atV4(t)
	ids := []string{"n-a", "n-b", "n-c"}
	for i, id := range ids {
		seedM10Row(t, db, m10Row{id: id, title: id, status: "next_action",
			createdAt: "0001", updatedAt: "0001", serverSeq: int64(i + 1)})
	}
	if _, err := db.Exec(
		`INSERT INTO projects (id, title, outcome, status, completed_at, created_at, updated_at, deleted_at, server_seq)
		 VALUES ('P', 'P', '', 'active', NULL, '0002', '0002', NULL, 10)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE counters SET value = 10 WHERE name = 'server_seq'`); err != nil {
		t.Fatal(err)
	}
	before := counterValue(t, db)

	snapshotsBefore := make(map[string]itemColSnapshot, len(ids))
	for _, id := range ids {
		snapshotsBefore[id] = snapshotItem(t, db, id)
	}

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}

	if after := counterValue(t, db); after != before {
		t.Errorf("counter moved with nothing to migrate: %d -> %d", before, after)
	}
	for _, id := range ids {
		got := snapshotItem(t, db, id)
		if got != snapshotsBefore[id] {
			t.Errorf("%s mutated with nothing to migrate:\n before=%+v\n after=%+v", id, snapshotsBefore[id], got)
		}
	}
	if itemColumns(t, db)["due_date"] {
		t.Error("due_date column still present after 00005")
	}
}

func TestMigration00005MigratesTombstonedAndDoneRows(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }
	seedM10Row(t, db, m10Row{id: "gone", title: "G", status: "next_action",
		createdAt: "0001", updatedAt: "0001", deletedAt: sp("0001"), serverSeq: 1, dueDate: sp("2026-03-09")})
	seedM10Row(t, db, m10Row{id: "finished", title: "F", status: "done",
		createdAt: "0002", updatedAt: "0002", completedAt: sp("0002"), serverSeq: 2, dueDate: sp("2026-03-10")})
	// Keep the counter consistent with the two seeded rows so the migration's
	// freshly assigned seqs land above both, exactly as in production.
	if _, err := db.Exec(`UPDATE counters SET value = 2 WHERE name = 'server_seq'`); err != nil {
		t.Fatal(err)
	}

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}

	for id, wantOcc := range map[string]string{"gone": "2026-03-09T00:00", "finished": "2026-03-10T00:00"} {
		if got := readOccurrence(t, db, id); !got.Valid || got.String != wantOcc {
			t.Errorf("%s: occurrence_date = %v, want %s", id, got, wantOcc)
		}
	}
	var deletedAt, status string
	var completedAt sql.NullString
	var seq int64
	if err := db.QueryRow(`SELECT deleted_at, status, server_seq FROM items WHERE id = 'gone'`).
		Scan(&deletedAt, &status, &seq); err != nil {
		t.Fatal(err)
	}
	if deletedAt != "0001" || status != "next_action" || seq <= 1 {
		t.Errorf("tombstoned row mutated: deleted_at=%q status=%q seq=%d", deletedAt, status, seq)
	}
	if err := db.QueryRow(`SELECT status, completed_at, server_seq FROM items WHERE id = 'finished'`).
		Scan(&status, &completedAt, &seq); err != nil {
		t.Fatal(err)
	}
	if status != "done" || !completedAt.Valid || completedAt.String != "0002" || seq <= 2 {
		t.Errorf("done row mutated: status=%q completed_at=%v seq=%d", status, completedAt, seq)
	}
}

func TestMigration00005IsNotATableRebuild(t *testing.T) {
	ctx := context.Background()
	db := testDB(t) // already at head, through 00005
	items := NewItemStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	it := mustItem(t, items, "keep me")
	c, err := contexts.Create(ctx, domain.Context{Name: "@home"})
	if err != nil {
		t.Fatal(err)
	}
	if err := links.Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	itemsBefore := rawCount(t, db, `SELECT COUNT(*) FROM items`)
	linksBefore := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`)

	downTo(t, db.DB, 4) // revert 00005
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across 00005's Down (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across 00005's Down (FK cascade?)", linksBefore, n)
	}

	if err := goose.Up(db.DB, "migrations"); err != nil { // re-apply 00005
		t.Fatal(err)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across 00005's Up (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across 00005's Up (FK cascade?)", linksBefore, n)
	}
}

func TestMigration00005DownRestoresTheShapeNotTheData(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }
	seedM10Row(t, db, m10Row{id: "x", title: "X", status: "next_action",
		createdAt: "0001", updatedAt: "0001", serverSeq: 1, dueDate: sp("2026-03-09")})

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	migratedOcc := readOccurrence(t, db, "x")
	if !migratedOcc.Valid {
		t.Fatal("row x was not migrated before testing the Down")
	}

	downTo(t, db.DB, 4)
	if !itemColumns(t, db)["due_date"] {
		t.Fatal("due_date column not restored by 00005's Down")
	}
	rows, err := db.Query(`SELECT due_date FROM items`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var v sql.NullString
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		if v.Valid {
			t.Errorf("due_date not NULL after Down: %v", v)
		}
	}
	if got := readOccurrence(t, db, "x"); got != migratedOcc {
		t.Errorf("occurrence_date changed by the Down: %v -> %v", migratedOcc, got)
	}
}

func TestMigration00005DownThenUpIsStable(t *testing.T) {
	db := atV4(t)
	sp := func(s string) *string { return &s }
	seedM10Row(t, db, m10Row{id: "x", title: "X", status: "next_action",
		createdAt: "0001", updatedAt: "0001", serverSeq: 1, dueDate: sp("2026-03-09")})

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	occAfterFirstUp := readOccurrence(t, db, "x")
	seqAfterFirstUp := counterValue(t, db)

	downTo(t, db.DB, 4)
	if err := goose.Up(db.DB, "migrations"); err != nil { // second Up
		t.Fatal(err)
	}

	if got := readOccurrence(t, db, "x"); got != occAfterFirstUp {
		t.Errorf("occurrence_date changed across the second Up: %v -> %v", occAfterFirstUp, got)
	}
	if got := counterValue(t, db); got != seqAfterFirstUp {
		t.Errorf("counter changed across the second Up: %d -> %d", seqAfterFirstUp, got)
	}
	var seq int64
	if err := db.QueryRow(`SELECT server_seq FROM items WHERE id = 'x'`).Scan(&seq); err != nil {
		t.Fatal(err)
	}
	if seq != seqAfterFirstUp {
		t.Errorf("row x's server_seq changed across the second Up: %d -> %d", seqAfterFirstUp, seq)
	}
}

func TestMigration00005IndexSetIsUnchanged(t *testing.T) {
	db := testDB(t)
	// Measure at 00005 itself, not at head: a later migration may add its
	// own index (00008 does), which says nothing about 00005.
	downTo(t, db.DB, 5)
	after := indexNames(t, db)

	downTo(t, db.DB, 4)
	before := indexNames(t, db)

	if strings.Join(before, ",") != strings.Join(after, ",") {
		t.Errorf("00005 changed the index set: %v -> %v", before, after)
	}
}
