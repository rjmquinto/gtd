// Package export turns Strata's outline into Markdown files, one per live
// page, and packs them into a zip: the "Export" download (GET /api/export)
// and `stratad export`. It only reads. The mapping is the contract the
// SilverBullet import (M36) reverses:
//
//   - Pages: every live page, empty ones included (an empty file). Tombstoned
//     pages and blocks are left out, and so are live blocks whose page is
//     missing or tombstoned.
//   - Path: the title split on "/" into folders, each segment cleaned
//     (cleanSegment), joined with "/" plus ".md"; "Untitled" when nothing is
//     left. A daily page (id daily-YYYY-MM-DD) is YYYY-MM-DD.md at the top.
//   - Collisions: pages in (created_at, id) order; when a path is taken,
//     compared case-insensitively, a later page gets " (2)", " (3)", … before
//     ".md".
//   - Body: the outline as a nested Markdown list, "  " per level: "- " plus
//     the block's first line, continuation lines indented two more spaces, an
//     empty block as "-". Text is verbatim (links and tags are already
//     SilverBullet syntax); collapsed is dropped; no frontmatter, no heading.
//   - Tree: the client's display repair (web/strata/src/domain/tree.ts).
package export

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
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
	Modified time.Time // the page's updated_at, as wall-clock UTC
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
	if len(segs) == 0 {
		return "Untitled"
	}
	return strings.Join(segs, "/")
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
		mod := fallbackTime
		if h, err := hlc.ParseHLC(p.UpdatedAt); err == nil {
			mod = h.Time().UTC()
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
				buf.WriteString(indent + "- " + lines[0] + "\n")
				for _, l := range lines[1:] {
					if l == "" {
						buf.WriteString("\n")
					} else {
						buf.WriteString(indent + "  " + l + "\n")
					}
				}
			}
			walk(n.children, depth+1)
		}
	}
	walk(buildTree(pageID, blocks), 0)
	return buf.Bytes()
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

// Zip reads one snapshot and writes the whole export to w.
func Zip(ctx context.Context, db Snapshotter, w io.Writer, now time.Time) error {
	pages, blocks, err := db.Snapshot(ctx)
	if err != nil {
		return err
	}
	return WriteZip(w, Root(now), Build(pages, blocks))
}
