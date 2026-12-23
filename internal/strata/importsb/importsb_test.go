package importsb

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

const space = "testdata/space"

func openDB(t *testing.T) (*store.DB, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "strata.db")
	db, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db, p
}

func readSpace(t *testing.T, p string) *Plan {
	t.Helper()
	plan, err := Read(p)
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func skips(r Report) map[string]Reason {
	m := map[string]Reason{}
	for _, s := range r.Skipped {
		m[s.Path] = s.Reason
	}
	return m
}

// seed writes pages straight into db, as a device's push would.
func seed(t *testing.T, db *store.DB, ps ...store.Page) {
	t.Helper()
	var cs []store.Change
	for i := range ps {
		cs = append(cs, store.Change{Kind: store.KindPage, Page: &ps[i]})
	}
	res, err := db.Apply(context.Background(), cs)
	if err != nil || len(res.Rejected) > 0 {
		t.Fatalf("seed: %v %+v", err, res.Rejected)
	}
}

func hlcAt(d time.Duration) string {
	return hlc.HLC{Physical: time.Now().Add(d).UnixMilli(), Node: "00000000000000C1"}.String()
}

func livePage(title string) store.Page {
	h := hlcAt(-time.Hour)
	return store.Page{ID: export.PageIDFor(title), Title: title, CreatedAt: h, UpdatedAt: h}
}

func TestSampleSpaceDryRunReportsEverythingAndWritesNothing(t *testing.T) {
	_, p := openDB(t)
	ro, err := store.OpenReadOnly(p)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	plan := readSpace(t, space)
	r, err := DryRun(context.Background(), ro, plan)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]Reason{
		".hidden.md":                ReasonSystem,
		".obsidian/":                ReasonSystem,
		"CONFIG.md":                 ReasonSystem,
		"Library/":                  ReasonSystem,
		"_plug/":                    ReasonSystem,
		"img/diagram.png":           ReasonAttachment,
		"Journal/old/2026-12-16.md": ReasonDuplicateDay,
	}
	if got := skips(r); !equalMaps(got, want) {
		t.Errorf("skipped = %v, want %v", got, want)
	}
	if r.Pages != 4 || r.Daily != 1 || r.Applied {
		t.Errorf("pages %d daily %d applied %v; want 4, 1, false", r.Pages, r.Daily, r.Applied)
	}
	var out bytes.Buffer
	if err := r.Write(&out); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"dry run", "pages:", "daily notes:", "blocks:", "skipped:", "Journal/old/2026-12-16.md", "duplicate day: same page as Journal/2026-12-16.md", "img/diagram.png", "attachment"} {
		if !strings.Contains(out.String(), s) {
			t.Errorf("report lacks %q:\n%s", s, out.String())
		}
	}
	// Nothing was written: the read-only handle could not have, and the file
	// still has no rows.
	db, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if seq, _ := db.MaxSeq(context.Background()); seq != 0 {
		t.Fatalf("server_seq = %d after a dry run", seq)
	}
}

func equalMaps(a, b map[string]Reason) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func TestApplyWritesRowsThatSyncAndRerunSkipsEverything(t *testing.T) {
	db, _ := openDB(t)
	ctx := context.Background()
	plan := readSpace(t, space)
	r, err := Apply(ctx, db, plan)
	if err != nil {
		t.Fatal(err)
	}
	cs, err := db.Changes(ctx, 0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	pages, blocks := 0, 0
	for _, c := range cs.Changes {
		if c.Page != nil {
			pages++
		} else {
			blocks++
		}
	}
	if pages != r.Pages+r.Daily || blocks != r.Blocks || blocks == 0 {
		t.Fatalf("feed has %d pages %d blocks; report %d+%d pages %d blocks", pages, blocks, r.Pages, r.Daily, r.Blocks)
	}
	// Read back through the export: the daily note, its links folded.
	snapPages, snapBlocks, err := db.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, f := range export.Build(snapPages, snapBlocks) {
		files[f.Path] = string(f.Body)
	}
	wantDaily := `- Morning
  - Read the paper ([[inbox/Paper on transformers]])
  - [ ] Email [[People/Ann]]
    - follow up #waiting
- Evening
  - Wrote up the links section ([[Projects/Strata/Design]]).
`
	if got := files["2026-12-16.md"]; got != wantDaily {
		t.Errorf("daily note:\n%s\nwant\n%s", got, wantDaily)
	}
	wantDesign := "- #project #[[deep work]]\n- Design\n  - Links\n    - Pages link with [[Page]].\n    - Daily notes: [[2026-12-16]].\n    - Code\n      - ```go\n        x := \"[[Not|a link]]\"\n        ```\n"
	if got := files["Projects/Strata/Design.md"]; got != wantDesign {
		t.Errorf("design:\n%s\nwant\n%s", got, wantDesign)
	}
	if got := files["Notes.md"]; got != "- see design ([[Projects/Strata/Design]])\n- `[[Projects/Strata|not rewritten]]`\n" {
		t.Errorf("notes:\n%s", got)
	}
	// The daily note is the deterministic daily row.
	for _, p := range snapPages {
		if p.Title == "2026-12-16" && p.ID != "daily-2026-12-16" {
			t.Errorf("daily id = %s", p.ID)
		}
	}

	seq, _ := db.MaxSeq(ctx)
	again, err := Apply(ctx, db, readSpace(t, space))
	if err != nil {
		t.Fatal(err)
	}
	if again.Pages != 0 || again.Daily != 0 || again.Blocks != 0 {
		t.Fatalf("re-run imported %+v", again)
	}
	n := 0
	for _, s := range again.Skipped {
		if s.Reason == ReasonCollision {
			n++
		}
	}
	if n != r.Pages+r.Daily {
		t.Errorf("re-run: %d collisions, want %d", n, r.Pages+r.Daily)
	}
	if after, _ := db.MaxSeq(ctx); after != seq {
		t.Errorf("re-run wrote: server_seq %d → %d", seq, after)
	}
}

func TestCollisionWithAnExistingPageOrDailyNoteIsSkipped(t *testing.T) {
	db, _ := openDB(t)
	ctx := context.Background()
	daily := livePage("2026-12-16")
	seed(t, db, livePage("notes"), daily) // "notes" has Notes.md's title key
	r, err := Apply(ctx, db, readSpace(t, space))
	if err != nil {
		t.Fatal(err)
	}
	got := skips(r)
	if got["Notes.md"] != ReasonCollision || got["Journal/2026-12-16.md"] != ReasonCollision {
		t.Fatalf("skips = %v", got)
	}
	if r.Daily != 0 || r.Pages != 3 {
		t.Errorf("pages %d daily %d, want 3, 0", r.Pages, r.Daily)
	}
	var out bytes.Buffer
	r.Write(&out)
	if !strings.Contains(out.String(), `collision: Strata already has the page "notes"`) {
		t.Errorf("report:\n%s", out.String())
	}
	// The dry run agrees.
	dr, err := DryRun(ctx, db, readSpace(t, space))
	if err != nil {
		t.Fatal(err)
	}
	if dr.Pages != 0 || dr.Daily != 0 {
		t.Errorf("dry run after apply: %+v", dr)
	}
}

func TestATombstonedPageIsRevived(t *testing.T) {
	db, _ := openDB(t)
	ctx := context.Background()
	gone := livePage("Notes")
	del := hlcAt(-time.Minute)
	gone.UpdatedAt, gone.DeletedAt = del, &del
	seed(t, db, gone)
	// A block that outlived the delete (M33's offline gap).
	h := hlcAt(-30 * time.Second)
	left := store.Block{ID: "left", PageID: gone.ID, SortKey: "V", Text: "leftover", CreatedAt: h, UpdatedAt: h}
	if res, err := db.Apply(ctx, []store.Change{{Kind: store.KindBlock, Block: &left}}); err != nil || len(res.Rejected) > 0 {
		t.Fatal(err, res.Rejected)
	}
	if dr, err := DryRun(ctx, db, readSpace(t, space)); err != nil || dr.Retired != 1 {
		t.Fatalf("dry run retired %d, %v", dr.Retired, err)
	}
	r, err := Apply(ctx, db, readSpace(t, space))
	if err != nil || r.Retired != 1 {
		t.Fatalf("retired %d, %v", r.Retired, err)
	}
	var out bytes.Buffer
	r.Write(&out)
	if !strings.Contains(out.String(), "retired blocks:") {
		t.Errorf("report:\n%s", out.String())
	}
	bs, _ := db.LiveBlocks(ctx, gone.ID)
	for _, b := range bs {
		if b.ID == "left" {
			t.Error("the leftover block is still live")
		}
	}
	if len(bs) == 0 {
		t.Error("the imported blocks are missing")
	}
	ps, _ := db.Pages(ctx)
	for _, p := range ps {
		if p.ID == gone.ID {
			if p.DeletedAt != nil || p.CreatedAt != gone.CreatedAt || p.UpdatedAt <= del {
				t.Fatalf("revived page = %+v", p)
			}
			return
		}
	}
	t.Fatal("page missing")
}

func TestZipInputWithOneTopFolder(t *testing.T) {
	zp := filepath.Join(t.TempDir(), "space.zip")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	err := filepath.Walk(space, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(space, p)
		w, err := zw.Create("notes-backup/" + filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if w, err := zw.Create("__MACOSX/notes-backup/._Notes.md"); err != nil {
		t.Fatal(err)
	} else {
		w.Write([]byte("resource fork"))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(zp, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	fromZip, fromDir := readSpace(t, zp), readSpace(t, space)
	if len(fromZip.Pages) != len(fromDir.Pages) || len(fromZip.Skipped) != len(fromDir.Skipped) {
		t.Fatalf("zip: %d pages %d skips; folder: %d, %d", len(fromZip.Pages), len(fromZip.Skipped), len(fromDir.Pages), len(fromDir.Skipped))
	}
	for i := range fromZip.Pages {
		a, b := fromZip.Pages[i], fromDir.Pages[i]
		if a.Path != b.Path || a.ID != b.ID || dump(a.Blocks) != dump(b.Blocks) {
			t.Errorf("page %d differs: %s vs %s", i, a.Path, b.Path)
		}
	}
	if _, err := Read(filepath.Join(space, "Notes.md")); err == nil {
		t.Error("a non-zip file read as a space")
	}
}

func TestInvalidTitlesAndPathOrderedDuplicates(t *testing.T) {
	dir := t.TempDir()
	long := strings.Repeat("a", 200)
	write := func(rel, body string) {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(long+"/"+long+"/"+long+".md", "too long a title")
	write("A.md", "first")
	write("a.md", "same key")
	write(" .md", "blank title")
	write("2026-12-16.md", "top-level day")
	write("Journal/2026-12-16.md", "journal day")
	write("PLUGS.md", "system")
	write("sub/CONFIG.md", "an ordinary page below the top")
	plan := readSpace(t, dir)
	got := map[string]Reason{}
	for _, s := range plan.Skipped {
		got[s.Path] = s.Reason
	}
	want := map[string]Reason{
		long + "/" + long + "/" + long + ".md": ReasonInvalidTitle,
		" .md":                                 ReasonInvalidTitle,
		"a.md":                                 ReasonCollision,
		"Journal/2026-12-16.md":                ReasonDuplicateDay,
		"PLUGS.md":                             ReasonSystem,
	}
	if !equalMaps(got, want) {
		t.Errorf("skipped = %v, want %v", got, want)
	}
	var titles []string
	for _, p := range plan.Pages {
		titles = append(titles, p.Title)
	}
	if strings.Join(titles, "|") != "2026-12-16|A|sub/CONFIG" {
		t.Errorf("pages = %v", titles)
	}
}

func TestABatchHoldsWholePagesAndARejectionRollsItBack(t *testing.T) {
	db, _ := openDB(t)
	ctx := context.Background()
	var pages []Page
	for i := 0; i < 5; i++ {
		var ns []*Node
		for j := 0; j < 200; j++ {
			ns = append(ns, &Node{Text: "x"})
		}
		title := string(rune('A' + i))
		pages = append(pages, Page{Path: title + ".md", Title: title, ID: export.PageIDFor(title), Blocks: ns})
	}
	r, err := Apply(ctx, db, &Plan{Pages: pages})
	if err != nil || r.Pages != 5 || r.Blocks != 1000 {
		t.Fatalf("Apply = %+v, %v", r, err)
	}
	// Every page arrived whole: each has its 200 blocks.
	_, blocks, _ := db.Snapshot(ctx)
	per := map[string]int{}
	for _, b := range blocks {
		per[b.PageID]++
	}
	for _, p := range pages {
		if per[p.ID] != 200 {
			t.Errorf("%s has %d blocks", p.Title, per[p.ID])
		}
	}
	// A block the store rejects (a NUL in its text) fails its batch whole.
	bad := Page{Path: "Bad.md", Title: "Bad", ID: export.PageIDFor("Bad"), Blocks: []*Node{{Text: "ok"}, {Text: "nul\x00"}}}
	seq, _ := db.MaxSeq(ctx)
	good := Page{Path: "Good.md", Title: "Good", ID: export.PageIDFor("Good"), Blocks: make([]*Node, 0)}
	for j := 0; j < batchSize; j++ {
		good.Blocks = append(good.Blocks, &Node{Text: "g"})
	}
	r, err = Apply(ctx, db, &Plan{Pages: []Page{good, bad}})
	if !errors.Is(err, ErrRejected) {
		t.Fatalf("Apply = %v, want ErrRejected", err)
	}
	var out bytes.Buffer
	r.Write(&out)
	if !r.Stopped || r.Batches != 1 || r.Pages != 1 || !strings.Contains(out.String(), "STOPPED by an error after 1 batch(es); 1 page(s) written") || strings.Contains(out.String(), "applied") {
		t.Errorf("partial report %+v:\n%s", r, out.String())
	}
	seq, _ = db.MaxSeq(ctx)
	if _, err = Apply(ctx, db, &Plan{Pages: []Page{bad}}); !errors.Is(err, ErrRejected) {
		t.Fatalf("Apply = %v, want ErrRejected", err)
	}
	if after, _ := db.MaxSeq(ctx); after != seq {
		t.Errorf("a rejected batch wrote rows: %d → %d", seq, after)
	}
}

// TestExportImportRoundTrip: M35's Build, then the import, gives the same
// pages, tree and texts, escapes included.
func TestExportImportRoundTrip(t *testing.T) {
	n := func(text string, kids ...*Node) *Node { return &Node{Text: text, Children: kids} }
	outlines := map[string][]*Node{
		"Other": {n("plain"), n("link to [[Other]] and #tag and #[[Projects/Alpha]]")},
		"Projects/Alpha": {
			n("- looks like a bullet", n("1. looks ordered"), n("---"), n("* * *")),
			n(" leading space"), n("\tleading tab"), n("&#32;typed entity"), n(`\- already escaped`),
			n("", n("child of an empty block", n("grandchild"))),
			n("line one\nline two\n\n  indented after a blank\n- not a child\n# not a heading\n```\ncode\n```\n=== \n2) not ordered"),
			n("\nstarts with a blank line"),
			n("[ ] task", n("[x] done")),
			n("C# and ## and #notheading"),
			n("with an empty child", n(""), n("2) after it"), n("x\n```\n- y")),
			n("1984. a year\n1. one\n~~~\n- z\n~~~"),
		},
		"2026-12-16": {n("daily", n("note"))},
	}
	var pages []store.Page
	var blocks []store.Block
	i := 0
	for title, ns := range outlines {
		h := hlcAt(time.Duration(i) * time.Second)
		i++
		pid := export.PageIDFor(title)
		pages = append(pages, store.Page{ID: pid, Title: title, CreatedAt: h, UpdatedAt: h})
		var walk func([]*Node, *string)
		walk = func(ns []*Node, parent *string) {
			for k, key := range SortKeys(len(ns)) {
				id := pid + "-" + key + "-" + string(rune('a'+len(blocks)%26)) + strings.Repeat("x", len(blocks)/26)
				blocks = append(blocks, store.Block{ID: id, PageID: pid, ParentID: parent, SortKey: key, Text: ns[k].Text, CreatedAt: h, UpdatedAt: h})
				walk(ns[k].Children, &id)
			}
		}
		walk(ns, nil)
	}
	dir := t.TempDir()
	for _, f := range export.Build(pages, blocks) {
		p := filepath.Join(dir, filepath.FromSlash(f.Path))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, f.Body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	plan := readSpace(t, dir)
	if len(plan.Skipped) != 0 || len(plan.Pages) != len(outlines) {
		t.Fatalf("plan: %d pages, skipped %+v", len(plan.Pages), plan.Skipped)
	}
	for _, p := range plan.Pages {
		want, ok := outlines[p.Title]
		if !ok {
			t.Errorf("unexpected page %q", p.Title)
			continue
		}
		if p.ID != export.PageIDFor(p.Title) {
			t.Errorf("%s: id %s", p.Title, p.ID)
		}
		if got, w := dump(p.Blocks), dump(want); got != w {
			t.Errorf("%s:\n--- imported\n%s--- original\n%s", p.Title, got, w)
		}
	}
}

// KeyAfter is the client's append (between(a, null)); the fixture's
// expected keys were produced by the client, and domain.test.ts asserts
// the same file.
func TestKeyAfterMatchesTheClientFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "keyafter_fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		After [][2]string `json:"after"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx.After) < 10 {
		t.Fatal("fixture too small")
	}
	for _, c := range fx.After {
		got := KeyAfter(c[0])
		if got != c[1] {
			t.Errorf("KeyAfter(%q) = %q, want the client's %q", c[0], got, c[1])
		}
		if !(got > c[0]) || strings.HasSuffix(got, "0") {
			t.Errorf("KeyAfter(%q) = %q: not above it, or ends in 0", c[0], got)
		}
	}
}

func TestSortKeysMatchTheClientFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "sortkeys_fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx []struct {
		N    int      `json:"n"`
		Keys []string `json:"keys"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx) < 5 {
		t.Fatal("fixture too small")
	}
	for _, c := range fx {
		got := SortKeys(c.N)
		if strings.Join(got, ",") != strings.Join(c.Keys, ",") {
			t.Errorf("SortKeys(%d) = %v, want the fixture's %v", c.N, got, c.Keys)
		}
	}
	for _, n := range []int{1, 2, 60, 61, 62, 3720, 3721, 3722, 10000} {
		ks := SortKeys(n)
		if len(ks) != n || !sort.StringsAreSorted(ks) {
			t.Fatalf("SortKeys(%d) not sorted", n)
		}
		for i, k := range ks {
			b := store.Block{ID: "b", PageID: "p", SortKey: k, CreatedAt: hlcAt(0), UpdatedAt: hlcAt(0)}
			if why := store.ValidateBlock(b); why != "" || strings.HasSuffix(k, "0") || len(k) != len(ks[0]) {
				t.Fatalf("SortKeys(%d)[%d] = %q: %s", n, i, k, why)
			}
			if i > 0 && ks[i-1] >= k {
				t.Fatalf("SortKeys(%d): %q !< %q", n, ks[i-1], k)
			}
		}
	}
}

// TestRoundTripOfRandomTexts runs random block texts built from Markdown's
// dangerous characters through the export and back (parsePage, so the link
// rewrite too), as a block and as its own child. It leaves out the losses
// internal/strata/DOX.md lists: a text ending in a blank line (skipped
// below), and a link to a missing page whose title holds # @ $ or | (no
// atom puts one of those inside a link; TestKnownRoundTripLosses covers
// it).
func TestRoundTripOfRandomTexts(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	atoms := []string{" ", "  ", "\t", "-", "*", "+", "1", ".", ")", "\n", "\\", "&#32;", "&#9;", "&#10;", "#", "`", "```", "~~~", "x", "=", "_", "[[a]]", "#t", ">", "|"}
	h := hlcAt(0)
	pid := export.PageIDFor("P")
	pages := []store.Page{{ID: pid, Title: "P", CreatedAt: h, UpdatedAt: h}}
	parent := "b1"
	tried := 0
	for tried < 20000 {
		var sb strings.Builder
		for k := rng.Intn(8); k >= 0; k-- {
			sb.WriteString(atoms[rng.Intn(len(atoms))])
		}
		text := sb.String()
		if ls := strings.Split(text, "\n"); len(ls) > 1 && blank(ls[len(ls)-1]) {
			continue
		}
		tried++
		blocks := []store.Block{
			{ID: "b1", PageID: pid, SortKey: "V", Text: text, CreatedAt: h, UpdatedAt: h},
			{ID: "b2", PageID: pid, ParentID: &parent, SortKey: "V", Text: text, CreatedAt: h, UpdatedAt: h},
			{ID: "b3", PageID: pid, SortKey: "W", Text: "z", CreatedAt: h, UpdatedAt: h},
		}
		body := string(export.Build(pages, blocks)[0].Body)
		ns, _ := parsePage("P.md", body)
		want := dump([]*Node{{Text: text, Children: []*Node{{Text: text}}}, {Text: "z"}})
		if got := dump(ns); got != want {
			t.Fatalf("text %q\nexported:\n%s\nimported:\n%swant:\n%s", text, body, got, want)
		}
	}
}

func writeZip(t *testing.T, files map[string]string) string {
	t.Helper()
	zp := filepath.Join(t.TempDir(), "space.zip")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(zp, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return zp
}

func titles(plan *Plan) string {
	var ts []string
	for _, p := range plan.Pages {
		ts = append(ts, p.Title)
	}
	return strings.Join(ts, "|")
}

func TestAZipsTopFolderIsStrippedOnlyWhenItWrapsASpace(t *testing.T) {
	// A zip of one page folder keeps it in the titles, as the folder does.
	plan := readSpace(t, writeZip(t, map[string]string{"Projects/A.md": "a", "Projects/B/C.md": "c"}))
	if got := titles(plan); got != "Projects/A|Projects/B/C" || plan.Root != "" {
		t.Errorf("page folder: %q root %q", got, plan.Root)
	}
	for _, marker := range []string{"index.md", "CONFIG.md", "SETTINGS.md", "Library/Std.md"} {
		plan := readSpace(t, writeZip(t, map[string]string{"notes/" + marker: "x", "notes/Projects/A.md": "a"}))
		if !strings.Contains(titles(plan), "Projects/A") || strings.Contains(titles(plan), "notes/") || plan.Root != "notes" {
			t.Errorf("%s: %q root %q", marker, titles(plan), plan.Root)
		}
	}
	plan = readSpace(t, writeZip(t, map[string]string{"strata-export-2026-12-19/A.md": "a"}))
	if titles(plan) != "A" || plan.Root != "strata-export-2026-12-19" {
		t.Errorf("export: %q root %q", titles(plan), plan.Root)
	}
	r, _ := DryRun(context.Background(), mustRO(t), plan)
	var out bytes.Buffer
	r.Write(&out)
	if !strings.Contains(out.String(), "the zip's folder strata-export-2026-12-19/") {
		t.Errorf("report does not say the folder was stripped:\n%s", out.String())
	}
}

func mustRO(t *testing.T) *store.DB {
	t.Helper()
	_, p := openDB(t)
	ro, err := store.OpenReadOnly(p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ro.Close() })
	return ro
}

func TestASpaceWithNoPagesWarns(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "x.png"), []byte("png"), 0o600)
	plan := readSpace(t, dir)
	r, err := DryRun(context.Background(), mustRO(t), plan)
	if err != nil || plan.Files != 0 {
		t.Fatalf("%v files %d", err, plan.Files)
	}
	var out bytes.Buffer
	r.Write(&out)
	if !strings.Contains(out.String(), "no pages found") {
		t.Errorf("no warning:\n%s", out.String())
	}
}

func TestSymlinksAreFollowedAndLoopsSkipped(t *testing.T) {
	dir := t.TempDir()
	other := filepath.Join(dir, "real") // targets inside the space: followed
	os.MkdirAll(other, 0o755)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(other, "Real.md"), []byte("- real"), 0o600))
	must(os.MkdirAll(filepath.Join(other, "Shared"), 0o755))
	must(os.WriteFile(filepath.Join(other, "Shared", "Deep.md"), []byte("- deep"), 0o600))
	must(os.Symlink(filepath.Join(other, "Real.md"), filepath.Join(dir, "Linked.md")))
	must(os.Symlink(filepath.Join(other, "Shared"), filepath.Join(dir, "Shared")))
	must(os.MkdirAll(filepath.Join(dir, "A"), 0o755))
	must(os.Symlink(dir, filepath.Join(dir, "A", "loop")))
	must(os.Symlink(filepath.Join(dir, "nowhere.md"), filepath.Join(dir, "Broken.md")))
	plan := readSpace(t, dir)
	if got := titles(plan); got != "Linked|Shared/Deep|real/Real|real/Shared/Deep" {
		t.Errorf("pages = %q", got)
	}
	got := map[string]Reason{}
	for _, s := range plan.Skipped {
		got[s.Path] = s.Reason
	}
	if !equalMaps(got, map[string]Reason{"A/loop/": ReasonSymlink, "Broken.md": ReasonSymlink}) {
		t.Errorf("skipped = %v", got)
	}
}

// TestKnownRoundTripLosses pins the losses internal/strata/DOX.md lists, so
// the random round trip can leave them out honestly: a link to a missing
// page whose title holds # @ $ or | is read by SilverBullet's grammar, a
// page titled …/YYYY-MM-DD becomes the daily note, and a renamed link in
// code (a span, or a first line starting with a tab or four spaces) comes
// back unrewritten.
func TestKnownRoundTripLosses(t *testing.T) {
	h := hlcAt(0)
	pages := []store.Page{
		{ID: export.PageIDFor("P"), Title: "P", CreatedAt: h, UpdatedAt: h},
		{ID: export.PageIDFor("Journal/2026-12-16"), Title: "Journal/2026-12-16", CreatedAt: h, UpdatedAt: h},
	}
	blocks := []store.Block{{ID: "b", PageID: pages[0].ID, SortKey: "V", Text: "[[C# tips]] [[me@x.com]] [[$5 plan]] [[a|b]]", CreatedAt: h, UpdatedAt: h}}
	dir := t.TempDir()
	for _, f := range export.Build(pages, blocks) {
		p := filepath.Join(dir, filepath.FromSlash(f.Path))
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, f.Body, 0o600)
	}
	// Renamed links in code: the export rewrites them, the import leaves
	// code alone, so they come back as broken [[Name|old]] links.
	pages = append(pages, store.Page{ID: export.PageIDFor("Meeting: Q1"), Title: "Meeting: Q1", CreatedAt: h, UpdatedAt: h})
	blocks = append(blocks,
		store.Block{ID: "c1", PageID: pages[0].ID, SortKey: "W", Text: "`[[Meeting: Q1]]`", CreatedAt: h, UpdatedAt: h},
		store.Block{ID: "c2", PageID: pages[0].ID, SortKey: "X", Text: "    [[Meeting: Q1]]", CreatedAt: h, UpdatedAt: h},
		store.Block{ID: "c3", PageID: pages[0].ID, SortKey: "Y", Text: "\t[[Meeting: Q1]]", CreatedAt: h, UpdatedAt: h})
	dir = t.TempDir()
	for _, f := range export.Build(pages, blocks) {
		p := filepath.Join(dir, filepath.FromSlash(f.Path))
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, f.Body, 0o600)
	}
	plan := readSpace(t, dir)
	if got := titles(plan); got != "2026-12-16|Meeting Q1|P" {
		t.Errorf("titles = %q, want the dated page as the daily note", got)
	}
	for _, p := range plan.Pages {
		if p.Title == "P" {
			want := "[[C]] [[me]] 5 plan b ([[a]])\n`[[Meeting Q1|Meeting: Q1]]`\n    [[Meeting Q1|Meeting: Q1]]\n\t[[Meeting Q1|Meeting: Q1]]\n"
			if got := dump(p.Blocks); got != want {
				t.Errorf("links = %q", got)
			}
		}
	}
}

// Review round 4.

func TestOrphanBlocksAtAnImportedPagesIDAreRetired(t *testing.T) {
	db, _ := openDB(t)
	ctx := context.Background()
	h := hlcAt(-time.Minute)
	orphan := store.Block{ID: "orphan", PageID: export.PageIDFor("Notes"), SortKey: "V", Text: "no page row", CreatedAt: h, UpdatedAt: h}
	if res, err := db.Apply(ctx, []store.Change{{Kind: store.KindBlock, Block: &orphan}}); err != nil || len(res.Rejected) > 0 {
		t.Fatal(err, res.Rejected)
	}
	if dr, err := DryRun(ctx, db, readSpace(t, space)); err != nil || dr.Retired != 1 {
		t.Fatalf("dry run retired %d, %v", dr.Retired, err)
	}
	r, err := Apply(ctx, db, readSpace(t, space))
	if err != nil || r.Retired != 1 {
		t.Fatalf("retired %d, %v", r.Retired, err)
	}
	bs, _ := db.LiveBlocks(ctx, orphan.PageID)
	for _, b := range bs {
		if b.ID == "orphan" {
			t.Error("the imported page adopted the orphan")
		}
	}
	if len(bs) != 2 {
		t.Errorf("Notes has %d live blocks, want its 2", len(bs))
	}
}

func TestTitlesStrataCannotLinkAreInvalid(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"Projects/[WIP].md", "a[[b.md", "[draft] notes.md", "fine [x] title.md"} {
		p := filepath.Join(dir, filepath.FromSlash(name))
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, []byte("x"), 0o600)
	}
	plan := readSpace(t, dir)
	if got := titles(plan); got != "fine [x] title" {
		t.Errorf("pages = %q", got)
	}
	n := 0
	for _, s := range plan.Skipped {
		if s.Reason == ReasonInvalidTitle && strings.Contains(s.Detail, "cannot link") {
			n++
		}
	}
	if n != 3 {
		t.Errorf("skipped = %+v", plan.Skipped)
	}
}

func TestTooDeepAndZipSymlinksHaveTheirOwnDetail(t *testing.T) {
	dir := t.TempDir()
	deep := filepath.Join(append([]string{dir}, strings.Split(strings.Repeat("d/", maxDepth+2), "/")...)...)
	if err := os.MkdirAll(deep, 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(deep, "x.md"), []byte("x"), 0o600)
	plan := readSpace(t, dir)
	if len(plan.Skipped) != 1 || plan.Skipped[0].Reason != ReasonSymlink || !strings.Contains(plan.Skipped[0].Detail, "too deep") {
		t.Errorf("skipped = %+v", plan.Skipped)
	}

	zp := filepath.Join(t.TempDir(), "s.zip")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("A.md")
	w.Write([]byte("a"))
	hdr := &zip.FileHeader{Name: "Link.md"}
	hdr.SetMode(os.ModeSymlink | 0o777)
	w, _ = zw.CreateHeader(hdr)
	w.Write([]byte("A.md"))
	zw.Close()
	os.WriteFile(zp, buf.Bytes(), 0o600)
	plan = readSpace(t, zp)
	if titles(plan) != "A" || len(plan.Skipped) != 1 || plan.Skipped[0].Reason != ReasonSymlink || plan.Skipped[0].Detail != "not followed in a zip" {
		t.Errorf("zip: %q %+v", titles(plan), plan.Skipped)
	}
}

// Final touches.

func TestSymlinksOutsideTheSpaceAreNotFollowed(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "space")
	os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	os.WriteFile(filepath.Join(parent, "Sibling.md"), []byte("outside"), 0o600)
	os.WriteFile(filepath.Join(dir, "In.md"), []byte("in"), 0o600)
	os.Symlink("..", filepath.Join(dir, "up"))
	os.Symlink(filepath.Join(parent, "Sibling.md"), filepath.Join(dir, "Sibling.md"))
	os.Symlink(filepath.Join(dir, "In.md"), filepath.Join(dir, "sub", "Inside.md")) // inside: followed
	plan := readSpace(t, dir)
	if got := titles(plan); got != "In|sub/Inside" {
		t.Errorf("pages = %q", got)
	}
	got := map[string]string{}
	for _, s := range plan.Skipped {
		got[s.Path] = string(s.Reason) + ": " + s.Detail
	}
	want := map[string]string{"up": "symlink: points outside the space", "Sibling.md": "symlink: points outside the space"}
	if len(got) != len(want) || got["up"] != want["up"] || got["Sibling.md"] != want["Sibling.md"] {
		t.Errorf("skipped = %v", got)
	}
}
