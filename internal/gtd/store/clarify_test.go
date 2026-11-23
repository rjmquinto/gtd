package store

import (
	"context"
	"database/sql"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00003 ------------------------------------------------------

func itemColumns(t *testing.T, db *DB) map[string]bool {
	t.Helper()
	rows, err := db.Query(`PRAGMA table_info(items)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	return cols
}

func projectColumns(t *testing.T, db *DB) map[string]bool {
	t.Helper()
	rows, err := db.Query(`PRAGMA table_info(projects)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	return cols
}

func indexExists(t *testing.T, db *DB, name string) bool {
	t.Helper()
	var got string
	err := db.QueryRow(
		`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, name).Scan(&got)
	if err == sql.ErrNoRows {
		return false
	}
	if err != nil {
		t.Fatal(err)
	}
	return got == name
}

func TestMigration00003Up(t *testing.T) {
	db := testDB(t)

	ic := itemColumns(t, db)
	for _, want := range []string{"delegated_to", "sort_key", "source_item_id"} {
		if !ic[want] {
			t.Errorf("items missing column %q after 00003", want)
		}
	}
	for _, unwanted := range []string{"energy", "time_minutes"} {
		if ic[unwanted] {
			t.Errorf("items has column %q — energy/time are cut, not added", unwanted)
		}
	}
	if !projectColumns(t, db)["source_item_id"] {
		t.Errorf("projects missing source_item_id after 00003")
	}
	if !indexExists(t, db, "idx_items_project_next") {
		t.Errorf("idx_items_project_next not created")
	}
}

// gooseReset points goose at the embedded migrations FS. Open already does this,
// but a test that calls goose directly wants it explicit.
func gooseReset(t *testing.T) {
	t.Helper()
	goose.SetBaseFS(migrationsFS)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatal(err)
	}
}

func TestMigration00003DownLeavesRowCountsUnchanged(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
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

	// Revert to the 00002 schema — downTo, not a hand-counted pair of Downs.
	downTo(t, db.DB, 2)

	if indexExists(t, db, "idx_items_project_next") {
		t.Error("idx_items_project_next still present after Down")
	}
	for _, gone := range []string{"delegated_to", "sort_key", "source_item_id"} {
		if itemColumns(t, db)[gone] {
			t.Errorf("items still has column %q after Down", gone)
		}
	}
	if projectColumns(t, db)["source_item_id"] {
		t.Error("projects still has source_item_id after Down")
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across Down (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across Down (FK cascade?)", linksBefore, n)
	}
}

func TestMigration00003PreservesExistingRows(t *testing.T) {
	db := testDB(t)

	// Revert to the 00002 schema; goose.Up then re-runs 00003 (and 00004).
	downTo(t, db.DB, 2)

	// Seed rows directly against the 00002 schema.
	type snap struct {
		id, createdAt, updatedAt string
		serverSeq                int64
	}
	var want []snap
	for i, id := range []string{"i-a", "i-b", "i-c"} {
		ua := cHLC(syncBaseMS()+int64(i), 0)
		if _, err := db.Exec(
			`INSERT INTO items (id, title, note, status, project_id, completed_at, created_at, updated_at, deleted_at, server_seq)
			 VALUES (?, 'seed', '', 'inbox', NULL, NULL, ?, ?, NULL, ?)`,
			id, ua, ua, int64(100+i)); err != nil {
			t.Fatal(err)
		}
		want = append(want, snap{id, ua, ua, int64(100 + i)})
	}
	for i, id := range []string{"p-a", "p-b"} {
		ua := cHLC(syncBaseMS()+int64(10+i), 0)
		if _, err := db.Exec(
			`INSERT INTO projects (id, title, outcome, status, completed_at, created_at, updated_at, deleted_at, server_seq)
			 VALUES (?, 'seed', '', 'active', NULL, ?, ?, NULL, ?)`,
			id, ua, ua, int64(200+i)); err != nil {
			t.Fatal(err)
		}
		want = append(want, snap{id, ua, ua, int64(200 + i)})
	}
	// The counter must reflect the seeded rows' server_seq before Up — exactly
	// the invariant every real write maintains (nextSeq always bumps the
	// counter before assigning it). Left inconsistent, 00005's self-correcting
	// `max(value, MAX(items.server_seq))` statement (unconditional, and no
	// part of this fixture has a due_date to migrate) would raise the counter
	// to match these rows' seq — a false positive that has nothing to do with
	// 00003.
	if _, err := db.Exec(`UPDATE counters SET value = 201 WHERE name = 'server_seq'`); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00003: %v", err)
	}

	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00003+00004+00005: %d -> %d", counterBefore, got)
	}
	for _, w := range want {
		table := "items"
		if strings.HasPrefix(w.id, "p-") {
			table = "projects"
		}
		var gotCreated, gotUpdated string
		var gotSeq int64
		var gotDeleted sql.NullString
		if err := db.QueryRow(
			`SELECT created_at, updated_at, deleted_at, server_seq FROM `+table+` WHERE id = ?`, w.id).
			Scan(&gotCreated, &gotUpdated, &gotDeleted, &gotSeq); err != nil {
			t.Fatal(err)
		}
		if gotCreated != w.createdAt || gotUpdated != w.updatedAt || gotSeq != w.serverSeq || gotDeleted.Valid {
			t.Errorf("%s row mutated by 00003: created=%q updated=%q seq=%d deleted=%v",
				w.id, gotCreated, gotUpdated, gotSeq, gotDeleted)
		}
	}
	// New columns are the declared defaults.
	var dt string
	var sk float64
	var sid sql.NullString
	if err := db.QueryRow(
		`SELECT delegated_to, sort_key, source_item_id FROM items WHERE id = 'i-a'`).Scan(&dt, &sk, &sid); err != nil {
		t.Fatal(err)
	}
	if dt != "" || sk != 0.0 || sid.Valid {
		t.Errorf("backfilled defaults wrong: delegated_to=%q sort_key=%v source_item_id=%v", dt, sk, sid)
	}
}

func TestMigration00003DoesNotBumpCounter(t *testing.T) {
	db := testDB(t)
	before := counterValue(t, db)
	// Revert to the 00002 schema, so goose.Up re-runs 00003 (and 00004).
	downTo(t, db.DB, 2)
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	if after := counterValue(t, db); after != before {
		t.Errorf("counter changed across a down/up of 00003: %d -> %d", before, after)
	}
}

func TestMigrationIdempotentReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "gtd.db")
	db1, err := Open(path)
	if err != nil {
		t.Fatalf("first Open: %v", err)
	}
	db1.Close()
	db2, err := Open(path)
	if err != nil {
		t.Fatalf("second Open: %v", err)
	}
	defer db2.Close()
	n := rawCount(t, db2, `SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_items_project_next'`)
	if n != 1 {
		t.Fatalf("idx_items_project_next count = %d after reopen, want 1", n)
	}
	// A re-run of 00004 would fail on ALTER ADD COLUMN; a clean reopen proves it
	// did not, and the four surviving M5/M10 columns exist exactly once. A
	// re-run of 00005's DROP COLUMN would likewise fail (there'd be no column
	// left to drop), so due_date staying gone is part of the same proof.
	cols := itemColumns(t, db2)
	for _, c := range []string{"defer_date", "rrule", "series_id", "occurrence_date"} {
		if !cols[c] {
			t.Fatalf("column %q missing after reopen", c)
		}
	}
	if cols["due_date"] {
		t.Fatal("due_date present after reopen — 00005 did not stay applied")
	}
}

// --- new item / project columns ----------------------------------------

func TestItemCreateRoundTripsNewColumns(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	src := "0189-source"
	in := domain.Item{Title: "delegated task", Status: domain.StatusWaitingFor,
		DelegatedTo: "Bob", SortKey: 3.5, SourceItemID: &src}
	created, err := items.Create(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	got, err := items.Get(ctx, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.DelegatedTo != "Bob" || got.SortKey != 3.5 || got.SourceItemID == nil || *got.SourceItemID != src {
		t.Fatalf("round trip lost data: %+v", got)
	}
}

func TestItemUpdatePatchesEachNewColumn(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	it := mustItem(t, items, "task")

	who := "Alice"
	u1, err := items.Update(ctx, it.Id, ItemPatch{DelegatedTo: &who})
	if err != nil {
		t.Fatal(err)
	}
	if u1.DelegatedTo != "Alice" || u1.SortKey != 0 || u1.SourceItemID != nil {
		t.Fatalf("delegated_to patch touched other columns: %+v", u1)
	}
	if u1.ServerSeq <= it.ServerSeq || u1.UpdatedAt <= it.UpdatedAt {
		t.Fatalf("patch did not bump server_seq/updated_at")
	}

	key := 7.25
	u2, err := items.Update(ctx, it.Id, ItemPatch{SortKey: &key})
	if err != nil {
		t.Fatal(err)
	}
	if u2.SortKey != 7.25 || u2.DelegatedTo != "Alice" {
		t.Fatalf("sort_key patch wrong or clobbered delegated_to: %+v", u2)
	}
	if u2.ServerSeq <= u1.ServerSeq {
		t.Fatalf("sort_key patch did not bump server_seq")
	}

	src := "0189-src"
	u3, err := items.Update(ctx, it.Id, ItemPatch{SourceItemID: &src})
	if err != nil {
		t.Fatal(err)
	}
	if u3.SourceItemID == nil || *u3.SourceItemID != src || u3.SortKey != 7.25 || u3.DelegatedTo != "Alice" {
		t.Fatalf("source_item_id patch wrong or clobbered: %+v", u3)
	}
}

func TestItemUpdateClearSourceItemID(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	src := "0189-src"
	it, err := items.Create(ctx, domain.Item{Title: "x", SourceItemID: &src})
	if err != nil {
		t.Fatal(err)
	}
	u, err := items.Update(ctx, it.Id, ItemPatch{ClearSourceItemID: true})
	if err != nil {
		t.Fatal(err)
	}
	if u.SourceItemID != nil {
		t.Fatalf("ClearSourceItemID left %v", *u.SourceItemID)
	}
	var raw sql.NullString
	if err := db.QueryRow(`SELECT source_item_id FROM items WHERE id = ?`, it.Id).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if raw.Valid {
		t.Fatalf("source_item_id column not NULL: %q", raw.String)
	}
}

func TestItemFilterUnchanged(t *testing.T) {
	// Guard: M4 adds no ItemFilter field. Behaviour must match M1.
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)

	p, _ := projects.Create(ctx, domain.Project{Title: "P"})
	next := domain.StatusNextAction
	a := mustItem(t, items, "a")
	if _, err := items.Update(ctx, a.Id, ItemPatch{Status: &next}); err != nil {
		t.Fatal(err)
	}
	mustItem(t, items, "b") // stays inbox
	child, _ := items.Create(ctx, domain.Item{Title: "c", ProjectID: &p.Id})

	byStatus, err := items.List(ctx, ItemFilter{Status: &next})
	if err != nil {
		t.Fatal(err)
	}
	if len(byStatus) != 1 || byStatus[0].Id != a.Id {
		t.Fatalf("Status filter = %+v, want [a]", byStatus)
	}
	byProject, err := items.List(ctx, ItemFilter{ProjectID: &p.Id})
	if err != nil {
		t.Fatal(err)
	}
	if len(byProject) != 1 || byProject[0].Id != child.Id {
		t.Fatalf("ProjectID filter = %+v, want [c]", byProject)
	}
}

func TestProjectListItemsOrderedBySortKey(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)
	p, _ := projects.Create(ctx, domain.Project{Title: "P"})

	// keys 3, 1, 2, 1 — the two 1s differ by created_at (a1 created before a4).
	a1, _ := items.Create(ctx, domain.Item{Title: "a1", ProjectID: &p.Id, SortKey: 3})
	a2, _ := items.Create(ctx, domain.Item{Title: "a2", ProjectID: &p.Id, SortKey: 1})
	a3, _ := items.Create(ctx, domain.Item{Title: "a3", ProjectID: &p.Id, SortKey: 2})
	a4, _ := items.Create(ctx, domain.Item{Title: "a4", ProjectID: &p.Id, SortKey: 1})

	got, err := projects.ListItems(ctx, p.Id)
	if err != nil {
		t.Fatal(err)
	}
	var gotIDs []string
	for _, it := range got {
		gotIDs = append(gotIDs, it.Id)
	}
	want := []string{a2.Id, a4.Id, a3.Id, a1.Id}
	for i := range want {
		if gotIDs[i] != want[i] {
			t.Fatalf("ListItems order = %v, want %v (a2,a4,a3,a1)", gotIDs, want)
		}
	}

	// Same order as domain.ActionLess over the same rows.
	byDomain := make([]domain.Item, len(got))
	copy(byDomain, got)
	for i := 1; i < len(byDomain); i++ {
		if domain.ActionLess(byDomain[i], byDomain[i-1]) {
			t.Fatalf("ListItems disagrees with domain.ActionLess at %d", i)
		}
	}
}

func TestSourceItemIDIsNotAForeignKey(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	projects := NewProjectStore(db)

	ghost := "0189-never-existed"
	if _, err := items.Create(ctx, domain.Item{Title: "spawned", SourceItemID: &ghost}); err != nil {
		t.Fatalf("item with dangling source_item_id rejected: %v", err)
	}
	if _, err := projects.Create(ctx, domain.Project{Title: "spawned", SourceItemID: &ghost}); err != nil {
		t.Fatalf("project with dangling source_item_id rejected: %v", err)
	}
}

func TestSourceItemIDSurvivesSourceTombstone(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	source := mustItem(t, items, "source note")
	spawned, err := items.Create(ctx, domain.Item{Title: "spawned", SourceItemID: &source.Id})
	if err != nil {
		t.Fatal(err)
	}
	var seqBefore int64
	if err := db.QueryRow(`SELECT server_seq FROM items WHERE id = ?`, spawned.Id).Scan(&seqBefore); err != nil {
		t.Fatal(err)
	}

	if err := items.SoftDelete(ctx, source.Id); err != nil {
		t.Fatal(err)
	}

	var sid sql.NullString
	var seqAfter int64
	if err := db.QueryRow(`SELECT source_item_id, server_seq FROM items WHERE id = ?`, spawned.Id).
		Scan(&sid, &seqAfter); err != nil {
		t.Fatal(err)
	}
	if !sid.Valid || sid.String != source.Id {
		t.Fatalf("spawned source_item_id = %v, want %s (untouched)", sid, source.Id)
	}
	if seqAfter != seqBefore {
		t.Fatalf("spawned row server_seq bumped by source tombstone: %d -> %d", seqBefore, seqAfter)
	}
}

// --- Apply --------------------------------------------------------------

func applyItemRow(id string, ua string, mut func(*domain.Item)) Change {
	it := &domain.Item{Id: id, Title: "t", Status: domain.StatusNextAction, CreatedAt: ua, UpdatedAt: ua}
	mut(it)
	return Change{Kind: KindItem, Item: it}
}

func TestApplyItemUpdatesEveryNewColumn(t *testing.T) {
	ctx := context.Background()
	db, _ := newSyncStore(t)

	mustApply(t, db, applyItemRow("X", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {}))
	src := "0189-src"
	mustApply(t, db, applyItemRow("X", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {
		it.DelegatedTo = "Bob"
		it.SortKey = 4.5
		it.SourceItemID = &src
		it.Status = domain.StatusWaitingFor
	}))

	var dt string
	var sk float64
	var sid sql.NullString
	if err := db.QueryRowContext(ctx,
		`SELECT delegated_to, sort_key, source_item_id FROM items WHERE id = 'X'`).Scan(&dt, &sk, &sid); err != nil {
		t.Fatal(err)
	}
	if dt != "Bob" || sk != 4.5 || !sid.Valid || sid.String != src {
		t.Fatalf("Apply UPDATE dropped a new column: delegated_to=%q sort_key=%v source_item_id=%v", dt, sk, sid)
	}
}

func TestApplyProjectUpdatesSourceItemID(t *testing.T) {
	ctx := context.Background()
	db, _ := newSyncStore(t)

	proj := func(ua string, sid *string) Change {
		return Change{Kind: KindProject, Project: &domain.Project{
			Id: "P", Title: "P", Status: domain.ProjectActive, CreatedAt: ua, UpdatedAt: ua, SourceItemID: sid,
		}}
	}
	mustApply(t, db, proj(cHLC(syncBaseMS()+1, 0), nil))
	src := "0189-src"
	mustApply(t, db, proj(cHLC(syncBaseMS()+2, 0), &src))

	var got sql.NullString
	if err := db.QueryRowContext(ctx, `SELECT source_item_id FROM projects WHERE id = 'P'`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if !got.Valid || got.String != src {
		t.Fatalf("project source_item_id = %v, want %s", got, src)
	}
}

func TestApplyRejectsOverlongDelegatedTo(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		applyItemRow("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.DelegatedTo = strings.Repeat("z", 201) }),
		applyItemRow("good", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
	)
	assertRejected(t, res, "bad", "invalid")
	assertApplied(t, res, "good")
	if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
		t.Fatalf("over-long delegated_to row was written")
	}
}

func TestApplyRejectsNonFiniteSortKey(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		applyItemRow("inf", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.SortKey = math.Inf(1) }),
	)
	assertRejected(t, res, "inf", "invalid")
	if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'inf'`) != 0 {
		t.Fatalf("non-finite sort_key row was written")
	}
}

func TestApplyDoesNotCheckSourceItemIDParent(t *testing.T) {
	db, _ := newSyncStore(t)
	ghost := "0189-never-seen"
	res := mustApply(t, db,
		applyItemRow("spawned", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.SourceItemID = &ghost }),
	)
	assertApplied(t, res, "spawned")
	for _, r := range res.Rejected {
		if r.ID == "spawned" {
			t.Fatalf("spawned rejected %q — source_item_id must not be a parent check", r.Reason)
		}
	}
}

func TestApplyDependencySortsDecompositionBatch(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := func(n int64) string { return cHLC(syncBaseMS()+n, 0) }
	src := "S"

	childBeforeProject := applyItemRow("child", ua(3), func(it *domain.Item) {
		pid := "P"
		it.ProjectID = &pid
		it.SourceItemID = &src
	})
	project := Change{Kind: KindProject, Project: &domain.Project{
		Id: "P", Title: "P", Status: domain.ProjectActive, CreatedAt: ua(2), UpdatedAt: ua(2), SourceItemID: &src,
	}}
	sourceTrash := applyItemRow("S", ua(1), func(it *domain.Item) { it.Status = domain.StatusTrash })

	res := mustApply(t, db, childBeforeProject, project, sourceTrash)

	for _, r := range res.Rejected {
		t.Fatalf("row %s rejected %q — dependency sort should have ordered the batch", r.ID, r.Reason)
	}
	if len(res.Applied) != 3 {
		t.Fatalf("applied %d rows, want 3", len(res.Applied))
	}
	seqs := map[int64]bool{}
	for _, id := range []string{"child", "P", "S"} {
		table := "items"
		if id == "P" {
			table = "projects"
		}
		var s int64
		if err := db.QueryRow(`SELECT server_seq FROM `+table+` WHERE id = ?`, id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		if seqs[s] {
			t.Fatalf("row %s reused server_seq %d", id, s)
		}
		seqs[s] = true
	}
}

func TestApplyIdempotentRepushOfDecomposition(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := func(n int64) string { return cHLC(syncBaseMS()+n, 0) }
	src := "S"
	batch := []Change{
		{Kind: KindProject, Project: &domain.Project{Id: "P", Title: "P", Status: domain.ProjectActive,
			CreatedAt: ua(2), UpdatedAt: ua(2), SourceItemID: &src}},
		applyItemRow("child", ua(3), func(it *domain.Item) {
			pid := "P"
			it.ProjectID = &pid
			it.SourceItemID = &src
		}),
		applyItemRow("S", ua(1), func(it *domain.Item) { it.Status = domain.StatusTrash }),
	}
	mustApply(t, db, batch...)
	counterAfterFirst := counterValue(t, db)

	res := mustApply(t, db, batch...)
	if len(res.Applied) != 0 {
		t.Fatalf("re-push applied %d rows, want 0", len(res.Applied))
	}
	for _, r := range res.Rejected {
		if r.Reason != "duplicate" {
			t.Fatalf("re-push reason %q, want duplicate", r.Reason)
		}
	}
	if counterValue(t, db) != counterAfterFirst {
		t.Fatalf("counter moved on idempotent re-push: %d -> %d", counterAfterFirst, counterValue(t, db))
	}
}

func TestApplyMissingNewFieldsDecodeToZero(t *testing.T) {
	ctx := context.Background()
	db, _ := newSyncStore(t)
	// A v1 client's row: the three M4 fields are Go zero values.
	mustApply(t, db, applyItemRow("v1row", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {}))

	var dt string
	var sk float64
	var sid sql.NullString
	if err := db.QueryRowContext(ctx,
		`SELECT delegated_to, sort_key, source_item_id FROM items WHERE id = 'v1row'`).Scan(&dt, &sk, &sid); err != nil {
		t.Fatal(err)
	}
	if dt != "" || sk != 0.0 || sid.Valid {
		t.Fatalf("zero-value M4 fields stored as %q / %v / %v, want ''/0/NULL", dt, sk, sid)
	}
}

func assertRejected(t *testing.T, res ApplyResult, id, reason string) {
	t.Helper()
	for _, r := range res.Rejected {
		if r.ID == id {
			if r.Reason != reason {
				t.Fatalf("row %s rejected %q, want %q", id, r.Reason, reason)
			}
			return
		}
	}
	t.Fatalf("row %s not rejected (want %q)", id, reason)
}

func assertApplied(t *testing.T, res ApplyResult, id string) {
	t.Helper()
	for _, c := range res.Applied {
		if c.ID() == id {
			return
		}
	}
	t.Fatalf("row %s not applied", id)
}
