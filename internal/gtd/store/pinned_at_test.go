package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00010 (M38: pinned_at) ----------------------------------------

// The column exists at head as nullable TEXT with no default, no CHECK names
// it, 00010 adds no index, existing rows keep their sync columns, and
// Down-then-Up is stable.
func TestMigration00010AddsNullablePinnedAt(t *testing.T) {
	db := testDB(t)
	rows, err := db.Query(`PRAGMA table_info(items)`)
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		if name == "pinned_at" {
			found = true
			if strings.ToUpper(typ) != "TEXT" || notNull != 0 || dflt.Valid {
				t.Errorf("pinned_at: type=%q notNull=%d default=%v, want nullable TEXT with no default", typ, notNull, dflt)
			}
		}
	}
	rows.Close()
	if !found {
		t.Fatal("items missing column pinned_at at head")
	}
	if projectColumns(t, db)["pinned_at"] {
		t.Error("projects has pinned_at — pins are items only")
	}
	ddl := strings.ToUpper(itemsDDL(t, db))
	for _, i := range allIndexes(ddl, "CHECK") {
		if clause := ddl[i:min(len(ddl), i+120)]; strings.Contains(clause, "PINNED_AT") {
			t.Errorf("a CHECK constraint references PINNED_AT:\n%s", clause)
		}
	}

	// Index set: measured at 00010 itself.
	downTo(t, db.DB, 10)
	after := indexNames(t, db)
	downTo(t, db.DB, 9)
	before := indexNames(t, db)
	if strings.Join(before, ",") != strings.Join(after, ",") {
		t.Errorf("00010 changed the index set: %v -> %v", before, after)
	}

	// A row seeded at schema 9 survives the Up untouched, with pinned_at NULL.
	ua := cHLC(syncBaseMS(), 0)
	if _, err := db.Exec(
		`INSERT INTO items (id, title, note, status, project_id, completed_at, created_at, updated_at, deleted_at, server_seq)
		 VALUES ('i-a', 'seed', '', 'next_action', NULL, NULL, ?, ?, NULL, 100)`, ua, ua); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00010: %v", err)
	}
	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00010: %d -> %d", counterBefore, got)
	}
	var gotUpdated string
	var gotSeq int64
	var pinned sql.NullString
	if err := db.QueryRow(`SELECT updated_at, server_seq, pinned_at FROM items WHERE id = 'i-a'`).
		Scan(&gotUpdated, &gotSeq, &pinned); err != nil {
		t.Fatal(err)
	}
	if gotUpdated != ua || gotSeq != 100 || pinned.Valid {
		t.Errorf("row after Up: updated=%q seq=%d pinned=%v, want %q/100/NULL", gotUpdated, gotSeq, pinned, ua)
	}

	// Down-then-Up keeps the row and brings the column back NULL.
	downTo(t, db.DB, 9)
	if itemColumns(t, db)["pinned_at"] {
		t.Fatal("pinned_at still present after Down")
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE pinned_at IS NULL`); n != 1 {
		t.Errorf("rows with NULL pinned_at after Down-then-Up = %d, want 1", n)
	}
}

// Create, Update and the clear flag round-trip pinned_at; a missed scanItem
// binding would silently drop it.
func TestItemStoreRoundTripsPinnedAt(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	p1, p2 := cHLC(syncBaseMS(), 0), cHLC(syncBaseMS()+5, 1)
	renamed := "renamed"

	created, err := items.Create(ctx, domain.Item{Title: "pin me", Status: domain.StatusNextAction, PinnedAt: &p1})
	if err != nil {
		t.Fatal(err)
	}
	got, err := items.Get(ctx, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if !eqStr(got.PinnedAt, p1) {
		t.Fatalf("PinnedAt after Create+Get = %v, want %s", got.PinnedAt, p1)
	}
	if _, err := items.Update(ctx, created.Id, ItemPatch{PinnedAt: &p2}); err != nil {
		t.Fatal(err)
	}
	if got, _ = items.Get(ctx, created.Id); !eqStr(got.PinnedAt, p2) {
		t.Fatalf("PinnedAt after Update = %v, want %s", got.PinnedAt, p2)
	}
	if _, err := items.Update(ctx, created.Id, ItemPatch{Title: &renamed}); err != nil {
		t.Fatal(err)
	}
	if got, _ = items.Get(ctx, created.Id); !eqStr(got.PinnedAt, p2) {
		t.Fatalf("an unrelated patch changed PinnedAt to %v", got.PinnedAt)
	}
	if _, err := items.Update(ctx, created.Id, ItemPatch{ClearPinnedAt: true, PinnedAt: &p1}); err != nil {
		t.Fatal(err)
	}
	if got, _ = items.Get(ctx, created.Id); got.PinnedAt != nil {
		t.Fatalf("ClearPinnedAt did not win: %v", got.PinnedAt)
	}
}

// A pinned row applies through sync and its value is in the change feed.
func TestApplyStoresPinnedAt(t *testing.T) {
	db, _ := newSyncStore(t)
	pin := cHLC(syncBaseMS(), 3)
	res := mustApply(t, db,
		m5Row("pinned", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.PinnedAt = &pin }),
	)
	assertApplied(t, res, "pinned")
	var got sql.NullString
	if err := db.QueryRow(`SELECT pinned_at FROM items WHERE id = 'pinned'`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if !got.Valid || got.String != pin {
		t.Fatalf("stored pinned_at = %v, want %s", got, pin)
	}
}

// A malformed pinned_at is a per-row invalid: nil error, nothing stored, the
// rest of the batch applied.
func TestPinnedAtRejectsMalformed(t *testing.T) {
	good := cHLC(syncBaseMS(), 0)
	for _, bad := range []string{
		"",
		"2026-03-09T14:00",
		strings.ToLower(good),
		good + "0",
		good[:33],
		strings.Replace(good, "-", "_", 1),
	} {
		db, _ := newSyncStore(t)
		v := bad
		res := mustApply(t, db,
			m5Row("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.PinnedAt = &v }),
			m5Row("good", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
		)
		assertRejected(t, res, "bad", "invalid")
		assertApplied(t, res, "good")
		if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
			t.Fatalf("pinned_at=%q: rejected row was written", bad)
		}
	}
	if err := ValidatePinnedAt(&good); err != nil {
		t.Fatalf("a canonical HLC was rejected: %v", err)
	}
	if err := ValidatePinnedAt(nil); err != nil {
		t.Fatalf("nil was rejected: %v", err)
	}
}
