// Package handoff imports GTD's handed-off references into Strata (M37).
//
// gtdd writes each settled reference as a Markdown file into a drop folder
// on the `handoff` volume both services mount (GTD_NOTES_INBOX on gtd's
// side, STRATA_HANDOFF here) and then tombstones it in GTD; see
// internal/gtd/notes. stratad claims each file (renames it into the
// private .claimed/ folder, so gtdd can never replace what it reads), writes
// it as one page titled "YYYY-MM-DD <title>" whose first block is
// "#inbox · captured …", appends a "[[YYYY-MM-DD <title>]]" block to the
// capture day's journal in the same transaction (M40), and moves it into
// done/ (or failed/, when it cannot be imported). There
// is no network link and no credential between the apps. internal/strata/
// DOX.md ("The GTD hand-off") is the full contract.
package handoff

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/ids"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/export"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/importsb"
	"gitea.internal.joshquinto.com/josh/gtd/internal/strata/store"
)

const (
	// Off, as STRATA_HANDOFF, disables the hand-off (test rigs).
	Off = "off"
	// Interval is the time between passes.
	Interval = 30 * time.Second
	// MaxBytes is the largest file imported; a bigger one goes to failed/.
	MaxBytes = 1 << 20
	// DoneDir and FailedDir are the folders, inside the drop folder, that
	// imported and unimportable files are moved into.
	DoneDir   = "done"
	FailedDir = "failed"
	// ClaimDir is the private folder, inside the drop folder, a file is
	// renamed into before it is read: from then on gtdd (which only ever
	// touches its own file name, and ignores dot names) cannot replace it,
	// and a newer version gtdd writes lands at the freed name for the next
	// pass. Same file system, so the rename is atomic.
	ClaimDir = ".claimed"
	// maxTitleRunes caps the reference's title in the page title, leaving
	// room for the date and a " (n)" suffix well inside store.MaxTitleRunes.
	maxTitleRunes = 200
	// maxSuffix bounds the " (n)" suffix of a page title and of a file
	// name in done/ or failed/.
	maxSuffix = 999
	// dirMode lets gtdd (the same uid in the shared image, or its group)
	// keep writing into the folder.
	dirMode fs.FileMode = 0o775
	// metaPrefix keys the meta row that records an imported file (its name
	// and bytes); the value is the page id it became.
	metaPrefix = "handoff:"
	// MaxAttempts is how many passes in a row may fail on one claimed file
	// (about five minutes at Interval) before it is moved into failed/, so
	// one file can never hold up the hand-off.
	MaxAttempts = 10
	// maxNameBytes is the longest file name (NAME_MAX on Linux).
	maxNameBytes = 255
)

// PrepareInbox checks the drop folder at startup. dir must be absolute and
// its parent must already exist: only the last path element is created, so
// an unmounted handoff volume fails loudly. dir must be writable (a probe
// file is written and removed), and done/, failed/ and .claimed/ are
// created in it.
func PrepareInbox(dir string) error {
	if dir == "" {
		return errors.New("STRATA_HANDOFF is not set: set it to the GTD hand-off drop folder (the Docker image uses /handoff/inbox; mount the handoff volume at /handoff), or to \"off\" to disable the hand-off")
	}
	if !filepath.IsAbs(dir) {
		return fmt.Errorf("STRATA_HANDOFF %q must be an absolute path (or \"off\")", dir)
	}
	dir = filepath.Clean(dir)
	parent := filepath.Dir(dir)
	if st, err := os.Stat(parent); err != nil || !st.IsDir() {
		return fmt.Errorf("hand-off folder %s does not exist: mount the handoff volume there (STRATA_HANDOFF=%s)", parent, dir)
	}
	if err := os.Mkdir(dir, dirMode); err != nil && !errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("create hand-off folder %s: %w", dir, err)
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return fmt.Errorf("hand-off folder %s is not a folder", dir)
	}
	probe, err := os.CreateTemp(dir, ".stratad-probe-*")
	if err != nil {
		return fmt.Errorf("hand-off folder %s is not writable: %w", dir, err)
	}
	name := probe.Name()
	probe.Close()
	if err := os.Remove(name); err != nil {
		return fmt.Errorf("hand-off folder %s: remove probe: %w", dir, err)
	}
	return ensureDirs(dir)
}

// ensureDirs creates done/, failed/ and .claimed/ in dir when missing (at
// startup, and at the start of every pass, so one removed by hand comes
// back).
func ensureDirs(dir string) error {
	for _, sub := range []string{DoneDir, FailedDir, ClaimDir} {
		p := filepath.Join(dir, sub)
		if err := os.Mkdir(p, dirMode); err != nil && !errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("create %s: %w", p, err)
		}
		if st, err := os.Stat(p); err != nil || !st.IsDir() {
			return fmt.Errorf("%s is not a folder", p)
		}
	}
	return nil
}

// Importer imports the drop folder's files into a Strata store.
type Importer struct {
	db  *store.DB
	dir string
	log *slog.Logger
	now func() time.Time
	loc *time.Location

	mu sync.Mutex // one pass at a time
	// attempts counts the passes in a row that failed on each claimed
	// file name (MaxAttempts). In memory: a restart starts the count again.
	attempts map[string]int

	// afterClaim and afterCommit are test hooks run after the claim and
	// between the commit and the move into done/; an error from either
	// stops the pass, as a crash would.
	afterClaim  func(name string) error
	afterCommit func(name string) error
}

// Option configures an Importer.
type Option func(*Importer)

// WithNow overrides the wall clock (tests).
func WithNow(f func() time.Time) Option { return func(im *Importer) { im.now = f } }

// WithLocation sets the zone of the "today" fallback for a file with no
// captured date (default time.Local, which follows TZ).
func WithLocation(l *time.Location) Option { return func(im *Importer) { im.loc = l } }

// New returns an Importer for the drop folder dir (checked by PrepareInbox).
func New(db *store.DB, dir string, log *slog.Logger, opts ...Option) *Importer {
	im := &Importer{db: db, dir: dir, log: log, now: time.Now, loc: time.Local, attempts: map[string]int{}}
	for _, o := range opts {
		o(im)
	}
	return im
}

// Run passes at start and then every Interval until ctx is done. A failed
// pass is logged; the next one retries.
func (im *Importer) Run(ctx context.Context) {
	tick := time.NewTicker(Interval)
	defer tick.Stop()
	for {
		if _, err := im.RunOnce(ctx); err != nil && ctx.Err() == nil {
			im.log.Error("hand-off pass failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// RunOnce runs one pass. First every file left in .claimed/ (a pass
// stopped between its claim and its move, or a file that failed before),
// then every regular *.md file directly in the folder (dot files, gtdd's
// temp files among them, are skipped), each oldest mtime first: claimed
// (renamed into .claimed/), then read, imported and moved into done/ (or
// failed/). It returns how many files it moved into done/.
//
// An error on one file (a read, a claim or a move) is counted against that
// file and the pass goes on to the next; the file stays claimed for the next
// pass, and after MaxAttempts failed passes in a row it is moved into
// failed/. The pass stops, counting nothing, on an error that is not about
// one file: the folder cannot be listed, or the store fails a write (closed,
// full, read-only, busy, an I/O error), so a store outage never sends the
// waiting files to failed/. A row the store rejects is the file's own
// problem: it goes to failed/ at once. The errors are returned joined, for
// Run to log.
func (im *Importer) RunOnce(ctx context.Context) (int, error) {
	im.mu.Lock()
	defer im.mu.Unlock()
	if err := ensureDirs(im.dir); err != nil {
		return 0, err
	}
	claimDir := filepath.Join(im.dir, ClaimDir)
	done := 0
	var errs []error
	for _, step := range []struct {
		dir   string
		claim bool
	}{{claimDir, false}, {im.dir, true}} {
		names, err := list(step.dir)
		if err != nil {
			return done, errors.Join(append(errs, err)...)
		}
		for _, name := range names {
			if err := ctx.Err(); err != nil {
				return done, errors.Join(append(errs, err)...)
			}
			if step.claim {
				ok, err := im.claim(name)
				if err != nil {
					// Still in the shared folder: never moved by stratad
					// from there; the next pass tries the claim again.
					errs = append(errs, fmt.Errorf("%s: claim: %w", name, err))
					continue
				}
				if !ok {
					continue
				}
			}
			ok, err := im.importFile(ctx, name)
			if err == nil {
				delete(im.attempts, name)
				if ok {
					done++
				}
				continue
			}
			err = fmt.Errorf("%s: %w", name, err)
			var se *storeError
			if errors.As(err, &se) {
				// The store failed (closed, full, read-only, busy, …): not
				// this file's fault. Stop, count nothing.
				return done, errors.Join(append(errs, err)...)
			}
			errs = append(errs, err)
			im.attempts[name]++
			if n := im.attempts[name]; n >= MaxAttempts {
				delete(im.attempts, name)
				why := fmt.Errorf("gave up after %d failed attempts, the last: %w", n, err)
				var ce *committedError
				if errors.As(err, &ce) {
					err = im.failImported(name, ce.title, why)
				} else {
					err = im.fail(name, fmt.Errorf("%w: %w", errUnimportable, why))
				}
				if err != nil {
					errs = append(errs, err)
				}
			}
		}
	}
	return done, errors.Join(errs...)
}

// claim renames dir/name into .claimed/. ok is false when the file has gone
// since the listing, or a claimed file of that name is still waiting (the
// next pass finishes it first).
func (im *Importer) claim(name string) (bool, error) {
	dst := filepath.Join(im.dir, ClaimDir, name)
	if _, err := os.Lstat(dst); err == nil {
		return false, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	if err := os.Rename(filepath.Join(im.dir, name), dst); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	if im.afterClaim != nil {
		if err := im.afterClaim(name); err != nil {
			return false, err
		}
	}
	return true, nil
}

// list returns the names of the regular, non-dot *.md files in dir, oldest
// mtime first (then by name).
func list(dir string) ([]string, error) {
	es, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	type file struct {
		name  string
		mtime time.Time
	}
	var files []file
	for _, e := range es {
		name := e.Name()
		if strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".md") || !e.Type().IsRegular() {
			continue
		}
		info, err := e.Info()
		if errors.Is(err, fs.ErrNotExist) {
			continue // gone since the listing
		}
		if err != nil {
			return nil, err
		}
		files = append(files, file{name, info.ModTime()})
	}
	sort.Slice(files, func(i, j int) bool {
		if !files[i].mtime.Equal(files[j].mtime) {
			return files[i].mtime.Before(files[j].mtime)
		}
		return files[i].name < files[j].name
	})
	out := make([]string, len(files))
	for i, f := range files {
		out[i] = f.name
	}
	return out, nil
}

// errUnimportable marks a file that goes to failed/.
var errUnimportable = errors.New("cannot be imported")

// importFile imports the claimed file .claimed/name and moves it. ok is
// true when it went into done/; false when it went into failed/. err stops
// the pass and leaves the file claimed.
func (im *Importer) importFile(ctx context.Context, name string) (bool, error) {
	raw, err := readCapped(filepath.Join(im.dir, ClaimDir, name))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return false, nil // taken away by hand
	case errors.Is(err, errUnimportable):
		return false, im.fail(name, err)
	case err != nil:
		return false, err // EIO, EACCES, …: the next pass retries
	case !utf8.Valid(raw):
		return false, im.fail(name, fmt.Errorf("%w: not valid UTF-8", errUnimportable))
	}
	// The name is part of the key: its title can come from it. gtdd's crash
	// retry reuses the name and the bytes, so it matches.
	h := sha256.New()
	h.Write([]byte(name))
	h.Write([]byte{0})
	h.Write(raw)
	key := metaPrefix + hex.EncodeToString(h.Sum(nil))

	ref := parseFile(name, string(raw), im.now().In(im.loc))
	page := importsb.PageFromMarkdown(name, ref.base(), ref.note)
	page.Blocks = append([]*importsb.Node{{Text: ref.firstBlock()}}, page.Blocks...)
	blocks := countBlocks(page.Blocks)

	var title string
	retry := false
	err = im.db.Update(ctx, func(tx *store.Tx) error {
		title, retry = "", false
		prev, seen, err := tx.GetMeta(key)
		if err != nil {
			return err
		}
		pages, err := tx.Pages()
		if err != nil {
			return err
		}
		if seen {
			for _, p := range pages {
				if p.ID == prev && p.DeletedAt == nil {
					// Imported already, and its page is still there: a pass
					// that stopped before the move, or the same file sent
					// again. A page deleted since is imported again.
					title, retry = p.Title, true
					return nil
				}
			}
		}
		if title, err = freeTitle(ref.base(), importsb.Taken(pages)); err != nil {
			return err
		}
		page.Title, page.ID = title, export.PageIDFor(title)
		if _, err := importsb.WritePage(tx, im.db, pages, page); err != nil {
			return err
		}
		if err := im.linkFromDaily(tx, pages, ref.captured, title); err != nil {
			return err
		}
		return tx.SetMeta(key, page.ID)
	})
	if errors.Is(err, errUnimportable) || errors.Is(err, importsb.ErrRejected) {
		return false, im.fail(name, err)
	}
	if err != nil {
		return false, &storeError{err}
	}
	if im.afterCommit != nil {
		if err := im.afterCommit(name); err != nil {
			return false, &committedError{title, err}
		}
	}
	moved, err := moveInto(im.dir, DoneDir, name)
	if err != nil {
		return false, &committedError{title, fmt.Errorf("move into %s/: %w", DoneDir, err)}
	}
	if retry {
		im.log.Info("hand-off: already imported, moved", "file", name, "title", title, "moved_to", DoneDir+"/"+moved)
	} else {
		im.log.Info("hand-off: imported", "file", name, "title", title, "blocks", blocks, "moved_to", DoneDir+"/"+moved)
	}
	return true, nil
}

// dailyFloor is the key an empty day's placeholder block is minted with
// on the client (web/strata/src/ui/Outline.tsx placeholder, between(null,
// null)). The daily link is keyed above it, so a block someone types on an
// empty day while a pass runs still sorts before the link, never tied.
const dailyFloor = "V"

// linkFromDaily appends the block "[[title]]" as the last top-level block
// of day's journal (M40), in the import's transaction, so a crash or a
// retry never adds it twice. pages is the store's page list from before
// the reference page was written (its id is never a daily one, base). The
// daily page is written when missing (titled with the date, as the client
// stores a page with its first block) and revived when tombstoned (its
// created_at kept, the live blocks at its id kept: they are that day's
// journal); a live one is not touched. The key is KeyAfter of the day's
// largest top-level key, at least dailyFloor. A top-level block that is
// already exactly "[[title]]" (a file re-imported after its page was
// deleted) gets no second one. A capture date that is not an ISO date
// (never, after parseFile) or a key past store.MaxSortKeyLen skips the
// link with a log line; neither fails the import. The clock is already past
// every stored HLC (importsb.WritePage).
func (im *Importer) linkFromDaily(tx *store.Tx, pages []store.Page, day, title string) error {
	if !export.IsISODate(day) {
		im.log.Warn("hand-off: no daily link, the capture date is not a date", "captured", day, "title", title)
		return nil
	}
	id := export.PageIDFor(day)
	text := "[[" + title + "]]"
	clock := im.db.Clock()
	var cs []store.Change
	var prev *store.Page
	for i := range pages {
		if pages[i].ID == id {
			prev = &pages[i]
			break
		}
	}
	if prev == nil || prev.DeletedAt != nil {
		now := clock.Now().String()
		created := now
		if prev != nil {
			created = prev.CreatedAt
		}
		cs = append(cs, store.Change{Kind: store.KindPage, Page: &store.Page{ID: id, Title: day, CreatedAt: created, UpdatedAt: now}})
	}
	bs, err := tx.LiveBlocks(id)
	if err != nil {
		return err
	}
	last, linked := dailyFloor, false
	for _, b := range bs {
		if b.ParentID != nil {
			continue
		}
		if b.Text == text {
			linked = true
		}
		if b.SortKey > last {
			last = b.SortKey
		}
	}
	switch key := importsb.KeyAfter(last); {
	case linked:
	case len(key) > store.MaxSortKeyLen:
		im.log.Warn("hand-off: no daily link, the day has no room after its last block", "day", day, "title", title)
	default:
		at := clock.Now().String()
		cs = append(cs, store.Change{Kind: store.KindBlock, Block: &store.Block{
			ID: ids.NewID(), PageID: id, SortKey: key, Text: text, CreatedAt: at, UpdatedAt: at,
		}})
	}
	if len(cs) == 0 {
		return nil
	}
	res, err := tx.Apply(cs)
	if err != nil {
		return err
	}
	if len(res.Rejected) > 0 {
		rj := res.Rejected[0]
		return fmt.Errorf("%w: daily link: %s %s: %s %s", importsb.ErrRejected, rj.Kind, rj.ID, rj.Reason, rj.Detail)
	}
	return nil
}

// storeError is a failed store transaction: a whole-pass error.
type storeError struct{ err error }

func (e *storeError) Error() string { return "store: " + e.err.Error() }
func (e *storeError) Unwrap() error { return e.err }

// committedError is an error after the file's page was committed (it is in
// Strata; only the move into done/ is left).
type committedError struct {
	title string
	err   error
}

func (e *committedError) Error() string {
	return fmt.Sprintf("imported as page %q, then: %v", e.title, e.err)
}
func (e *committedError) Unwrap() error { return e.err }

// failImported moves a file whose page is committed but which could never
// be moved into done/ into failed/ instead, and says so.
func (im *Importer) failImported(name, title string, why error) error {
	moved, err := moveInto(im.dir, FailedDir, name)
	if err != nil {
		return fmt.Errorf("move into %s/ (%v): %w", FailedDir, why, err)
	}
	im.log.Error("hand-off: imported, but could not move into done/", "file", name, "title", title, "moved_to", FailedDir+"/"+moved, "err", why)
	return nil
}

// fail moves the unimportable claimed file into failed/ and logs why. Only
// an error moving it is returned (it stops the pass).
func (im *Importer) fail(name string, why error) error {
	moved, err := moveInto(im.dir, FailedDir, name)
	if err != nil {
		return fmt.Errorf("move into %s/ (%v): %w", FailedDir, why, err)
	}
	im.log.Error("hand-off: file not imported", "file", name, "moved_to", FailedDir+"/"+moved, "err", why)
	return nil
}

// readCapped reads at most MaxBytes; a larger file is errUnimportable.
func readCapped(p string) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(b) > MaxBytes {
		return nil, fmt.Errorf("%w: over %d bytes", errUnimportable, MaxBytes)
	}
	return b, nil
}

func countBlocks(ns []*importsb.Node) int {
	n := len(ns)
	for _, c := range ns {
		n += countBlocks(c.Children)
	}
	return n
}

// reference is one parsed hand-off file.
type reference struct {
	title    string // as written, before the date prefix
	captured string // YYYY-MM-DD
	project  string
	note     string
}

var datePrefix = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2}) `)

// parseFile reads gtdd's page (internal/gtd/notes.Render): a frontmatter
// with title, captured (YYYY-MM-DD) and project, then the note. Without a
// title, the file name minus its "YYYY-MM-DD " prefix; without a captured
// date, the file name's, then today.
func parseFile(name, src string, today time.Time) reference {
	var r reference
	fm, body, ok := splitFrontmatter(src)
	if ok {
		for _, l := range strings.Split(fm, "\n") {
			k, v, found := strings.Cut(strings.TrimRight(l, "\r"), ":")
			if !found {
				continue
			}
			switch strings.TrimSpace(k) {
			case "title":
				r.title = scalar(v)
			case "captured":
				r.captured = scalar(v)
			case "project":
				r.project = scalar(v)
			}
		}
		r.note = body
	} else {
		r.note = src
	}
	stem := strings.TrimSuffix(name, ".md")
	fileDay := ""
	if m := datePrefix.FindStringSubmatch(stem); m != nil && export.IsISODate(m[1]) {
		fileDay = m[1]
		stem = strings.TrimPrefix(stem, m[0])
	}
	if strings.TrimSpace(r.title) == "" {
		r.title = stem
	}
	if !export.IsISODate(r.captured) {
		r.captured = fileDay
	}
	if r.captured == "" {
		r.captured = today.Format("2006-01-02")
	}
	return r
}

// splitFrontmatter splits a leading "---" … "---" block off src.
func splitFrontmatter(src string) (fm, body string, ok bool) {
	rest, found := strings.CutPrefix(src, "---\n")
	if !found {
		if rest, found = strings.CutPrefix(src, "---\r\n"); !found {
			return "", "", false
		}
	}
	for i := 0; i <= len(rest); {
		j := strings.IndexByte(rest[i:], '\n')
		end := len(rest)
		if j >= 0 {
			end = i + j
		}
		if strings.TrimRight(rest[i:end], "\r") == "---" {
			if end < len(rest) {
				end++
			}
			return rest[:i], rest[end:], true
		}
		if j < 0 {
			break
		}
		i = end + 1
	}
	return "", "", false
}

// scalar reads a YAML scalar as gtdd writes it (a double-quoted
// strconv.Quote), or a single-quoted or plain one a person typed.
func scalar(v string) string {
	v = strings.TrimSpace(v)
	switch {
	case len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"':
		if s, err := strconv.Unquote(v); err == nil {
			return s
		}
		return v[1 : len(v)-1]
	case len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'':
		return strings.ReplaceAll(v[1:len(v)-1], "''", "'")
	}
	return v
}

// base is the page title before any " (n)": "YYYY-MM-DD <title>". The
// title is never empty (safeTitle), so base is never a bare date, which
// would be a daily page's title.
func (r reference) base() string {
	return r.captured + " " + safeTitle(r.title)
}

// firstBlock is "#inbox · captured YYYY-MM-DD", plus " · project: <name>"
// when the reference had a project.
func (r reference) firstBlock() string {
	s := "#inbox · captured " + r.captured
	if p := untagged(plain(r.project)); p != "" {
		s += " · project: " + p
	}
	return s
}

// plain makes free text one line with no "[[" or "]]": control and format
// characters dropped, whitespace collapsed, runs of brackets cut to one.
func plain(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsSpace(r):
			b.WriteRune(' ')
		case unicode.IsControl(r), unicode.Is(unicode.Cf, r), r == utf8.RuneError:
		default:
			b.WriteRune(r)
		}
	}
	s = export.NormalizeTitle(b.String())
	for strings.Contains(s, "[[") || strings.Contains(s, "]]") {
		s = strings.ReplaceAll(strings.ReplaceAll(s, "[[", "["), "]]", "]")
	}
	return s
}

// untagged keeps plain text from making tags: a "#" that would start one
// ("Q3 #urgent") gets a space after it ("Q3 # urgent"). plain has already
// cut every "[[", so only "#word" tags are left to find.
func untagged(s string) string {
	ts := export.ParseLinks(s)
	for i := len(ts) - 1; i >= 0; i-- {
		if ts[i].Kind == export.TokTag {
			s = s[:ts[i].Start+1] + " " + s[ts[i].Start+1:]
		}
	}
	return s
}

// safeTitle is the reference's title made a safe page-title tail: plain,
// no trailing "]" (BracketSafe), at most maxTitleRunes, "Untitled" when
// nothing is left.
func safeTitle(t string) string {
	t = plain(t)
	if utf8.RuneCountInString(t) > maxTitleRunes {
		t = string([]rune(t)[:maxTitleRunes])
	}
	t = strings.TrimRight(t, "] ")
	if t == "" {
		return "Untitled"
	}
	return t
}

// freeTitle is the first of base, "base (2)", "base (3)", … that no live
// page has (by id or title key).
func freeTitle(base string, taken func(string) bool) (string, error) {
	for n := 1; n <= maxSuffix; n++ {
		t := base
		if n > 1 {
			t = fmt.Sprintf("%s (%d)", base, n)
		}
		if !export.ValidTitle(t) || !importsb.BracketSafe(t) {
			return "", fmt.Errorf("%w: title %q is not a valid page title", errUnimportable, t)
		}
		if !taken(t) {
			return t, nil
		}
	}
	return "", fmt.Errorf("%w: no free page title for %q", errUnimportable, base)
}

// moveInto moves the claimed file .claimed/name into dir/sub, never
// overwriting: a taken name there becomes "stem (2).md", "stem (3).md", …
// (the stem cut on a rune boundary so the name stays within maxNameBytes).
// A hard link places it (it fails on an existing name), then the claim is
// removed; where hard links are unsupported, a rename after one more check.
// Only stratad touches .claimed/, so nothing can change the file between
// the two steps. A name already linked to this very file (a stop between
// the link and the remove) is the move done: the claim is just removed.
// It returns the name used.
func moveInto(dir, sub, name string) (string, error) {
	src := filepath.Join(dir, ClaimDir, name)
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	srcInfo, err := os.Lstat(src)
	if err != nil {
		return "", err
	}
	for n := 1; n <= maxSuffix; n++ {
		cand := name
		if n > 1 {
			cand = fitName(stem, fmt.Sprintf(" (%d)", n), ext)
		}
		dst := filepath.Join(dir, sub, cand)
		err := os.Link(src, dst)
		switch {
		case err == nil:
			if err := os.Remove(src); err != nil {
				return "", err
			}
		case errors.Is(err, fs.ErrExist):
			if cur, err := os.Lstat(dst); err == nil && os.SameFile(cur, srcInfo) {
				if err := os.Remove(src); err != nil {
					return "", err
				}
				break
			}
			continue
		default:
			if _, statErr := os.Lstat(dst); statErr == nil {
				continue
			}
			if err := os.Rename(src, dst); err != nil {
				return "", err
			}
		}
		if err := syncDir(filepath.Join(dir, sub)); err != nil {
			return "", err
		}
		return cand, syncDir(filepath.Join(dir, ClaimDir))
	}
	return "", fmt.Errorf("no free name for %s in %s/", name, sub)
}

// fitName is stem+suffix+ext, with stem cut on a rune boundary (and
// trailing spaces trimmed) so the whole stays within maxNameBytes.
func fitName(stem, suffix, ext string) string {
	room := maxNameBytes - len(suffix) - len(ext)
	if len(stem) > room {
		cut := 0
		for i := range stem {
			if i > room {
				break
			}
			cut = i
		}
		stem = strings.TrimRight(stem[:cut], " ")
	}
	return stem + suffix + ext
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
