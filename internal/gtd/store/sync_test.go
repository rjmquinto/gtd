package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// --- rig ------------------------------------------------------------------

type fakeWall struct {
	mu sync.Mutex
	t  time.Time
}

func (w *fakeWall) now() time.Time  { w.mu.Lock(); defer w.mu.Unlock(); return w.t }
func (w *fakeWall) set(t time.Time) { w.mu.Lock(); w.t = t; w.mu.Unlock() }

const (
	syncStoreNode  = "00000000000000A1"
	syncClientNode = "00000000000000B2"
)

var syncBase = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func syncBaseMS() int64 { return syncBase.UnixMilli() }

func newSyncStore(t *testing.T) (*DB, *fakeWall) {
	t.Helper()
	w := &fakeWall{t: syncBase}
	clk := hlc.NewClock(syncStoreNode, hlc.WithWall(w.now))
	db, err := Open(filepath.Join(t.TempDir(), "gtd.db"), WithClock(clk))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db, w
}

func cHLC(ms int64, logical uint16) string {
	return hlc.HLC{Physical: ms, Logical: logical, Node: syncClientNode}.String()
}

func inItem(id, title, ua string) Change {
	return Change{Kind: KindItem, Item: &domain.Item{
		Id: id, Title: title, Status: domain.StatusInbox,
		CreatedAt: ua, UpdatedAt: ua,
	}}
}

func counterValue(t *testing.T, db *DB) int64 {
	t.Helper()
	var v int64
	if err := db.QueryRow(`SELECT value FROM counters WHERE name = 'server_seq'`).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func rawCount(t *testing.T, db *DB, q string, args ...any) int {
	t.Helper()
	var n int
	if err := db.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func mustApply(t *testing.T, db *DB, in ...Change) ApplyResult {
	t.Helper()
	res, err := db.Apply(context.Background(), in)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	return res
}

// --- B1..B8: change feed ------------------------------------------------

func TestChangesEmptyStore(t *testing.T) {
	db, _ := newSyncStore(t)
	cs, err := db.Changes(context.Background(), 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 0 || cs.Cursor != 0 || cs.HasMore || cs.MaxSeq != 0 {
		t.Fatalf("empty store: %+v", cs)
	}
}

func TestChangesReturnsAllFourKinds(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	p, _ := NewProjectStore(db).Create(ctx, domain.Project{Title: "P"})
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "I", ProjectID: &p.Id})
	c, _ := NewContextStore(db).Create(ctx, domain.Context{Name: "@errands"})
	if err := NewItemContextStore(db).Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}

	cs, err := db.Changes(ctx, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 4 {
		t.Fatalf("got %d changes, want 4", len(cs.Changes))
	}
	wantKinds := []Kind{KindProject, KindItem, KindContext, KindItemContext}
	var lastSeq int64
	for i, ch := range cs.Changes {
		if ch.Kind != wantKinds[i] {
			t.Errorf("change %d kind = %q, want %q", i, ch.Kind, wantKinds[i])
		}
		if ch.ServerSeq() <= lastSeq {
			t.Errorf("server_seq not ascending at %d: %v", i, ch.ServerSeq())
		}
		lastSeq = ch.ServerSeq()
	}
	if cs.Cursor != lastSeq || cs.MaxSeq != lastSeq || cs.HasMore {
		t.Fatalf("cursor/maxseq/hasmore = %d/%d/%v, want %d/%d/false", cs.Cursor, cs.MaxSeq, cs.HasMore, lastSeq, lastSeq)
	}
}

func TestChangesIncludesTombstones(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	p, _ := NewProjectStore(db).Create(ctx, domain.Project{Title: "P"})
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "I", ProjectID: &p.Id})
	c, _ := NewContextStore(db).Create(ctx, domain.Context{Name: "@errands"})
	if err := NewItemContextStore(db).Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	if err := NewItemStore(db).SoftDelete(ctx, it.Id); err != nil {
		t.Fatal(err)
	}

	cs, err := db.Changes(ctx, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 4 {
		t.Fatalf("got %d changes, want 4 distinct ids", len(cs.Changes))
	}
	seen := map[string]bool{}
	for _, ch := range cs.Changes {
		if seen[ch.ID()] {
			t.Fatalf("id %s appears more than once", ch.ID())
		}
		seen[ch.ID()] = true
		switch ch.Kind {
		case KindItem:
			if ch.Item.DeletedAt == nil {
				t.Error("tombstoned item has nil DeletedAt in feed")
			}
			if ch.Item.ServerSeq <= it.ServerSeq {
				t.Error("tombstoned item did not get a new server_seq")
			}
		case KindItemContext:
			if ch.ItemContext.DeletedAt == nil {
				t.Error("cascaded link tombstone has nil DeletedAt in feed")
			}
		}
	}
}

func TestChangesCursorAdvances(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	items := NewItemStore(db)
	a, _ := items.Create(ctx, domain.Item{Title: "A"})
	cs1, _ := db.Changes(ctx, 0, 100)
	if cs1.Cursor != a.ServerSeq {
		t.Fatalf("cursor after A = %d, want %d", cs1.Cursor, a.ServerSeq)
	}
	b, _ := items.Create(ctx, domain.Item{Title: "B"})
	cs2, _ := db.Changes(ctx, cs1.Cursor, 100)
	if len(cs2.Changes) != 1 || cs2.Changes[0].ID() != b.Id || cs2.Cursor != b.ServerSeq {
		t.Fatalf("page from c1: %+v", cs2)
	}
	cs3, _ := db.Changes(ctx, cs2.Cursor, 100)
	if len(cs3.Changes) != 0 || cs3.Cursor != cs2.Cursor {
		t.Fatalf("caught-up page: cursor=%d changes=%d, want cursor=%d changes=0", cs3.Cursor, len(cs3.Changes), cs2.Cursor)
	}
}

func TestChangesPaging(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	items := NewItemStore(db)
	for i := 0; i < 25; i++ {
		if _, err := items.Create(ctx, domain.Item{Title: "x"}); err != nil {
			t.Fatal(err)
		}
	}
	var (
		since      int64
		got        []int64
		hasMoreSeq []bool
	)
	pageSizes := []int{}
	for {
		cs, err := db.Changes(ctx, since, 10)
		if err != nil {
			t.Fatal(err)
		}
		pageSizes = append(pageSizes, len(cs.Changes))
		for _, ch := range cs.Changes {
			got = append(got, ch.ServerSeq())
		}
		hasMoreSeq = append(hasMoreSeq, cs.HasMore)
		since = cs.Cursor
		if !cs.HasMore {
			break
		}
	}
	if len(pageSizes) != 3 || pageSizes[0] != 10 || pageSizes[1] != 10 || pageSizes[2] != 5 {
		t.Fatalf("page sizes = %v, want [10 10 5]", pageSizes)
	}
	if !hasMoreSeq[0] || !hasMoreSeq[1] || hasMoreSeq[2] {
		t.Fatalf("has_more = %v, want [true true false]", hasMoreSeq)
	}
	if len(got) != 25 {
		t.Fatalf("total rows = %d, want 25", len(got))
	}
	for i := 1; i < len(got); i++ {
		if got[i] <= got[i-1] {
			t.Fatalf("server_seq not strictly increasing across pages: %v", got)
		}
	}
}

func TestChangesPagingInterleavedKinds(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	items := NewItemStore(db)
	projects := NewProjectStore(db)
	contexts := NewContextStore(db)
	links := NewItemContextStore(db)

	var itemIDs, ctxIDs []string
	for i := 0; i < 20; i++ {
		switch i % 4 {
		case 0:
			it, _ := items.Create(ctx, domain.Item{Title: "i"})
			itemIDs = append(itemIDs, it.Id)
		case 1:
			projects.Create(ctx, domain.Project{Title: "p"})
		case 2:
			c, _ := contexts.Create(ctx, domain.Context{Name: "@c" + string(rune('a'+i))})
			ctxIDs = append(ctxIDs, c.Id)
		case 3:
			n := len(itemIDs)
			if err := links.Link(ctx, itemIDs[n-1], ctxIDs[len(ctxIDs)-1]); err != nil {
				t.Fatal(err)
			}
		}
	}

	var since, prev int64
	total := 0
	for {
		cs, err := db.Changes(ctx, since, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, ch := range cs.Changes {
			if prev != 0 && ch.ServerSeq() <= prev {
				t.Fatalf("server_seq not increasing across kind boundaries: %d after %d", ch.ServerSeq(), prev)
			}
			prev = ch.ServerSeq()
			total++
		}
		since = cs.Cursor
		if !cs.HasMore {
			break
		}
	}
	if total != 20 {
		t.Fatalf("total merged rows = %d, want 20", total)
	}
}

func TestChangesLimitClamped(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	items := NewItemStore(db)
	for i := 0; i < 5; i++ {
		items.Create(ctx, domain.Item{Title: "x"})
	}
	for _, lim := range []int{0, -5} {
		cs, err := db.Changes(ctx, 0, lim)
		if err != nil {
			t.Fatal(err)
		}
		if len(cs.Changes) != 5 {
			t.Fatalf("limit %d: got %d rows, want all 5 (default 500)", lim, len(cs.Changes))
		}
	}
	// limit 100000 must be clamped to 1000 — create 1001 to see the ceiling.
	for i := 0; i < 1001; i++ {
		items.Create(ctx, domain.Item{Title: "y"})
	}
	cs, err := db.Changes(ctx, 0, 100000)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 1000 {
		t.Fatalf("limit 100000: got %d rows, want 1000 (clamped)", len(cs.Changes))
	}
	// With >500 rows available, limit 0 must return exactly the 500 default
	// (the earlier check only proved "default >= 5").
	cs, err = db.Changes(ctx, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(cs.Changes) != 500 {
		t.Fatalf("limit 0: got %d rows, want 500 (default)", len(cs.Changes))
	}
}

func TestChangesUpdatedRowReappearsWithNewSeq(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	items := NewItemStore(db)
	it, _ := items.Create(ctx, domain.Item{Title: "v1"})
	cs1, _ := db.Changes(ctx, 0, 100)
	firstCursor := cs1.Cursor

	title := "v2"
	upd, err := items.Update(ctx, it.Id, ItemPatch{Title: &title})
	if err != nil {
		t.Fatal(err)
	}
	cs2, _ := db.Changes(ctx, firstCursor, 100)
	if len(cs2.Changes) != 1 || cs2.Changes[0].ID() != it.Id {
		t.Fatalf("page = %+v, want just the updated item", cs2.Changes)
	}
	if cs2.Changes[0].ServerSeq() <= firstCursor {
		t.Fatalf("reappearing row seq %d not greater than %d", cs2.Changes[0].ServerSeq(), firstCursor)
	}
	if cs2.Changes[0].Item.UpdatedAt != upd.UpdatedAt {
		t.Fatalf("reappearing row updated_at = %q, want %q", cs2.Changes[0].Item.UpdatedAt, upd.UpdatedAt)
	}
}

// --- B9..B14: apply LWW basics ----------------------------------------

func TestApplyInsertsNewRow(t *testing.T) {
	db, _ := newSyncStore(t)
	pre := counterValue(t, db)
	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: "item-new", Title: "hello", Note: "n", Status: domain.StatusNextAction,
		CreatedAt: ua, UpdatedAt: ua, ServerSeq: 0,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 || len(res.Rejected) != 0 {
		t.Fatalf("applied=%d rejected=%d", len(res.Applied), len(res.Rejected))
	}
	got, err := NewItemStore(db).Get(context.Background(), "item-new")
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "hello" || got.Note != "n" || got.Status != domain.StatusNextAction {
		t.Fatalf("stored row = %+v", got)
	}
	if got.CreatedAt != ua || got.UpdatedAt != ua {
		t.Fatalf("timestamps not taken from the client row: %+v", got)
	}
	if got.ServerSeq <= pre {
		t.Fatalf("server_seq %d not greater than pre-batch counter %d", got.ServerSeq, pre)
	}
}

func TestApplyAssignsFreshServerSeqPerRow(t *testing.T) {
	db, _ := newSyncStore(t)
	pre := counterValue(t, db)
	ua := cHLC(syncBaseMS()+1000, 0)
	var batch []Change
	for _, id := range []string{"a", "b", "c"} {
		batch = append(batch, inItem("item-"+id, id, ua))
	}
	res := mustApply(t, db, batch...)
	if len(res.Applied) != 3 {
		t.Fatalf("applied = %d, want 3", len(res.Applied))
	}
	seqs := []int64{res.Applied[0].ServerSeq(), res.Applied[1].ServerSeq(), res.Applied[2].ServerSeq()}
	for i, s := range seqs {
		if s <= pre {
			t.Fatalf("seq[%d] = %d, not above pre-batch %d", i, s, pre)
		}
		if i > 0 && s != seqs[i-1]+1 {
			t.Fatalf("seqs not consecutive: %v", seqs)
		}
	}
}

func TestApplyNewerHLCWins(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "from server"})
	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "from client", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: ua,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 {
		t.Fatalf("applied = %d, want 1 (rejected %+v)", len(res.Applied), res.Rejected)
	}
	got, _ := NewItemStore(db).Get(ctx, it.Id)
	if got.Title != "from client" || got.UpdatedAt != ua {
		t.Fatalf("stored = %+v", got)
	}
	if got.ServerSeq <= it.ServerSeq {
		t.Fatalf("server_seq not bumped: %d -> %d", it.ServerSeq, got.ServerSeq)
	}
}

func TestApplyStaleIsRejectedAndStoreUnchanged(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "server title"})
	cs, _ := db.Changes(ctx, 0, 100)
	prevCursor := cs.Cursor
	counterBefore := counterValue(t, db)

	stale := cHLC(syncBaseMS()-1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "loser", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: stale,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 0 || len(res.Rejected) != 1 {
		t.Fatalf("applied=%d rejected=%d", len(res.Applied), len(res.Rejected))
	}
	rej := res.Rejected[0]
	if rej.Reason != "stale" {
		t.Fatalf("reason = %q, want stale", rej.Reason)
	}
	if rej.Row == nil || rej.Row.Item.Title != "server title" || rej.Row.Item.UpdatedAt != it.UpdatedAt {
		t.Fatalf("rejection row not the authoritative server row: %+v", rej.Row)
	}
	got, _ := NewItemStore(db).Get(ctx, it.Id)
	if got.Title != "server title" || got.UpdatedAt != it.UpdatedAt || got.ServerSeq != it.ServerSeq {
		t.Fatalf("store mutated by a stale apply: %+v", got)
	}
	if counterValue(t, db) != counterBefore {
		t.Fatalf("counter moved on a stale apply")
	}
	after, _ := db.Changes(ctx, prevCursor, 100)
	if len(after.Changes) != 0 {
		t.Fatalf("stale apply broadcast %d changes, want 0", len(after.Changes))
	}
}

func TestApplyEqualHLCIsDuplicateNoOp(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := cHLC(syncBaseMS()+1000, 0)
	in := inItem("dup", "hi", ua)
	mustApply(t, db, in)
	counterBefore := counterValue(t, db)
	res := mustApply(t, db, in)
	if len(res.Applied) != 0 || len(res.Rejected) != 1 || res.Rejected[0].Reason != "duplicate" {
		t.Fatalf("second apply: %+v", res)
	}
	if counterValue(t, db) != counterBefore {
		t.Fatalf("counter moved on a duplicate apply")
	}
}

func TestApplyBatchIsIdempotent(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	ua := cHLC(syncBaseMS()+1000, 0)
	ua2 := cHLC(syncBaseMS()+1000, 1)
	batch := []Change{
		{Kind: KindContext, Context: &domain.Context{Id: "c1", Name: "@a", CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindContext, Context: &domain.Context{Id: "c2", Name: "@b", CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindProject, Project: &domain.Project{Id: "p1", Title: "P1", Status: domain.ProjectActive, CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindProject, Project: &domain.Project{Id: "p2", Title: "P2", Status: domain.ProjectActive, CreatedAt: ua, UpdatedAt: ua}},
		inItem("i1", "I1", ua),
		inItem("i2", "I2", ua),
		{Kind: KindItemContext, ItemContext: &domain.ItemContext{Id: "l1", ItemID: "i1", ContextID: "c1", CreatedAt: ua2, UpdatedAt: ua2}},
		{Kind: KindItemContext, ItemContext: &domain.ItemContext{Id: "l2", ItemID: "i2", ContextID: "c2", CreatedAt: ua2, UpdatedAt: ua2}},
	}
	res := mustApply(t, db, batch...)
	if len(res.Applied) != 8 {
		t.Fatalf("first apply: %d applied, want 8 (rejected %+v)", len(res.Applied), res.Rejected)
	}
	counterAfter := counterValue(t, db)
	snap := snapshotAll(t, db)

	res2 := mustApply(t, db, batch...)
	if len(res2.Applied) != 0 || len(res2.Rejected) != 8 {
		t.Fatalf("re-apply: applied=%d rejected=%d, want 0/8", len(res2.Applied), len(res2.Rejected))
	}
	for _, r := range res2.Rejected {
		if r.Reason != "duplicate" {
			t.Fatalf("re-apply reason = %q, want duplicate", r.Reason)
		}
	}
	if counterValue(t, db) != counterAfter {
		t.Fatalf("counter moved on idempotent re-apply")
	}
	if got := snapshotAll(t, db); got != snap {
		t.Fatalf("store changed on idempotent re-apply:\n%s\n%s", snap, got)
	}
	_ = ctx
}

func snapshotAll(t *testing.T, db *DB) string {
	t.Helper()
	var b []byte
	for _, q := range []string{
		`SELECT id||'|'||title||'|'||status||'|'||coalesce(deleted_at,'')||'|'||server_seq FROM items ORDER BY id`,
		`SELECT id||'|'||title||'|'||status||'|'||coalesce(deleted_at,'')||'|'||server_seq FROM projects ORDER BY id`,
		`SELECT id||'|'||name||'|'||coalesce(deleted_at,'')||'|'||server_seq FROM contexts ORDER BY id`,
		`SELECT id||'|'||item_id||'|'||context_id||'|'||coalesce(deleted_at,'')||'|'||server_seq FROM item_contexts ORDER BY id`,
	} {
		rows, err := db.Query(q)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var s string
			rows.Scan(&s)
			b = append(b, s...)
			b = append(b, '\n')
		}
		rows.Close()
	}
	return string(b)
}

// --- B15..B18: tombstones and LWW -----------------------------------

func TestApplyTombstoneWithNewerHLC(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "live"})
	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "live", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: ua, DeletedAt: &ua,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 {
		t.Fatalf("applied = %d (rejected %+v)", len(res.Applied), res.Rejected)
	}
	var deletedAt sql.NullString
	var seq int64
	if err := db.QueryRow(`SELECT deleted_at, server_seq FROM items WHERE id = ?`, it.Id).Scan(&deletedAt, &seq); err != nil {
		t.Fatal(err)
	}
	if !deletedAt.Valid {
		t.Fatal("deleted_at is NULL after a tombstone apply")
	}
	if seq <= it.ServerSeq {
		t.Fatal("server_seq not bumped")
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = ?`, it.Id); n != 1 {
		t.Fatalf("row physically removed: count = %d", n)
	}
}

func TestApplyResurrectsWithNewerHLC(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	if err := NewItemStore(db).SoftDelete(ctx, it.Id); err != nil {
		t.Fatal(err)
	}
	ua := cHLC(syncBaseMS()+5000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "back", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: ua, DeletedAt: nil,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 {
		t.Fatalf("resurrect not applied: %+v", res)
	}
	var deletedAt sql.NullString
	if err := db.QueryRow(`SELECT deleted_at FROM items WHERE id = ?`, it.Id).Scan(&deletedAt); err != nil {
		t.Fatal(err)
	}
	if deletedAt.Valid {
		t.Fatal("deleted_at still set after resurrect")
	}
	if _, err := NewItemStore(db).Get(ctx, it.Id); err != nil {
		t.Fatalf("Get after resurrect: %v", err)
	}
}

func TestApplyStaleAgainstTombstone(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	if err := NewItemStore(db).SoftDelete(ctx, it.Id); err != nil {
		t.Fatal(err)
	}
	stale := cHLC(syncBaseMS()-1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "live again", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: stale, DeletedAt: nil,
	}}
	res := mustApply(t, db, in)
	if len(res.Rejected) != 1 || res.Rejected[0].Reason != "stale" {
		t.Fatalf("want one stale rejection, got %+v", res)
	}
	if res.Rejected[0].Row == nil || res.Rejected[0].Row.Item.DeletedAt == nil {
		t.Fatalf("authoritative row must carry the tombstone: %+v", res.Rejected[0].Row)
	}
}

func TestApplyLooksUpTombstonedRowsForLWW(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	if err := NewItemStore(db).SoftDelete(ctx, it.Id); err != nil {
		t.Fatal(err)
	}
	ua := cHLC(syncBaseMS()+9000, 0)
	// An insert-shaped row (server_seq 0, no knowledge it exists) for the same id.
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "reinsert", Status: domain.StatusInbox,
		CreatedAt: ua, UpdatedAt: ua, ServerSeq: 0,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 || len(res.Rejected) != 0 {
		t.Fatalf("want a clean UPDATE, got %+v", res)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = ?`, it.Id); n != 1 {
		t.Fatalf("row count for id = %d, want 1 (no PK duplicate)", n)
	}
}

// --- B19..B22: dependency, FK, validation ---------------------------

func TestApplyOrdersBatchByDependency(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := cHLC(syncBaseMS()+1000, 0)
	ua2 := cHLC(syncBaseMS()+1000, 1)
	pid := "dep-project"
	batch := []Change{
		{Kind: KindItemContext, ItemContext: &domain.ItemContext{Id: "dl", ItemID: "di", ContextID: "dc", CreatedAt: ua2, UpdatedAt: ua2}},
		{Kind: KindItem, Item: &domain.Item{Id: "di", Title: "I", Status: domain.StatusInbox, ProjectID: &pid, CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindContext, Context: &domain.Context{Id: "dc", Name: "@dep", CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindProject, Project: &domain.Project{Id: pid, Title: "P", Status: domain.ProjectActive, CreatedAt: ua, UpdatedAt: ua}},
	}
	res := mustApply(t, db, batch...)
	if len(res.Applied) != 4 || len(res.Rejected) != 0 {
		t.Fatalf("applied=%d rejected=%+v, want 4/none", len(res.Applied), res.Rejected)
	}
	got, err := NewItemStore(db).Get(context.Background(), "di")
	if err != nil {
		t.Fatal(err)
	}
	if got.ProjectID == nil || *got.ProjectID != pid {
		t.Fatalf("stored item project_id = %v, want %s", got.ProjectID, pid)
	}
}

func TestApplyRejectsMissingParent(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := cHLC(syncBaseMS()+1000, 0)
	ghost := "ghost-project"
	batch := []Change{
		inItem("m1", "ok", ua),
		{Kind: KindItem, Item: &domain.Item{Id: "m2", Title: "bad", Status: domain.StatusInbox, ProjectID: &ghost, CreatedAt: ua, UpdatedAt: ua}},
		inItem("m3", "ok", ua),
	}
	res := mustApply(t, db, batch...)
	if len(res.Applied) != 2 {
		t.Fatalf("applied = %d, want 2", len(res.Applied))
	}
	if len(res.Rejected) != 1 || res.Rejected[0].Reason != "missing_parent" || res.Rejected[0].ID != "m2" {
		t.Fatalf("rejected = %+v, want one missing_parent for m2", res.Rejected)
	}
	if res.Rejected[0].Row != nil {
		t.Fatalf("missing_parent row should be nil, got %+v", res.Rejected[0].Row)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'm2'`); n != 0 {
		t.Fatalf("offending row present: count = %d", n)
	}
}

func TestApplyAcceptsTombstonedParent(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	p, _ := NewProjectStore(db).Create(ctx, domain.Project{Title: "P"})
	if err := NewProjectStore(db).SoftDelete(ctx, p.Id); err != nil {
		t.Fatal(err)
	}
	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: "child", Title: "c", Status: domain.StatusInbox, ProjectID: &p.Id,
		CreatedAt: ua, UpdatedAt: ua,
	}}
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 || len(res.Rejected) != 0 {
		t.Fatalf("tombstoned parent should satisfy the FK: %+v", res)
	}
}

func TestApplyRejectsInvalidRows(t *testing.T) {
	db, _ := newSyncStore(t)
	ua := cHLC(syncBaseMS()+1000, 0)
	batch := []Change{
		{Kind: KindItem, Item: &domain.Item{Id: "bad-empty", Title: "", Status: domain.StatusInbox, CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindItem, Item: &domain.Item{Id: "bad-status", Title: "t", Status: domain.Status("banana"), CreatedAt: ua, UpdatedAt: ua}},
		{Kind: KindItem, Item: &domain.Item{Id: "bad-hlc", Title: "t", Status: domain.StatusInbox, CreatedAt: ua, UpdatedAt: "not-an-hlc"}},
		{Kind: Kind("widget"), Item: &domain.Item{Id: "bad-kind"}},
		inItem("good", "fine", ua),
	}
	res, err := db.Apply(context.Background(), batch)
	if err != nil {
		t.Fatalf("Apply returned an error: %v", err)
	}
	if len(res.Applied) != 1 || res.Applied[0].ID() != "good" {
		t.Fatalf("applied = %+v, want just [good]", res.Applied)
	}
	if len(res.Rejected) != 4 {
		t.Fatalf("rejected = %d, want 4", len(res.Rejected))
	}
	for _, r := range res.Rejected {
		if r.Reason != "invalid" {
			t.Fatalf("reason for %s = %q, want invalid", r.ID, r.Reason)
		}
	}
}

// --- B23..B26: server_seq, cascade, collisions ---------------------

func TestApplyIgnoresIncomingServerSeq(t *testing.T) {
	db, _ := newSyncStore(t)
	pre := counterValue(t, db)
	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: "seqtest", Title: "t", Status: domain.StatusInbox,
		CreatedAt: ua, UpdatedAt: ua, ServerSeq: 999999,
	}}
	mustApply(t, db, in)
	got, _ := NewItemStore(db).Get(context.Background(), "seqtest")
	if got.ServerSeq != pre+1 {
		t.Fatalf("server_seq = %d, want %d (incoming 999999 ignored)", got.ServerSeq, pre+1)
	}
}

func TestApplyNoCascade(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	c, _ := NewContextStore(db).Create(ctx, domain.Context{Name: "@c"})
	if err := NewItemContextStore(db).Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	var linkID string
	var linkSeq int64
	db.QueryRow(`SELECT id, server_seq FROM item_contexts WHERE item_id = ?`, it.Id).Scan(&linkID, &linkSeq)

	ua := cHLC(syncBaseMS()+1000, 0)
	in := Change{Kind: KindItem, Item: &domain.Item{
		Id: it.Id, Title: "x", Status: domain.StatusInbox,
		CreatedAt: it.CreatedAt, UpdatedAt: ua, DeletedAt: &ua,
	}}
	mustApply(t, db, in)

	var deletedAt sql.NullString
	var seq int64
	db.QueryRow(`SELECT deleted_at, server_seq FROM item_contexts WHERE id = ?`, linkID).Scan(&deletedAt, &seq)
	if deletedAt.Valid {
		t.Fatal("Apply cascaded a tombstone onto the link — it must not")
	}
	if seq != linkSeq {
		t.Fatalf("link server_seq changed: %d -> %d", linkSeq, seq)
	}
}

func TestApplyDuplicateContextNameMerges(t *testing.T) {
	ctx := context.Background()

	t.Run("incoming higher id loses", func(t *testing.T) {
		db, _ := newSyncStore(t)
		lo, _ := NewContextStore(db).Create(ctx, domain.Context{Id: "aaa", Name: "@errands"})
		it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "I"})
		if err := NewItemContextStore(db).Link(ctx, it.Id, lo.Id); err != nil {
			t.Fatal(err)
		}
		ua := cHLC(syncBaseMS()+5000, 0)
		in := Change{Kind: KindContext, Context: &domain.Context{Id: "bbb", Name: "@errands", CreatedAt: ua, UpdatedAt: ua}}
		mustApply(t, db, in)

		var deletedLo, deletedHi sql.NullString
		db.QueryRow(`SELECT deleted_at FROM contexts WHERE id = 'aaa'`).Scan(&deletedLo)
		if err := db.QueryRow(`SELECT deleted_at FROM contexts WHERE id = 'bbb'`).Scan(&deletedHi); err != nil {
			t.Fatal(err)
		}
		if deletedLo.Valid {
			t.Fatal("lower-id context should stay live")
		}
		if !deletedHi.Valid {
			t.Fatal("higher-id context should be stored tombstoned")
		}
		list, _ := NewContextStore(db).List(ctx)
		n := 0
		for _, c := range list {
			if c.Name == "@errands" {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("live @errands count = %d, want 1", n)
		}
	})

	t.Run("incoming lower id wins and links re-point", func(t *testing.T) {
		db, _ := newSyncStore(t)
		hi, _ := NewContextStore(db).Create(ctx, domain.Context{Id: "bbb", Name: "@errands"})
		it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "I"})
		if err := NewItemContextStore(db).Link(ctx, it.Id, hi.Id); err != nil {
			t.Fatal(err)
		}
		ua := cHLC(syncBaseMS()+5000, 0)
		in := Change{Kind: KindContext, Context: &domain.Context{Id: "aaa", Name: "@errands", CreatedAt: ua, UpdatedAt: ua}}
		mustApply(t, db, in)

		var deletedLo, deletedHi sql.NullString
		db.QueryRow(`SELECT deleted_at FROM contexts WHERE id = 'aaa'`).Scan(&deletedLo)
		db.QueryRow(`SELECT deleted_at FROM contexts WHERE id = 'bbb'`).Scan(&deletedHi)
		if deletedLo.Valid || !deletedHi.Valid {
			t.Fatalf("aaa should win, bbb should be tombstoned (aaa=%v bbb=%v)", deletedLo, deletedHi)
		}
		if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts WHERE item_id = ? AND context_id = 'aaa' AND deleted_at IS NULL`, it.Id); n != 1 {
			t.Fatalf("live (I, aaa) links = %d, want 1", n)
		}
		if n := rawCount(t, db, `SELECT COUNT(*) FROM item_contexts WHERE item_id = ? AND context_id = 'bbb' AND deleted_at IS NULL`, it.Id); n != 0 {
			t.Fatalf("live (I, bbb) links = %d, want 0", n)
		}
		got, _ := NewItemContextStore(db).ListForItem(ctx, it.Id)
		if len(got) != 1 || got[0].Id != "aaa" {
			t.Fatalf("ListForItem = %+v, want just aaa", got)
		}
	})
}

func TestApplyDuplicateLinkPairResolves(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "I"})
	c, _ := NewContextStore(db).Create(ctx, domain.Context{Name: "@c"})
	// live link "aaa" for the pair.
	ua0 := cHLC(syncBaseMS()+1000, 0)
	mustApply(t, db, Change{Kind: KindItemContext, ItemContext: &domain.ItemContext{
		Id: "aaa", ItemID: it.Id, ContextID: c.Id, CreatedAt: ua0, UpdatedAt: ua0,
	}})
	// incoming higher-id link "bbb", newer HLC, same pair.
	ua1 := cHLC(syncBaseMS()+5000, 0)
	mustApply(t, db, Change{Kind: KindItemContext, ItemContext: &domain.ItemContext{
		Id: "bbb", ItemID: it.Id, ContextID: c.Id, CreatedAt: ua1, UpdatedAt: ua1,
	}})

	var da, db_ sql.NullString
	db.QueryRow(`SELECT deleted_at FROM item_contexts WHERE id = 'aaa'`).Scan(&da)
	if err := db.QueryRow(`SELECT deleted_at FROM item_contexts WHERE id = 'bbb'`).Scan(&db_); err != nil {
		t.Fatal(err)
	}
	if da.Valid || !db_.Valid {
		t.Fatalf("aaa should stay live, bbb tombstoned (aaa=%v bbb=%v)", da, db_)
	}
	got, _ := NewItemContextStore(db).ListForItem(ctx, it.Id)
	if len(got) != 1 {
		t.Fatalf("ListForItem = %d contexts, want 1", len(got))
	}
	cs, _ := db.Changes(ctx, 0, 100)
	var seenA, seenB bool
	for _, ch := range cs.Changes {
		if ch.ID() == "aaa" {
			seenA = true
		}
		if ch.ID() == "bbb" {
			seenB = true
		}
	}
	if !seenA || !seenB {
		t.Fatalf("both link rows must appear in the feed (aaa=%v bbb=%v)", seenA, seenB)
	}
}

// --- B27..B30: drift, transaction, empty ---------------------------

func TestApplyRejectsClockDrift(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	before := db.Clock().Last()
	ua := cHLC(syncBaseMS()+24*60*60*1000, 0)
	in := inItem("drifty", "t", ua)
	res := mustApply(t, db, in)
	if len(res.Rejected) != 1 || res.Rejected[0].Reason != "clock_drift" {
		t.Fatalf("want one clock_drift rejection, got %+v", res)
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id = 'drifty'`); n != 0 {
		t.Fatal("drifted row was stored")
	}
	if db.Clock().Last() != before {
		t.Fatalf("store clock advanced on a drifted apply: %+v -> %+v", before, db.Clock().Last())
	}
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "normal"})
	if it.UpdatedAt >= ua {
		t.Fatalf("new write %q not far below the rejected %q", it.UpdatedAt, ua)
	}
}

func TestApplyAcceptsFiveMinuteSkew(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	skew := cHLC(syncBaseMS()+5*60*1000, 0)
	in := inItem("skewed", "t", skew)
	res := mustApply(t, db, in)
	if len(res.Applied) != 1 {
		t.Fatalf("five-minute skew rejected: %+v", res.Rejected)
	}
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "after"})
	if it.UpdatedAt <= skew {
		t.Fatalf("server's own next write %q does not order after the incoming skewed row %q", it.UpdatedAt, skew)
	}
}

func TestApplyIsOneTransaction(t *testing.T) {
	db, _ := newSyncStore(t)
	pre := counterValue(t, db)
	ua := cHLC(syncBaseMS()+1000, 0)
	var batch []Change
	for _, id := range []string{"t1", "t2", "t3", "t4", "t5"} {
		batch = append(batch, inItem(id, id, ua))
	}
	applyFailAfter = 3
	defer func() { applyFailAfter = 0 }()
	_, err := db.Apply(context.Background(), batch)
	if err == nil {
		t.Fatal("Apply should have returned the injected error")
	}
	if n := rawCount(t, db, `SELECT COUNT(*) FROM items WHERE id LIKE 't_'`); n != 0 {
		t.Fatalf("%d rows survived a rolled-back batch", n)
	}
	if counterValue(t, db) != pre {
		t.Fatalf("counter moved despite rollback: %d -> %d", pre, counterValue(t, db))
	}
}

func TestApplyEmptyBatch(t *testing.T) {
	db, _ := newSyncStore(t)
	pre := counterValue(t, db)
	res, err := db.Apply(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Applied) != 0 || len(res.Rejected) != 0 {
		t.Fatalf("empty batch result = %+v", res)
	}
	if counterValue(t, db) != pre {
		t.Fatal("counter moved on an empty batch")
	}
}

// --- B31..B34: clock/node persistence, HLC stamping --------------

func TestMaxHLCSeedsClockAcrossRestart(t *testing.T) {
	ctx := context.Background()

	// Empty database: MaxHLC is the zero HLC.
	empty, err := Open(filepath.Join(t.TempDir(), "empty.db"))
	if err != nil {
		t.Fatal(err)
	}
	if h, err := empty.MaxHLC(ctx); err != nil || !h.IsZero() {
		t.Fatalf("MaxHLC on empty db = (%v, %v), want (zero, nil)", h, err)
	}
	empty.Close()

	// Write rows with a wall clock an hour in the future, then reopen with the
	// DEFAULT clock (real time.Now(), effectively stepped back an hour). An
	// unseeded clock would stamp ~now and lose LWW against its own stored rows;
	// bootstrapClock must seed from MaxHLC so the next write still sorts last.
	path := filepath.Join(t.TempDir(), "gtd.db")
	future := &fakeWall{t: time.Now().Add(time.Hour)}
	db1, err := Open(path, WithClock(hlc.NewClock(syncStoreNode, hlc.WithWall(future.now))))
	if err != nil {
		t.Fatal(err)
	}
	items1 := NewItemStore(db1)
	var maxUA string
	for i := 0; i < 3; i++ {
		it, err := items1.Create(ctx, domain.Item{Title: "x"})
		if err != nil {
			t.Fatal(err)
		}
		if it.UpdatedAt > maxUA {
			maxUA = it.UpdatedAt
		}
	}

	if h, err := db1.MaxHLC(ctx); err != nil || h.String() != maxUA {
		t.Fatalf("MaxHLC on populated db = (%q, %v), want (%q, nil)", h.String(), err, maxUA)
	}
	db1.Close()

	db2, err := Open(path) // default clock, no seed argument — must self-seed
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db2.Close() })

	it, err := NewItemStore(db2).Create(ctx, domain.Item{Title: "after restart"})
	if err != nil {
		t.Fatal(err)
	}
	if !(it.UpdatedAt > maxUA) {
		t.Fatalf("post-restart write %q not strictly greater than pre-restart max %q", it.UpdatedAt, maxUA)
	}
}

func TestNodeIDPersistsAcrossOpen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "gtd.db")
	db1, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	var id1 string
	if err := db1.QueryRow(`SELECT value FROM meta WHERE key = 'node_id'`).Scan(&id1); err != nil {
		t.Fatal(err)
	}
	node1 := db1.Clock().Now().Node
	db1.Close()

	if len(id1) != 16 {
		t.Fatalf("node_id = %q, want 16 hex chars", id1)
	}

	db2, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db2.Close() })
	var id2 string
	if err := db2.QueryRow(`SELECT value FROM meta WHERE key = 'node_id'`).Scan(&id2); err != nil {
		t.Fatal(err)
	}
	if id1 != id2 {
		t.Fatalf("node_id changed across Open: %q -> %q", id1, id2)
	}
	if db2.Clock().Now().Node != node1 {
		t.Fatalf("clock node differs across Open: %q vs %q", db2.Clock().Now().Node, node1)
	}
}

func TestStoreStampsHLCNotRFC3339(t *testing.T) {
	db, _ := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	if _, err := hlc.ParseHLC(it.UpdatedAt); err != nil {
		t.Fatalf("updated_at is not an HLC: %v", err)
	}
	if it.CreatedAt != it.UpdatedAt {
		t.Fatalf("created_at %q != updated_at %q on create", it.CreatedAt, it.UpdatedAt)
	}
	if _, err := time.Parse(time.RFC3339Nano, it.UpdatedAt); err == nil {
		t.Fatal("updated_at still parses as RFC3339Nano")
	}
}

func TestCompletedAtIsHLC(t *testing.T) {
	db, w := newSyncStore(t)
	ctx := context.Background()
	it, _ := NewItemStore(db).Create(ctx, domain.Item{Title: "x"})
	done := domain.StatusDone
	upd, err := NewItemStore(db).Update(ctx, it.Id, ItemPatch{Status: &done})
	if err != nil {
		t.Fatal(err)
	}
	if upd.CompletedAt == nil {
		t.Fatal("completed_at not set")
	}
	h, err := hlc.ParseHLC(*upd.CompletedAt)
	if err != nil {
		t.Fatalf("completed_at is not an HLC: %v", err)
	}
	if d := h.Time().Sub(w.now()); d > time.Second || d < -time.Second {
		t.Fatalf("completed_at time %v not within a second of the fake wall %v", h.Time(), w.now())
	}
}
