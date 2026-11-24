package store

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

const clientNode = "00000000000000C1"

func testDB(t *testing.T) *DB {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "strata.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func at(offset time.Duration, logical uint16) string {
	return hlc.HLC{Physical: time.Now().Add(offset).UnixMilli(), Logical: logical, Node: clientNode}.String()
}

func page(id, title, ua string) Change {
	return Change{Kind: KindPage, Page: &Page{ID: id, Title: title, CreatedAt: ua, UpdatedAt: ua}}
}

func block(id, pageID, text, ua string) Change {
	return Change{Kind: KindBlock, Block: &Block{ID: id, PageID: pageID, SortKey: "a0", Text: text, CreatedAt: ua, UpdatedAt: ua}}
}

func apply(t *testing.T, db *DB, cs ...Change) ApplyResult {
	t.Helper()
	res, err := db.Apply(context.Background(), cs)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	return res
}

func TestMigration00001CreatesPagesBlocksCountersMeta(t *testing.T) {
	db := testDB(t)
	for _, tbl := range []string{"pages", "blocks", "counters", "meta"} {
		var n int
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&n); err != nil || n != 1 {
			t.Errorf("table %s missing", tbl)
		}
	}
	var node string
	if err := db.QueryRow(`SELECT value FROM meta WHERE key='node_id'`).Scan(&node); err != nil || len(node) != 16 {
		t.Errorf("node_id = %q, %v", node, err)
	}
}

func TestApplyInsertsNewerRowAndBumpsServerSeq(t *testing.T) {
	db := testDB(t)
	res := apply(t, db, page("p1", "Ideas", at(0, 0)), block("b1", "p1", "first", at(0, 1)))
	if len(res.Applied) != 2 || len(res.Rejected) != 0 {
		t.Fatalf("applied %d rejected %v", len(res.Applied), res.Rejected)
	}
	if res.Applied[0].seq() != 1 || res.Applied[1].seq() != 2 {
		t.Fatalf("seqs %d, %d; want 1, 2", res.Applied[0].seq(), res.Applied[1].seq())
	}
	newer := block("b1", "p1", "edited", at(time.Second, 0))
	if res := apply(t, db, newer); len(res.Applied) != 1 || res.Applied[0].seq() != 3 {
		t.Fatalf("newer edit: %+v", res)
	}
}

func TestApplyRejectsOlderAsStaleAndEqualAsDuplicateWithStored(t *testing.T) {
	db := testDB(t)
	ua := at(0, 5)
	apply(t, db, block("b1", "p1", "kept", ua))
	for _, c := range []struct {
		ua, reason string
	}{{at(-time.Minute, 0), "stale"}, {ua, "duplicate"}} {
		res := apply(t, db, block("b1", "p1", "loser", c.ua))
		if len(res.Rejected) != 1 || res.Rejected[0].Reason != c.reason {
			t.Fatalf("%s: %+v", c.reason, res.Rejected)
		}
		if r := res.Rejected[0].Row; r == nil || r.Block.Text != "kept" {
			t.Fatalf("%s: rejection does not carry the stored row", c.reason)
		}
	}
}

func TestTombstoneIsAnOrdinaryLWWWrite(t *testing.T) {
	db := testDB(t)
	apply(t, db, block("b1", "p1", "x", at(0, 0)))
	del := at(time.Second, 0)
	tomb := block("b1", "p1", "x", del)
	tomb.Block.DeletedAt = &del
	if res := apply(t, db, tomb); len(res.Applied) != 1 {
		t.Fatalf("tombstone not applied: %+v", res)
	}
	// A later live write resurrects it, as any LWW column would.
	if res := apply(t, db, block("b1", "p1", "back", at(2*time.Second, 0))); len(res.Applied) != 1 || res.Applied[0].Block.DeletedAt != nil {
		t.Fatalf("resurrection: %+v", res)
	}
}

func TestChangesFeedMergesBothKindsBySeqAndPages(t *testing.T) {
	db := testDB(t)
	var cs []Change
	for i := 0; i < 5; i++ {
		cs = append(cs, page("p"+string(rune('a'+i)), "P", at(0, uint16(2*i))), block("b"+string(rune('a'+i)), "pa", "", at(0, uint16(2*i+1))))
	}
	apply(t, db, cs...)
	var seen []int64
	since := int64(0)
	for pages := 0; pages < 10; pages++ {
		set, err := db.Changes(context.Background(), since, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range set.Changes {
			seen = append(seen, c.seq())
		}
		since = set.Cursor
		if !set.HasMore {
			break
		}
	}
	if len(seen) != 10 {
		t.Fatalf("saw %d rows, want 10: %v", len(seen), seen)
	}
	for i, s := range seen {
		if s != int64(i+1) {
			t.Fatalf("feed out of order: %v", seen)
		}
	}
}

func TestUnknownKindAndInvalidRowRejectedPerRowNotPerBatch(t *testing.T) {
	db := testDB(t)
	bad := page("p1", "", at(0, 0)) // empty title
	res := apply(t, db, Change{Kind: "widget"}, bad, page("p2", "Fine", at(0, 1)))
	if len(res.Applied) != 1 || res.Applied[0].Page.ID != "p2" {
		t.Fatalf("applied %+v", res.Applied)
	}
	if len(res.Rejected) != 2 || res.Rejected[0].Reason != "invalid" || res.Rejected[1].Reason != "invalid" {
		t.Fatalf("rejected %+v", res.Rejected)
	}
}

func TestClockDriftIsRejectedAndDoesNotAdvanceTheClock(t *testing.T) {
	db := testDB(t)
	before := db.Clock().Last()
	res := apply(t, db, page("p1", "Future", at(time.Hour, 0)))
	if len(res.Rejected) != 1 || res.Rejected[0].Reason != "clock_drift" {
		t.Fatalf("%+v", res)
	}
	if db.Clock().Last() != before {
		t.Fatal("a drifting remote advanced the server clock")
	}
}

func TestDailyPagesFromTwoDevicesConverge(t *testing.T) {
	db := testDB(t)
	a := page("daily-2026-11-24", "2026-11-24", at(0, 0))
	b := page("daily-2026-11-24", "2026-11-24", at(0, 1))
	b.Page.UpdatedAt = hlc.HLC{Physical: time.Now().UnixMilli(), Logical: 1, Node: "00000000000000C2"}.String()
	apply(t, db, a)
	apply(t, db, b)
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM pages WHERE title = '2026-11-24'`).Scan(&n)
	if n != 1 {
		t.Fatalf("%d daily pages for one day, want 1", n)
	}
}

func TestValidationBoundsMatchTheFixtureTable(t *testing.T) {
	raw, err := os.ReadFile("testdata/validate_fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name string          `json:"name"`
		Kind string          `json:"kind"`
		Row  json.RawMessage `json:"row"`
		OK   bool            `json:"ok"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		var detail string
		switch c.Kind {
		case "page":
			var p Page
			if err := json.Unmarshal(c.Row, &p); err != nil {
				t.Fatal(err)
			}
			detail = ValidatePage(p)
		case "block":
			var b Block
			if err := json.Unmarshal(c.Row, &b); err != nil {
				t.Fatal(err)
			}
			detail = ValidateBlock(b)
		}
		if (detail == "") != c.OK {
			t.Errorf("%s: valid=%v (%q), fixture says %v", c.Name, detail == "", detail, c.OK)
		}
	}
}
