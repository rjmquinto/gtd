// Package importsb imports a SilverBullet space (a folder of .md files, or
// a zip of one) into Strata: `stratad import`. It is the reverse of the
// Markdown export (../export): a Strata export imports back to the same
// outline except for the round-trip losses internal/strata/DOX.md lists
// (trailing blank lines of a block; a link to a missing page whose title
// holds # @ $ or |, read by SilverBullet's link grammar; a page titled
// …/YYYY-MM-DD, which becomes the daily note; the export's renamed links,
// which come back as "old ([[Name]])"). That DOX ("The SilverBullet
// import") is the full contract. In short:
//
//   - Pages: every *.md file; the title is its path without ".md". A title
//     that is, or ends in, "/YYYY-MM-DD" is that day's daily note. Skipped
//     and reported: SilverBullet's system pages (Library/, _plug/, dot
//     files and folders, CONFIG.md, SETTINGS.md, PLUGS.md), every other
//     file (attachments), broken or looping symlinks (others are followed),
//     invalid titles, a second file for one day or one title, and a title
//     a live Strata page already has (so a re-run skips everything it
//     imported).
//   - Body (Parse): frontmatter is the first block (tags as #tags);
//     headings nest what follows them; list items nest by indent, their
//     text unescaped as the export escaped it; fenced code is one block;
//     any other run of non-blank lines is one block, as typed. A block over
//     store.MaxTextRunes is split into siblings.
//   - Links (rewriteLinks): aliases, headers, positions and anchors are
//     folded into Strata's [[Page]].
//   - Writing: page ids as the client makes them, new UUIDv7 block ids,
//     evenly spread sort keys (SortKeys), HLCs from the store's clock; a
//     page and its blocks always in one transaction, batches of about
//     batchSize changes, the collision check inside it.
package importsb

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

// Reason says why a path was not imported.
type Reason string

const (
	ReasonSystem       Reason = "system"
	ReasonAttachment   Reason = "attachment"
	ReasonCollision    Reason = "collision"
	ReasonInvalidTitle Reason = "invalid title"
	ReasonDuplicateDay Reason = "duplicate day"
	ReasonSymlink      Reason = "symlink" // broken, a loop, too deep, or in a zip
)

var reasons = []Reason{ReasonSystem, ReasonAttachment, ReasonCollision, ReasonInvalidTitle, ReasonDuplicateDay, ReasonSymlink}

// Skip is one path left out, with why.
type Skip struct {
	Path   string
	Reason Reason
	Detail string
}

// Split is one block over store.MaxTextRunes, cut into Pieces siblings.
type Split struct {
	Path   string
	Pieces int
}

// Page is one page to import.
type Page struct {
	Path   string // relative to the space, "/"-separated
	Title  string
	ID     string
	Daily  bool
	Blocks []*Node
	Splits []Split
}

// count is the number of blocks under ns.
func count(ns []*Node) int {
	n := len(ns)
	for _, c := range ns {
		n += count(c.Children)
	}
	return n
}

// Plan is a space read and parsed, before it meets the database.
type Plan struct {
	Pages   []Page // in path order
	Skipped []Skip
	Files   int // .md files found outside system folders, skipped ones included
	// Root is the zip's one top folder read as the space, "" when the
	// space is the zip's (or the folder's) top.
	Root string
}

// systemFiles are SilverBullet's configuration pages at the space's top.
var systemFiles = map[string]bool{"CONFIG.md": true, "SETTINGS.md": true, "PLUGS.md": true}

// systemDirs are SilverBullet's own folders at the space's top.
var systemDirs = map[string]bool{"Library": true, "_plug": true}

// Read reads the space at p: a folder, or a zip. A zip whose only top
// entry (macOS's __MACOSX/ aside) is a wrapper folder has that folder as
// the space (Plan.Root): an export's strata-export-…/, or a folder holding
// SilverBullet's own files (index.md, CONFIG.md, SETTINGS.md, Library/).
// Any other top folder is part of the titles, as it is for a folder.
func Read(p string) (*Plan, error) {
	st, err := os.Stat(p)
	if err != nil {
		return nil, fmt.Errorf("import: %w", err)
	}
	if st.IsDir() {
		abs, err := filepath.Abs(p)
		if err == nil {
			abs, err = filepath.EvalSymlinks(abs)
		}
		if err != nil {
			return nil, fmt.Errorf("import: %w", err)
		}
		return readFS(os.DirFS(abs), abs)
	}
	zr, err := zip.OpenReader(p)
	if err != nil {
		return nil, fmt.Errorf("import: %s is neither a folder nor a zip: %w", p, err)
	}
	defer zr.Close()
	var fsys fs.FS = zr
	es, err := fs.ReadDir(zr, ".")
	if err != nil {
		return nil, fmt.Errorf("import: %w", err)
	}
	// macOS's Compress adds __MACOSX/ beside the folder; it is not content.
	var top []fs.DirEntry
	for _, e := range es {
		if e.Name() != "__MACOSX" {
			top = append(top, e)
		}
	}
	root := ""
	if len(top) == 1 && top[0].IsDir() && wrapper(zr, top[0].Name()) {
		root = top[0].Name()
		if fsys, err = fs.Sub(zr, root); err != nil {
			return nil, fmt.Errorf("import: %w", err)
		}
	}
	plan, err := ReadFS(fsys)
	if plan != nil {
		plan.Root = root
	}
	return plan, err
}

// spaceMarkers are SilverBullet's own top-level files and folders: a zip
// folder holding one is a space, not a page folder.
var spaceMarkers = []string{"index.md", "CONFIG.md", "SETTINGS.md", "PLUGS.md", "Library", "_plug"}

func wrapper(fsys fs.FS, dir string) bool {
	if strings.HasPrefix(dir, "strata-export-") {
		return true
	}
	for _, m := range spaceMarkers {
		if _, err := fs.Stat(fsys, dir+"/"+m); err == nil {
			return true
		}
	}
	return false
}

// ReadFS reads and parses every page of the space fsys.
func ReadFS(fsys fs.FS) (*Plan, error) { return readFS(fsys, "") }

// readFS is ReadFS; rootDir, when set, is the real path fsys is a DirFS
// of, and a symlink that resolves outside it is skipped, never followed
// (in a container, "up -> .." would otherwise walk the whole file system).
func readFS(fsys fs.FS, rootDir string) (*Plan, error) {
	plan := &Plan{}
	var files []string
	root, err := fs.Stat(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("import: %w", err)
	}
	// walk reads dir, following symlinks: a link to a file is that file, a
	// link to a folder is walked unless it is one of the folders it is in
	// (a loop). anc holds those folders.
	var walk func(dir string, anc []fs.FileInfo) error
	walk = func(dir string, anc []fs.FileInfo) error {
		es, err := fs.ReadDir(fsys, dir)
		if err != nil {
			return err
		}
		for _, e := range es {
			name := e.Name()
			p := path.Join(dir, name)
			top := dir == "."
			isDir, regular := e.IsDir(), e.Type().IsRegular()
			var info fs.FileInfo
			if e.Type()&fs.ModeSymlink != 0 {
				if rootDir != "" {
					if real, err := filepath.EvalSymlinks(filepath.Join(rootDir, filepath.FromSlash(p))); err == nil {
						if rel, err := filepath.Rel(rootDir, real); err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
							plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonSymlink, Detail: "points outside the space"})
							continue
						}
					}
				}
				if info, err = fs.Stat(fsys, p); err != nil {
					plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonSymlink, Detail: "broken"})
					continue
				}
				if info.Mode()&fs.ModeSymlink != 0 {
					// A zip's symlink entry: fs.Stat does not resolve it.
					plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonSymlink, Detail: "not followed in a zip"})
					continue
				}
				isDir, regular = info.IsDir(), info.Mode().IsRegular()
			}
			if strings.HasPrefix(name, ".") || (isDir && top && systemDirs[name]) || (!isDir && top && systemFiles[name]) {
				if isDir {
					plan.Skipped = append(plan.Skipped, Skip{Path: p + "/", Reason: ReasonSystem})
				} else {
					plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonSystem})
				}
				continue
			}
			if isDir {
				if info == nil {
					if info, err = fs.Stat(fsys, p); err != nil {
						return err
					}
				}
				if len(anc) > maxDepth {
					plan.Skipped = append(plan.Skipped, Skip{Path: p + "/", Reason: ReasonSymlink, Detail: fmt.Sprintf("too deep (over %d folders)", maxDepth)})
					continue
				}
				loop := false
				for _, a := range anc {
					loop = loop || os.SameFile(a, info)
				}
				if loop {
					plan.Skipped = append(plan.Skipped, Skip{Path: p + "/", Reason: ReasonSymlink, Detail: "a loop: it leads back into its own path"})
					continue
				}
				if err := walk(p, append(anc[:len(anc):len(anc)], info)); err != nil {
					return err
				}
				continue
			}
			if !strings.HasSuffix(name, ".md") || !regular {
				plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonAttachment})
				continue
			}
			files = append(files, p)
			plan.Files++
		}
		return nil
	}
	if err := walk(".", []fs.FileInfo{root}); err != nil {
		return nil, fmt.Errorf("import: %w", err)
	}
	sort.Strings(files)
	keys := map[string]string{} // title key → the path that has it
	for _, p := range files {
		title := export.NormalizeTitle(strings.TrimSuffix(p, ".md"))
		pg := Page{Path: p, Title: title, ID: export.PageIDFor(title)}
		if d, ok := dailyTarget(title); ok {
			pg.Title, pg.ID = d, store.DailyPrefix+d
		}
		pg.Daily = strings.HasPrefix(pg.ID, store.DailyPrefix)
		if !export.ValidTitle(pg.Title) || store.ValidatePage(store.Page{ID: pg.ID, Title: pg.Title, CreatedAt: validHLC, UpdatedAt: validHLC}) != "" {
			plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonInvalidTitle})
			continue
		}
		if !BracketSafe(pg.Title) {
			plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: ReasonInvalidTitle,
				Detail: `Strata cannot link to it: no "[[" or "]]", and no "[" first or "]" last`})
			continue
		}
		key := export.TitleKey(pg.Title)
		if first, ok := keys[key]; ok {
			r := ReasonCollision
			if pg.Daily {
				r = ReasonDuplicateDay
			}
			plan.Skipped = append(plan.Skipped, Skip{Path: p, Reason: r, Detail: "same page as " + first})
			continue
		}
		keys[key] = p
		raw, err := fs.ReadFile(fsys, p)
		if err != nil {
			return nil, fmt.Errorf("import: %w", err)
		}
		pg.Blocks, pg.Splits = parsePage(p, string(raw))
		plan.Pages = append(plan.Pages, pg)
	}
	sort.SliceStable(plan.Skipped, func(i, j int) bool { return plan.Skipped[i].Path < plan.Skipped[j].Path })
	return plan, nil
}

// BracketSafe is web/strata/src/domain/links.ts bracketSafe: a title a
// link can carry and wrapping cannot break.
func BracketSafe(t string) bool {
	n := export.NormalizeTitle(t)
	return !strings.Contains(n, "[[") && !strings.Contains(n, "]]") && !strings.HasPrefix(n, "[") && !strings.HasSuffix(n, "]")
}

// maxDepth bounds folder nesting, so links ReadFS cannot recognize as a
// loop (os.SameFile only knows real files) still end.
const maxDepth = 64

// validHLC stands in for the timestamps when ReadFS checks a title.
const validHLC = "000000000000-0000-0000000000000000"

// parsePage turns one file into blocks: Parse, the link rewrite, and the
// split of any block over the bound.
func parsePage(p, src string) ([]*Node, []Split) {
	src = strings.ToValidUTF8(strings.ReplaceAll(src, "\x00", "�"), "�")
	ns := Parse(src)
	rewriteTree(ns)
	var splits []Split
	ns = boundTree(ns, func(pieces int) { splits = append(splits, Split{Path: p, Pieces: pieces}) })
	return ns, splits
}

// boundTree splits every block over store.MaxTextRunes into siblings (the
// children under the last piece) and calls split for each.
func boundTree(ns []*Node, split func(pieces int)) []*Node {
	var out []*Node
	for _, n := range ns {
		n.Children = boundTree(n.Children, split)
		pieces := splitText(n.Text, store.MaxTextRunes)
		if len(pieces) == 0 {
			// Nothing but whitespace: one empty block keeps the children.
			split(0)
			out = append(out, &Node{Code: n.Code, Heading: n.Heading, Children: n.Children})
			continue
		}
		if len(pieces) == 1 {
			out = append(out, n)
			continue
		}
		split(len(pieces))
		for i, piece := range pieces {
			m := &Node{Text: piece, Code: n.Code, Heading: n.Heading}
			if i == len(pieces)-1 {
				m.Children = n.Children
			}
			out = append(out, m)
		}
	}
	return out
}

// Report is what an import did, or (a dry run) would do.
type Report struct {
	Applied bool
	Root    string // Plan.Root
	Files   int    // Plan.Files
	// Stopped: an apply failed after Batches batches; the counts are what
	// those batches wrote.
	Stopped bool
	Batches int
	Pages   int // pages imported, daily notes not counted
	Daily   int
	Blocks  int
	Skipped []Skip
	Splits  []Split
	// Retired counts the live blocks already at an imported page's id (on
	// a deleted page, M33's offline gap, or with no page row at all) that
	// the import tombstoned: they were never the imported page's.
	Retired int
}

// Write prints the report: the counts, then every skipped path and every
// split block.
func (r Report) Write(w io.Writer) error {
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	switch {
	case r.Stopped:
		fmt.Fprintf(tw, "SilverBullet import: STOPPED by an error after %d batch(es); %d page(s) written (a re-run skips them and imports the rest)\n",
			r.Batches, r.Pages+r.Daily)
	case r.Applied:
		fmt.Fprintln(tw, "SilverBullet import: applied")
	default:
		fmt.Fprintln(tw, "SilverBullet import: dry run, nothing written (add --apply to write)")
	}
	by := map[Reason]int{}
	for _, s := range r.Skipped {
		by[s.Reason]++
	}
	var parts []string
	for _, k := range reasons {
		parts = append(parts, fmt.Sprintf("%s %d", k, by[k]))
	}
	if r.Root != "" {
		fmt.Fprintf(tw, "space:\tthe zip's folder %s/ (its name is not part of the titles)\n", r.Root)
	}
	if r.Files == 0 {
		fmt.Fprintln(tw, "warning:\tno pages found (no .md files): is the right folder or volume mounted?")
	}
	fmt.Fprintf(tw, "pages:\t%d\n", r.Pages)
	fmt.Fprintf(tw, "daily notes:\t%d\n", r.Daily)
	fmt.Fprintf(tw, "blocks:\t%d\n", r.Blocks)
	fmt.Fprintf(tw, "split blocks:\t%d\n", len(r.Splits))
	if r.Retired > 0 {
		fmt.Fprintf(tw, "retired blocks:\t%d (left live at an imported page's id, on a deleted or missing page)\n", r.Retired)
	}
	fmt.Fprintf(tw, "skipped:\t%d (%s)\n", len(r.Skipped), strings.Join(parts, ", "))
	// Each section aligns on its own, so the counts never move with a path.
	if err := tw.Flush(); err != nil {
		return err
	}
	tw = tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	if len(r.Skipped) > 0 {
		fmt.Fprintln(tw, "\nskipped paths:")
		for _, s := range r.Skipped {
			why := string(s.Reason)
			if s.Detail != "" {
				why += ": " + s.Detail
			}
			fmt.Fprintf(tw, "  %s\t%s\n", s.Path, why)
		}
	}
	if len(r.Splits) > 0 {
		fmt.Fprintln(tw, "\nsplit blocks:")
		for _, s := range r.Splits {
			if s.Pieces == 0 {
				fmt.Fprintf(tw, "  %s\ta block of only whitespace over %d characters emptied\n", s.Path, store.MaxTextRunes)
				continue
			}
			fmt.Fprintf(tw, "  %s\ta block over %d characters split into %d\n", s.Path, store.MaxTextRunes, s.Pieces)
		}
	}
	return tw.Flush()
}

// taken reports a live page with p's id or title key, and its title.
type taken struct {
	byID  map[string]string
	byKey map[string]string
}

func newTaken(pages []store.Page) taken {
	t := taken{byID: map[string]string{}, byKey: map[string]string{}}
	for _, p := range pages {
		if p.DeletedAt != nil {
			continue
		}
		t.byID[p.ID] = p.Title
		if k := export.TitleKey(p.Title); t.byKey[k] == "" {
			t.byKey[k] = p.Title
		}
	}
	return t
}

func (t taken) check(p Page) (Skip, bool) {
	title, ok := t.byID[p.ID]
	if !ok {
		title, ok = t.byKey[export.TitleKey(p.Title)]
	}
	if !ok {
		return Skip{}, false
	}
	return Skip{Path: p.Path, Reason: ReasonCollision, Detail: fmt.Sprintf("Strata already has the page %q", title)}, true
}

// base is the report before the database: ReadFS's skips.
func (plan *Plan) base() Report {
	return Report{Root: plan.Root, Files: plan.Files, Skipped: append([]Skip(nil), plan.Skipped...)}
}

func (r *Report) add(p Page) {
	if p.Daily {
		r.Daily++
	} else {
		r.Pages++
	}
	r.Blocks += count(p.Blocks)
	r.Splits = append(r.Splits, p.Splits...)
}

func (r *Report) sort() {
	sort.SliceStable(r.Skipped, func(i, j int) bool { return r.Skipped[i].Path < r.Skipped[j].Path })
}

// DryRun reports what Apply would do against db (which may be opened with
// store.OpenReadOnly) and writes nothing.
func DryRun(ctx context.Context, db *store.DB, plan *Plan) (Report, error) {
	pages, err := db.Pages(ctx)
	if err != nil {
		return Report{}, err
	}
	t := newTaken(pages)
	r := plan.base()
	for _, p := range plan.Pages {
		if s, hit := t.check(p); hit {
			r.Skipped = append(r.Skipped, s)
			continue
		}
		r.add(p)
		left, err := db.LiveBlocks(ctx, p.ID)
		if err != nil {
			return Report{}, err
		}
		r.Retired += len(left)
	}
	r.sort()
	return r, nil
}

// batchSize is the most changes Apply writes in one transaction, unless one
// page alone has more: a page and its blocks are never split.
const batchSize = 500

// ErrRejected is returned when the store rejects a change the import made.
var ErrRejected = errors.New("import: the store rejected a change")

// Apply writes the plan into db (opened with store.Open). Pages go in
// batches of about batchSize changes, one transaction each; in each, a page
// whose id or title key a live page already has is skipped (a tombstoned
// page at the id is revived), and the clock is first moved past every
// stored HLC. A rejected change rolls its batch back and stops the import:
// the report then covers the batches already written, and a re-run skips
// them.
func Apply(ctx context.Context, db *store.DB, plan *Plan) (Report, error) {
	r := plan.base()
	r.Applied = true
	var batch []Page
	size := 0
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		done, skipped, retired, err := applyBatch(ctx, db, batch)
		if err != nil {
			return err
		}
		r.Retired += retired
		for _, p := range done {
			r.add(p)
		}
		r.Skipped = append(r.Skipped, skipped...)
		r.Batches++
		batch, size = nil, 0
		return nil
	}
	for _, p := range plan.Pages {
		n := 1 + count(p.Blocks)
		if size > 0 && size+n > batchSize {
			if err := flush(); err != nil {
				r.Stopped = true
				r.sort()
				return r, err
			}
		}
		batch = append(batch, p)
		size += n
	}
	err := flush()
	r.Stopped = err != nil
	r.sort()
	return r, err
}

func applyBatch(ctx context.Context, db *store.DB, batch []Page) (done []Page, skipped []Skip, retired int, err error) {
	err = db.Update(ctx, func(tx *store.Tx) error {
		done, skipped, retired = nil, nil, 0
		pages, err := tx.Pages()
		if err != nil {
			return err
		}
		if err := passStored(tx, db); err != nil {
			return err
		}
		created := tombstoned(pages)
		t := newTaken(pages)
		var cs []store.Change
		for _, p := range batch {
			if s, hit := t.check(p); hit {
				skipped = append(skipped, s)
				continue
			}
			pcs, n, err := pageChanges(tx, db, p, created[p.ID])
			if err != nil {
				return err
			}
			cs = append(cs, pcs...)
			done = append(done, p)
			retired += n
		}
		return applyAll(tx, cs)
	})
	if err != nil {
		return nil, nil, 0, err
	}
	return done, skipped, retired, nil
}

// passStored moves the store's clock past every HLC stored, so the rows
// written next order after them.
func passStored(tx *store.Tx, db *store.DB) error {
	max, err := tx.MaxHLC()
	if err != nil {
		return err
	}
	if _, err := db.Clock().Update(max); err != nil {
		return fmt.Errorf("import: %w", err)
	}
	return nil
}

// tombstoned maps each tombstoned page's id to its created_at, which a
// revived page keeps.
func tombstoned(pages []store.Page) map[string]string {
	created := map[string]string{}
	for _, p := range pages {
		if p.DeletedAt != nil {
			created[p.ID] = p.CreatedAt
		}
	}
	return created
}

// pageChanges is p's rows (changes) plus a tombstone for every block still
// live at its id, and how many of those there are. Such blocks belong to no
// live page: a deleted page's (an offline edit that outlived the delete),
// or orphans with no page row at all. They are retired, never adopted.
func pageChanges(tx *store.Tx, db *store.DB, p Page, createdAt string) ([]store.Change, int, error) {
	cs := changes(p, db, createdAt)
	left, err := tx.LiveBlocks(p.ID)
	if err != nil {
		return nil, 0, err
	}
	for _, b := range left {
		now := db.Clock().Now().String()
		b.UpdatedAt, b.DeletedAt = now, &now
		cs = append(cs, store.Change{Kind: store.KindBlock, Block: &b})
	}
	return cs, len(left), nil
}

// applyAll applies cs in tx; any rejected row is ErrRejected, so the
// caller's transaction rolls back.
func applyAll(tx *store.Tx, cs []store.Change) error {
	res, err := tx.Apply(cs)
	if err != nil {
		return err
	}
	if len(res.Rejected) > 0 {
		rj := res.Rejected[0]
		return fmt.Errorf("%w: %s %s: %s %s (%d rejected in this batch, which was rolled back)",
			ErrRejected, rj.Kind, rj.ID, rj.Reason, rj.Detail, len(res.Rejected))
	}
	return nil
}

// PageFromMarkdown reads one Markdown body as the page titled title,
// exactly as a file of a space is read (Parse, the link rewrite, the
// bound); path names it in Splits. The title is normalized; the caller
// checks it (ValidTitle, BracketSafe, Taken) before writing. The M37
// hand-off (../handoff) uses it.
func PageFromMarkdown(path, title, body string) Page {
	title = export.NormalizeTitle(title)
	pg := Page{Path: path, Title: title, ID: export.PageIDFor(title)}
	pg.Daily = strings.HasPrefix(pg.ID, store.DailyPrefix)
	pg.Blocks, pg.Splits = parsePage(path, body)
	return pg
}

// Taken returns a check over pages (as Tx.Pages read them): whether a live
// page already has title's id (PageIDFor) or title key.
func Taken(pages []store.Page) func(title string) bool {
	t := newTaken(pages)
	return func(title string) bool {
		n := export.NormalizeTitle(title)
		_, hit := t.check(Page{ID: export.PageIDFor(n), Title: n})
		return hit
	}
}

// WritePage writes p inside tx as Apply writes a page of a space: the
// clock moved past every stored HLC, a tombstoned page at the id revived
// with its created_at, blocks still live at the id retired, and any
// rejected row an ErrRejected error (so tx rolls back). pages is tx.Pages();
// the caller has already checked that no live page has p's title (Taken).
// It returns how many blocks it retired.
func WritePage(tx *store.Tx, db *store.DB, pages []store.Page, p Page) (int, error) {
	if err := passStored(tx, db); err != nil {
		return 0, err
	}
	cs, retired, err := pageChanges(tx, db, p, tombstoned(pages)[p.ID])
	if err != nil {
		return 0, err
	}
	return retired, applyAll(tx, cs)
}

// changes is one page and its blocks as rows: new UUIDv7 block ids,
// SortKeys among each set of siblings, HLCs from the store's clock. A
// revived page keeps its created_at.
func changes(p Page, db *store.DB, createdAt string) []store.Change {
	clock := db.Clock()
	now := clock.Now().String()
	if createdAt == "" {
		createdAt = now
	}
	out := []store.Change{{Kind: store.KindPage, Page: &store.Page{ID: p.ID, Title: p.Title, CreatedAt: createdAt, UpdatedAt: now}}}
	var walk func(ns []*Node, parent *string)
	walk = func(ns []*Node, parent *string) {
		keys := SortKeys(len(ns))
		for i, n := range ns {
			id := ids.NewID()
			at := clock.Now().String()
			out = append(out, store.Change{Kind: store.KindBlock, Block: &store.Block{
				ID: id, PageID: p.ID, ParentID: parent, SortKey: keys[i], Text: n.Text, CreatedAt: at, UpdatedAt: at,
			}})
			walk(n.Children, &id)
		}
	}
	walk(p.Blocks, nil)
	return out
}
