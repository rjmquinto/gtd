package store

import (
	"context"
	"database/sql"
	"reflect"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00006 (M17: occurrence_minutes) -----------------------------

// atV5 opens a fresh store at head (so 00006 is embedded and known to goose)
// then reverts to the 00005 schema, where occurrence_minutes does not yet
// exist, so a test can seed a row exactly the way a pre-M17 server would have
// stored it.
func atV5(t *testing.T) *DB {
	t.Helper()
	db := testDB(t)
	downTo(t, db.DB, 5)
	return db
}

// S1: fresh DB at head has the column, INTEGER, nullable, no default; projects
// does not; and no alternative name for the same idea ever landed.
func TestMigration00006Up(t *testing.T) {
	db := testDB(t)
	ic := itemColumns(t, db)
	if !ic["occurrence_minutes"] {
		t.Fatal("items missing column occurrence_minutes at head")
	}
	for _, unwanted := range []string{"occurrence_end", "duration", "occurrence_end_time"} {
		if ic[unwanted] {
			t.Errorf("items has column %q — the design stores a duration, not an end datetime", unwanted)
		}
	}
	pc := projectColumns(t, db)
	if pc["occurrence_minutes"] {
		t.Error("projects has occurrence_minutes — dates are items only")
	}

	rows, err := db.Query(`PRAGMA table_info(items)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var found bool
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		if name == "occurrence_minutes" {
			found = true
			if strings.ToUpper(typ) != "INTEGER" || notNull != 0 || dflt.Valid {
				t.Errorf("occurrence_minutes: type=%q notNull=%d default=%v, want nullable INTEGER with no default", typ, notNull, dflt)
			}
		}
	}
	if !found {
		t.Fatal("occurrence_minutes not present in PRAGMA table_info(items)")
	}
}

// S2: 00006 adds no index.
func TestMigration00006AddsNoIndex(t *testing.T) {
	db := testDB(t)
	// Measure at 00006 itself, not at head: a later migration may add its
	// own index (00008 does), which says nothing about 00006.
	downTo(t, db.DB, 6)
	after := indexNames(t, db)

	downTo(t, db.DB, 5) // revert 00006
	before := indexNames(t, db)

	if strings.Join(before, ",") != strings.Join(after, ",") {
		t.Errorf("00006 changed the index set: %v -> %v", before, after)
	}
}

// S3: extends TestDateColumnsHaveNoCheckConstraints — the guard that also
// makes the Down possible.
func TestOccurrenceMinutesHasNoCheckConstraint(t *testing.T) {
	ddl := strings.ToUpper(itemsDDL(t, testDB(t)))
	for _, i := range allIndexes(ddl, "CHECK") {
		clause := ddl[i:min(len(ddl), i+120)]
		if strings.Contains(clause, "OCCURRENCE_MINUTES") {
			t.Errorf("a CHECK constraint references OCCURRENCE_MINUTES:\n%s", clause)
		}
	}
}

// S4: seeded rows at schema 5 survive the Up byte-identical apart from the
// new column, which is NULL on every row; the counter is unmoved.
func TestMigration00006PreservesExistingRows(t *testing.T) {
	db := atV5(t)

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
	counterBefore := counterValue(t, db)

	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatalf("goose Up 00006: %v", err)
	}

	if got := counterValue(t, db); got != counterBefore {
		t.Errorf("counters.server_seq changed across 00006: %d -> %d", counterBefore, got)
	}
	for _, w := range want {
		var gotCreated, gotUpdated, gotStatus string
		var gotSeq int64
		var gotDeleted, gotMinutes sql.NullString
		if err := db.QueryRow(
			`SELECT created_at, updated_at, deleted_at, status, server_seq, occurrence_minutes FROM items WHERE id = ?`, w.id).
			Scan(&gotCreated, &gotUpdated, &gotDeleted, &gotStatus, &gotSeq, &gotMinutes); err != nil {
			t.Fatal(err)
		}
		if gotCreated != w.createdAt || gotUpdated != w.updatedAt || gotSeq != w.serverSeq || gotDeleted.Valid || gotStatus != "inbox" {
			t.Errorf("%s row mutated by 00006: created=%q updated=%q seq=%d deleted=%v status=%q",
				w.id, gotCreated, gotUpdated, gotSeq, gotDeleted, gotStatus)
		}
		if gotMinutes.Valid {
			t.Errorf("%s: occurrence_minutes not NULL after Up: %v", w.id, gotMinutes)
		}
	}
}

// S5: the anti-cascade row-count test, items AND item_contexts, across both
// Up and Down.
func TestMigration00006DoesNotCascade(t *testing.T) {
	ctx := context.Background()
	db := testDB(t) // already at head, through 00006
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

	downTo(t, db.DB, 5) // revert 00006
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across 00006's Down (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across 00006's Down (FK cascade?)", linksBefore, n)
	}

	if err := goose.Up(db.DB, "migrations"); err != nil { // re-apply 00006
		t.Fatal(err)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items`); n != itemsBefore {
		t.Errorf("items row count %d -> %d across 00006's Up (rebuild/cascade?)", itemsBefore, n)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts`); n != linksBefore {
		t.Errorf("item_contexts row count %d -> %d across 00006's Up (FK cascade?)", linksBefore, n)
	}
}

// S6: down-then-up is stable; the column comes back and is NULL on every row.
func TestMigration00006DownThenUpIsStable(t *testing.T) {
	db := testDB(t) // head, through 00006
	mustItem(t, NewItemStore(db), "a")

	downTo(t, db.DB, 5)
	if itemColumns(t, db)["occurrence_minutes"] {
		t.Fatal("occurrence_minutes still present after Down")
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	if !itemColumns(t, db)["occurrence_minutes"] {
		t.Fatal("occurrence_minutes not restored by the second Up")
	}
	rows, err := db.Query(`SELECT occurrence_minutes FROM items`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var v sql.NullInt64
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		if v.Valid {
			t.Errorf("occurrence_minutes not NULL after Down-then-Up: %v", v)
		}
	}
}

// --- store round-trips -------------------------------------------------

// S7: Create with 90; Get; Update to 1439; Get. A missed scanItem binding
// silently drops the field — this is the guard.
func TestItemCreateAndUpdateRoundTripOccurrenceMinutes(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)

	created, err := items.Create(ctx, domain.Item{Title: "with an end", OccurrenceMinutes: intp(90)})
	if err != nil {
		t.Fatal(err)
	}
	got, err := items.Get(ctx, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.OccurrenceMinutes == nil || *got.OccurrenceMinutes != 90 {
		t.Fatalf("OccurrenceMinutes after Create+Get = %v, want 90", got.OccurrenceMinutes)
	}

	if _, err := items.Update(ctx, created.Id, ItemPatch{OccurrenceMinutes: intp(1439)}); err != nil {
		t.Fatal(err)
	}
	got, err = items.Get(ctx, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.OccurrenceMinutes == nil || *got.OccurrenceMinutes != 1439 {
		t.Fatalf("OccurrenceMinutes after Update+Get = %v, want 1439", got.OccurrenceMinutes)
	}
}

// S8: ClearOccurrenceMinutes clears the column and leaves the other three
// scheduling fields untouched, with one fresh server_seq.
func TestItemPatchClearsOccurrenceMinutes(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	sp := func(s string) *string { return &s }
	series := newUUID()

	it, err := items.Create(ctx, domain.Item{Title: "r", Status: domain.StatusNextAction,
		Rrule: sp("AFTER=14;UNIT=DAY"), SeriesID: &series, OccurrenceDate: sp(m5Occ),
		OccurrenceMinutes: intp(90)})
	if err != nil {
		t.Fatal(err)
	}
	prevSeq := it.ServerSeq
	out, err := items.Update(ctx, it.Id, ItemPatch{ClearOccurrenceMinutes: true})
	if err != nil {
		t.Fatal(err)
	}
	if out.OccurrenceMinutes != nil {
		t.Fatalf("occurrence_minutes not cleared: %+v", out)
	}
	if !eqStr(out.Rrule, "AFTER=14;UNIT=DAY") || !eqStr(out.SeriesID, series) || !eqStr(out.OccurrenceDate, m5Occ) {
		t.Fatalf("ClearOccurrenceMinutes must not touch rrule / series_id / occurrence_date: %+v", out)
	}
	if out.ServerSeq <= prevSeq {
		t.Fatalf("server_seq not advanced: %d -> %d", prevSeq, out.ServerSeq)
	}
}

// --- Apply ------------------------------------------------------------

// S10: an out-of-range occurrence_minutes is a per-row invalid, nil error,
// nothing stored, every other row in the batch applied.
func TestApplyRejectsAnOutOfRangeOccurrenceMinutes(t *testing.T) {
	for _, n := range []int{0, 1440, -1} {
		db, _ := newSyncStore(t)
		res := mustApply(t, db,
			m5Row("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.OccurrenceMinutes = intp(n) }),
			m5Row("good", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
		)
		assertRejected(t, res, "bad", "invalid")
		assertApplied(t, res, "good")
		if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
			t.Fatalf("minutes=%d: rejected row was written", n)
		}
	}
}

// S11: occurrence_minutes with no occurrence_date is legal and inert (U8).
func TestApplyAcceptsOccurrenceMinutesWithNoOccurrenceDate(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		m5Row("orphan", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.OccurrenceMinutes = intp(60) }),
	)
	assertApplied(t, res, "orphan")
	var om sql.NullInt64
	var occ sql.NullString
	if err := db.QueryRow(`SELECT occurrence_minutes, occurrence_date FROM items WHERE id = 'orphan'`).
		Scan(&om, &occ); err != nil {
		t.Fatal(err)
	}
	if !om.Valid || om.Int64 != 60 || occ.Valid {
		t.Fatalf("orphan row = minutes:%v occurrence:%v, want 60/NULL", om, occ)
	}
}

// S12: a row whose OccurrenceMinutes is unset (the Go zero value for a
// pointer) — the store-layer stand-in for a pre-M17 client's JSON omitting the
// key — applies with the column NULL and every other column intact.
func TestApplyAcceptsARowWithNoOccurrenceMinutesKey(t *testing.T) {
	db, _ := newSyncStore(t)
	res := mustApply(t, db,
		m5Row("plain", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.Title = "still here" }),
	)
	assertApplied(t, res, "plain")
	var title string
	var om sql.NullInt64
	if err := db.QueryRow(`SELECT title, occurrence_minutes FROM items WHERE id = 'plain'`).
		Scan(&title, &om); err != nil {
		t.Fatal(err)
	}
	if title != "still here" || om.Valid {
		t.Fatalf("row = title:%q minutes:%v, want title intact and minutes NULL", title, om)
	}
}

// S15: ItemFilter still has no date field of any kind, including a length or
// duration field.
func TestItemFilterStillHasNoDateFields(t *testing.T) {
	typ := reflect.TypeOf(ItemFilter{})
	for i := 0; i < typ.NumField(); i++ {
		name := typ.Field(i).Name
		for _, bad := range []string{"Occurrence", "Defer", "Rrule", "RRule", "Series", "Minutes", "Duration"} {
			if strings.Contains(name, bad) {
				t.Fatalf("ItemFilter has field %s — the server never filters by date, series, mode or length", name)
			}
		}
	}
}

// S16: ItemPatch's reflection pin: OccurrenceMinutes and ClearOccurrenceMinutes
// present, DueDate/ClearDueDate still absent.
func TestItemPatchHasTheMinutesClearFlag(t *testing.T) {
	typ := reflect.TypeOf(ItemPatch{})
	names := make(map[string]bool, typ.NumField())
	for i := 0; i < typ.NumField(); i++ {
		names[typ.Field(i).Name] = true
	}
	if names["DueDate"] || names["ClearDueDate"] {
		t.Fatalf("ItemPatch still has a due-date field: %+v", names)
	}
	if !names["OccurrenceMinutes"] || !names["ClearOccurrenceMinutes"] {
		t.Fatal("ItemPatch is missing OccurrenceMinutes / ClearOccurrenceMinutes")
	}
}
