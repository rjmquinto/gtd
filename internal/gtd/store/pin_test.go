package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
)

// --- migration 00010 (M38: the pin marker) ---------------------------------

func itemColumnInfo(t *testing.T, db *DB) map[string][3]string {
	t.Helper()
	rows, err := db.Query(`PRAGMA table_info(items)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string][3]string{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		d := "<none>"
		if dflt.Valid {
			d = dflt.String
		}
		nn := "null"
		if notNull != 0 {
			nn = "notnull"
		}
		out[name] = [3]string{strings.ToUpper(typ), nn, d}
	}
	return out
}

// pin_at is nullable TEXT with no default; pinned is INTEGER NOT NULL
// DEFAULT 0; no CHECK names either; 00010 adds no index; existing rows keep
// their sync columns; Down-then-Up is stable.
func TestMigration00010AddsThePinMarker(t *testing.T) {
	db := testDB(t)
	cols := itemColumnInfo(t, db)
	if got := cols["pin_at"]; got != [3]string{"TEXT", "null", "<none>"} {
		t.Errorf("pin_at = %v, want nullable TEXT with no default", got)
	}
	if got := cols["pinned"]; got != [3]string{"INTEGER", "notnull", "0"} {
		t.Errorf("pinned = %v, want INTEGER NOT NULL DEFAULT 0", got)
	}
	if _, ok := cols["pinned_at"]; ok {
		t.Error("items still has pinned_at")
	}
	pc := projectColumns(t, db)
	if pc["pin_at"] || pc["pinned"] {
		t.Error("projects has a pin column — pins are items only")
	}
	ddl := strings.ToUpper(itemsDDL(t, db))
	for _, i := range allIndexes(ddl, "CHECK") {
		if clause := ddl[i:min(len(ddl), i+120)]; strings.Contains(clause, "PIN_AT") || strings.Contains(clause, "PINNED") {
			t.Errorf("a CHECK constraint references the pin marker:\n%s", clause)
		}
	}

	downTo(t, db.DB, 10)
	after := indexNames(t, db)
	downTo(t, db.DB, 9)
	before := indexNames(t, db)
	if strings.Join(before, ",") != strings.Join(after, ",") {
		t.Errorf("00010 changed the index set: %v -> %v", before, after)
	}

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
	var gotSeq, pinned int64
	var pinAt sql.NullString
	if err := db.QueryRow(`SELECT updated_at, server_seq, pin_at, pinned FROM items WHERE id = 'i-a'`).
		Scan(&gotUpdated, &gotSeq, &pinAt, &pinned); err != nil {
		t.Fatal(err)
	}
	if gotUpdated != ua || gotSeq != 100 || pinAt.Valid || pinned != 0 {
		t.Errorf("row after Up: updated=%q seq=%d pin_at=%v pinned=%d, want %q/100/NULL/0", gotUpdated, gotSeq, pinAt, pinned, ua)
	}

	downTo(t, db.DB, 9)
	if c := itemColumns(t, db); c["pin_at"] || c["pinned"] {
		t.Fatal("a pin column is still present after Down")
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		t.Fatal(err)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE pin_at IS NULL AND pinned = 0`); n != 1 {
		t.Errorf("rows with an empty marker after Down-then-Up = %d, want 1", n)
	}
}

// Create and Update stamp the marker from the server clock (M38): pin_at is
// the row's own updated_at HLC, a caller-supplied PinAt is never stored, an
// unrelated patch keeps the marker, and pinned is stored as INTEGER 0/1.
func TestItemStoreServerStampsThePinMarker(t *testing.T) {
	ctx := context.Background()
	db := testDB(t)
	items := NewItemStore(db)
	bogus := cHLC(syncBaseMS(), 0)
	renamed, no := "renamed", false

	created, err := items.Create(ctx, domain.Item{Title: "pin me", Status: domain.StatusNextAction, PinAt: &bogus, Pinned: true})
	if err != nil {
		t.Fatal(err)
	}
	if !eqStr(created.PinAt, created.UpdatedAt) || !created.Pinned {
		t.Fatalf("created marker = %v/%v, want %s/true", created.PinAt, created.Pinned, created.UpdatedAt)
	}
	got, _ := items.Get(ctx, created.Id)
	if !eqStr(got.PinAt, created.UpdatedAt) || !got.Pinned {
		t.Fatalf("after Get = %v/%v", got.PinAt, got.Pinned)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE pinned = 1 AND typeof(pinned) = 'integer'`); n != 1 {
		t.Fatalf("pinned stored as INTEGER 1 on %d rows, want 1", n)
	}
	plain, _ := items.Create(ctx, domain.Item{Title: "plain", PinAt: &bogus})
	if plain.PinAt != nil || plain.Pinned {
		t.Fatalf("an unpinned create stored a marker: %v/%v", plain.PinAt, plain.Pinned)
	}

	unpinned, err := items.Update(ctx, created.Id, ItemPatch{Pinned: &no})
	if err != nil {
		t.Fatal(err)
	}
	if !eqStr(unpinned.PinAt, unpinned.UpdatedAt) || unpinned.Pinned || *unpinned.PinAt <= *created.PinAt {
		t.Fatalf("after unpin = %v/%v (updated %s)", unpinned.PinAt, unpinned.Pinned, unpinned.UpdatedAt)
	}
	if _, err := items.Update(ctx, created.Id, ItemPatch{Title: &renamed}); err != nil {
		t.Fatal(err)
	}
	if got, _ = items.Get(ctx, created.Id); !eqStr(got.PinAt, *unpinned.PinAt) || got.Pinned {
		t.Fatalf("an unrelated patch changed the marker to %v/%v", got.PinAt, got.Pinned)
	}
}

// A marker applies through sync and is stored as sent.
func TestApplyStoresThePinMarker(t *testing.T) {
	db, _ := newSyncStore(t)
	pin := cHLC(syncBaseMS(), 3)
	res := mustApply(t, db,
		m5Row("pinned", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.PinAt = &pin; it.Pinned = true }),
		m5Row("unpinned", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) { it.PinAt = &pin }),
	)
	assertApplied(t, res, "pinned")
	assertApplied(t, res, "unpinned")
	var got sql.NullString
	var pinned int64
	if err := db.QueryRow(`SELECT pin_at, pinned FROM items WHERE id = 'pinned'`).Scan(&got, &pinned); err != nil {
		t.Fatal(err)
	}
	if !got.Valid || got.String != pin || pinned != 1 {
		t.Fatalf("stored = %v/%d, want %s/1", got, pinned, pin)
	}
}

// A malformed marker is a per-row invalid: nil error, nothing stored, the
// rest of the batch applied. pinned without a pin_at is malformed too.
func TestPinMarkerRejectsMalformed(t *testing.T) {
	good := cHLC(syncBaseMS(), 0)
	type bad struct {
		at     *string
		pinned bool
	}
	sp := func(s string) *string { return &s }
	for _, b := range []bad{
		{sp(""), false},
		{sp("2026-03-09T14:00"), true},
		{sp(strings.ToLower(good)), true},
		{sp(good + "0"), false},
		{sp(good[:33]), true},
		{sp(strings.Replace(good, "-", "_", 1)), false},
		{nil, true},
	} {
		db, _ := newSyncStore(t)
		res := mustApply(t, db,
			m5Row("bad", cHLC(syncBaseMS()+1, 0), func(it *domain.Item) { it.PinAt = b.at; it.Pinned = b.pinned }),
			m5Row("good", cHLC(syncBaseMS()+2, 0), func(it *domain.Item) {}),
		)
		assertRejected(t, res, "bad", "invalid")
		assertApplied(t, res, "good")
		if rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'bad'`) != 0 {
			t.Fatalf("%+v: rejected row was written", b)
		}
	}
	for _, ok := range []bad{{nil, false}, {&good, false}, {&good, true}} {
		if err := ValidatePin(ok.at, ok.pinned); err != nil {
			t.Fatalf("%+v rejected: %v", ok, err)
		}
	}
}
