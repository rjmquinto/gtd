package store

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

// --- helpers ------------------------------------------------------------

func openAt(t *testing.T, path string, opts ...Option) *DB {
	t.Helper()
	db, err := Open(path, opts...)
	if err != nil {
		t.Fatalf("Open(%s): %v", path, err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func openROraw(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatalf("open ro %s: %v", path, err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func scalarInt(t *testing.T, db *sql.DB, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := db.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatalf("query %q: %v", q, err)
	}
	return n
}

// seedForBackup fills every synced table, including one tombstone of each kind
// that supports it.
func seedForBackup(t *testing.T, db *DB) {
	t.Helper()
	ctx := context.Background()
	items := NewItemStore(db)
	projects := NewProjectStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	p, err := projects.Create(ctx, domain.Project{Title: "kitchen"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := contexts.Create(ctx, domain.Context{Name: "@home"})
	if err != nil {
		t.Fatal(err)
	}
	keep, err := items.Create(ctx, domain.Item{Title: "measure cabinets", ProjectID: &p.Id})
	if err != nil {
		t.Fatal(err)
	}
	if err := links.Link(ctx, keep.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	gone, err := items.Create(ctx, domain.Item{Title: "throwaway"})
	if err != nil {
		t.Fatal(err)
	}
	if err := items.SoftDelete(ctx, gone.Id); err != nil { // tombstone
		t.Fatal(err)
	}
	dropCtx, err := contexts.Create(ctx, domain.Context{Name: "@obsolete"})
	if err != nil {
		t.Fatal(err)
	}
	if err := contexts.SoftDelete(ctx, dropCtx.Id); err != nil { // context tombstone
		t.Fatal(err)
	}
}

// --- VacuumInto -------------------------------------------------------

func TestVacuumIntoProducesAnOpenableCopy(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	seedForBackup(t, db)
	if _, err := db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}

	srcRO := openROraw(t, src)
	cp := openROraw(t, dst)
	for _, table := range []string{"items", "projects", "contexts", "item_contexts"} {
		want := scalarInt(t, srcRO, `SELECT COUNT(*) FROM `+table)
		got := scalarInt(t, cp, `SELECT COUNT(*) FROM `+table)
		if want != got {
			t.Errorf("%s row count: copy %d, source %d", table, got, want)
		}
	}
	wantSeq := scalarInt(t, srcRO, `SELECT value FROM counters WHERE name='server_seq'`)
	gotSeq := scalarInt(t, cp, `SELECT value FROM counters WHERE name='server_seq'`)
	if wantSeq != gotSeq {
		t.Errorf("counters.server_seq: copy %d, source %d", gotSeq, wantSeq)
	}
	if n := scalarInt(t, cp, `SELECT COUNT(*) FROM items WHERE deleted_at IS NOT NULL`); n == 0 {
		t.Errorf("copy lost every tombstone")
	}
}

func TestVacuumIntoIsConsistentUnderConcurrentWrites(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	items := NewItemStore(db)
	ctx := context.Background()

	// A row that must be visible in the copy.
	if _, err := items.Create(ctx, domain.Item{Title: "before"}); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 500; i++ {
			if _, err := items.Create(ctx, domain.Item{Title: fmt.Sprintf("c%d", i)}); err != nil {
				t.Errorf("concurrent create %d: %v", i, err)
				return
			}
		}
	}()

	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(ctx, src, dst); err != nil {
		t.Fatalf("VacuumInto during writes: %v", err)
	}
	wg.Wait()

	cp := openROraw(t, dst)
	var ic string
	if err := cp.QueryRow(`PRAGMA integrity_check`).Scan(&ic); err != nil || ic != "ok" {
		t.Fatalf("integrity_check = %q err %v", ic, err)
	}
	maxSeq := scalarInt(t, cp, `SELECT value FROM counters WHERE name='server_seq'`)
	rows, err := cp.Query(`SELECT server_seq FROM items`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var s int64
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		if s > maxSeq {
			t.Fatalf("item server_seq %d exceeds copy counter %d", s, maxSeq)
		}
		n++
	}
	if n == 0 {
		t.Fatal("copy has no items")
	}
	if got := scalarInt(t, cp, `SELECT COUNT(*) FROM items WHERE title='before'`); got != 1 {
		t.Fatalf("the pre-call row is missing from the copy")
	}
}

func TestVacuumIntoDoesNotWriteTheSource(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	seedForBackup(t, db)
	if _, err := db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatal(err)
	}

	snap := func() string {
		ro := openROraw(t, src)
		var b []byte
		add := func(q string) {
			rows, err := ro.Query(q)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			cols, _ := rows.Columns()
			for rows.Next() {
				vals := make([]any, len(cols))
				ptrs := make([]any, len(cols))
				for i := range vals {
					ptrs[i] = &vals[i]
				}
				if err := rows.Scan(ptrs...); err != nil {
					t.Fatal(err)
				}
				b = append(b, []byte(fmt.Sprintf("%v", vals))...)
			}
		}
		add(`SELECT id, updated_at, server_seq FROM items ORDER BY id`)
		add(`SELECT id, updated_at, server_seq FROM projects ORDER BY id`)
		add(`SELECT id, updated_at, server_seq FROM contexts ORDER BY id`)
		add(`SELECT id, updated_at, server_seq FROM item_contexts ORDER BY id`)
		add(`SELECT key, value FROM meta ORDER BY key`)
		add(`SELECT value FROM counters WHERE name='server_seq'`)
		add(`SELECT MAX(version_id) FROM goose_db_version`)
		return string(b)
	}

	before := snap()
	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}
	if after := snap(); after != before {
		t.Fatalf("source mutated by VacuumInto:\n before=%s\n after =%s", before, after)
	}
}

func TestVacuumIntoNeverCreatesNodeID(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "raw.db")

	// Build the schema with goose directly — never through store.Open, so
	// meta.node_id is never inserted.
	raw, err := sql.Open("sqlite", "file:"+src)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`PRAGMA journal_mode=WAL`); err != nil {
		t.Fatal(err)
	}
	gooseReset(t)
	if err := goose.Up(raw, "migrations"); err != nil {
		t.Fatalf("goose Up on raw handle: %v", err)
	}
	if n := scalarInt(t, raw, `SELECT COUNT(*) FROM meta WHERE key='node_id'`); n != 0 {
		t.Fatalf("precondition: raw DB already has a node_id")
	}
	raw.Close()

	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}

	back := openROraw(t, src)
	if n := scalarInt(t, back, `SELECT COUNT(*) FROM meta WHERE key='node_id'`); n != 0 {
		t.Fatalf("VacuumInto created meta.node_id — it routed through Open")
	}
}

func TestVacuumIntoRefusesAnExistingDestination(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	openAt(t, src)

	dst := filepath.Join(dir, "backup.db")
	if err := os.WriteFile(dst, nil, 0o644); err != nil { // 0 bytes
		t.Fatal(err)
	}
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err == nil {
		t.Fatal("VacuumInto overwrote an existing destination")
	}
	fi, err := os.Stat(dst)
	if err != nil || fi.Size() != 0 {
		t.Fatalf("destination changed: size %d err %v", fi.Size(), err)
	}
}

// TestVacuumIntoLeavesAPreExistingDestinationUntouched pins the concurrent-race
// fix: a backup that finds its destination already present must fail without
// deleting it — otherwise two same-second `gtdd backup` runs race and the loser
// removes the winner's good file.
func TestVacuumIntoLeavesAPreExistingDestinationUntouched(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	seedForBackup(t, db)

	// A prior, valid backup already sitting at the target name.
	dst := filepath.Join(dir, "gtd-20260902T041530Z.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatalf("seed backup: %v", err)
	}
	before, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}

	// A second backup to the same name must fail and touch nothing.
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err == nil {
		t.Fatal("second VacuumInto to an existing path did not fail")
	}
	after, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("the winning backup was deleted by the loser: %v", err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("the pre-existing backup was modified")
	}
}

// TestVacuumIntoConcurrentSameNameKeepsTheWinner runs the actual race: two
// backups to one path, one wins, the other errors, the winner survives intact.
func TestVacuumIntoConcurrentSameNameKeepsTheWinner(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	seedForBackup(t, db)

	dst := filepath.Join(dir, "gtd-20260902T041530Z.db")
	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- sqlitex.VacuumInto(context.Background(), src, dst)
		}()
	}
	wg.Wait()
	close(errs)

	var ok, failed int
	for err := range errs {
		if err == nil {
			ok++
		} else {
			failed++
		}
	}
	if ok != 1 || failed != 1 {
		t.Fatalf("race outcome: %d succeeded, %d failed; want exactly 1 each", ok, failed)
	}
	cp := openROraw(t, dst)
	var ic string
	if err := cp.QueryRow(`PRAGMA integrity_check`).Scan(&ic); err != nil || ic != "ok" {
		t.Fatalf("the surviving backup is corrupt: integrity_check=%q err=%v", ic, err)
	}
}

func TestVacuumIntoRefusesAMissingSource(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "nope.db")
	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err == nil {
		t.Fatal("VacuumInto accepted a missing source")
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("VacuumInto created the source file: %v", err)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatalf("VacuumInto created a destination for a missing source")
	}
}

func TestVacuumIntoOutputHasNoWalSidecars(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	seedForBackup(t, db) // leaves a non-empty -wal (db still open)

	if fi, err := os.Stat(src + "-wal"); err != nil || fi.Size() == 0 {
		t.Fatalf("precondition: -wal is empty or missing (size %v err %v)", fi, err)
	}

	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(context.Background(), src, dst); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}
	for _, side := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(dst + side); !os.IsNotExist(err) {
			t.Errorf("copy has a %s sidecar", side)
		}
	}
	cp := openROraw(t, dst)
	var jm string
	if err := cp.QueryRow(`PRAGMA journal_mode`).Scan(&jm); err != nil {
		t.Fatal(err)
	}
	if jm != "delete" {
		t.Errorf("copy journal_mode = %q, want delete", jm)
	}
}

func TestVacuumIntoCompactsAfterHeavyTombstoning(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	db := openAt(t, src)
	ctx := context.Background()

	rowIDs := make([]string, 2000)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2000; i++ {
		id := ids.NewID()
		rowIDs[i] = id
		ua := hlc.HLC{Physical: syncBaseMS() + int64(i), Node: syncClientNode}.String()
		if _, err := tx.Exec(
			`INSERT INTO items (id,title,note,status,created_at,updated_at,server_seq) VALUES (?,?,?,'inbox',?,?,?)`,
			id, fmt.Sprintf("item %d", i), fmt.Sprintf("%0400d", i), ua, ua, i+1); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tx.Exec(`UPDATE counters SET value = 2000 WHERE name='server_seq'`); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	tx2, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 1500; i++ {
		ua := hlc.HLC{Physical: syncBaseMS() + int64(100000+i), Node: syncClientNode}.String()
		if _, err := tx2.Exec(`UPDATE items SET deleted_at=?, server_seq=? WHERE id=?`, ua, 3000+i, rowIDs[i]); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(dir, "backup.db")
	if err := sqlitex.VacuumInto(ctx, src, dst); err != nil {
		t.Fatalf("VacuumInto: %v", err)
	}

	si, _ := os.Stat(src)
	di, _ := os.Stat(dst)
	if di.Size() >= si.Size() {
		t.Errorf("copy (%d) not smaller than source (%d)", di.Size(), si.Size())
	}
	cp := openROraw(t, dst)
	if n := scalarInt(t, cp, `SELECT COUNT(*) FROM items`); n != 2000 {
		t.Errorf("copy has %d items, want 2000 (compaction dropped rows)", n)
	}
	if n := scalarInt(t, cp, `SELECT COUNT(*) FROM items WHERE deleted_at IS NOT NULL`); n != 1500 {
		t.Errorf("copy has %d tombstones, want 1500", n)
	}
}

// --- pre-migration snapshot -----------------------------------------

func gooseVersionRaw(t *testing.T, db *sql.DB) int64 {
	t.Helper()
	return scalarInt(t, db, `SELECT MAX(version_id) FROM goose_db_version WHERE is_applied = 1`)
}

func TestSnapshotBeforeMigrationRunsWhenPending(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	snapDir := filepath.Join(dir, "snaps")

	db := openAt(t, src)
	downTo(t, db.DB, 3)
	db.Close()

	db2, err := Open(src, WithMigrationSnapshot(snapDir, 1<<30))
	if err != nil {
		t.Fatalf("Open with snapshot: %v", err)
	}
	t.Cleanup(func() { db2.Close() })

	matches, _ := filepath.Glob(filepath.Join(snapDir, "pre-migration-*.db"))
	if len(matches) != 1 {
		t.Fatalf("snapshot files = %v, want exactly one", matches)
	}
	if filepath.Base(matches[0])[:len("pre-migration-3-")] != "pre-migration-3-" {
		t.Errorf("snapshot name %q, want pre-migration-3-*", filepath.Base(matches[0]))
	}
	if db2.MigrationSnapshotPath() != matches[0] {
		t.Errorf("MigrationSnapshotPath() = %q, want %q", db2.MigrationSnapshotPath(), matches[0])
	}

	snapRO := openROraw(t, matches[0])
	if v := gooseVersionRaw(t, snapRO); v != 3 {
		t.Errorf("snapshot at version %d, want 3", v)
	}
	if _, err := snapRO.Exec(`SELECT defer_date FROM items LIMIT 0`); err == nil {
		t.Errorf("snapshot items table has defer_date — it was taken after 00004")
	}

	if v := gooseVersionRaw(t, db2.DB); v != headSchemaVersion {
		t.Errorf("live DB at version %d, want head (%d)", v, headSchemaVersion)
	}
}

func TestSnapshotSkippedWhenUpToDate(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	snapDir := filepath.Join(dir, "snaps")

	openAt(t, src).Close()

	db2 := openAt(t, src, WithMigrationSnapshot(snapDir, 1<<30))
	if db2.MigrationSnapshotPath() != "" {
		t.Errorf("MigrationSnapshotPath() = %q, want empty", db2.MigrationSnapshotPath())
	}
	if matches, _ := filepath.Glob(filepath.Join(snapDir, "*")); len(matches) != 0 {
		t.Errorf("snapshot dir has files: %v", matches)
	}
}

func TestSnapshotSkippedOnAFreshDatabase(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	snapDir := filepath.Join(dir, "backups")

	db := openAt(t, src, WithMigrationSnapshot(snapDir, 1<<30))
	if db.MigrationSnapshotPath() != "" {
		t.Errorf("fresh DB took a snapshot: %q", db.MigrationSnapshotPath())
	}
	if v := gooseVersionRaw(t, db.DB); v != headSchemaVersion {
		t.Errorf("fresh DB not migrated to head: version %d", v)
	}
	if _, err := os.Stat(snapDir); !os.IsNotExist(err) {
		t.Errorf("backups/ was created for a fresh database: %v", err)
	}
}

func TestSnapshotFailureAbortsOpenAndTheMigration(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")

	// Make the snapshot fail by putting a regular FILE where the snapshot
	// directory should be: snapshotBeforeMigrate's os.MkdirAll then fails with
	// ENOTDIR. Do not "simplify" this back to an unwritable directory
	// (os.Mkdir(dir, 0o500)) — root ignores directory permissions, so under a
	// root CI runner the snapshot would succeed, Open would succeed, and this
	// test would fail while nothing is actually broken. ENOTDIR stops root too.
	snapDir := filepath.Join(dir, "snaps")
	if err := os.WriteFile(snapDir, []byte("not a directory"), 0o600); err != nil {
		t.Fatal(err)
	}

	db := openAt(t, src)
	downTo(t, db.DB, 3)
	db.Close()

	if _, err := Open(src, WithMigrationSnapshot(snapDir, 1<<30)); err == nil {
		t.Fatal("Open succeeded despite a snapshot failure")
	}

	// The migration must not have run: inspect the schema version through a raw
	// handle, since store.Open would migrate it to head.
	raw := openROraw(t, src)
	if v := gooseVersionRaw(t, raw); v != 3 {
		t.Fatalf("schema at version %d after an aborted Open, want 3 (migration ran anyway)", v)
	}
	if _, err := raw.Exec(`SELECT defer_date FROM items LIMIT 0`); err == nil {
		t.Errorf("items has defer_date — 00004 ran despite the snapshot failure")
	}

	// And a subsequent Open with snapshots off still migrates cleanly to head.
	db2 := openAt(t, src)
	if v := gooseVersionRaw(t, db2.DB); v != headSchemaVersion {
		t.Errorf("recovery Open did not reach head: version %d", v)
	}
}

func TestSnapshotDisabledSkipsEvenWhenPending(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")

	db := openAt(t, src)
	downTo(t, db.DB, 3)
	db.Close()

	db2 := openAt(t, src) // no snapshot option
	if db2.MigrationSnapshotPath() != "" {
		t.Errorf("snapshot taken with the feature disabled: %q", db2.MigrationSnapshotPath())
	}
	if v := gooseVersionRaw(t, db2.DB); v != headSchemaVersion {
		t.Errorf("Open did not migrate to head: version %d", v)
	}
}

func TestSnapshotSizeGuardSkipsALargeDatabase(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	snapDir := filepath.Join(dir, "snaps")

	db := openAt(t, src)
	downTo(t, db.DB, 3)
	db.Close()

	db2 := openAt(t, src, WithMigrationSnapshot(snapDir, 1)) // 1-byte cap
	if db2.MigrationSnapshotPath() != "" {
		t.Errorf("snapshot taken above the size guard: %q", db2.MigrationSnapshotPath())
	}
	if v := gooseVersionRaw(t, db2.DB); v != headSchemaVersion {
		t.Errorf("Open did not migrate to head: version %d", v)
	}
	if matches, _ := filepath.Glob(filepath.Join(snapDir, "*")); len(matches) != 0 {
		t.Errorf("snapshot dir has files: %v", matches)
	}
}

func TestSnapshotDoesNotLookLikeAChangeEvent(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "gtd.db")
	snapDir := filepath.Join(dir, "snaps")

	db := openAt(t, src)
	// Seed rows at head with known sync columns.
	type row struct {
		id, created, updated string
		seq                  int64
	}
	want := []row{}
	tx, _ := db.Begin()
	for i, id := range []string{"i-a", "i-b", "i-c"} {
		ua := hlc.HLC{Physical: syncBaseMS() + int64(i), Node: syncClientNode}.String()
		if _, err := tx.Exec(
			`INSERT INTO items (id,title,note,status,created_at,updated_at,server_seq) VALUES (?,?, '', 'inbox', ?, ?, ?)`,
			id, "seed", ua, ua, int64(100+i)); err != nil {
			t.Fatal(err)
		}
		want = append(want, row{id, ua, ua, int64(100 + i)})
	}
	tx.Exec(`UPDATE counters SET value = 200 WHERE name='server_seq'`)
	tx.Commit()
	counterBefore := scalarInt(t, db.DB, `SELECT value FROM counters WHERE name='server_seq'`)

	downTo(t, db.DB, 3)
	db.Close()

	db2 := openAt(t, src, WithMigrationSnapshot(snapDir, 1<<30))
	if db2.MigrationSnapshotPath() == "" {
		t.Fatal("expected a snapshot")
	}

	if got := scalarInt(t, db2.DB, `SELECT value FROM counters WHERE name='server_seq'`); got != counterBefore {
		t.Errorf("counters.server_seq moved across the snapshot+migration: %d -> %d", counterBefore, got)
	}
	for _, w := range want {
		var gotCreated, gotUpdated string
		var gotSeq int64
		var gotDeleted sql.NullString
		if err := db2.QueryRow(
			`SELECT created_at, updated_at, deleted_at, server_seq FROM items WHERE id=?`, w.id).
			Scan(&gotCreated, &gotUpdated, &gotDeleted, &gotSeq); err != nil {
			t.Fatal(err)
		}
		if gotCreated != w.created || gotUpdated != w.updated || gotSeq != w.seq || gotDeleted.Valid {
			t.Errorf("row %s mutated: created=%q updated=%q deleted=%v seq=%d",
				w.id, gotCreated, gotUpdated, gotDeleted, gotSeq)
		}
	}
}
