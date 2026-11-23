package store

import (
	"context"
	"database/sql"
	"reflect"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
)

const m5Occ = "2026-03-09T14:00"

func newUUID() string { return ids.NewID() }

func indexNames(t *testing.T, db *DB) []string {
	t.Helper()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		out = append(out, n)
	}
	return out
}

func itemsDDL(t *testing.T, db *DB) string {
	t.Helper()
	var ddl string
	if err := db.QueryRow(
		`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'`).Scan(&ddl); err != nil {
		t.Fatal(err)
	}
	return ddl
}

// --- migration 00004 ----------------------------------------------------

func TestMigration00004Up(t *testing.T) {
	db := testDB(t)
	// 00005 (M10) drops due_date, so checking its presence needs the schema as
	// 00004 left it, not the head schema.
	downTo(t, db.DB, 4)
	ic := itemColumns(t, db)
	for _, want := range []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"} {
		if !ic[want] {
			t.Errorf("items missing column %q after 00004", want)
		}
	}
	if ic["recurrence_mode"] {
		t.Errorf("items has a recurrence_mode column — the mode lives in the rrule string")
	}
	pc := projectColumns(t, db)
	for _, unwanted := range []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"} {
		if pc[unwanted] {
			t.Errorf("projects has column %q — M5 dates are items only", unwanted)
		}
	}
	// All five are nullable TEXT.
	rows, err := db.Query(`PRAGMA table_info(items)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := map[string]bool{"defer_date": true, "due_date": true, "rrule": true, "series_id": true, "occurrence_date": true}
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		if want[name] {
			if strings.ToUpper(typ) != "TEXT" || notNull != 0 || dflt.Valid {
				t.Errorf("column %q: type=%q notNull=%d default=%v, want nullable TEXT with no default", name, typ, notNull, dflt)
			}
		}
	}
}

func TestMigration00004AddsNoIndex(t *testing.T) {
	db := testDB(t)
	// Measure at 00004 itself, not at head: a later migration may add its
	// own index (00008 does), which says nothing about 00004.
	downTo(t, db.DB, 4)
	after := indexNames(t, db)

	downTo(t, db.DB, 3) // revert 00004
	before := indexNames(t, db)

	if strings.Join(before, ",") != strings.Join(after, ",") {
		t.Errorf("00004 changed the index set: %v -> %v", before, after)
	}
}

func TestMigration00004DownPermutedOrder(t *testing.T) {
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

	// Revert 00004 via the helper, not a hand-counted goose.Down.
	downTo(t, db.DB, 3)
	for _, gone := range []string{"defer_date", "due_date", "rrule", "series_id", "occurrence_date"} {
		if itemColumns(t, db)[gone] {
			t.Errorf("items still has column %q after Down", gone)
		}
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across Down (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across Down (FK cascade?)", linksBefore, n)
	}
}

func TestMigration00004DownOrderIsNotLoadBearing(t *testing.T) {
	db := testDB(t)
	// due_date no longer exists at head — 00005 (M10) already dropped it — so
	// the permutation covers the four remaining M5 columns. No index
	// references any of them, so they still drop in any order.
	perm := []string{"defer_date", "rrule", "occurrence_date", "series_id"}
	for _, col := range perm {
		if _, err := db.Exec(`ALTER TABLE items DROP COLUMN ` + col); err != nil {
			t.Fatalf("dropping %q out of file order failed: %v", col, err)
		}
	}
	for _, gone := range perm {
		if itemColumns(t, db)[gone] {
			t.Errorf("column %q survived a permuted drop", gone)
		}
	}
}

func TestMigration00004PreservesExistingRows(t *testing.T) {
	db := testDB(t)
	downTo(t, db.DB, 3) // now at the 00003 schema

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
	// The counter must reflect the seeded rows' server_seq before Up, matching
	// the invariant every real write maintains — otherwise 00005's
	// unconditional, self-correcting `max(value, MAX(items.server_seq))`
	// statement raises the counter to match these rows regardless of whether
	// anything was actually due-date-migrated.
	if _, err := db.Exec(`UPDATE counters SET value = 201 WHERE name = 'server_seq'`); err != nil {
		t.Fatal(err)
	}
	counterBefore := counterValue(t, db)

	// Re-applies TWO migrations on the way back up: 00004 (adds the five
	// columns) and 00005 (M10's migrate-then-drop of due_date). It only
	// passes because these fixture rows carry no due_date at all — they were
	// inserted directly at the 00003 schema, before the column existed — so
	// 00005's migrating UPDATE matches zero of them. Made explicit here
	// rather than left as an accident of the fixture.
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00004+00005: %v", err)
	}

	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00004+00005: %d -> %d", counterBefore, got)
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
			t.Errorf("%s row mutated by 00004: created=%q updated=%q seq=%d deleted=%v",
				w.id, gotCreated, gotUpdated, gotSeq, gotDeleted)
		}
	}
	var dd, rr, si, od sql.NullString
	if err := db.QueryRow(
		`SELECT defer_date, rrule, series_id, occurrence_date FROM items WHERE id = 'i-a'`).
		Scan(&dd, &rr, &si, &od); err != nil {
		t.Fatal(err)
	}
	if dd.Valid || rr.Valid || si.Valid || od.Valid {
		t.Errorf("new columns not NULL after backfill: %v %v %v %v", dd, rr, si, od)
	}
}

func TestMigration00004DoesNotBumpCounter(t *testing.T) {
	db := testDB(t)
	before := counterValue(t, db)
	downTo(t, db.DB, 3)
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	if after := counterValue(t, db); after != before {
		t.Errorf("counter changed across a down/up of 00004: %d -> %d", before, after)
	}
}

func TestDateColumnsHaveNoCheckConstraints(t *testing.T) {
	ddl := strings.ToUpper(itemsDDL(t, testDB(t)))
	// The table keeps its 00002 CHECKs (title length, status enum); the point is
	// that none of the five M5/M10/M17 columns is CHECK-guarded — ValidateItemDates
	// is. due_date no longer exists at head.
	for _, col := range []string{"DEFER_DATE", "RRULE", "SERIES_ID", "OCCURRENCE_DATE", "OCCURRENCE_MINUTES"} {
		for _, i := range allIndexes(ddl, "CHECK") {
			clause := ddl[i:min(len(ddl), i+120)]
			if strings.Contains(clause, col) {
				t.Errorf("a CHECK constraint references %q:\n%s", col, clause)
			}
		}
	}
}

func allIndexes(s, sub string) []int {
	var out []int
	for i := 0; ; {
		j := strings.Index(s[i:], sub)
		if j < 0 {
			return out
		}
		out = append(out, i+j)
		i += j + len(sub)
	}
}

// --- store round-trips -------------------------------------------------

func TestItemCreateRoundTripsDateColumns(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	sp := func(s string) *string { return &s }
	ip := func(n int) *int { return &n }
	series := newUUID()
	rows := []struct {
		name string
		in   domain.Item
	}{
		{"all set", domain.Item{Title: "recurring", Status: domain.StatusNextAction,
			DeferDate: sp("2026-03-06"),
			Rrule:     sp("FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU"), SeriesID: &series, OccurrenceDate: sp(m5Occ),
			OccurrenceMinutes: ip(90)}},
		{"missing fields decode to null", domain.Item{Title: "plain", Status: domain.StatusInbox}},
	}
	for _, rc := range rows {
		created, err := items.Create(ctx, rc.in)
		if err != nil {
			t.Fatalf("%s: Create: %v", rc.name, err)
		}
		got, err := items.Get(ctx, created.Id)
		if err != nil {
			t.Fatal(err)
		}
		if !eqPtr(got.DeferDate, rc.in.DeferDate) ||
			!eqPtr(got.Rrule, rc.in.Rrule) || !eqPtr(got.SeriesID, rc.in.SeriesID) ||
			!eqPtr(got.OccurrenceDate, rc.in.OccurrenceDate) ||
			!eqIntPtr(got.OccurrenceMinutes, rc.in.OccurrenceMinutes) {
			t.Fatalf("%s: round trip lost data: %+v", rc.name, got)
		}
	}
}

func TestItemCreateRoundTripsBothRuleGrammars(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	sp := func(s string) *string { return &s }
	for _, rule := range []string{"FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU", "AFTER=14;UNIT=DAY"} {
		series := newUUID()
		created, err := items.Create(ctx, domain.Item{Title: "r", Status: domain.StatusNextAction,
			Rrule: sp(rule), SeriesID: &series, OccurrenceDate: sp(m5Occ)})
		if err != nil {
			t.Fatalf("Create %q: %v", rule, err)
		}
		got, err := items.Get(ctx, created.Id)
		if err != nil {
			t.Fatal(err)
		}
		if got.Rrule == nil || *got.Rrule != rule {
			t.Fatalf("rrule not stored verbatim: %v want %q", got.Rrule, rule)
		}
	}
}

func TestItemCreateAcceptsAllNullDates(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	created, err := items.Create(ctx, domain.Item{Title: "x"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := items.Get(ctx, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.DeferDate != nil || got.Rrule != nil || got.SeriesID != nil || got.OccurrenceDate != nil || got.OccurrenceMinutes != nil {
		t.Fatalf("expected five nils, got %+v", got)
	}
}

func TestItemUpdatePatchesEachDateColumn(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	it := mustItem(t, items, "task")
	sp := func(s string) *string { return &s }
	series := newUUID()

	steps := []struct {
		patch ItemPatch
		check func(domain.Item) bool
	}{
		{ItemPatch{DeferDate: sp("2026-03-06")}, func(i domain.Item) bool { return eqStr(i.DeferDate, "2026-03-06") }},
		{ItemPatch{OccurrenceDate: sp(m5Occ)}, func(i domain.Item) bool { return eqStr(i.OccurrenceDate, m5Occ) && eqStr(i.DeferDate, "2026-03-06") }},
		{ItemPatch{SeriesID: &series}, func(i domain.Item) bool { return eqStr(i.SeriesID, series) }},
		{ItemPatch{RRule: sp("AFTER=14;UNIT=DAY")}, func(i domain.Item) bool { return eqStr(i.Rrule, "AFTER=14;UNIT=DAY") }},
		{ItemPatch{OccurrenceMinutes: intp(90)}, func(i domain.Item) bool {
			return i.OccurrenceMinutes != nil && *i.OccurrenceMinutes == 90 && eqStr(i.Rrule, "AFTER=14;UNIT=DAY")
		}},
	}
	prevSeq, prevUA := it.ServerSeq, it.UpdatedAt
	for i, s := range steps {
		out, err := items.Update(ctx, it.Id, s.patch)
		if err != nil {
			t.Fatalf("step %d: %v", i, err)
		}
		if !s.check(out) {
			t.Fatalf("step %d: unexpected row %+v", i, out)
		}
		if out.ServerSeq <= prevSeq || out.UpdatedAt <= prevUA {
			t.Fatalf("step %d: server_seq/updated_at not advanced", i)
		}
		prevSeq, prevUA = out.ServerSeq, out.UpdatedAt
	}
}

// TestItemUpdateWritesAllFiveColumns renames and extends the pre-M17
// TestItemUpdateWritesAllFourColumns to name all five scheduling columns.
func TestItemUpdateWritesAllFiveColumns(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	it := mustItem(t, items, "task")
	sp := func(s string) *string { return &s }
	series := newUUID()

	if _, err := items.Update(ctx, it.Id, ItemPatch{
		DeferDate: sp("2026-03-06"),
		RRule:     sp("AFTER=14;UNIT=DAY"), SeriesID: &series, OccurrenceDate: sp(m5Occ),
		OccurrenceMinutes: intp(90),
	}); err != nil {
		t.Fatal(err)
	}
	var dd, rr, si, od string
	var om sql.NullInt64
	if err := db.QueryRowContext(ctx,
		`SELECT defer_date, rrule, series_id, occurrence_date, occurrence_minutes FROM items WHERE id = ?`, it.Id).
		Scan(&dd, &rr, &si, &od, &om); err != nil {
		t.Fatal(err)
	}
	if dd != "2026-03-06" || rr != "AFTER=14;UNIT=DAY" || si != series || od != m5Occ || !om.Valid || om.Int64 != 90 {
		t.Fatalf("hand-written UPDATE dropped a column: %q %q %q %q %v", dd, rr, si, od, om)
	}
}

func TestItemUpdateSwitchesRuleGrammar(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	sp := func(s string) *string { return &s }
	series := newUUID()
	it, err := items.Create(ctx, domain.Item{Title: "r", Status: domain.StatusNextAction,
		Rrule: sp("FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU"), SeriesID: &series, OccurrenceDate: sp(m5Occ)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := items.Update(ctx, it.Id, ItemPatch{RRule: sp("AFTER=14;UNIT=DAY")}); err != nil {
		t.Fatal(err)
	}
	got, _ := items.Get(ctx, it.Id)
	if got.Rrule == nil || *got.Rrule != "AFTER=14;UNIT=DAY" {
		t.Fatalf("rrule = %v, want AFTER=14;UNIT=DAY", got.Rrule)
	}
	if strings.Contains(*got.Rrule, "BYDAY") || strings.Contains(*got.Rrule, "FREQ") {
		t.Fatalf("residue of the old grammar: %q", *got.Rrule)
	}
}

func TestItemUpdateClearFlags(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	sp := func(s string) *string { return &s }
	series := newUUID()
	it, err := items.Create(ctx, domain.Item{Title: "r", Status: domain.StatusNextAction,
		DeferDate: sp("2026-03-06"),
		Rrule:     sp("AFTER=14;UNIT=DAY"), SeriesID: &series, OccurrenceDate: sp(m5Occ),
		OccurrenceMinutes: intp(90)})
	if err != nil {
		t.Fatal(err)
	}
	out, err := items.Update(ctx, it.Id, ItemPatch{ClearDeferDate: true, ClearRRule: true, ClearOccurrenceMinutes: true})
	if err != nil {
		t.Fatal(err)
	}
	if out.DeferDate != nil || out.Rrule != nil || out.OccurrenceMinutes != nil {
		t.Fatalf("clear flags left a value: %+v", out)
	}
	if !eqStr(out.SeriesID, series) || !eqStr(out.OccurrenceDate, m5Occ) {
		t.Fatalf("ClearRRule must not touch series_id / occurrence_date: %+v", out)
	}
}

// TestItemPatchClearsOccurrenceDate pins the M10 clear path: without it,
// occurrence_date is settable but never clearable — a state the UI can enter
// and never leave.
func TestItemPatchClearsOccurrenceDate(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	sp := func(s string) *string { return &s }
	series := newUUID()
	it, err := items.Create(ctx, domain.Item{Title: "one-off", Status: domain.StatusNextAction,
		Rrule: sp("AFTER=14;UNIT=DAY"), SeriesID: &series, OccurrenceDate: sp(m5Occ)})
	if err != nil {
		t.Fatal(err)
	}
	prevSeq := it.ServerSeq
	out, err := items.Update(ctx, it.Id, ItemPatch{ClearOccurrenceDate: true})
	if err != nil {
		t.Fatal(err)
	}
	if out.OccurrenceDate != nil {
		t.Fatalf("occurrence_date not cleared: %+v", out)
	}
	if !eqStr(out.Rrule, "AFTER=14;UNIT=DAY") || !eqStr(out.SeriesID, series) {
		t.Fatalf("ClearOccurrenceDate must not touch rrule / series_id: %+v", out)
	}
	if out.ServerSeq <= prevSeq {
		t.Fatalf("server_seq not advanced: %d -> %d", prevSeq, out.ServerSeq)
	}
}

// TestItemPatchHasNoDueDateFields pins the M10 struct removal by reflection.
func TestItemPatchHasNoDueDateFields(t *testing.T) {
	typ := reflect.TypeOf(ItemPatch{})
	names := make(map[string]bool, typ.NumField())
	for i := 0; i < typ.NumField(); i++ {
		names[typ.Field(i).Name] = true
	}
	if names["DueDate"] || names["ClearDueDate"] {
		t.Fatalf("ItemPatch still has a due-date field: %+v", names)
	}
	if !names["ClearOccurrenceDate"] {
		t.Fatal("ItemPatch is missing ClearOccurrenceDate")
	}
	if !names["OccurrenceMinutes"] || !names["ClearOccurrenceMinutes"] {
		t.Fatal("ItemPatch is missing OccurrenceMinutes / ClearOccurrenceMinutes")
	}
}

func TestItemFilterHasNoDateFields(t *testing.T) {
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
	child, _ := items.Create(ctx, domain.Item{Title: "c", ProjectID: &p.Id})

	byStatus, err := items.List(ctx, ItemFilter{Status: &next})
	if err != nil || len(byStatus) != 1 || byStatus[0].Id != a.Id {
		t.Fatalf("Status filter = %+v (err %v), want [a]", byStatus, err)
	}
	byProject, err := items.List(ctx, ItemFilter{ProjectID: &p.Id})
	if err != nil || len(byProject) != 1 || byProject[0].Id != child.Id {
		t.Fatalf("ProjectID filter = %+v (err %v), want [c]", byProject, err)
	}
}

func TestSeriesIDIsNotAForeignKey(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	ghost := newUUID()
	if _, err := items.Create(ctx, domain.Item{Title: "orphan instance", SeriesID: &ghost}); err != nil {
		t.Fatalf("item with unknown series_id rejected: %v", err)
	}
}

// --- Apply ------------------------------------------------------------

func m5Row(id, ua string, mut func(*domain.Item)) Change {
	it := &domain.Item{Id: id, Title: "t", Status: domain.StatusNextAction, CreatedAt: ua, UpdatedAt: ua}
	mut(it)
	return Change{Kind: KindItem, Item: it}
}

// TestApplyItemUpdatesEveryDateColumn is the guard for the most dangerous
// line in the M10 milestone: a stale `due_date=?` left in applyItem's
// hand-written UPDATE against the now-dropped column would be a SQL error
// inside Apply's single transaction — an HTTP 500, the whole batch rolled
// back, the outbox wedged behind the 5xx backoff. mustApply asserts a nil
// error from Apply itself; that assertion is the one that must not be
// weakened.
func TestApplyItemUpdatesEveryDateColumn(t *testing.T) {
	ctx := context.Background()
	db, _ := newSyncStore(t)
	sp := func(s string) *string { return &s }
	series := newUUID()

	mustApply(t, db, m5Row("X", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {}))
	mustApply(t, db, m5Row("X", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {
		it.DeferDate = sp("2026-03-06")
		it.Rrule = sp("FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU")
		it.SeriesID = &series
		it.OccurrenceDate = sp(m5Occ)
		it.OccurrenceMinutes = intp(90)
	}))
	var dd, rr, si, od string
	var om sql.NullInt64
	if err := db.QueryRowContext(ctx,
		`SELECT defer_date, rrule, series_id, occurrence_date, occurrence_minutes FROM items WHERE id = 'X'`).
		Scan(&dd, &rr, &si, &od, &om); err != nil {
		t.Fatal(err)
	}
	if dd != "2026-03-06" || rr != "FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU" || si != series || od != m5Occ || !om.Valid || om.Int64 != 90 {
		t.Fatalf("Apply UPDATE dropped a date column: %q %q %q %q %v", dd, rr, si, od, om)
	}
	// The change feed emits a fully-populated domain.Item (sync.go needs no change).
	cs, err := db.Changes(ctx, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, c := range cs.Changes {
		if c.Kind == KindItem && c.Item.Id == "X" {
			found = true
			if !eqStr(c.Item.Rrule, rr) || !eqStr(c.Item.OccurrenceDate, od) || !eqStr(c.Item.SeriesID, si) ||
				c.Item.OccurrenceMinutes == nil || *c.Item.OccurrenceMinutes != 90 {
				t.Fatalf("feed row missing date fields: %+v", c.Item)
			}
		}
	}
	if !found {
		t.Fatal("row X not in the feed")
	}
}

func TestApplyRejectsMalformedDate(t *testing.T) {
	sp := func(s string) *string { return &s }
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		m5Row("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.DeferDate = sp("2026-02-30") }),
		m5Row("good", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
	)
	assertRejected(t, res, "bad", "invalid")
	assertApplied(t, res, "good")
	if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
		t.Fatal("malformed-date row was written")
	}
}

func TestApplyRejectsBareDateOccurrence(t *testing.T) {
	sp := func(s string) *string { return &s }
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		m5Row("bare", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.OccurrenceDate = sp("2026-03-09") }),
	)
	assertRejected(t, res, "bare", "invalid")
}

func TestApplyRejectsMalformedRuleInEitherGrammar(t *testing.T) {
	sp := func(s string) *string { return &s }
	series := newUUID()
	for i, rule := range []string{"freq=daily", "AFTER=0;UNIT=DAY", "FREQ=MONTHLY;INTERVAL=1;BYDAY=5TU"} {
		db, _ := newSyncStore(t)
		res := mustApply(t, db,
			m5Row("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {
				it.Rrule = sp(rule)
				it.SeriesID = &series
				it.OccurrenceDate = sp(m5Occ)
			}),
			m5Row("ok", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
		)
		assertRejected(t, res, "bad", "invalid")
		assertApplied(t, res, "ok")
		if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
			t.Fatalf("case %d: bad rule %q was written", i, rule)
		}
	}
}

func TestApplyRejectsMixedGrammarRule(t *testing.T) {
	sp := func(s string) *string { return &s }
	series := newUUID()
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		m5Row("mixed", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {
			it.Rrule = sp("FREQ=DAILY;INTERVAL=1;UNIT=DAY")
			it.SeriesID = &series
			it.OccurrenceDate = sp(m5Occ)
		}),
	)
	assertRejected(t, res, "mixed", "invalid")
}

func TestApplyRejectsRRuleWithoutAnchor(t *testing.T) {
	sp := func(s string) *string { return &s }
	for _, rule := range []string{"FREQ=DAILY;INTERVAL=1", "AFTER=14;UNIT=DAY"} {
		db, _ := newSyncStore(t)
		res := mustApply(t, db,
			m5Row("noanchor", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {
				it.Rrule = sp(rule)
				it.OccurrenceDate = sp(m5Occ)
				// series_id deliberately nil
			}),
		)
		assertRejected(t, res, "noanchor", "invalid")
	}
}

func TestApplyDoesNotCheckSeriesIDParent(t *testing.T) {
	sp := func(s string) *string { return &s }
	db, _ := newSyncStore(t)
	ghost := newUUID()
	res := mustApply(t, db,
		m5Row("inst", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {
			it.Rrule = sp("AFTER=14;UNIT=DAY")
			it.SeriesID = &ghost
			it.OccurrenceDate = sp(m5Occ)
		}),
	)
	assertApplied(t, res, "inst")
	for _, r := range res.Rejected {
		if r.ID == "inst" {
			t.Fatalf("inst rejected %q — series_id must not be a parent check", r.Reason)
		}
	}
}

func TestApplyMintsNothingAndIsModeAgnostic(t *testing.T) {
	sp := func(s string) *string { return &s }
	for _, rule := range []string{"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "AFTER=14;UNIT=DAY"} {
		db, _ := newSyncStore(t)
		series := newUUID()
		res := mustApply(t, db,
			m5Row("done-instance", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) {
				it.Status = domain.StatusDone
				it.Rrule = sp(rule)
				it.SeriesID = &series
				it.OccurrenceDate = sp(m5Occ)
				it.OccurrenceMinutes = intp(90)
			}),
		)
		assertApplied(t, res, "done-instance")
		if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != 1 {
			t.Fatalf("rule %q: server wrote %d rows — it must never mint", rule, n)
		}
		if len(res.Applied) != 1 {
			t.Fatalf("rule %q: applied %d changes, want 1", rule, len(res.Applied))
		}
	}
}

// --- small helpers ---------------------------------------------------

func eqPtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func eqStr(p *string, want string) bool { return p != nil && *p == want }

func intp(n int) *int { return &n }

func eqIntPtr(a, b *int) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}
