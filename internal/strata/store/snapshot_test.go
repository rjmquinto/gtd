package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSnapshotReturnsOnlyLiveRows(t *testing.T) {
	db := testDB(t)
	ua := at(0, 0)
	gone := page("t-gone", "Gone", ua)
	del := at(0, 1)
	gone.Page.DeletedAt = &del
	gone.Page.UpdatedAt = del
	dead := block("b-dead", "t-live", "x", del)
	dead.Block.DeletedAt = &del
	apply(t, db, page("t-live", "Live", ua), gone, block("b-live", "t-live", "kept", ua), dead,
		block("b-orphan", "t-gone", "orphan", ua))
	pages, blocks, err := db.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(pages) != 1 || pages[0].ID != "t-live" {
		t.Fatalf("pages: %+v", pages)
	}
	// A live block on a tombstoned page is returned; the caller drops it.
	if len(blocks) != 2 || blocks[0].ID != "b-orphan" || blocks[1].ID != "b-live" {
		t.Fatalf("blocks: %+v", blocks)
	}
}

func TestOpenReadOnlyReadsWithoutWriting(t *testing.T) {
	path := filepath.Join(t.TempDir(), "strata.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ua := at(0, 0)
	apply(t, db, page("t-a", "A", ua))
	db.Close()
	before, _ := os.ReadFile(path)

	ro, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	pages, _, err := ro.Snapshot(context.Background())
	if err != nil || len(pages) != 1 {
		t.Fatalf("snapshot: %v %+v", err, pages)
	}
	if _, err := ro.ExecContext(context.Background(), `DELETE FROM pages`); err == nil {
		t.Fatal("a read-only handle wrote")
	}
	if after, _ := os.ReadFile(path); string(after) != string(before) {
		t.Fatal("the database file changed")
	}
	if _, err := OpenReadOnly(filepath.Join(t.TempDir(), "missing.db")); err == nil {
		t.Fatal("a missing file opened")
	}
}

func TestOpenReadOnlyTakesAnyPath(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "odd #1 ?x %41 dir")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Made at a plain path (sqlitex.Open keeps its unescaped DSN), then moved.
	plain := filepath.Join(t.TempDir(), "strata.db")
	db, err := Open(plain)
	if err != nil {
		t.Fatal(err)
	}
	apply(t, db, page("t-a", "A", at(0, 0)))
	db.Close()
	path := filepath.Join(dir, "strata#?.db")
	if err := os.Rename(plain, path); err != nil {
		t.Fatal(err)
	}
	ro, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	if pages, _, err := ro.Snapshot(context.Background()); err != nil || len(pages) != 1 {
		t.Fatalf("snapshot: %v %+v", err, pages)
	}
}

func TestOpenReadOnlySetsBusyTimeoutOnEveryConnection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "strata.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	ro, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	ro.SetMaxOpenConns(2)
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		c, err := ro.Conn(ctx) // a second, new connection while the first is held
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		var ms int
		if err := c.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&ms); err != nil || ms != 5000 {
			t.Fatalf("connection %d: busy_timeout %d, %v", i, ms, err)
		}
	}
}
