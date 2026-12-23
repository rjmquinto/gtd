package handoff

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"

	// The hand-off's other half: a test-only import, like api_test's gtd
	// handler, so the page gtdd writes is the page this test reads.
	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/notes"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

type fixture struct {
	t   *testing.T
	db  *store.DB
	dir string
	im  *Importer
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "strata.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	dir := filepath.Join(t.TempDir(), "inbox")
	if err := PrepareInbox(dir); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	return &fixture{t: t, db: db, dir: dir,
		im: New(db, dir, quiet, WithNow(func() time.Time { return now }), WithLocation(time.UTC))}
}

// drop writes a file into the drop folder with an mtime offset (seconds)
// so the pass order is fixed.
func (f *fixture) drop(name, content string, age int) {
	f.t.Helper()
	p := filepath.Join(f.dir, name)
	if err := os.WriteFile(p, []byte(content), 0o664); err != nil {
		f.t.Fatal(err)
	}
	mt := time.Now().Add(-time.Hour + time.Duration(age)*time.Second)
	if err := os.Chtimes(p, mt, mt); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) run() int {
	f.t.Helper()
	n, err := f.im.RunOnce(context.Background())
	if err != nil {
		f.t.Fatalf("RunOnce: %v", err)
	}
	return n
}

func (f *fixture) ls(sub string) []string {
	f.t.Helper()
	es, err := os.ReadDir(filepath.Join(f.dir, sub))
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, e := range es {
		if !e.IsDir() {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}

// titles returns the live reference pages' titles (daily pages, which
// hold the M40 links, left out; see days), in creation order.
func (f *fixture) titles() []string {
	f.t.Helper()
	return f.live(false)
}

// days returns the live daily pages' titles, in creation order.
func (f *fixture) days() []string {
	f.t.Helper()
	return f.live(true)
}

func (f *fixture) live(daily bool) []string {
	f.t.Helper()
	ps, err := f.db.Pages(context.Background())
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, p := range ps {
		if p.DeletedAt == nil && strings.HasPrefix(p.ID, store.DailyPrefix) == daily {
			out = append(out, p.Title)
		}
	}
	return out
}

// texts returns a page's live blocks' texts in outline order (depth-first),
// each prefixed by two spaces per level.
func (f *fixture) texts(title string) []string {
	f.t.Helper()
	bs, err := f.db.LiveBlocks(context.Background(), export.PageIDFor(title))
	if err != nil {
		f.t.Fatal(err)
	}
	kids := map[string][]store.Block{}
	for _, b := range bs {
		k := ""
		if b.ParentID != nil {
			k = *b.ParentID
		}
		kids[k] = append(kids[k], b)
	}
	var out []string
	var walk func(parent string, depth int)
	walk = func(parent string, depth int) {
		cs := kids[parent]
		sort.Slice(cs, func(i, j int) bool { return cs[i].SortKey < cs[j].SortKey })
		for _, b := range cs {
			out = append(out, strings.Repeat("  ", depth)+b.Text)
			walk(b.ID, depth+1)
		}
	}
	walk("", 0)
	return out
}

func rendered(title, note, project string) string {
	return string(notes.Render(notes.Page{
		ID: "0190a0a0-0000-7000-8000-000000000001", Title: title, Note: note,
		Captured: time.Date(2026, 12, 19, 8, 0, 0, 0, time.UTC), ProjectTitle: project,
	}))
}

func eq(t *testing.T, what string, got, want []string) {
	t.Helper()
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("%s:\n got %q\nwant %q", what, got, want)
	}
}

func TestAGtddPageImportsWithTheInboxBlockAndItsNoteAsBlocks(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 This is a note to myself.md", rendered("This is a note to myself",
		"See [[Ideas|my ideas]] and [[Paper#Results]].\n\n- point one\n  - nested\n- point two\n", ""), 0)
	if n := f.run(); n != 1 {
		t.Fatalf("imported %d", n)
	}
	const title = "2026-12-19 This is a note to myself"
	eq(t, "titles", f.titles(), []string{title})
	eq(t, "blocks", f.texts(title), []string{
		"#inbox · captured 2026-12-19",
		"See my ideas ([[Ideas]]) and [[Paper]].",
		"point one",
		"  nested",
		"point two",
	})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 This is a note to myself.md"})
	eq(t, "inbox", f.ls(""), nil)
	eq(t, "failed", f.ls(FailedDir), nil)
}

// The title starts with an ISO date, and a bare date is a daily page's
// title: an empty title must still never land on the daily page.
func TestAnUntitledReferenceNeverBecomesTheDailyPage(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 x.md", "---\ntitle: \"  ]] \"\ncaptured: 2026-12-19\n---\nbody\n", 0)
	if n := f.run(); n != 1 {
		t.Fatalf("imported %d", n)
	}
	const title = "2026-12-19 Untitled"
	eq(t, "titles", f.titles(), []string{title})
	if id := export.PageIDFor(title); strings.HasPrefix(id, "daily-") {
		t.Fatalf("page id %q is a daily page", id)
	}
	eq(t, "blocks", f.texts(title), []string{"#inbox · captured 2026-12-19", "body"})
}

func TestTheProjectLineAppearsOnlyWithAProject(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 With.md", rendered("With", "", "Garage [[shelves]]\nphase 2 #urgent (#q3) C#"), 0)
	f.drop("2026-12-19 Without.md", rendered("Without", "", ""), 1)
	f.run()
	eq(t, "with", f.texts("2026-12-19 With"), []string{"#inbox · captured 2026-12-19 · project: Garage [shelves] phase 2 # urgent (# q3) C#"})
	eq(t, "without", f.texts("2026-12-19 Without"), []string{"#inbox · captured 2026-12-19"})
}

func TestTitleCollisionsAreNumbered(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Same.md", rendered("Same", "a", ""), 0)
	f.drop("2026-12-19 Same (2).md", rendered("same", "b", ""), 1)
	f.drop("2026-12-19 Same (3).md", rendered("Same", "c", ""), 2)
	if n := f.run(); n != 3 {
		t.Fatalf("imported %d", n)
	}
	// Titles collide by title key (case-insensitively), as links do.
	eq(t, "titles", f.titles(), []string{"2026-12-19 Same", "2026-12-19 same (2)", "2026-12-19 Same (3)"})
	eq(t, "third", f.texts("2026-12-19 Same (3)"), []string{"#inbox · captured 2026-12-19", "c"})
}

func TestARetryAfterACrashBetweenCommitAndMoveWritesNothingAndMoves(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Crash.md", rendered("Crash", "body", ""), 0)
	boom := errors.New("crash")
	f.im.afterCommit = func(string) error { return boom }
	if _, err := f.im.RunOnce(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("RunOnce = %v", err)
	}
	eq(t, "claimed after crash", f.ls(ClaimDir), []string{"2026-12-19 Crash.md"})
	seq, _ := f.db.MaxSeq(context.Background())
	f.im.afterCommit = nil
	if n := f.run(); n != 1 {
		t.Fatalf("retry moved %d", n)
	}
	if after, _ := f.db.MaxSeq(context.Background()); after != seq {
		t.Fatalf("retry wrote rows: server_seq %d -> %d", seq, after)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Crash"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Crash.md"})
}

func TestChangedBytesUnderTheSameNameGiveANewPage(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Racy.md", rendered("Racy", "v1", ""), 0)
	f.run()
	// gtdd rewrote its pending path after an edit mid-export.
	f.drop("2026-12-19 Racy.md", rendered("Racy", "v2", ""), 1)
	f.run()
	eq(t, "titles", f.titles(), []string{"2026-12-19 Racy", "2026-12-19 Racy (2)"})
	eq(t, "v2", f.texts("2026-12-19 Racy (2)"), []string{"#inbox · captured 2026-12-19", "v2"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Racy (2).md", "2026-12-19 Racy.md"})
	// The same bytes again (gtdd re-sending after its own crash) write
	// nothing, and the file still moves, under a third name.
	f.drop("2026-12-19 Racy.md", rendered("Racy", "v2", ""), 2)
	f.run()
	eq(t, "titles after resend", f.titles(), []string{"2026-12-19 Racy", "2026-12-19 Racy (2)"})
	eq(t, "done after resend", f.ls(DoneDir), []string{"2026-12-19 Racy (2).md", "2026-12-19 Racy (3).md", "2026-12-19 Racy.md"})
}

func TestDotTempAndOtherFilesAreIgnored(t *testing.T) {
	f := newFixture(t)
	f.drop(".gtdd-123.tmp", rendered("Temp", "", ""), 0)
	f.drop(".hidden.md", rendered("Hidden", "", ""), 1)
	f.drop("picture.png", "png", 2)
	if err := os.Symlink(filepath.Join(f.dir, ".hidden.md"), filepath.Join(f.dir, "link.md")); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 0 {
		t.Fatalf("imported %d", n)
	}
	eq(t, "titles", f.titles(), nil)
	eq(t, "inbox", f.ls(""), []string{".gtdd-123.tmp", ".hidden.md", "link.md", "picture.png"})
}

func TestTheMoveNeverOverwritesInDone(t *testing.T) {
	f := newFixture(t)
	old := filepath.Join(f.dir, DoneDir, "2026-12-19 Kept.md")
	if err := os.WriteFile(old, []byte("an older file"), 0o664); err != nil {
		t.Fatal(err)
	}
	f.drop("2026-12-19 Kept.md", rendered("Kept", "new", ""), 0)
	f.run()
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Kept (2).md", "2026-12-19 Kept.md"})
	if b, _ := os.ReadFile(old); string(b) != "an older file" {
		t.Fatalf("overwritten: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(f.dir, DoneDir, "2026-12-19 Kept (2).md")); !strings.Contains(string(b), "new") {
		t.Fatalf("moved file = %q", b)
	}
}

func TestABadFileGoesToFailedAndTheQueueContinues(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Bad utf8.md", "---\ntitle: \"x\"\n---\n\xff\xfe\n", 0)
	f.drop("2026-12-19 Huge.md", strings.Repeat("a", MaxBytes+1), 1)
	f.drop("2026-12-19 Good.md", rendered("Good", "", ""), 2)
	if n := f.run(); n != 1 {
		t.Fatalf("imported %d", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Good"})
	eq(t, "failed", f.ls(FailedDir), []string{"2026-12-19 Bad utf8.md", "2026-12-19 Huge.md"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Good.md"})
}

func TestADatabaseErrorStopsThePassAndKeepsTheFile(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Later.md", rendered("Later", "", ""), 0)
	f.db.Close()
	if _, err := f.im.RunOnce(context.Background()); err == nil {
		t.Fatal("RunOnce on a closed database succeeded")
	}
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Later.md"})
	eq(t, "failed", f.ls(FailedDir), nil)
	eq(t, "done", f.ls(DoneDir), nil)
}

func TestFallbacksForAFileWithoutFrontmatter(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-11-02 From the name.md", "just a note\n", 0)
	f.drop("No date.md", "", 1)
	f.drop("2026-11-03 Bad captured.md", "---\ncaptured: soon\ntitle: 'It''s [[odd]]]'\n---\nx\n", 2)
	f.run()
	eq(t, "titles", f.titles(), []string{"2026-11-02 From the name", "2026-12-19 No date", "2026-11-03 It's [odd"})
	eq(t, "named", f.texts("2026-11-02 From the name"), []string{"#inbox · captured 2026-11-02", "just a note"})
	eq(t, "empty", f.texts("2026-12-19 No date"), []string{"#inbox · captured 2026-12-19"})
}

func TestAPageLeftDeletedAtTheIdIsRevivedAndItsBlocksRetired(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	const title = "2026-12-19 Again"
	id := export.PageIDFor(title)
	now := f.db.Clock().Now().String()
	del := f.db.Clock().Now().String()
	if res, err := f.db.Apply(ctx, []store.Change{
		{Kind: store.KindPage, Page: &store.Page{ID: id, Title: title, CreatedAt: now, UpdatedAt: del, DeletedAt: &del}},
		{Kind: store.KindBlock, Block: &store.Block{ID: "left", PageID: id, SortKey: "V", Text: "stale", CreatedAt: now, UpdatedAt: now}},
	}); err != nil || len(res.Rejected) > 0 {
		t.Fatalf("seed: %v %+v", err, res)
	}
	f.drop("2026-12-19 Again.md", rendered("Again", "fresh", ""), 0)
	f.run()
	eq(t, "titles", f.titles(), []string{title})
	eq(t, "blocks", f.texts(title), []string{"#inbox · captured 2026-12-19", "fresh"})
}

func TestPrepareInbox(t *testing.T) {
	root := t.TempDir()
	if err := PrepareInbox(""); err == nil || !strings.Contains(err.Error(), "STRATA_HANDOFF") {
		t.Fatalf("unset: %v", err)
	}
	if err := PrepareInbox("rel/inbox"); err == nil {
		t.Fatal("relative path accepted")
	}
	if err := PrepareInbox(filepath.Join(root, "missing", "inbox")); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Fatalf("missing parent: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "missing")); !os.IsNotExist(err) {
		t.Fatal("the missing parent was created")
	}
	dir := filepath.Join(root, "inbox")
	if err := PrepareInbox(dir); err != nil {
		t.Fatal(err)
	}
	for _, sub := range []string{DoneDir, FailedDir, ClaimDir} {
		if st, err := os.Stat(filepath.Join(dir, sub)); err != nil || !st.IsDir() {
			t.Fatalf("%s: %v", sub, err)
		}
	}
	if err := PrepareInbox(dir); err != nil {
		t.Fatalf("second run: %v", err)
	}
	if os.Geteuid() != 0 {
		ro := filepath.Join(root, "ro")
		if err := os.Mkdir(ro, 0o555); err != nil {
			t.Fatal(err)
		}
		if err := PrepareInbox(ro); err == nil || !strings.Contains(err.Error(), "not writable") {
			t.Fatalf("read-only: %v", err)
		}
	}
}

func TestARewriteDuringTheImportLandsAtTheFreedNameForTheNextPass(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Swap.md", rendered("Swap", "v1", ""), 0)
	f.im.afterClaim = func(name string) error {
		// gtdd renames a rewritten pending file over its ledger name, which
		// the claim has freed.
		tmp := filepath.Join(f.dir, ".gtdd-1.tmp")
		if err := os.WriteFile(tmp, []byte(rendered("Swap", "v2", "")), 0o664); err != nil {
			return err
		}
		return os.Rename(tmp, filepath.Join(f.dir, name))
	}
	if n := f.run(); n != 1 {
		t.Fatalf("moved %d", n)
	}
	eq(t, "v1", f.texts("2026-12-19 Swap"), []string{"#inbox · captured 2026-12-19", "v1"})
	eq(t, "inbox", f.ls(""), []string{"2026-12-19 Swap.md"})
	f.im.afterClaim = nil
	if n := f.run(); n != 1 {
		t.Fatalf("second pass moved %d", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Swap", "2026-12-19 Swap (2)"})
	eq(t, "v2", f.texts("2026-12-19 Swap (2)"), []string{"#inbox · captured 2026-12-19", "v2"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Swap (2).md", "2026-12-19 Swap.md"})
	if b, _ := os.ReadFile(filepath.Join(f.dir, DoneDir, "2026-12-19 Swap.md")); !strings.Contains(string(b), "v1") {
		t.Fatalf("done/ holds %q, want v1", b)
	}
	eq(t, "claimed", f.ls(ClaimDir), nil)
}

func TestACrashAfterTheClaimIsFinishedByTheNextPass(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Claimed.md", rendered("Claimed", "body", ""), 0)
	boom := errors.New("crash")
	f.im.afterClaim = func(string) error { return boom }
	if _, err := f.im.RunOnce(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("RunOnce = %v", err)
	}
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Claimed.md"})
	eq(t, "inbox", f.ls(""), nil)
	f.im.afterClaim = nil
	// gtdd's own crash retry writes the same bytes at the freed name: the
	// leftover claim is finished first, and the resend is imported once.
	f.drop("2026-12-19 Claimed.md", rendered("Claimed", "body", ""), 1)
	if n := f.run(); n != 2 {
		t.Fatalf("moved %d, want the claim and the resend", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Claimed"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Claimed (2).md", "2026-12-19 Claimed.md"})
	eq(t, "claimed", f.ls(ClaimDir), nil)
}

func TestAReadErrorKeepsTheFileClaimedForTheNextPass(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a 0000 file")
	}
	f := newFixture(t)
	f.drop("2026-12-19 Locked.md", rendered("Locked", "", ""), 0)
	claimed := filepath.Join(f.dir, ClaimDir, "2026-12-19 Locked.md")
	f.im.afterClaim = func(string) error { return os.Chmod(claimed, 0) }
	if _, err := f.im.RunOnce(context.Background()); err == nil {
		t.Fatal("RunOnce with an unreadable file succeeded")
	}
	eq(t, "failed", f.ls(FailedDir), nil)
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Locked.md"})
	f.im.afterClaim = nil
	if err := os.Chmod(claimed, 0o664); err != nil {
		t.Fatal(err)
	}
	if n := f.run(); n != 1 {
		t.Fatalf("retry moved %d", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Locked"})
}

func TestSameBytesUnderTwoNamesAreTwoPages(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 First.md", "same note\n", 0)
	f.drop("2026-12-19 Second.md", "same note\n", 1)
	if n := f.run(); n != 2 {
		t.Fatalf("moved %d", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 First", "2026-12-19 Second"})
}

func TestAStuckFileNeverBlocksTheOthersAndGoesToFailedInTheEnd(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a 0000 file")
	}
	f := newFixture(t)
	stuck := filepath.Join(f.dir, ClaimDir, "2026-12-19 Stuck.md")
	if err := os.WriteFile(stuck, []byte(rendered("Stuck", "", "")), 0); err != nil {
		t.Fatal(err)
	}
	f.drop("2026-12-19 Next.md", rendered("Next", "", ""), 0)
	n, err := f.im.RunOnce(context.Background())
	if err == nil || n != 1 {
		t.Fatalf("RunOnce = %d, %v; want the other file imported and the stuck one reported", n, err)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Next"})
	for i := 2; i < MaxAttempts; i++ {
		f.im.RunOnce(context.Background()) //nolint:errcheck // fails on the stuck file by design
	}
	eq(t, "still claimed", f.ls(ClaimDir), []string{"2026-12-19 Stuck.md"})
	f.drop("2026-12-19 Later.md", rendered("Later", "", ""), 1)
	if n, _ := f.im.RunOnce(context.Background()); n != 1 {
		t.Fatalf("pass %d imported %d", MaxAttempts, n)
	}
	eq(t, "failed", f.ls(FailedDir), []string{"2026-12-19 Stuck.md"})
	eq(t, "claimed", f.ls(ClaimDir), nil)
	if n := f.run(); n != 0 {
		t.Fatalf("a clean pass after it imported %d", n)
	}
}

func TestADatabaseThatDoesNotAnswerCountsNothing(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Wait.md", rendered("Wait", "", ""), 0)
	f.db.Close()
	for i := 0; i < MaxAttempts+1; i++ {
		if _, err := f.im.RunOnce(context.Background()); err == nil {
			t.Fatal("RunOnce on a closed database succeeded")
		}
	}
	eq(t, "failed", f.ls(FailedDir), nil)
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Wait.md"})
}

func TestALongNameStillGetsANumberedNameWithin255Bytes(t *testing.T) {
	f := newFixture(t)
	// The test needs names of up to 255 bytes (NAME_MAX on Linux's usual
	// file systems); some (eCryptfs, CI runners' temp mounts) allow fewer.
	probe := filepath.Join(f.dir, strings.Repeat("p", 255))
	if err := os.WriteFile(probe, nil, 0o600); errors.Is(err, syscall.ENAMETOOLONG) {
		t.Skip("file system limits names to < 255 bytes")
	} else if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(probe); err != nil {
		t.Fatal(err)
	}
	name := "2026-12-19 " + strings.Repeat("漢", 80) + ".md" // gtdd's longest: 254 bytes
	if len(name) != 254 {
		t.Fatalf("name is %d bytes", len(name))
	}
	if err := os.WriteFile(filepath.Join(f.dir, DoneDir, name), []byte("older"), 0o664); err != nil {
		t.Fatal(err)
	}
	f.drop(name, rendered(strings.Repeat("漢", 80), "", ""), 0)
	if n := f.run(); n != 1 {
		t.Fatalf("moved %d", n)
	}
	got := f.ls(DoneDir)
	if len(got) != 2 {
		t.Fatalf("done = %q", got)
	}
	for _, g := range got {
		if len(g) > 255 || !utf8.ValidString(g) {
			t.Errorf("name %q: %d bytes", g, len(g))
		}
	}
	want := "2026-12-19 " + strings.Repeat("漢", 79) + " (2).md" // 255 bytes
	if got[0] != want && got[1] != want {
		t.Fatalf("done = %q, want %q", got, want)
	}
	eq(t, "claimed", f.ls(ClaimDir), nil)
}

func TestAStopBetweenTheLinkAndTheRemoveLeavesOneFileInDone(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Half.md", rendered("Half", "", ""), 0)
	boom := errors.New("crash")
	f.im.afterCommit = func(name string) error {
		if err := os.Link(filepath.Join(f.dir, ClaimDir, name), filepath.Join(f.dir, DoneDir, name)); err != nil {
			return err
		}
		return boom
	}
	if _, err := f.im.RunOnce(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("RunOnce = %v", err)
	}
	f.im.afterCommit = nil
	if n := f.run(); n != 1 {
		t.Fatalf("retry moved %d", n)
	}
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Half.md"})
	eq(t, "claimed", f.ls(ClaimDir), nil)
}

func TestFoldersRemovedByHandAreMadeAgain(t *testing.T) {
	f := newFixture(t)
	for _, sub := range []string{DoneDir, FailedDir, ClaimDir} {
		if err := os.Remove(filepath.Join(f.dir, sub)); err != nil {
			t.Fatal(err)
		}
	}
	f.drop("2026-12-19 Back.md", rendered("Back", "", ""), 0)
	if n := f.run(); n != 1 {
		t.Fatalf("moved %d", n)
	}
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Back.md"})
}

func TestTheSameFileAfterItsPageWasDeletedIsImportedAgain(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	page := rendered("Gone", "body", "")
	f.drop("2026-12-19 Gone.md", page, 0)
	f.run()
	ps, err := f.db.Pages(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var p store.Page
	for _, q := range ps {
		if q.Title == "2026-12-19 Gone" {
			p = q
		}
	}
	if p.ID == "" {
		t.Fatalf("no page in %v", ps)
	}
	del := f.db.Clock().Now().String()
	p.UpdatedAt, p.DeletedAt = del, &del
	if res, err := f.db.Apply(ctx, []store.Change{{Kind: store.KindPage, Page: &p}}); err != nil || len(res.Rejected) > 0 {
		t.Fatalf("delete: %v %+v", err, res)
	}
	eq(t, "after delete", f.titles(), nil)
	// Undo and re-file in GTD with nothing changed: the same name and bytes.
	f.drop("2026-12-19 Gone.md", page, 1)
	if n := f.run(); n != 1 {
		t.Fatalf("moved %d", n)
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Gone"})
	eq(t, "blocks", f.texts("2026-12-19 Gone"), []string{"#inbox · captured 2026-12-19", "body"})
	// The day's link to the title is still there: no second one.
	eq(t, "journal", f.texts("2026-12-19"), []string{"[[2026-12-19 Gone]]"})
	// While the page is live, the same file again still writes nothing.
	seq, _ := f.db.MaxSeq(ctx)
	f.drop("2026-12-19 Gone.md", page, 2)
	f.run()
	if after, _ := f.db.MaxSeq(ctx); after != seq {
		t.Fatalf("a resend with the page live wrote rows: %d -> %d", seq, after)
	}
}

// A store failure a ping does not notice (here a missing table, as for a
// full disk or a read-only database) stops the pass and counts nothing, so
// no waiting file is sent to failed/.
func TestAStoreWriteFailureCountsNothing(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Wait.md", rendered("Wait", "", ""), 0)
	if _, err := f.db.ExecContext(context.Background(), `DROP TABLE meta`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < MaxAttempts+1; i++ {
		if _, err := f.im.RunOnce(context.Background()); err == nil {
			t.Fatal("RunOnce with a broken store succeeded")
		}
	}
	eq(t, "failed", f.ls(FailedDir), nil)
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Wait.md"})
}

func TestAnImportedFileThatCannotMoveIntoDoneSaysSoInFailed(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes a 0555 folder")
	}
	f := newFixture(t)
	var logs bytes.Buffer
	f.im.log = slog.New(slog.NewTextHandler(&logs, nil))
	done := filepath.Join(f.dir, DoneDir)
	if err := os.Chmod(done, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(done, 0o775) }) //nolint:errcheck // best effort
	f.drop("2026-12-19 Stuck move.md", rendered("Stuck move", "", ""), 0)
	for i := 0; i < MaxAttempts; i++ {
		f.im.RunOnce(context.Background()) //nolint:errcheck // the move fails by design
	}
	eq(t, "titles", f.titles(), []string{"2026-12-19 Stuck move"})
	eq(t, "failed", f.ls(FailedDir), []string{"2026-12-19 Stuck move.md"})
	if !strings.Contains(logs.String(), `imported, but could not move into done/`) || !strings.Contains(logs.String(), `title="2026-12-19 Stuck move"`) {
		t.Fatalf("log does not say it was imported:\n%s", logs.String())
	}
	if strings.Contains(logs.String(), "file not imported") {
		t.Fatalf("log says not imported:\n%s", logs.String())
	}
}

// dayBlocks returns the day's live top-level blocks, in key order.
func (f *fixture) dayBlocks(day string) []store.Block {
	f.t.Helper()
	bs, err := f.db.LiveBlocks(context.Background(), "daily-"+day)
	if err != nil {
		f.t.Fatal(err)
	}
	var out []store.Block
	for _, b := range bs {
		if b.ParentID == nil {
			out = append(out, b)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SortKey < out[j].SortKey })
	return out
}

func (f *fixture) seed(cs ...store.Change) {
	f.t.Helper()
	if res, err := f.db.Apply(context.Background(), cs); err != nil || len(res.Rejected) > 0 {
		f.t.Fatalf("seed: %v %+v", err, res)
	}
}

func dayPage(day, created, updated string, deleted *string) store.Change {
	return store.Change{Kind: store.KindPage, Page: &store.Page{ID: "daily-" + day, Title: day, CreatedAt: created, UpdatedAt: updated, DeletedAt: deleted}}
}

func block(id, page string, parent *string, key, text, at string) store.Change {
	return store.Change{Kind: store.KindBlock, Block: &store.Block{ID: id, PageID: page, ParentID: parent, SortKey: key, Text: text, CreatedAt: at, UpdatedAt: at}}
}

func TestAReferenceIsLinkedFromItsEmptyDaysNewJournal(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 New Note.md", rendered("New Note", "body", ""), 0)
	if n := f.run(); n != 1 {
		t.Fatalf("imported %d", n)
	}
	eq(t, "days", f.days(), []string{"2026-12-19"})
	eq(t, "journal", f.texts("2026-12-19"), []string{"[[2026-12-19 New Note]]"})
	ps, _ := f.db.Pages(context.Background())
	for _, p := range ps {
		if p.Title == "2026-12-19" && p.ID != "daily-2026-12-19" {
			t.Fatalf("daily page id %q", p.ID)
		}
	}
	// Above the client's empty-day placeholder ("V"), never tied with it.
	if bs := f.dayBlocks("2026-12-19"); bs[0].SortKey <= dailyFloor {
		t.Fatalf("key %q is not above %q", bs[0].SortKey, dailyFloor)
	}
	eq(t, "page", f.texts("2026-12-19 New Note"), []string{"#inbox · captured 2026-12-19", "body"})
}

func TestTheLinkIsTheDaysLastTopLevelBlockAndTouchesNothingElse(t *testing.T) {
	for _, c := range []struct {
		name string
		keys []string // top-level keys of the day's two blocks
		want string
	}{
		{"above the floor", []string{"G", "k"}, "l"},
		{"below the floor", []string{"3", "5"}, "W"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newFixture(t)
			at := f.db.Clock().Now().String()
			parent := "b2"
			f.seed(dayPage("2026-12-19", at, at, nil),
				block("b1", "daily-2026-12-19", nil, c.keys[0], "first", at),
				block("b2", "daily-2026-12-19", nil, c.keys[1], "second", at),
				// A nested block's larger key does not move the link.
				block("b3", "daily-2026-12-19", &parent, "zz", "child", at))
			before, _ := f.db.LiveBlocks(context.Background(), "daily-2026-12-19")
			pagesBefore, _ := f.db.Pages(context.Background())
			f.drop("2026-12-19 Late.md", rendered("Late", "", ""), 0)
			f.run()
			eq(t, "journal", f.texts("2026-12-19"), []string{"first", "second", "  child", "[[2026-12-19 Late]]"})
			bs := f.dayBlocks("2026-12-19")
			if got := bs[len(bs)-1].SortKey; got != c.want {
				t.Fatalf("link key %q, want %q", got, c.want)
			}
			after, _ := f.db.LiveBlocks(context.Background(), "daily-2026-12-19")
			kept := map[string]store.Block{}
			for _, b := range after {
				kept[b.ID] = b
			}
			for _, b := range before {
				a := kept[b.ID]
				if a.Text != b.Text || a.SortKey != b.SortKey || a.UpdatedAt != b.UpdatedAt || a.ServerSeq != b.ServerSeq {
					t.Fatalf("block %s changed: %+v -> %+v", b.ID, b, a)
				}
			}
			pagesAfter, _ := f.db.Pages(context.Background())
			for _, p := range pagesBefore {
				for _, q := range pagesAfter {
					if q.ID == p.ID && (q.UpdatedAt != p.UpdatedAt || q.ServerSeq != p.ServerSeq) {
						t.Fatalf("live daily page row rewritten: %+v -> %+v", p, q)
					}
				}
			}
		})
	}
}

// The capture date, the page title's, picks the day: a reference handed off
// days after its capture lands on that past day.
func TestTheLinkGoesOnTheCaptureDayNotTheImportDay(t *testing.T) {
	f := newFixture(t)
	f.im.now = func() time.Time { return time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC) }
	f.drop("2026-12-20 Old capture.md", "---\ntitle: \"Old capture\"\ncaptured: 2026-12-20\n---\nx\n", 0)
	f.run()
	eq(t, "days", f.days(), []string{"2026-12-20"})
	eq(t, "journal", f.texts("2026-12-20"), []string{"[[2026-12-20 Old capture]]"})
}

func TestADuplicateTitleIsLinkedWithItsSuffix(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Same.md", rendered("Same", "a", ""), 0)
	f.drop("2026-12-19 Same (2).md", rendered("Same", "b", ""), 1)
	f.run()
	eq(t, "journal", f.texts("2026-12-19"), []string{"[[2026-12-19 Same]]", "[[2026-12-19 Same (2)]]"})
}

func TestARetryAddsNoSecondLink(t *testing.T) {
	f := newFixture(t)
	f.drop("2026-12-19 Crash.md", rendered("Crash", "body", ""), 0)
	boom := errors.New("crash")
	f.im.afterCommit = func(string) error { return boom }
	if _, err := f.im.RunOnce(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("RunOnce = %v", err)
	}
	f.im.afterCommit = nil
	f.run()
	// The same bytes again while the page is live: the retry path too.
	f.drop("2026-12-19 Crash.md", rendered("Crash", "body", ""), 1)
	f.run()
	eq(t, "journal", f.texts("2026-12-19"), []string{"[[2026-12-19 Crash]]"})
	eq(t, "done", f.ls(DoneDir), []string{"2026-12-19 Crash (2).md", "2026-12-19 Crash.md"})
}

// Daily pages are never deleted in the app, but a tombstoned one (a sync
// from elsewhere) is revived with its created_at, and the blocks still live
// at its id stay: they are that day's journal.
func TestATombstonedDayIsRevived(t *testing.T) {
	f := newFixture(t)
	created := f.db.Clock().Now().String()
	del := f.db.Clock().Now().String()
	f.seed(dayPage("2026-12-19", created, del, &del),
		block("kept", "daily-2026-12-19", nil, "V", "kept", created))
	f.drop("2026-12-19 Back.md", rendered("Back", "", ""), 0)
	f.run()
	eq(t, "days", f.days(), []string{"2026-12-19"})
	eq(t, "journal", f.texts("2026-12-19"), []string{"kept", "[[2026-12-19 Back]]"})
	ps, _ := f.db.Pages(context.Background())
	for _, p := range ps {
		if p.ID == "daily-2026-12-19" && p.CreatedAt != created {
			t.Fatalf("created_at %q, want %q", p.CreatedAt, created)
		}
	}
}

// The page, the link and the meta row are one transaction: a store error
// writing the link leaves none of them, and the next pass writes all three
// once.
func TestAFailedLinkRollsBackThePageAndTheMetaRow(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	if _, err := f.db.ExecContext(ctx, `CREATE TRIGGER no_daily BEFORE INSERT ON blocks
		WHEN NEW.page_id LIKE 'daily-%' BEGIN SELECT RAISE(ABORT, 'boom'); END`); err != nil {
		t.Fatal(err)
	}
	f.drop("2026-12-19 Atomic.md", rendered("Atomic", "body", ""), 0)
	if _, err := f.im.RunOnce(ctx); err == nil {
		t.Fatal("RunOnce with a failing link write succeeded")
	}
	eq(t, "titles", f.titles(), nil)
	eq(t, "days", f.days(), nil)
	var metas int
	if err := f.db.QueryRowContext(ctx, `SELECT count(*) FROM meta WHERE key LIKE 'handoff:%'`).Scan(&metas); err != nil || metas != 0 {
		t.Fatalf("meta rows %d %v", metas, err)
	}
	eq(t, "claimed", f.ls(ClaimDir), []string{"2026-12-19 Atomic.md"})
	if _, err := f.db.ExecContext(ctx, `DROP TRIGGER no_daily`); err != nil {
		t.Fatal(err)
	}
	f.run()
	eq(t, "titles after", f.titles(), []string{"2026-12-19 Atomic"})
	eq(t, "journal", f.texts("2026-12-19"), []string{"[[2026-12-19 Atomic]]"})
}
