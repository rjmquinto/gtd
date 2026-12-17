// Package export turns Strata's outline into Markdown files, one per live
// page, and packs them into a zip: the "Export" download (GET /api/export)
// and `stratad export`. It only reads. The mapping is the contract the
// SilverBullet import (M36) reverses:
//
//   - Pages: every live page, empty ones included (an empty file). Tombstoned
//     pages and blocks are left out, and so are live blocks whose page is
//     missing or tombstoned.
//   - Path: the title split on "/" into folders, each segment cleaned
//     (cleanSegment), a Windows device name suffixed with "_" and so is a
//     folder ending in ".md" (so no folder has a file's path), the whole cut
//     to maxPathUnits UTF-16 units keeping the page's own name (fitPath),
//     joined with "/" plus ".md";
//     "Untitled" when nothing is left. A daily page (id daily-YYYY-MM-DD) is
//     YYYY-MM-DD.md at the top.
//   - Collisions, after all of that: pages in (created_at, id) order; when a
//     path is taken, compared case-insensitively, a later page gets " (2)",
//     " (3)", … before ".md".
//   - Body: the outline as a nested Markdown list, "  " per level: "- " plus
//     the block's first line, continuation lines indented two more spaces, an
//     empty block as "-". Text is verbatim (links and tags are already
//     SilverBullet syntax) except that a line starting with a list marker
//     gets one more backslash (escapeLine), so it never reads as a nested
//     item; collapsed is dropped; no frontmatter, no heading.
//   - Tree: the client's display repair (web/strata/src/domain/tree.ts).
package export

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

// File is one exported page.
type File struct {
	Path     string    // relative, "/"-separated, ends in ".md"
	Body     []byte    // the outline as Markdown
	Modified time.Time // the newest updated_at of the page and its live blocks, in time.Local
}

// maxSegmentRunes caps one folder or file name.
const maxSegmentRunes = 80

// unsafeName holds the characters dropped from a name: Windows' reserved
// characters, and "#", which SilverBullet reads as a header reference
// ([[Page#Header]]), so a page name may not hold it. "[" and "]" stay:
// SilverBullet allows them (only "[[" and "]]", which a Strata title never
// has, are refused).
const unsafeName = `\:*?"<>|#`

// fallbackTime is the zip time of a page whose updated_at does not parse.
var fallbackTime = time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)

// Root names the zip's one top-level folder, and the zip itself (+ ".zip").
func Root(now time.Time) string { return "strata-export-" + now.Format("2006-01-02") }

// cleanSegment makes one "/"-separated part of a title safe as a file or
// folder name: control and format characters and unsafeName dropped,
// whitespace collapsed to single spaces, leading and trailing dots and spaces
// trimmed, at most maxSegmentRunes runes. It returns "" when nothing is left.
//
// Copied from internal/gtd/notes/render.go SafeTitle (Strata never imports
// gtd), with Strata's own unsafeName, trailing dots trimmed too and no
// "Untitled" fallback, which applies to the whole path instead.
func cleanSegment(seg string) string {
	var b strings.Builder
	space := false
	for _, r := range seg {
		switch {
		case r == utf8.RuneError:
			continue
		case unicode.IsSpace(r):
			space = true
			continue
		case unicode.IsControl(r), unicode.Is(unicode.Cf, r), strings.ContainsRune(unsafeName, r):
			continue
		}
		if space && b.Len() > 0 {
			b.WriteByte(' ')
		}
		space = false
		b.WriteRune(r)
	}
	s := strings.Trim(b.String(), ". ")
	if utf8.RuneCountInString(s) > maxSegmentRunes {
		s = string([]rune(s)[:maxSegmentRunes])
	}
	return strings.TrimRight(s, ". ")
}

// maxPathUnits caps a page's path inside the zip's root folder, before
// ".md" and a collision suffix, in UTF-16 units (what Windows counts). With
// the root folder (twice, when Explorer extracts into a folder named after
// the zip) and a usual Downloads folder it stays under MAX_PATH (260).
const maxPathUnits = 150

// reservedName matches a Windows device name, which no file or folder may
// have, with or without an extension, in any case.
var reservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)`)

// windowsSafe suffixes a device name with "_" before its extension:
// "CON" → "CON_", "aux.txt" → "aux_.txt".
func windowsSafe(seg string) string {
	if m := reservedName.FindStringSubmatchIndex(seg); m != nil {
		return seg[:m[3]] + "_" + seg[m[3]:]
	}
	return seg
}

// units is the UTF-16 length of s.
func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// leafMinUnits is the least of a page's own name (the last segment) fitPath
// keeps when folders must be shortened.
const leafMinUnits = 40

// cutUnits cuts s to at most n UTF-16 units on a rune boundary and trims
// trailing dots and spaces again.
func cutUnits(s string, n int) string {
	var b strings.Builder
	for _, r := range s {
		if n < utf16.RuneLen(r) {
			break
		}
		n -= utf16.RuneLen(r)
		b.WriteRune(r)
	}
	return strings.TrimRight(b.String(), ". ")
}

// fitPath keeps the joined segments within limit UTF-16 units. The page's own name
// (the last segment) always stays, at least leafMinUnits of it: folders are
// shortened first, each to an equal share of what is left (a folder shorter
// than its share keeps its name and leaves the rest to the others), and the
// name is cut only as far as the folders cannot give. A folder cut to nothing
// is dropped.
func fitPath(segs []string, limit int) []string {
	total := len(segs) - 1
	for _, s := range segs {
		total += units(s)
	}
	if total <= limit || len(segs) == 0 {
		return segs
	}
	leaf, folders := segs[len(segs)-1], segs[:len(segs)-1]
	seps := len(folders)
	folderUnits := seps
	for _, f := range folders {
		folderUnits += units(f)
	}
	keep := min(units(leaf), leafMinUnits)
	if limit-folderUnits >= keep {
		// The folders fit beside the minimum name: cut the name only.
		return append(append([]string{}, folders...), cutUnits(leaf, limit-folderUnits))
	}
	leaf = cutUnits(leaf, keep)
	// Water-fill the folders' budget.
	budget := limit - units(leaf) - seps
	caps := make([]int, len(folders))
	open := make([]int, 0, len(folders))
	for i := range folders {
		open = append(open, i)
	}
	for len(open) > 0 {
		share := budget / len(open)
		var still []int
		for _, i := range open {
			if u := units(folders[i]); u <= share {
				caps[i] = u
				budget -= u
			} else {
				still = append(still, i)
			}
		}
		if len(still) == len(open) {
			for _, i := range still {
				caps[i] = share
			}
			break
		}
		open = still
	}
	var out []string
	for i, f := range folders {
		if c := cutUnits(f, caps[i]); c != "" {
			out = append(out, c)
		}
	}
	if leaf == "" {
		leaf = "Untitled"
	}
	return append(out, leaf)
}

// folderSafe gives a folder whose name ends in ".md" (any case) a "_", so no
// folder ever has a page file's path ("Notes.md/Ideas" next to "Notes").
func folderSafe(seg string) string {
	if len(seg) >= 3 && strings.EqualFold(seg[len(seg)-3:], ".md") {
		return seg + "_"
	}
	return seg
}

// basePath is a page's path before collision handling, without ".md".
func basePath(p store.Page) string {
	if d, ok := strings.CutPrefix(p.ID, "daily-"); ok && len(d) == len("2006-01-02") {
		if _, err := time.Parse("2006-01-02", d); err == nil {
			return d
		}
	}
	var segs []string
	for _, seg := range strings.Split(p.Title, "/") {
		if s := cleanSegment(seg); s != "" {
			segs = append(segs, s)
		}
	}
	// One unit per segment is held back for the "_" added below.
	segs = fitPath(segs, maxPathUnits-len(segs))
	if len(segs) == 0 {
		return "Untitled"
	}
	for i, s := range segs {
		segs[i] = windowsSafe(s)
		if i < len(segs)-1 {
			segs[i] = folderSafe(segs[i])
		}
	}
	return strings.Join(segs, "/")
}

// SkippedBlocks counts the live blocks Build leaves out because their page
// is missing or tombstoned, so the CLI and the UI can say so.
func SkippedBlocks(pages []store.Page, blocks []store.Block) int {
	live := map[string]bool{}
	for _, p := range pages {
		if p.DeletedAt == nil {
			live[p.ID] = true
		}
	}
	n := 0
	for _, b := range blocks {
		if b.DeletedAt == nil && !live[b.PageID] {
			n++
		}
	}
	return n
}

// Build maps a snapshot to files, in path order. pages and blocks may hold
// tombstones; they are skipped.
func Build(pages []store.Page, blocks []store.Block) []File {
	live := make([]store.Page, 0, len(pages))
	for _, p := range pages {
		if p.DeletedAt == nil {
			live = append(live, p)
		}
	}
	sort.SliceStable(live, func(i, j int) bool {
		if live[i].CreatedAt != live[j].CreatedAt {
			return live[i].CreatedAt < live[j].CreatedAt
		}
		return live[i].ID < live[j].ID
	})
	byPage := map[string][]store.Block{}
	for _, b := range blocks {
		if b.DeletedAt == nil {
			byPage[b.PageID] = append(byPage[b.PageID], b)
		}
	}
	taken := map[string]bool{} // lower-cased paths
	files := make([]File, 0, len(live))
	for _, p := range live {
		base := basePath(p)
		path := base + ".md"
		for n := 2; taken[strings.ToLower(path)]; n++ {
			path = fmt.Sprintf("%s (%d).md", base, n)
		}
		taken[strings.ToLower(path)] = true
		// The newest edit of the page or its live blocks (All pages' "edited"),
		// in the server's zone: a zip's MS-DOS time is read as local time.
		edited := p.UpdatedAt
		for _, b := range byPage[p.ID] {
			if b.UpdatedAt > edited {
				edited = b.UpdatedAt
			}
		}
		mod := fallbackTime
		if h, err := hlc.ParseHLC(edited); err == nil {
			mod = h.Time().In(time.Local)
		}
		files = append(files, File{Path: path, Body: Render(p.ID, byPage[p.ID]), Modified: mod})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

// Render writes one page's live blocks as a nested Markdown list.
func Render(pageID string, blocks []store.Block) []byte {
	var buf bytes.Buffer
	var walk func(ns []*node, depth int)
	walk = func(ns []*node, depth int) {
		indent := strings.Repeat("  ", depth)
		for _, n := range ns {
			text := strings.ReplaceAll(n.block.Text, "\r\n", "\n")
			text = strings.ReplaceAll(text, "\r", "\n")
			if text == "" {
				buf.WriteString(indent + "-\n")
			} else {
				lines := strings.Split(text, "\n")
				buf.WriteString(indent + "- " + escapeLine(lines[0]) + "\n")
				for _, l := range lines[1:] {
					if l == "" {
						buf.WriteString("\n")
					} else {
						buf.WriteString(indent + "  " + escapeLine(l) + "\n")
					}
				}
			}
			walk(n.children, depth+1)
		}
	}
	walk(buildTree(pageID, blocks), 0)
	return buf.Bytes()
}

// A line of block text that starts, after spaces and tabs, with a list
// marker would read as a list item: "-", "*" or "+", or 1–9 digits and "." or
// ")", followed by a space, a tab or the end of the line. escapeLine adds one
// backslash — before a bullet, before an ordered marker's "." or ")" — and,
// so that it can be undone, also to a line already holding such backslashes
// there ("\- x" → "\\- x"). The import removes one (unescapeLine).
var (
	bulletLine  = regexp.MustCompile(`^([ \t]*)(\\*[-*+](?:[ \t]|$))`)
	orderedLine = regexp.MustCompile(`^([ \t]*[0-9]{1,9})(\\*[.)](?:[ \t]|$))`)
)

func escapeLine(l string) string {
	if m := bulletLine.FindStringSubmatchIndex(l); m != nil {
		return l[:m[4]] + `\` + l[m[4]:]
	}
	if m := orderedLine.FindStringSubmatchIndex(l); m != nil {
		return l[:m[4]] + `\` + l[m[4]:]
	}
	return l
}

// unescapeLine is escapeLine's inverse, for the import (M36) and the tests.
func unescapeLine(l string) string {
	for _, re := range []*regexp.Regexp{bulletLine, orderedLine} {
		if m := re.FindStringSubmatchIndex(l); m != nil && l[m[4]] == '\\' {
			return l[:m[4]] + l[m[4]+1:]
		}
	}
	return l
}

type node struct {
	block    store.Block
	children []*node
}

// buildTree mirrors web/strata/src/domain/tree.ts buildTree exactly, so the
// export shows the outline the app draws: a block whose parent is missing,
// tombstoned (absent from blocks), on another page or reached through a cycle
// goes to the top level; siblings order by compareKeys. The shared fixture
// testdata/tree_fixture.json pins both.
func buildTree(pageID string, blocks []store.Block) []*node {
	byID := map[string]store.Block{}
	var order []string
	for _, b := range blocks {
		if b.PageID != pageID {
			continue
		}
		if _, seen := byID[b.ID]; !seen {
			order = append(order, b.ID)
		}
		byID[b.ID] = b
	}
	parentIn := func(b store.Block) (string, bool) {
		if b.ParentID == nil {
			return "", false
		}
		_, ok := byID[*b.ParentID]
		return *b.ParentID, ok
	}
	effectiveParent := func(b store.Block) (string, bool) {
		p, ok := parentIn(b)
		if !ok {
			return "", false
		}
		seen := map[string]bool{b.ID: true}
		for cur, more := p, true; more; {
			if seen[cur] {
				return "", false // a cycle
			}
			seen[cur] = true
			next, ok := byID[cur]
			if !ok {
				break
			}
			cur, more = parentIn(next)
		}
		return p, true
	}
	nodes := map[string]*node{}
	for _, id := range order {
		nodes[id] = &node{block: byID[id]}
	}
	var roots []*node
	for _, id := range order {
		if p, ok := effectiveParent(byID[id]); ok {
			nodes[p].children = append(nodes[p].children, nodes[id])
		} else {
			roots = append(roots, nodes[id])
		}
	}
	var sortRec func([]*node)
	sortRec = func(ns []*node) {
		sort.SliceStable(ns, func(i, j int) bool { return compareKeys(ns[i].block, ns[j].block) < 0 })
		for _, n := range ns {
			sortRec(n.children)
		}
	}
	sortRec(roots)
	return roots
}

// compareKeys is web/strata/src/domain/sortKey.ts compareKeys: sort_key,
// then id, each compared as JavaScript compares strings (UTF-16 code units).
func compareKeys(a, b store.Block) int {
	if c := compareJS(a.SortKey, b.SortKey); c != 0 {
		return c
	}
	return compareJS(a.ID, b.ID)
}

func compareJS(a, b string) int {
	if a == b {
		return 0
	}
	ua, ub := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			if ua[i] < ub[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(ua) < len(ub):
		return -1
	case len(ua) > len(ub):
		return 1
	}
	return 0
}

// WriteZip writes files under root/ as a zip: entries in the order given
// (Build's path order), each stamped with its Modified time, so the same
// snapshot always gives the same bytes.
func WriteZip(w io.Writer, root string, files []File) error {
	zw := zip.NewWriter(w)
	for _, f := range files {
		fw, err := zw.CreateHeader(&zip.FileHeader{
			Name:     root + "/" + f.Path,
			Method:   zip.Deflate,
			Modified: f.Modified,
		})
		if err != nil {
			return err
		}
		if _, err := fw.Write(f.Body); err != nil {
			return err
		}
	}
	return zw.Close()
}

// Snapshotter is the one read the export needs (*store.DB).
type Snapshotter interface {
	Snapshot(ctx context.Context) ([]store.Page, []store.Block, error)
}

// Zip reads one snapshot and writes the whole export to w. It returns how
// many live blocks were left out because their page is missing or deleted.
func Zip(ctx context.Context, db Snapshotter, w io.Writer, now time.Time) (skipped int, err error) {
	pages, blocks, err := db.Snapshot(ctx)
	if err != nil {
		return 0, err
	}
	return SkippedBlocks(pages, blocks), WriteZip(w, Root(now), Build(pages, blocks))
}
