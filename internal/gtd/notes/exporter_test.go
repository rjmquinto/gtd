package notes

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/domain"
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
)

type fixture struct {
	t     *testing.T
	db    *store.DB
	items *store.ItemStore
	dir   string
	ex    *Exporter
	clock time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "gtd.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	dir := filepath.Join(t.TempDir(), "inbox")
	if err := PrepareInbox(dir); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, db: db, items: store.NewItemStore(db), dir: dir}
	// The exporter's own clock; run() advances it past the settle delay.
	f.clock = time.Now()
	f.ex = New(db, dir, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithNow(func() time.Time { return f.clock }), WithLocation(time.UTC))
	return f
}

func (f *fixture) ref(title, note string) domain.Item {
	f.t.Helper()
	it, err := f.items.Create(context.Background(), domain.Item{Title: title, Note: note, Status: domain.StatusReference})
	if err != nil {
		f.t.Fatal(err)
	}
	return it
}

// run is one pass, then SettleDelay later on the exporter's clock another,
// so a reference seen by the first is sent by the second. It returns the
// total sent. Tests about the delay itself call RunOnce or pass directly.
func (f *fixture) run() int {
	f.t.Helper()
	n := 0
	for i := 0; i < 2; i++ {
		if i > 0 {
			f.clock = f.clock.Add(SettleDelay)
		}
		m, err := f.ex.RunOnce(context.Background())
		if err != nil {
			f.t.Fatalf("RunOnce: %v", err)
		}
		n += m
	}
	return n
}

func (f *fixture) files() []string {
	f.t.Helper()
	es, err := os.ReadDir(f.dir)
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, e := range es {
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

func (f *fixture) read(name string) string {
	f.t.Helper()
	b, err := os.ReadFile(filepath.Join(f.dir, name))
	if err != nil {
		f.t.Fatal(err)
	}
	return string(b)
}

func (f *fixture) live(id string) bool {
	f.t.Helper()
	var deleted *string
	if err := f.db.QueryRowContext(context.Background(),
		`SELECT deleted_at FROM items WHERE id = ?`, id).Scan(&deleted); err != nil {
		f.t.Fatal(err)
	}
	return deleted == nil
}

func (f *fixture) export(id string) *store.NoteExport {
	f.t.Helper()
	e, err := f.db.NoteExportFor(context.Background(), id)
	if err != nil {
		f.t.Fatal(err)
	}
	return e
}

func today(f *fixture) string { return time.Now().UTC().Format("2006-01-02") }

func TestRunOnceWritesOneFilePerReferenceAndTombstonesIt(t *testing.T) {
	f := newFixture(t)
	a := f.ref("Paper A", "https://doi.org/10.1/a")
	b := f.ref("Paper B", "")
	if n := f.run(); n != 2 {
		t.Fatalf("sent %d, want 2", n)
	}
	d := today(f)
	if got := f.files(); strings.Join(got, "|") != d+" Paper A.md|"+d+" Paper B.md" {
		t.Fatalf("files %v", got)
	}
	if !strings.Contains(f.read(d+" Paper A.md"), "https://doi.org/10.1/a") {
		t.Fatal("note missing from page")
	}
	for _, id := range []string{a.Id, b.Id} {
		if f.live(id) {
			t.Errorf("item %s still live after hand-off", id)
		}
		if e := f.export(id); e == nil || e.State != store.NoteExportDone {
			t.Errorf("ledger for %s = %+v, want done", id, e)
		}
	}
	if n := f.run(); n != 0 {
		t.Fatalf("second pass sent %d, want 0", n)
	}
}

func TestRunOnceSkipsNonReferenceItems(t *testing.T) {
	f := newFixture(t)
	for _, s := range []domain.Status{domain.StatusInbox, domain.StatusNextAction, domain.StatusSomeday, domain.StatusDone} {
		if _, err := f.items.Create(context.Background(), domain.Item{Title: string(s), Status: s}); err != nil {
			t.Fatal(err)
		}
	}
	deleted := f.ref("gone", "")
	if err := f.items.SoftDelete(context.Background(), deleted.Id); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 0 || len(f.files()) != 0 {
		t.Fatalf("sent %d, files %v", n, f.files())
	}
}

func TestRunOnceTombstonesTheContextLinksAndNamesTheProject(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	p, err := store.NewProjectStore(f.db).Create(ctx, domain.Project{Title: "Thesis"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := store.NewContextStore(f.db).Create(ctx, domain.Context{Name: "@desk"})
	if err != nil {
		t.Fatal(err)
	}
	it, err := f.items.Create(ctx, domain.Item{Title: "Survey", Status: domain.StatusReference, ProjectID: &p.Id})
	if err != nil {
		t.Fatal(err)
	}
	links := store.NewItemContextStore(f.db)
	if err := links.Link(ctx, it.Id, c.Id); err != nil {
		t.Fatal(err)
	}
	f.run()
	if !strings.Contains(f.read(today(f)+" Survey.md"), `project: "Thesis"`) {
		t.Fatal("project missing from frontmatter")
	}
	if got, _ := links.ListForItem(ctx, it.Id); len(got) != 0 {
		t.Fatalf("links still live: %v", got)
	}
}

func TestExistingFileGetsANumberedName(t *testing.T) {
	f := newFixture(t)
	d := today(f)
	if err := os.WriteFile(filepath.Join(f.dir, d+" Same.md"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	f.ref("Same", "one")
	f.ref("Same", "two")
	f.run()
	if got := strings.Join(f.files(), "|"); got != d+" Same (2).md|"+d+" Same (3).md|"+d+" Same.md" {
		t.Fatalf("files %s", got)
	}
	if f.read(d+" Same.md") != "mine" {
		t.Fatal("the user's existing page was overwritten")
	}
}

// A version settles SettleDelay after the pass that first saw it, on gtdd's
// clock, whatever its HLC says: a device filed it just now, or its clock runs
// slow (the HLC already looks settled), or fast (the HLC is in the future),
// or it is an offline edit synced late.
func TestAReferenceSettlesSettleDelayAfterGtddFirstSeesIt(t *testing.T) {
	for _, c := range []struct {
		name string
		skew time.Duration // gtdd's clock minus the device's
	}{
		{"filed just now", 0},
		{"slow device clock", 30 * time.Second},
		{"fast device clock", -5 * time.Minute},
		{"offline edit synced late", 3 * time.Hour},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newFixture(t)
			f.clock = time.Now().Add(c.skew)
			it := f.ref("Fresh", "")
			ctx := context.Background()
			n, next, err := f.ex.pass(ctx)
			if err != nil || n != 0 || !f.live(it.Id) || len(f.files()) != 0 {
				t.Fatalf("sent on first sight: n=%d err=%v files=%v", n, err, f.files())
			}
			if want := f.clock.Add(SettleDelay); !next.Equal(want) {
				t.Fatalf("settles at %v, want %v", next, want)
			}
			f.clock = next.Add(-time.Second)
			if n, _ := f.ex.RunOnce(ctx); n != 0 {
				t.Fatalf("sent %d a second early", n)
			}
			f.clock = next
			if n, _ := f.ex.RunOnce(ctx); n != 1 || f.live(it.Id) {
				t.Fatalf("sent %d after settling", n)
			}
		})
	}
}

// With more pending than one batch, a pass still sights every reference, so
// they all settle together instead of one batch per SettleDelay.
func TestMoreThanABatchAllSettleTogether(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	const n = batch + batch/2
	for i := 0; i < n; i++ {
		f.ref(fmt.Sprintf("Bulk %03d", i), "")
	}
	if sent, _ := f.ex.RunOnce(ctx); sent != 0 {
		t.Fatalf("sent %d on first sight", sent)
	}
	f.clock = f.clock.Add(SettleDelay)
	if sent, err := f.ex.RunOnce(ctx); err != nil || sent != n {
		t.Fatalf("sent %d of %d (err %v)", sent, n, err)
	}
}

// The clock is read at each sighting, not once per pass: a version first
// seen after slow exports earlier in the same pass waits a full SettleDelay
// from its own sighting.
func TestAVersionFirstSeenMidPassWaitsFromItsOwnSighting(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	a := f.ref("A", "")
	f.ex.RunOnce(ctx)   // sees A
	c := f.ref("C", "") // created after A, so a pass reaches it after A
	f.clock = f.clock.Add(SettleDelay)
	const slow = 20 * time.Second
	f.ex.beforeFinish = func(string) { f.clock = f.clock.Add(slow) } // A's export is slow
	n, next, err := f.ex.pass(ctx)
	f.ex.beforeFinish = nil
	if err != nil || n != 1 || f.live(a.Id) || !f.live(c.Id) {
		t.Fatalf("pass: sent %d, err %v", n, err)
	}
	sighted := f.clock // C was first seen after A's export
	if want := sighted.Add(SettleDelay); !next.Equal(want) {
		t.Fatalf("C settles at %v, want %v (a full SettleDelay after its sighting)", next, want)
	}
	f.clock = sighted.Add(SettleDelay - time.Second)
	if n, _ := f.ex.RunOnce(ctx); n != 0 || !f.live(c.Id) {
		t.Fatalf("sent %d a second before C settled", n)
	}
	f.clock = sighted.Add(SettleDelay)
	if n, _ := f.ex.RunOnce(ctx); n != 1 || f.live(c.Id) {
		t.Fatalf("sent %d once C settled", n)
	}
}

// An edit is a new version: its wait starts again from when gtdd sees it.
func TestAnEditRestartsTheWait(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	it := f.ref("Draft", "")
	f.ex.RunOnce(ctx)
	f.clock = f.clock.Add(SettleDelay - time.Second)
	note := "edited"
	if _, err := f.items.Update(ctx, it.Id, store.ItemPatch{Note: &note}); err != nil {
		t.Fatal(err)
	}
	f.ex.RunOnce(ctx)
	f.clock = f.clock.Add(time.Second) // the first version would settle now
	if n, _ := f.ex.RunOnce(ctx); n != 0 {
		t.Fatalf("sent %d: the edit did not restart the wait", n)
	}
	f.clock = f.clock.Add(SettleDelay)
	if n, _ := f.ex.RunOnce(ctx); n != 1 {
		t.Fatalf("sent %d after the edit settled", n)
	}
}

// A failing pass keeps what it saw, so a pass that keeps failing never
// restarts another version's wait.
func TestAFailedPassKeepsItsSightings(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	f := newFixture(t)
	ctx := context.Background()
	b := f.ref("B", "") // created first, so passes reach it first
	a := f.ref("A", "")
	f.ex.RunOnce(ctx) // sees both
	f.clock = f.clock.Add(SettleDelay)
	note := "edited" // B's new version, first seen by the failing pass
	if _, err := f.items.Update(ctx, b.Id, store.ItemPatch{Note: &note}); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(f.dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(f.dir, 0o755) })
	if _, err := f.ex.RunOnce(ctx); err == nil { // A is due; its write fails
		t.Fatal("the pass should fail")
	}
	os.Chmod(f.dir, 0o755)
	// Kept: A's sighting and B's new version. Dropped: B's old version, so a
	// long run of failing passes cannot grow the map.
	if len(f.ex.seen) != 2 {
		t.Fatalf("seen after the failed pass = %v, want A and B's new version only", f.ex.seen)
	}
	for k := range f.ex.seen {
		if k == b.Id+"@"+b.UpdatedAt {
			t.Fatalf("B's old version %s survived the failed pass", k)
		}
	}
	f.clock = f.clock.Add(SettleDelay)
	if n, err := f.ex.RunOnce(ctx); err != nil || n != 2 || f.live(a.Id) || f.live(b.Id) {
		t.Fatalf("sent %d (err %v): B's sighting was lost with the failed pass", n, err)
	}
}

// A failing pass also drops a sighting it did not repeat once it is older
// than staleSighting, so ids that stopped being pending cannot pile up
// while every pass fails.
func TestAFailedPassDropsStaleSightingsItDidNotRepeat(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	f := newFixture(t)
	ctx := context.Background()
	x := f.ref("X", "") // created first; it stops being pending below
	a := f.ref("A", "")
	f.ex.RunOnce(ctx) // sees both
	next := domain.StatusNextAction
	if _, err := f.items.Update(ctx, x.Id, store.ItemPatch{Status: &next}); err != nil {
		t.Fatal(err)
	}
	f.clock = f.clock.Add(2 * staleSighting)
	if err := os.Chmod(f.dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(f.dir, 0o755) })
	if _, err := f.ex.RunOnce(ctx); err == nil { // A is due; its write fails
		t.Fatal("the pass should fail")
	}
	if len(f.ex.seen) != 1 {
		t.Fatalf("seen after the failed pass = %v, want only A", f.ex.seen)
	}
	for k := range f.ex.seen {
		if sightingID(k) != a.Id {
			t.Fatalf("kept %s, want only A's sighting", k)
		}
	}
}

func TestWriteFailureLeavesTheItemLive(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	f := newFixture(t)
	it := f.ref("Blocked", "")
	f.ex.RunOnce(context.Background()) // first sight
	f.clock = f.clock.Add(SettleDelay)
	if err := os.Chmod(f.dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(f.dir, 0o755) })
	if _, err := f.ex.RunOnce(context.Background()); err == nil {
		t.Fatal("a failed write must fail the pass")
	}
	if !f.live(it.Id) {
		t.Fatal("item tombstoned although its file was never written")
	}
	os.Chmod(f.dir, 0o755)
	if n := f.run(); n != 1 || f.live(it.Id) {
		t.Fatalf("retry sent %d", n)
	}
}

func TestCrashBetweenWriteAndFinishRewritesTheSamePath(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Crash", "v1")
	ctx := context.Background()
	// The first pass dies after the write: simulate by beginning and writing
	// by hand, exactly as export does, without finishing.
	name := today(f) + " Crash.md"
	page := Render(Page{ID: it.Id, Title: it.Title, Note: it.Note, Captured: mustTime(t, it.CreatedAt)})
	if err := f.db.BeginNoteExport(ctx, it.Id, name, it.UpdatedAt, sum(page)); err != nil {
		t.Fatal(err)
	}
	if err := writeFile(f.dir, name, page, false); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 1 {
		t.Fatalf("sent %d", n)
	}
	if got := f.files(); len(got) != 1 || got[0] != name {
		t.Fatalf("files %v, want the one pending path", got)
	}
	if f.live(it.Id) {
		t.Fatal("not tombstoned on retry")
	}
}

func TestPendingFileEditedByTheUserIsNeverOverwritten(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Edited", "v1")
	ctx := context.Background()
	name := today(f) + " Edited.md"
	page := Render(Page{ID: it.Id, Title: it.Title, Note: it.Note, Captured: mustTime(t, it.CreatedAt)})
	if err := f.db.BeginNoteExport(ctx, it.Id, name, it.UpdatedAt, sum(page)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, name), []byte("my edits"), 0o664); err != nil {
		t.Fatal(err)
	}
	f.run()
	if f.read(name) != "my edits" {
		t.Fatal("the user's edited page was overwritten")
	}
	if got := f.files(); len(got) != 2 {
		t.Fatalf("files %v, want the edited page plus a fresh one", got)
	}
}

func TestEditAfterWriteIsNotTombstonedAndIsRewritten(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Racy", "v1")
	ctx := context.Background()
	edited := false
	f.ex.beforeFinish = func(id string) {
		if edited {
			return
		}
		edited = true
		note := "v2"
		if _, err := f.items.Update(ctx, id, store.ItemPatch{Note: &note}); err != nil {
			t.Fatal(err)
		}
	}
	if n := f.run(); n != 0 {
		t.Fatalf("sent %d although the item changed after its write", n)
	}
	if !f.live(it.Id) {
		t.Fatal("tombstoned an item that changed after its file was written")
	}
	if n := f.run(); n != 1 || f.live(it.Id) {
		t.Fatalf("retry sent %d", n)
	}
	got := f.files()
	if len(got) != 1 || !strings.Contains(f.read(got[0]), "v2") {
		t.Fatalf("files %v: want the same path rewritten with v2", got)
	}
}

func TestUndoBeforeFinishAbandonsAndKeepsTheFile(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Undone", "")
	ctx := context.Background()
	f.ex.beforeFinish = func(id string) {
		inbox := domain.StatusInbox
		if _, err := f.items.Update(ctx, id, store.ItemPatch{Status: &inbox}); err != nil {
			t.Fatal(err)
		}
	}
	f.run()
	f.ex.beforeFinish = nil
	f.run()
	if !f.live(it.Id) {
		t.Fatal("an undone item was tombstoned")
	}
	if e := f.export(it.Id); e == nil || e.State != store.NoteExportAbandoned {
		t.Fatalf("ledger %+v, want abandoned", e)
	}
	if len(f.files()) != 1 {
		t.Fatalf("files %v: the written page must be left in place", f.files())
	}
}

func TestResurrectedReferenceGetsANewFileAndNeverOverwrites(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	it := f.ref("Twice", "v1")
	f.run()
	first := f.files()[0]
	// A later, higher-HLC client write resurrects the row (as LWW allows).
	if _, err := f.db.ExecContext(ctx, `UPDATE items SET deleted_at = NULL, note = 'v2', updated_at = ? WHERE id = ?`,
		f.db.Clock().Now().String(), it.Id); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 1 {
		t.Fatalf("sent %d", n)
	}
	if got := f.files(); len(got) != 2 || !strings.Contains(f.read(first), "v1") {
		t.Fatalf("files %v: the first page must stay as written", got)
	}
}

func TestExporterNeverDeletesAFile(t *testing.T) {
	f := newFixture(t)
	if err := os.WriteFile(filepath.Join(f.dir, "keep.md"), []byte("x"), 0o664); err != nil {
		t.Fatal(err)
	}
	it := f.ref("Undone", "")
	f.ex.beforeFinish = func(id string) {
		if err := f.items.SoftDelete(context.Background(), id); err != nil {
			t.Fatal(err)
		}
	}
	f.run()
	f.ex.beforeFinish = nil
	f.run()
	if got := f.files(); len(got) != 2 {
		t.Fatalf("files %v", got)
	}
	if e := f.export(it.Id); e == nil || e.State != store.NoteExportAbandoned {
		t.Fatalf("ledger %+v, want abandoned", e)
	}
}

func TestFilesAreWrittenAtomicallyWithMode0664(t *testing.T) {
	f := newFixture(t)
	f.ref("Mode", "")
	f.run()
	got := f.files()
	if len(got) != 1 || strings.HasPrefix(got[0], ".") {
		t.Fatalf("files %v: no temp file may be left behind", got)
	}
	st, err := os.Stat(filepath.Join(f.dir, got[0]))
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != fileMode {
		t.Fatalf("mode %v, want %v", st.Mode().Perm(), fileMode)
	}
}

func TestPokeTriggersAPassAndPassesNeverOverlap(t *testing.T) {
	f := newFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	poke := make(chan struct{}, 1)
	done := make(chan struct{})
	// Seen and settled on the exporter's clock before Run starts, so the
	// first pass that takes the lock sends it.
	it := f.ref("Poked", "")
	f.ex.RunOnce(ctx)
	f.clock = f.clock.Add(SettleDelay)
	go func() { f.ex.Run(ctx, poke); close(done) }()

	// A pass running concurrently with Run's passes must serialise on the lock.
	poke <- struct{}{}
	n, err := f.ex.RunOnce(ctx)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for f.live(it.Id) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if f.live(it.Id) {
		t.Fatal("poke did not hand the reference off")
	}
	if got := f.files(); len(got) != 1 {
		t.Fatalf("files %v (RunOnce sent %d): overlapping passes wrote twice", got, n)
	}
	cancel()
	<-done
}

func TestPrepareInbox(t *testing.T) {
	root := t.TempDir()
	if err := PrepareInbox(""); err == nil || !strings.Contains(err.Error(), "GTD_NOTES_INBOX") {
		t.Errorf("unset: %v", err)
	}
	if err := PrepareInbox("rel/inbox"); err == nil {
		t.Error("relative path accepted")
	}
	if err := PrepareInbox(filepath.Join(root, "missing", "inbox")); err == nil || !strings.Contains(err.Error(), "mount") {
		t.Errorf("missing parent: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "missing")); err == nil {
		t.Error("the missing parent was created")
	}
	ok := filepath.Join(root, "inbox")
	if err := PrepareInbox(ok); err != nil {
		t.Fatalf("existing parent: %v", err)
	}
	if es, _ := os.ReadDir(ok); len(es) != 0 {
		t.Errorf("probe left behind: %v", es)
	}
	if os.Geteuid() != 0 {
		os.Chmod(ok, 0o555)
		defer os.Chmod(ok, 0o755)
		if err := PrepareInbox(ok); err == nil || !strings.Contains(err.Error(), "writable") {
			t.Errorf("read-only: %v", err)
		}
	}
}

func mustTime(t *testing.T, h string) time.Time {
	t.Helper()
	tm, err := settledAt(h)
	if err != nil {
		t.Fatal(err)
	}
	return tm.UTC()
}

func sum(b []byte) string { return sha256Sum(b) }

// M37 moved the inbox from SilverBullet's notes volume to Strata's handoff
// volume. A ledger path is relative to the inbox, so a row left pending in
// the old folder is rewritten into the new one under the same name and
// finished, with no error loop.
func TestPendingRowFromTheOldFolderIsRewrittenIntoTheNewOne(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Moved", "v1")
	ctx := context.Background()
	name := today(f) + " Moved.md"
	page := Render(Page{ID: it.Id, Title: it.Title, Note: it.Note, Captured: mustTime(t, it.CreatedAt)})
	if err := f.db.BeginNoteExport(ctx, it.Id, name, it.UpdatedAt, sum(page)); err != nil {
		t.Fatal(err)
	}
	if err := writeFile(f.dir, name, page, false); err != nil {
		t.Fatal(err)
	}
	// The deploy: a new, empty folder.
	newDir := filepath.Join(t.TempDir(), "handoff", "inbox")
	if err := os.Mkdir(filepath.Dir(newDir), 0o775); err != nil {
		t.Fatal(err)
	}
	if err := PrepareInbox(newDir); err != nil {
		t.Fatal(err)
	}
	f.ex = New(f.db, newDir, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithNow(func() time.Time { return f.clock }), WithLocation(time.UTC))
	if n := f.run(); n != 1 {
		t.Fatalf("sent %d", n)
	}
	if f.live(it.Id) {
		t.Fatal("not tombstoned")
	}
	b, err := os.ReadFile(filepath.Join(newDir, name))
	if err != nil || string(b) != string(page) {
		t.Fatalf("new folder's %s = %q, %v", name, b, err)
	}
	if got := f.read(name); got != string(page) {
		t.Fatalf("old file changed: %q", got)
	}
	if n := f.run(); n != 0 {
		t.Fatalf("second pass sent %d", n)
	}
}

// M37: stratad claims a file (renames it away) as soon as it sees it, so a
// pending row's file can be missing. gtdd then writes it again under the
// same name and finishes; it never errors or picks a new name.
func TestPendingFileClaimedAwayIsRewrittenUnderTheSameName(t *testing.T) {
	f := newFixture(t)
	it := f.ref("Claimed", "v1")
	ctx := context.Background()
	name := today(f) + " Claimed.md"
	page := Render(Page{ID: it.Id, Title: it.Title, Note: it.Note, Captured: mustTime(t, it.CreatedAt)})
	if err := f.db.BeginNoteExport(ctx, it.Id, name, it.UpdatedAt, sum(page)); err != nil {
		t.Fatal(err)
	}
	if err := writeFile(f.dir, name, page, false); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(f.dir, ".claimed"), 0o775); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(f.dir, name), filepath.Join(f.dir, ".claimed", name)); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 1 {
		t.Fatalf("sent %d", n)
	}
	if f.live(it.Id) {
		t.Fatal("not tombstoned")
	}
	if got := f.read(name); got != string(page) {
		t.Fatalf("rewritten %s = %q", name, got)
	}
	if b, err := os.ReadFile(filepath.Join(f.dir, ".claimed", name)); err != nil || string(b) != string(page) {
		t.Fatalf("claimed file touched: %q, %v", b, err)
	}
}
