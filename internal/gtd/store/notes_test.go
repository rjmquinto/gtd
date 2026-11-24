package store

import (
	"context"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00009 (M26: note_exports) ------------------------------------

func TestMigration00009IsSchemaOnly(t *testing.T) {
	db := testDB(t)
	if n := rawCount(t, db, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='note_exports'`); n != 1 {
		t.Fatal("note_exports missing at head")
	}
	ua := cHLC(syncBaseMS(), 0)
	if _, err := db.Exec(`INSERT INTO items (id, title, status, created_at, updated_at, server_seq)
		VALUES ('i-a', 'seed', 'reference', ?, ?, 100)`, ua, ua); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)

	downTo(t, db.DB, 8)
	if n := rawCount(t, db, `SELECT COUNT(*) FROM sqlite_master WHERE name='note_exports'`); n != 0 {
		t.Fatal("note_exports survives the Down")
	}
	if rawCount(t, db, `SELECT COUNT(*) FROM items`) != 1 {
		t.Fatal("the Down touched another table's rows")
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00009: %v", err)
	}
	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00009: %d -> %d", counterBefore, got)
	}
	var seq int64
	var updated string
	if err := db.QueryRow(`SELECT server_seq, updated_at FROM items WHERE id = 'i-a'`).Scan(&seq, &updated); err != nil {
		t.Fatal(err)
	}
	if seq != 100 || updated != ua {
		t.Errorf("00009 moved a synced row: seq %d updated_at %s", seq, updated)
	}
}

// --- the ledger ---------------------------------------------------------------

func noteRef(t *testing.T, db *DB, title string) domain.Item {
	t.Helper()
	it, err := NewItemStore(db).Create(context.Background(), domain.Item{Title: title, Status: domain.StatusReference})
	if err != nil {
		t.Fatal(err)
	}
	return it
}

func TestNoteExportsIsNotInTheChangeFeed(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	it := noteRef(t, db, "r")
	before, err := db.Changes(ctx, 0, 500)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.BeginNoteExport(ctx, it.Id, "x.md", it.UpdatedAt, "00"); err != nil {
		t.Fatal(err)
	}
	after, err := db.Changes(ctx, 0, 500)
	if err != nil {
		t.Fatal(err)
	}
	if after.MaxSeq != before.MaxSeq || len(after.Changes) != len(before.Changes) {
		t.Fatalf("a ledger write reached the feed: seq %d -> %d, %d -> %d changes",
			before.MaxSeq, after.MaxSeq, len(before.Changes), len(after.Changes))
	}
}

func TestFinishNoteExportTombstonesItemAndLinksInOneTx(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	it := noteRef(t, db, "r")
	c, err := NewContextStore(db).Create(ctx, domain.Context{Name: "@x"})
	if err != nil {
		t.Fatal(err)
	}
	if err := NewItemContextStore(db).Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	it, _ = NewItemStore(db).Get(ctx, it.Id)
	if err := db.BeginNoteExport(ctx, it.Id, "x.md", it.UpdatedAt, "00"); err != nil {
		t.Fatal(err)
	}
	seqBefore := counterValue(t, db)
	ok, err := db.FinishNoteExport(ctx, it.Id, it.UpdatedAt)
	if err != nil || !ok {
		t.Fatalf("FinishNoteExport = %v, %v", ok, err)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = '`+it.Id+`' AND deleted_at IS NOT NULL`); n != 1 {
		t.Fatal("item not tombstoned")
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts WHERE item_id = '`+it.Id+`' AND deleted_at IS NULL`); n != 0 {
		t.Fatal("link not tombstoned")
	}
	if got := counterValue(t, db); got != seqBefore+2 {
		t.Errorf("server_seq %d -> %d, want one bump for the item and one for the link", seqBefore, got)
	}
	cs, err := db.Changes(ctx, seqBefore, 500)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 2 {
		t.Fatalf("feed after the hand-off carries %d changes, want the item and link tombstones", len(cs.Changes))
	}
	if e, _ := db.NoteExportFor(ctx, it.Id); e == nil || e.State != NoteExportDone {
		t.Fatalf("ledger %+v, want done", e)
	}
}

func TestFinishNoteExportRefusesAStaleHLC(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	items := NewItemStore(db)
	it := noteRef(t, db, "r")
	if err := db.BeginNoteExport(ctx, it.Id, "x.md", it.UpdatedAt, "00"); err != nil {
		t.Fatal(err)
	}
	note := "edited"
	if _, err := items.Update(ctx, it.Id, ItemPatch{Note: &note}); err != nil {
		t.Fatal(err)
	}
	seqBefore := counterValue(t, db)
	ok, err := db.FinishNoteExport(ctx, it.Id, it.UpdatedAt)
	if err != nil || ok {
		t.Fatalf("FinishNoteExport on a changed item = %v, %v; want false, nil", ok, err)
	}
	if got := counterValue(t, db); got != seqBefore {
		t.Errorf("a refused finish moved server_seq %d -> %d", seqBefore, got)
	}
	if e, _ := db.NoteExportFor(ctx, it.Id); e == nil || e.State != NoteExportPending {
		t.Fatalf("ledger %+v, want still pending", e)
	}
	if _, err := items.Get(ctx, it.Id); err != nil {
		t.Fatalf("item gone after a refused finish: %v", err)
	}
	// A status change to a non-reference at the SAME hlc is impossible (any
	// write moves updated_at), but a ledger hlc forged to match must still be
	// refused for a non-reference row.
	cur, _ := items.Get(ctx, it.Id)
	inbox := domain.StatusInbox
	cur, _ = items.Update(ctx, it.Id, ItemPatch{Status: &inbox})
	if err := db.BeginNoteExport(ctx, it.Id, "x.md", cur.UpdatedAt, "00"); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.FinishNoteExport(ctx, it.Id, cur.UpdatedAt); err != nil || ok {
		t.Fatalf("finish on an inbox item = %v, %v", ok, err)
	}
}

func TestFinishNoteExportWithoutAPendingRowFails(t *testing.T) {
	db := testDB(t)
	it := noteRef(t, db, "r")
	if _, err := db.FinishNoteExport(context.Background(), it.Id, it.UpdatedAt); err == nil {
		t.Fatal("finish without Begin must fail")
	}
}

func TestAbandonStaleNoteExportsLeavesLiveReferencesPending(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	keep := noteRef(t, db, "keep")
	gone := noteRef(t, db, "gone")
	for _, it := range []domain.Item{keep, gone} {
		if err := db.BeginNoteExport(ctx, it.Id, it.Title+".md", it.UpdatedAt, "00"); err != nil {
			t.Fatal(err)
		}
	}
	if err := NewItemStore(db).SoftDelete(ctx, gone.Id); err != nil {
		t.Fatal(err)
	}
	if n, err := db.AbandonStaleNoteExports(ctx); err != nil || n != 1 {
		t.Fatalf("abandoned %d, %v", n, err)
	}
	if e, _ := db.NoteExportFor(ctx, keep.Id); e.State != NoteExportPending {
		t.Errorf("live reference's row = %s", e.State)
	}
	if e, _ := db.NoteExportFor(ctx, gone.Id); e.State != NoteExportAbandoned {
		t.Errorf("deleted reference's row = %s", e.State)
	}
}
