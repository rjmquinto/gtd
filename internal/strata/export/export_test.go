package export

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

const nodeID = "00000000000000C1"

var base = time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC)

func stamp(min int) string {
	return hlc.HLC{Physical: base.Add(time.Duration(min) * time.Minute).UnixMilli(), Node: nodeID}.String()
}

func pg(id, title string, created int) store.Page {
	return store.Page{ID: id, Title: title, CreatedAt: stamp(created), UpdatedAt: stamp(created + 1)}
}

func blk(id, page string, parent *string, key, text string) store.Block {
	return store.Block{ID: id, PageID: page, ParentID: parent, SortKey: key, Text: text, CreatedAt: stamp(0), UpdatedAt: stamp(0)}
}

func ptr(s string) *string { return &s }

func paths(fs []File) map[string]string {
	out := map[string]string{}
	for _, f := range fs {
		out[f.Path] = string(f.Body)
	}
	return out
}

func TestRenderNestsAndIndentsMultiLineBlocks(t *testing.T) {
	blocks := []store.Block{
		blk("a", "p", nil, "a0", "first\r\nsecond line"),
		blk("b", "p", ptr("a"), "a0", "child [[Link]] #tag"),
		blk("c", "p", ptr("b"), "a0", "grand\n\nchild"),
		blk("d", "p", nil, "a1", ""),
		blk("e", "p", ptr("d"), "a0", "under empty"),
	}
	got := string(Render("p", blocks))
	want := "- first\n" +
		"  second line\n" +
		"  - child [[Link]] #tag\n" +
		"    - grand\n" +
		"\n" +
		"      child\n" +
		"-\n" +
		"  - under empty\n"
	if got != want {
		t.Fatalf("Render:\n%q\nwant\n%q", got, want)
	}
}

func TestEmptyPageIsAnEmptyFile(t *testing.T) {
	fs := Build([]store.Page{pg("t-1", "Empty", 0)}, nil)
	if len(fs) != 1 || fs[0].Path != "Empty.md" || len(fs[0].Body) != 0 {
		t.Fatalf("got %+v", fs)
	}
}

func TestPaths(t *testing.T) {
	cases := []struct{ id, title, want string }{
		{"daily-2026-12-16", "2026-12-16", "2026-12-16.md"},
		{"t-1", "Projects/Strata", "Projects/Strata.md"},
		{"t-2", "  a//b /  ", "a/b.md"},
		{"t-3", `What? <now>: "x"|y*\z`, "What now xyz.md"},
		{"t-4", "C# notes", "C notes.md"},
		{"t-5", "[Draft] plan", "[Draft] plan.md"},
		{"t-6", "...hidden. ", "hidden.md"},
		{"t-7", "tab\there​zero\x01ctl", "tab herezeroctl.md"},
		{"t-8", "../..", "Untitled.md"},
		{"t-9", "///", "Untitled.md"},
		{"t-10", strings.Repeat("é", 100), strings.Repeat("é", 80) + ".md"},
		{"t-11", "multi   space", "multi space.md"},
	}
	for _, c := range cases {
		got := Build([]store.Page{pg(c.id, c.title, 0)}, nil)[0].Path
		if got != c.want {
			t.Errorf("%q → %q, want %q", c.title, got, c.want)
		}
	}
}

func TestCollisionsGetNumberedInCreationOrder(t *testing.T) {
	pages := []store.Page{
		pg("t-c", "notes", 3),
		pg("t-a", "Notes", 1),
		pg("t-b", "No:tes", 2), // cleans to "Notes"
		pg("t-d", "Notes (2)", 4),
	}
	got := paths(Build(pages, []store.Block{
		blk("x", "t-a", nil, "a0", "A"), blk("y", "t-b", nil, "a0", "B"), blk("z", "t-c", nil, "a0", "C"),
	}))
	want := map[string]string{"Notes.md": "- A\n", "Notes (2).md": "- B\n", "notes (3).md": "- C\n", "Notes (2) (2).md": ""}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for p, body := range want {
		if b, ok := got[p]; !ok || b != body {
			t.Errorf("%s = %q (present %v), want %q", p, b, ok, body)
		}
	}
}

func TestTombstonesAndOrphanBlocksAreLeftOut(t *testing.T) {
	gone := "x"
	dead := pg("t-dead", "Dead", 0)
	dead.DeletedAt = &gone
	tomb := blk("tomb", "t-live", nil, "a1", "tombstoned")
	tomb.DeletedAt = &gone
	files := Build(
		[]store.Page{pg("t-live", "Live", 0), dead},
		[]store.Block{
			blk("keep", "t-live", nil, "a0", "kept"),
			tomb,
			blk("kid", "t-live", ptr("tomb"), "a2", "child of a tombstone"),
			blk("lost", "t-dead", nil, "a0", "on a dead page"),
			blk("stray", "t-missing", nil, "a0", "no page row"),
		})
	got := paths(files)
	if len(got) != 1 || got["Live.md"] != "- kept\n- child of a tombstone\n" {
		t.Fatalf("got %v", got)
	}
}

func TestTreeOrderMatchesTheClientFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "tree_fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Page   string `json:"page"`
		Blocks []struct {
			ID       string  `json:"id"`
			PageID   string  `json:"page_id"`
			ParentID *string `json:"parent_id"`
			SortKey  string  `json:"sort_key"`
		} `json:"blocks"`
		Order []struct {
			ID    string `json:"id"`
			Depth int    `json:"depth"`
		} `json:"order"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	var blocks []store.Block
	for _, b := range fx.Blocks {
		blocks = append(blocks, store.Block{ID: b.ID, PageID: b.PageID, ParentID: b.ParentID, SortKey: b.SortKey})
	}
	type row struct {
		ID    string
		Depth int
	}
	var got []row
	var walk func([]*node, int)
	walk = func(ns []*node, d int) {
		for _, n := range ns {
			got = append(got, row{n.block.ID, d})
			walk(n.children, d+1)
		}
	}
	walk(buildTree(fx.Page, blocks), 0)
	if len(got) != len(fx.Order) {
		t.Fatalf("got %v, want %v", got, fx.Order)
	}
	for i, w := range fx.Order {
		if got[i] != (row{w.ID, w.Depth}) {
			t.Fatalf("at %d: got %v, want %v (all: %v)", i, got[i], w, got)
		}
	}
}

func TestZipIsDeterministicWithRootAndTimes(t *testing.T) {
	pages := []store.Page{pg("t-b", "B/Inner", 5), pg("daily-2026-12-16", "2026-12-16", 1), pg("t-a", "A", 2)}
	blocks := []store.Block{blk("1", "t-a", nil, "a0", "alpha"), blk("2", "daily-2026-12-16", nil, "a0", "today")}
	var one, two bytes.Buffer
	now := time.Date(2026, 12, 17, 23, 0, 0, 0, time.UTC)
	if err := WriteZip(&one, Root(now), Build(pages, blocks)); err != nil {
		t.Fatal(err)
	}
	// Same rows in another order: same bytes.
	if err := WriteZip(&two, Root(now), Build([]store.Page{pages[2], pages[0], pages[1]}, []store.Block{blocks[1], blocks[0]})); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(one.Bytes(), two.Bytes()) {
		t.Fatal("zip bytes differ for the same snapshot")
	}
	zr, err := zip.NewReader(bytes.NewReader(one.Bytes()), int64(one.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range zr.File {
		names = append(names, f.Name)
		if f.Name == "strata-export-2026-12-17/A.md" {
			if want := base.Add(3 * time.Minute); !f.Modified.Equal(want) {
				t.Errorf("A.md modified %v, want %v", f.Modified, want)
			}
			rc, _ := f.Open()
			body, _ := io.ReadAll(rc)
			rc.Close()
			if string(body) != "- alpha\n" {
				t.Errorf("A.md = %q", body)
			}
		}
	}
	want := []string{"strata-export-2026-12-17/2026-12-16.md", "strata-export-2026-12-17/A.md", "strata-export-2026-12-17/B/Inner.md"}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("entries %v, want %v", names, want)
	}
}

func TestZipReadsOneSnapshotFromTheStore(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "strata.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := hlc.HLC{Physical: time.Now().UnixMilli(), Node: nodeID}.String()
	p := store.Page{ID: "t-x", Title: "Work/Plan", CreatedAt: now, UpdatedAt: now}
	b := store.Block{ID: "b1", PageID: "t-x", SortKey: "a0", Text: "step", CreatedAt: now, UpdatedAt: now}
	if _, err := db.Apply(context.Background(), []store.Change{{Kind: store.KindPage, Page: &p}, {Kind: store.KindBlock, Block: &b}}); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if skipped, err := Zip(context.Background(), db, &buf, time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)); err != nil || skipped != 0 {
		t.Fatal(skipped, err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(zr.File) != 1 || zr.File[0].Name != "strata-export-2026-12-17/Work/Plan.md" {
		t.Fatalf("entries: %v", zr.File)
	}
}

func TestListMarkersInBlockTextAreEscapedReversibly(t *testing.T) {
	blocks := []store.Block{
		blk("a", "p", nil, "a0", "Todo:\n- read paper\n* write notes\n+ plus\n1. first\n2) second\n  - indented\n-\n\\- was escaped\n-dash word\n#tag\n12.5 apples"),
		blk("b", "p", nil, "a1", "- starts as a list\n3. too"),
	}
	got := string(Render("p", blocks))
	want := "- Todo:\n" +
		"  \\- read paper\n" +
		"  \\* write notes\n" +
		"  \\+ plus\n" +
		"  1\\. first\n" +
		"  2\\) second\n" +
		"    \\- indented\n" +
		"  \\-\n" +
		"  \\\\- was escaped\n" +
		"  -dash word\n" +
		"  #tag\n" +
		"  12.5 apples\n" +
		"- \\- starts as a list\n" +
		"  3\\. too\n"
	if got != want {
		t.Fatalf("Render:\n%s\nwant\n%s", got, want)
	}
	for _, l := range []string{"- x", "* x", "+", "1. x", "123456789) x", "  - x", "\t* x", "\\- x", "\\\\- x", "1\\. x", "-x", "1.5", "#h", "", "plain"} {
		if back := unescapeLine(escapeLine(l)); back != l {
			t.Errorf("%q → %q → %q", l, escapeLine(l), back)
		}
	}
	// Two different lines never escape to the same text.
	if escapeLine("- x") == escapeLine("\\- x") {
		t.Error("escape is not one-to-one")
	}
}

func TestWindowsDeviceNamesAndLongPaths(t *testing.T) {
	cases := []struct{ title, want string }{
		{"CON", "CON_.md"},
		{"con/aux", "con_/aux_.md"},
		{"nul.txt", "nul_.txt_.md"},
		{"COM\u00b9", "COM\u00b9_.md"},
		{"lpt\u00b3.x/y", "lpt\u00b3_.x/y.md"},
		{"COM0", "COM0_.md"},
		{"lpt0.txt", "lpt0_.txt_.md"},
		{"CONIN$", "CONIN.md"},
		{"Com1", "Com1_.md"},
		{"lpt9/notes", "lpt9_/notes.md"},
		{"CONSOLE", "CONSOLE.md"},
		{"com10", "com10.md"},
	}
	for _, c := range cases {
		if got := Build([]store.Page{pg("t-1", c.title, 0)}, nil)[0].Path; got != c.want {
			t.Errorf("%q → %q, want %q", c.title, got, c.want)
		}
	}
	// A deep title keeps its leaf; the folders are shortened, all of them kept.
	deep := strings.Repeat("folder name/", 20) + "leaf"
	got := Build([]store.Page{pg("t-1", deep, 0), pg("t-2", deep+" two", 1)}, nil)
	for _, f := range got {
		base := strings.TrimSuffix(f.Path, ".md")
		if units(base) > maxPathUnits || strings.Count(f.Path, "/") != 20 || strings.Contains(f.Path, " /") {
			t.Errorf("long path %q (%d units)", f.Path, units(base))
		}
	}
	// Build sorts by path: "leaf two" < "leaf.md" (space before dot).
	if !strings.HasSuffix(got[1].Path, "/leaf.md") || !strings.HasSuffix(got[0].Path, "/leaf two.md") {
		t.Errorf("leaves lost: %q, %q", got[0].Path, got[1].Path)
	}
	// Two long folders and short leaves: the leaves survive and differ.
	a, b := strings.Repeat("A", 80), strings.Repeat("B", 80)
	two := paths(Build([]store.Page{pg("t-1", a+"/"+b+"/Meeting 1", 0), pg("t-2", a+"/"+b+"/Meeting 2", 1)}, nil))
	for _, leaf := range []string{"Meeting 1", "Meeting 2"} {
		found := false
		for p := range two {
			if strings.HasSuffix(p, "/"+leaf+".md") && strings.HasPrefix(p, "AAAA") && strings.Contains(p, "/BBBB") && units(strings.TrimSuffix(p, ".md")) <= maxPathUnits {
				found = true
			}
		}
		if !found {
			t.Errorf("%s not kept: %v", leaf, two)
		}
	}
	// Long leaves equal in their kept part: the collision rule runs after the cap.
	long := strings.Repeat("x", 60)
	same := Build([]store.Page{pg("t-1", a+"/"+b+"/"+long+" one", 0), pg("t-2", a+"/"+b+"/"+long+" two", 1)}, nil)
	if same[0].Path == same[1].Path || !strings.HasSuffix(same[0].Path, " (2).md") {
		t.Errorf("collision after the cap: %q, %q", same[0].Path, same[1].Path)
	}
	// Astral characters count two units each.
	if p := Build([]store.Page{pg("t-1", strings.Repeat("😀", 100), 0)}, nil)[0].Path; units(strings.TrimSuffix(p, ".md")) > maxPathUnits {
		t.Errorf("astral path %d units", units(p))
	}
}

func TestSkippedBlocksCountsLiveBlocksOnDeadOrMissingPages(t *testing.T) {
	gone := "x"
	dead := pg("t-dead", "Dead", 0)
	dead.DeletedAt = &gone
	tomb := blk("tomb", "t-missing", nil, "a0", "")
	tomb.DeletedAt = &gone
	n := SkippedBlocks([]store.Page{pg("t-live", "Live", 0), dead}, []store.Block{
		blk("ok", "t-live", nil, "a0", ""), blk("d", "t-dead", nil, "a0", ""), blk("m", "t-missing", nil, "a0", ""), tomb,
	})
	if n != 2 {
		t.Fatalf("skipped %d, want 2", n)
	}
}

func TestAFolderNeverHasAFilesPath(t *testing.T) {
	for _, order := range [][2]string{{"Notes", "Notes.md/Ideas"}, {"Notes.md/Ideas", "Notes"}, {"notes", "NOTES.MD/x"}} {
		files := Build([]store.Page{pg("t-1", order[0], 0), pg("t-2", order[1], 1)}, nil)
		filesSet := map[string]bool{}
		for _, f := range files {
			filesSet[strings.ToLower(f.Path)] = true
		}
		for _, f := range files {
			parts := strings.Split(strings.ToLower(f.Path), "/")
			for i := 1; i < len(parts); i++ {
				if dir := strings.Join(parts[:i], "/"); filesSet[dir] {
					t.Errorf("%v: folder %q is also a file (%v)", order, dir, files)
				}
			}
		}
	}
	if p := Build([]store.Page{pg("t-1", "Notes.md/Ideas", 0)}, nil)[0].Path; p != "Notes.md_/Ideas.md" {
		t.Errorf("got %q", p)
	}
	if p := Build([]store.Page{pg("t-1", "Notes.md", 0)}, nil)[0].Path; p != "Notes.md_.md" {
		t.Errorf("a leaf ending in an extension gets a \"_\": %q", p)
	}
}

func TestZipTimeIsTheNewestEditInTheServersZone(t *testing.T) {
	page := pg("t-a", "A", 0) // updated at minute 1
	late := blk("b", "t-a", nil, "a0", "x")
	late.UpdatedAt = stamp(30)
	gone := "x"
	dead := blk("d", "t-a", nil, "a1", "y")
	dead.UpdatedAt, dead.DeletedAt = stamp(90), &gone
	f := Build([]store.Page{page}, []store.Block{late, dead})[0]
	if want := base.Add(30 * time.Minute); !f.Modified.Equal(want) || f.Modified.Location() != time.Local {
		t.Errorf("modified %v (%v), want %v in Local", f.Modified, f.Modified.Location(), want)
	}
}

func TestThematicBreaksAndSetextUnderlinesAreEscaped(t *testing.T) {
	blocks := []store.Block{
		blk("a", "p", nil, "a0", "---"),
		blk("b", "p", nil, "a1", "* * *"),
		blk("c", "p", nil, "a2", "Title\n---\n==="),
		blk("d", "p", nil, "a3", "___\n--\n=\n  - - -\nnot---\n-- x\n==x"),
	}
	got := string(Render("p", blocks))
	want := "- \\---\n" +
		"- \\* * *\n" +
		"- Title\n  \\---\n  \\===\n" +
		"- \\___\n  \\--\n  \\=\n    \\- - -\n  not---\n  -- x\n  ==x\n"
	if got != want {
		t.Fatalf("Render:\n%s\nwant\n%s", got, want)
	}
	for _, l := range []string{"---", "\\---", "\\\\---", "* * *", "___", " _ _ _ ", "=", "==  ", "\\==", "--", "-- x", "==x", "__", "1\\\\) x", "\\1. x"} {
		if back := unescapeLine(escapeLine(l)); back != l {
			t.Errorf("%q → %q → %q", l, escapeLine(l), back)
		}
	}
	if escapeLine("---") == escapeLine("\\---") || escapeLine("1. x") == escapeLine("1\\. x") {
		t.Error("escape is not one-to-one")
	}
}

func TestEscapeIsABijectionOnShortLines(t *testing.T) {
	alphabet := []string{"-", "*", "_", "=", "+", " ", "\t", "\\", "1", ".", ")", "x"}
	seen := map[string]string{}
	var walk func(prefix string, n int)
	walk = func(prefix string, n int) {
		e := escapeLine(prefix)
		if back := unescapeLine(e); back != prefix {
			t.Fatalf("%q → %q → %q", prefix, e, back)
		}
		if other, ok := seen[e]; ok && other != prefix {
			t.Fatalf("%q and %q both escape to %q", other, prefix, e)
		}
		seen[e] = prefix
		if n == 0 {
			return
		}
		for _, c := range alphabet {
			walk(prefix+c, n-1)
		}
	}
	walk("", 5)
}

func TestTheCapHoldsWithTwoSuffixesPerFolder(t *testing.T) {
	// 12 folders that each get two "_" and a long name: without two units
	// held back per folder the path would end over the cap.
	title := strings.Repeat("con.md/", 12) + strings.Repeat("y", 80)
	p := Build([]store.Page{pg("t-1", title, 0)}, nil)[0].Path
	if u := units(strings.TrimSuffix(p, ".md")); u > maxPathUnits {
		t.Fatalf("%q is %d units", p, u)
	}
	if !strings.HasPrefix(p, "con_.md_/") {
		t.Fatalf("got %q", p)
	}
}

func TestFirstLineWhitespaceAndLeadingBlankLinesKeepTheNesting(t *testing.T) {
	blocks := []store.Block{
		blk("a", "p", nil, "a0", " foo"),
		blk("a1", "p", ptr("a"), "a0", "child of foo"),
		blk("b", "p", nil, "a1", "      code-like"),
		blk("c", "p", nil, "a2", "\tTabbed"),
		blk("d", "p", nil, "a3", "\n\nfoo"),
		blk("d1", "p", ptr("d"), "a0", "c"),
		blk("e", "p", nil, "a4", "\nbar"),
		blk("f", "p", nil, "a5", "&#32;literal"),
		blk("g", "p", nil, "a6", "\\&#10;"),
		blk("h", "p", nil, "a7", " - x"),
	}
	got := string(Render("p", blocks))
	want := "- &#32;foo\n" +
		"  - child of foo\n" +
		"- &#32;     code-like\n" +
		"- &#9;Tabbed\n" +
		"- &#10;\n" +
		"\n" +
		"  foo\n" +
		"  - c\n" +
		"- &#10;\n" +
		"  bar\n" +
		"- \\&#32;literal\n" +
		"- \\\\&#10;\n" +
		"- &#32;- x\n"
	if got != want {
		t.Fatalf("Render:\n%s\nwant\n%s", got, want)
	}
}

func TestFirstLineEscapeIsABijection(t *testing.T) {
	// Tokens, not characters, so the entities themselves are in reach.
	alphabet := []string{" ", "\t", "\\", "&#32;", "&#9;", "&#10;", "&#", "-", "*", "=", "1", ".", "x"}
	type key struct {
		e    string
		more bool
	}
	seen := map[key]string{}
	var walk func(prefix string, n int)
	walk = func(prefix string, n int) {
		for _, more := range []bool{false, true} {
			if prefix == "" && !more {
				continue // an empty block is "-", never a first line
			}
			e := escapeFirstLine(prefix, more)
			if back := unescapeFirstLine(e); back != prefix {
				t.Fatalf("%q (more %v) → %q → %q", prefix, more, e, back)
			}
			if e != "" && (e[0] == ' ' || e[0] == '\t') {
				t.Fatalf("%q → %q starts with whitespace", prefix, e)
			}
			if more && e == "" {
				t.Fatalf("an empty first line with more lines stays empty")
			}
			if other, ok := seen[key{e, more}]; ok && other != prefix {
				t.Fatalf("%q and %q both escape to %q", other, prefix, e)
			}
			seen[key{e, more}] = prefix
		}
		if n == 0 {
			return
		}
		for _, c := range alphabet {
			walk(prefix+c, n-1)
		}
	}
	walk("", 4)
}

func TestNamesFollowSilverBulletsPageNameGrammar(t *testing.T) {
	cases := []struct{ title, want string }{
		{"Node.js", "Node.js_"},
		{"v2.0", "v2.0_"},
		{"arXiv 2301.12345", "arXiv 2301.12345_"},
		{"v2.0/notes", "v2.0/notes"},                           // only the page's own name
		{"Caf\u00e9.\u00e9t\u00e9", "Caf\u00e9.\u00e9t\u00e9"}, // non-ASCII: no extension
		{"Standup @12", "Standup 12"},
		{"email@example", "emailexample"},
		{"Price $5", "Price 5"},
		{"^foo", "foo"},
		{"a/^b/.^c", "a/b/c"},
		{"a]#]b", "a]b"},
		{"x[#[[y", "x[y"},
		{"list]", "list]_"},
		{"[x]", "[x]_"},
	}
	for _, c := range cases {
		got := Build([]store.Page{pg("t-1", c.title, 0)}, nil)[0].Path
		if got != c.want+".md" {
			t.Errorf("%q → %q, want %q", c.title, got, c.want+".md")
		}
	}
}

// sbRef is SilverBullet 2.12.1's page reference grammar (plug-api/lib/
// ref.ts refRegex), without the meta prefix: a name must match with no
// position, header or anchor after it.
var sbRef = regexp.MustCompile(`^[^@#|<>$]*$`)

// sbLink is the wiki link SilverBullet reads at the start of s
// (client/markdown_parser/constants.ts wikiLinkRegex): the page up to the
// first "|" or "]]", the alias up to the first "]]".
func sbLink(s string) (page, alias string, ok bool) {
	rest, ok := strings.CutPrefix(s, "[[")
	if !ok {
		return "", "", false
	}
	end := strings.Index(rest, "]]")
	if end < 0 {
		return "", "", false
	}
	inner := rest[:end]
	if i := strings.Index(inner, "|"); i >= 0 {
		return inner[:i], inner[i+1:], true
	}
	return inner, "", true
}

func sbValidName(name string) bool {
	return name != "" && sbRef.MatchString(name) && !strings.Contains(name, "[[") &&
		!strings.Contains(name, "]]") && name[0] != '.' && name[0] != '^' &&
		!extension.MatchString(name)
}

func TestRewrittenLinksParseBackToTheirTarget(t *testing.T) {
	titles := []string{"a]#]b", "Node.js", "Standup @12", "email@example", "Price $5",
		"^foo", "a]#", "a|b", "con.js", "Notes.md", "[x"}
	var pages []store.Page
	var blocks []store.Block
	for i, title := range titles {
		pages = append(pages, pg(fmt.Sprintf("t-%d", i), title, i))
	}
	text := ""
	for _, title := range titles {
		text += "[[" + title + "]] #[[" + title + "]]\n"
	}
	pages = append(pages, pg("t-src", "Source", 100))
	blocks = append(blocks, blk("b", "t-src", nil, "a0", text))
	files := Build(pages, blocks)
	var body string
	for _, f := range files {
		if f.Path == "Source.md" {
			body = string(f.Body)
		}
	}
	names := map[string]bool{}
	for _, f := range files {
		name := strings.TrimSuffix(f.Path, ".md")
		names[name] = true
		if !sbValidName(name) {
			t.Errorf("%q is not a valid SilverBullet name", name)
		}
	}
	lines := strings.Split(strings.TrimSpace(body), "\n")
	for i, title := range titles {
		line := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(lines[i]), "- "))
		if i == 0 {
			line = strings.TrimPrefix(line, "- ")
		}
		link, tag, _ := strings.Cut(line, " #")
		page, alias, ok := sbLink(link)
		if !ok || !names[page] || (alias != title && !(alias == "" && page == title)) {
			t.Errorf("%q: link %q reads as page %q alias %q", title, link, page, alias)
		}
		page, alias, ok = sbLink(tag)
		if !ok || !names[page] || alias != "" {
			t.Errorf("%q: tag #%q reads as page %q alias %q", title, tag, page, alias)
		}
	}
}

func TestManyFoldersKeepWhatFits(t *testing.T) {
	title := strings.Repeat("f/", 80) + "leaf"
	p := Build([]store.Page{pg("t-1", title, 0)}, nil)[0].Path
	segs := strings.Split(strings.TrimSuffix(p, ".md"), "/")
	if len(segs) < 2 || segs[len(segs)-1] != "leaf" {
		t.Fatalf("lost its folders: %q", p)
	}
	if u := units(strings.TrimSuffix(p, ".md")); u > maxPathUnits {
		t.Fatalf("%d units: %q", u, p)
	}
	t.Logf("%d folders kept", len(segs)-1)
}

func TestFoldersThatDifferOnlyInCaseAreOne(t *testing.T) {
	pages := []store.Page{
		pg("t-1", "Projects/Alpha", 0),
		pg("t-2", "projects/Beta", 1),
		pg("t-3", "PROJECTS/beta/Notes", 2),
		pg("t-4", "Notes.md/x", 3),
		pg("t-5", "NOTES.MD/y", 4),
		pg("t-src", "Src", 5),
	}
	blocks := []store.Block{blk("b", "t-src", nil, "a0", "[[projects/Beta]] #[[PROJECTS/beta/Notes]]")}
	files := Build(pages, blocks)
	want := []string{"Notes.md_/x.md", "Notes.md_/y.md", "Projects/Alpha.md", "Projects/Beta.md", "Projects/beta/Notes.md", "Src.md"}
	if got := pathList(files); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("paths %v, want %v", got, want)
	}
	for _, f := range files {
		if f.Path == "Src.md" {
			if got := string(f.Body); got != "- [[Projects/Beta|projects/Beta]] #[[Projects/beta/Notes]]\n" {
				t.Fatalf("links: %q", got)
			}
		}
	}
	// The cap still holds when the first spelling is used.
	long := strings.Repeat("a", 80) + "/" + strings.Repeat("b", 80) + "/"
	files = Build([]store.Page{pg("t-1", long+"one", 0), pg("t-2", strings.ToUpper(long)+strings.Repeat("c", 80), 1)}, nil)
	for _, f := range files {
		if u := units(strings.TrimSuffix(f.Path, ".md")); u > maxPathUnits {
			t.Errorf("%d units: %q", u, f.Path)
		}
	}
}

func TestCollisionsCompareAsWindowsDoes(t *testing.T) {
	files := Build([]store.Page{pg("t-1", "\u03bb\u03cc\u03b3\u03bf\u03c2", 0), pg("t-2", "\u03bb\u03cc\u03b3\u03bf\u03c3", 1)}, nil)
	if got := pathList(files); got[0] != "\u03bb\u03cc\u03b3\u03bf\u03c2.md" || got[1] != "\u03bb\u03cc\u03b3\u03bf\u03c3 (2).md" {
		t.Fatalf("final and medial sigma do not collide: %v", got)
	}
}

func pathList(fs []File) []string {
	var out []string
	for _, f := range fs {
		out = append(out, f.Path)
	}
	return out
}
