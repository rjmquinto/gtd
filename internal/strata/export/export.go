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
// characters, and those SilverBullet's page-name grammar (plug-api/lib/
// ref.ts, path class [^@#|<>$]) refuses: "#" starts a header reference,
// "@" a position, "$" an anchor. "[" and "]" stay, but cleanSegment breaks
// up a "[[" or "]]" that dropping characters made.
const unsafeName = `\:*?"<>|#@$`

// fallbackTime is the zip time of a page whose updated_at does not parse.
var fallbackTime = time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)

// Root names the zip's one top-level folder, and the zip itself (+ ".zip").
func Root(now time.Time) string { return "strata-export-" + now.Format("2006-01-02") }

// cleanSegment makes one "/"-separated part of a title safe as a file or
// folder name: control and format characters and unsafeName dropped,
// whitespace collapsed to single spaces, "[[" and "]]" collapsed to one
// bracket, leading dots, "^"s and spaces and trailing dots and spaces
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
	s := b.String()
	for strings.Contains(s, "[[") || strings.Contains(s, "]]") {
		s = strings.ReplaceAll(strings.ReplaceAll(s, "[[", "["), "]]", "]")
	}
	// A leading "^" would make the name a SilverBullet meta page.
	s = strings.TrimRight(strings.TrimLeft(s, ".^ "), ". ")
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
// have, with or without an extension, in any case. COM and LPT take the
// superscript digits ¹²³ too; CONIN$ and CONOUT$ cannot occur, "$" being
// dropped.
var reservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)`)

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

// fitPath keeps the joined segments within limit UTF-16 units, each kept
// segment counted with reserve more (for the "_"s basePath may add). The
// page's own name (the last segment) always stays, at least leafMinUnits of
// it: folders are shortened first, each to an equal share of what is left
// (a folder shorter than its share keeps its name and leaves the rest to the
// others), and the name is cut only as far as the folders cannot give. When
// there are more folders than can keep one unit each, the deepest go; a
// folder cut to nothing is dropped.
func fitPath(segs []string, limit, reserve int) []string {
	if len(segs) == 0 {
		return segs
	}
	total := len(segs) - 1 + reserve*len(segs)
	for _, s := range segs {
		total += units(s)
	}
	if total <= limit {
		return segs
	}
	leaf, folders := segs[len(segs)-1], segs[:len(segs)-1]
	folderCost := (1 + reserve) * len(folders) // separators and reserves
	for _, f := range folders {
		folderCost += units(f)
	}
	keep := min(units(leaf), leafMinUnits)
	if limit-folderCost-reserve >= keep {
		// The folders fit beside the minimum name: cut the name only.
		return append(append([]string{}, folders...), cutUnits(leaf, limit-folderCost-reserve))
	}
	leaf = cutUnits(leaf, keep)
	if leaf == "" {
		leaf = "Untitled"
	}
	budget := limit - units(leaf) - reserve
	// Each folder kept needs a unit, its "/" and its reserve.
	for len(folders) > 0 && budget < (2+reserve)*len(folders) {
		folders = folders[:len(folders)-1]
	}
	budget -= (1 + reserve) * len(folders)
	// Water-fill the folders' budget.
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
	return append(out, leaf)
}

// extension matches a name SilverBullet would read as a file of another
// kind ("Node.js", "v2.0"): a "." then ASCII letters and digits at its end.
var extension = regexp.MustCompile(`\.[A-Za-z0-9]+$`)

// leafSafe gives the page's own name a "_" when SilverBullet would misread
// its end: an extension (so "[[Node.js]]" would open a non-Markdown file),
// or a "]" (so "#[[a]]]" would end the link early).
func leafSafe(seg string) string {
	if extension.MatchString(seg) || strings.HasSuffix(seg, "]") {
		return seg + "_"
	}
	return seg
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
	if d, ok := strings.CutPrefix(p.ID, "daily-"); ok && isISODate(d) {
		return d
	}
	var segs []string
	for _, seg := range strings.Split(p.Title, "/") {
		if s := cleanSegment(seg); s != "" {
			segs = append(segs, s)
		}
	}
	// Two units per kept segment are held back for the "_"s added below: a
	// device name ending in ".md" ("con.md" → "con_.md_") or, for the page's
	// name, an extension ("con.js" → "con_.js_").
	segs = fitPath(segs, maxPathUnits, 2)
	if len(segs) == 0 {
		return "Untitled"
	}
	for i, s := range segs {
		segs[i] = windowsSafe(s)
		if i < len(segs)-1 {
			segs[i] = folderSafe(segs[i])
		} else {
			segs[i] = leafSafe(segs[i])
		}
	}
	return strings.Join(segs, "/")
}

// fold is how Windows compares names (upper-cased; "λόγος" and "λόγοσ" are
// one), lower-cased again to read like the rest of the keys.
func fold(s string) string { return strings.ToLower(strings.ToUpper(s)) }

// canonicalFolders spells each folder of path as the first page (in Build's
// order) whose path had the same folder, compared folded, spelled it: on a
// case-insensitive file system "Projects/" and "projects/" are one folder,
// and a link must name the one that exists. A spelling that folds the same
// has the same length (simple case mappings stay in their plane), so the
// cap still holds; the file-and-folder rule depends only on ".md", which
// folding keeps.
func canonicalFolders(path string, seen map[string]string) string {
	segs := strings.Split(path, "/")
	for i := 1; i < len(segs); i++ {
		prefix := strings.Join(segs[:i], "/")
		if c, ok := seen[fold(prefix)]; ok {
			copy(segs, strings.Split(c, "/"))
		} else {
			seen[fold(prefix)] = prefix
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
	taken := map[string]bool{}     // folded paths
	folders := map[string]string{} // folded folder prefix → its first spelling
	names := map[string]string{}   // page id → its SilverBullet name (path without ".md")
	paths := make([]string, len(live))
	for i, p := range live {
		base := canonicalFolders(basePath(p), folders)
		path := base + ".md"
		for n := 2; taken[fold(path)]; n++ {
			path = fmt.Sprintf("%s (%d).md", base, n)
		}
		taken[fold(path)] = true
		paths[i] = path
		names[p.ID] = strings.TrimSuffix(path, ".md")
	}
	rewrite := linkRewriter(live, names)
	files := make([]File, 0, len(live))
	for i, p := range live {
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
		files = append(files, File{Path: paths[i], Body: render(p.ID, byPage[p.ID], rewrite), Modified: mod})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

// Render writes one page's live blocks as a nested Markdown list, links as
// typed.
func Render(pageID string, blocks []store.Block) []byte {
	return render(pageID, blocks, func(s string) string { return s })
}

// render is Render with each block's text passed through rewrite (Build's
// link rewrite) before it is split into lines and escaped.
func render(pageID string, blocks []store.Block, rewrite func(string) string) []byte {
	var buf bytes.Buffer
	var walk func(ns []*node, depth int)
	walk = func(ns []*node, depth int) {
		indent := strings.Repeat("  ", depth)
		for _, n := range ns {
			text := strings.ReplaceAll(n.block.Text, "\r\n", "\n")
			text = rewrite(strings.ReplaceAll(text, "\r", "\n"))
			if text == "" {
				buf.WriteString(indent + "-\n")
			} else {
				lines := strings.Split(text, "\n")
				buf.WriteString(indent + "- " + escapeFirstLine(lines[0], len(lines) > 1) + "\n")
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

// firstEntities stand for what a block's first line may not start with:
// "&#32;" and "&#9;" its leading space or tab (after "- " either would move
// the item's content column, so a child would read as a sibling, or, from
// five spaces on, make the line code), "&#10;" its being empty while more
// lines follow (an item may not open with two blank lines).
var firstEntities = []string{"&#32;", "&#9;", "&#10;"}

func startsWithEntity(s string) bool {
	for _, e := range firstEntities {
		if strings.HasPrefix(s, e) {
			return true
		}
	}
	return false
}

// escapeFirstLine is escapeLine for a block's first line, which also must
// not start with whitespace nor be empty when more lines follow:
//   - a leading space or tab becomes "&#32;" or "&#9;" (the rest of the line
//     stays as typed: after "&" nothing in it is structure);
//   - an empty first line, when more follow, is "&#10;";
//   - a line that, after k backslashes, starts with one of those entities
//     gets k+1 backslashes, so it reads as text and is told apart;
//   - any other line is escapeLine's.
//
// unescapeFirstLine undoes it; the pair is a bijection (tested exhaustively).
func escapeFirstLine(l string, more bool) string {
	switch {
	case l == "":
		if more {
			return "&#10;"
		}
		return ""
	case l[0] == ' ':
		return "&#32;" + l[1:]
	case l[0] == '\t':
		return "&#9;" + l[1:]
	}
	if _, slashes, rest := splitLine(l); startsWithEntity(rest) {
		return `\` + slashes + rest
	}
	return escapeLine(l)
}

// unescapeFirstLine is escapeFirstLine's inverse, for the import (M36).
func unescapeFirstLine(e string) string {
	switch {
	case e == "&#10;":
		return ""
	case strings.HasPrefix(e, "&#32;"):
		return " " + e[len("&#32;"):]
	case strings.HasPrefix(e, "&#9;"):
		return "\t" + e[len("&#9;"):]
	}
	if _, slashes, rest := splitLine(e); slashes != "" && startsWithEntity(rest) {
		return slashes[1:] + rest
	}
	return unescapeLine(e)
}

// escapeLine keeps a line of block text from being read as Markdown
// structure. After its spaces and tabs, a line is dangerous when it is:
//   - a bullet: "-", "*" or "+" followed by a space, a tab or the end;
//   - a thematic break: three or more of one of "-", "*", "_", spaces and tabs
//     between them and after ("---", "* * *", "___");
//   - a setext underline: only "=" or only "-" characters, then spaces or
//     tabs ("=", "--"), which would make the line above a heading;
//   - an ordered marker: 1–9 digits, then "." or ")" followed by a space, a
//     tab or the end.
//
// A dangerous line gets one backslash: before its first character, or
// before an ordered marker's "." or ")". To be undone, the rule counts
// backslashes already there: a line that would be dangerous without the k
// backslashes it has at that spot gets k+1 ("\- x" → "\\- x"), and
// unescapeLine removes one from any line with k ≥ 1 there.
var orderedLine = regexp.MustCompile(`^([0-9]{1,9})(\\*)([.)](?:[ \t]|$))`)

func isBullet(s string) bool {
	return len(s) > 0 && strings.ContainsRune("-*+", rune(s[0])) && (len(s) == 1 || s[1] == ' ' || s[1] == '\t')
}

func isThematicBreak(s string) bool {
	if s == "" || !strings.ContainsRune("-*_", rune(s[0])) {
		return false
	}
	n := 0
	for _, r := range s {
		switch {
		case r == rune(s[0]):
			n++
		case r == ' ' || r == '\t':
		default:
			return false
		}
	}
	return n >= 3
}

func isSetextUnderline(s string) bool {
	t := strings.TrimRight(s, " \t")
	if t == "" || (t[0] != '=' && t[0] != '-') {
		return false
	}
	return strings.Trim(t, t[:1]) == ""
}

// splitLine parts a line into its leading spaces and tabs, the backslashes
// after them, and the rest.
func splitLine(l string) (ws, slashes, rest string) {
	i := 0
	for i < len(l) && (l[i] == ' ' || l[i] == '\t') {
		i++
	}
	j := i
	for j < len(l) && l[j] == '\\' {
		j++
	}
	return l[:i], l[i:j], l[j:]
}

func dangerousStart(rest string) bool {
	return isBullet(rest) || isThematicBreak(rest) || isSetextUnderline(rest)
}

func escapeLine(l string) string {
	ws, slashes, rest := splitLine(l)
	if dangerousStart(rest) {
		return ws + `\` + slashes + rest
	}
	if slashes == "" {
		if m := orderedLine.FindStringSubmatchIndex(rest); m != nil {
			return ws + rest[:m[3]] + `\` + rest[m[3]:]
		}
	}
	return l
}

// unescapeLine is escapeLine's inverse, for the import (M36) and the tests.
func unescapeLine(l string) string {
	ws, slashes, rest := splitLine(l)
	if slashes != "" && dangerousStart(rest) {
		return ws + slashes[1:] + rest
	}
	if slashes == "" {
		if m := orderedLine.FindStringSubmatchIndex(rest); m != nil && m[5] > m[4] {
			return ws + rest[:m[4]] + rest[m[4]+1:]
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
