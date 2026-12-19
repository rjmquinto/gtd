// Package handoff imports GTD's handed-off references into Strata (M37).
//
// gtdd writes each settled reference as a Markdown file into a drop folder
// on the `handoff` volume both services mount (GTD_NOTES_INBOX on gtd's
// side, STRATA_HANDOFF here) and then tombstones it in GTD; see
// internal/gtd/notes. stratad picks each file up, writes it as one page
// titled "YYYYMMDD <title>" whose first block is "#inbox · captured …", and
// moves the file into done/ (or failed/, when it cannot be imported). There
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
	// maxTitleRunes caps the reference's title in the page title, leaving
	// room for the date and a " (n)" suffix well inside store.MaxTitleRunes.
	maxTitleRunes = 200
	// maxSuffix bounds the " (n)" suffix of a page title and of a file
	// name in done/ or failed/.
	maxSuffix = 999
	// dirMode lets gtdd (the same uid in the shared image, or its group)
	// keep writing into the folder.
	dirMode fs.FileMode = 0o775
	// metaPrefix keys the meta row that records an imported file's bytes.
	metaPrefix = "handoff:"
)

// PrepareInbox checks the drop folder at startup. dir must be absolute and
// its parent must already exist: only the last path element is created, so
// an unmounted handoff volume fails loudly. dir must be writable (a probe
// file is written and removed), and done/ and failed/ are created in it.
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
	for _, sub := range []string{DoneDir, FailedDir} {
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

	// afterCommit is a test hook run between the commit and the move into
	// done/; an error from it stops the pass, as a crash would.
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
	im := &Importer{db: db, dir: dir, log: log, now: time.Now, loc: time.Local}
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

// RunOnce runs one pass: every regular *.md file directly in the folder
// (dot files, gtdd's temp files among them, are skipped), oldest mtime
// first. It returns how many files it moved into done/. An error other
// than an unimportable file stops the pass; that file and the rest stay
// for the next one.
func (im *Importer) RunOnce(ctx context.Context) (int, error) {
	im.mu.Lock()
	defer im.mu.Unlock()
	names, err := im.list()
	if err != nil {
		return 0, err
	}
	done := 0
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return done, err
		}
		ok, err := im.importFile(ctx, name)
		if err != nil {
			return done, fmt.Errorf("%s: %w", name, err)
		}
		if ok {
			done++
		}
	}
	return done, nil
}

// list returns the names of the files to import, oldest mtime first (then
// by name).
func (im *Importer) list() ([]string, error) {
	es, err := os.ReadDir(im.dir)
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

// importFile imports one file and moves it. ok is true when it went into
// done/; false when it went into failed/ or vanished. err stops the pass.
func (im *Importer) importFile(ctx context.Context, name string) (bool, error) {
	raw, read, err := readCapped(filepath.Join(im.dir, name))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return false, nil
	case err != nil:
		return false, im.fail(name, err)
	case !utf8.Valid(raw):
		return false, im.fail(name, fmt.Errorf("%w: not valid UTF-8", errUnimportable))
	}
	digest := sha256.Sum256(raw)
	key := metaPrefix + hex.EncodeToString(digest[:])

	ref := parseFile(name, string(raw), im.now().In(im.loc))
	page := importsb.PageFromMarkdown(name, ref.base(), ref.note)
	page.Blocks = append([]*importsb.Node{{Text: ref.firstBlock()}}, page.Blocks...)
	blocks := countBlocks(page.Blocks)

	var title string
	retry := false
	err = im.db.Update(ctx, func(tx *store.Tx) error {
		title, retry = "", false
		if prev, ok, err := tx.GetMeta(key); err != nil {
			return err
		} else if ok {
			// Written by an earlier pass that stopped before the move.
			title, retry = prev, true
			return nil
		}
		pages, err := tx.Pages()
		if err != nil {
			return err
		}
		if title, err = freeTitle(ref.base(), importsb.Taken(pages)); err != nil {
			return err
		}
		page.Title, page.ID = title, export.PageIDFor(title)
		if _, err := importsb.WritePage(tx, im.db, pages, page); err != nil {
			return err
		}
		return tx.SetMeta(key, title)
	})
	if errors.Is(err, errUnimportable) || errors.Is(err, importsb.ErrRejected) {
		return false, im.fail(name, err)
	}
	if err != nil {
		return false, err
	}
	if im.afterCommit != nil {
		if err := im.afterCommit(name); err != nil {
			return false, err
		}
	}
	moved, err := moveInto(im.dir, DoneDir, name, read)
	if errors.Is(err, errReplaced) {
		// gtdd rewrote the file since it was read: the next pass imports
		// the new bytes.
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("move into %s/: %w", DoneDir, err)
	}
	if retry {
		im.log.Info("hand-off: already imported, moved", "file", name, "title", title, "moved_to", DoneDir+"/"+moved)
	} else {
		im.log.Info("hand-off: imported", "file", name, "title", title, "blocks", blocks, "moved_to", DoneDir+"/"+moved)
	}
	return true, nil
}

// fail moves an unimportable file into failed/ and logs why. Only an error
// moving it is returned (it stops the pass).
func (im *Importer) fail(name string, why error) error {
	moved, err := moveInto(im.dir, FailedDir, name, nil)
	if errors.Is(err, errReplaced) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("move into %s/ (%v): %w", FailedDir, why, err)
	}
	im.log.Error("hand-off: file not imported", "file", name, "moved_to", FailedDir+"/"+moved, "err", why)
	return nil
}

// readCapped reads at most MaxBytes; a larger file is errUnimportable. It
// also returns the file it read (its identity), so the move can tell when
// gtdd has replaced it since.
func readCapped(p string) ([]byte, os.FileInfo, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if len(b) > MaxBytes {
		return nil, nil, fmt.Errorf("%w: over %d bytes", errUnimportable, MaxBytes)
	}
	return b, st, nil
}

// errReplaced: the file at the name is no longer the one that was read.
var errReplaced = errors.New("replaced since it was read")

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

// base is the page title before any " (n)": "YYYYMMDD <title>".
func (r reference) base() string {
	return strings.ReplaceAll(r.captured, "-", "") + " " + safeTitle(r.title)
}

// firstBlock is "#inbox · captured YYYY-MM-DD", plus " · project: <name>"
// when the reference had a project.
func (r reference) firstBlock() string {
	s := "#inbox · captured " + r.captured
	if p := plain(r.project); p != "" {
		s += " · project: " + p
	}
	return s
}

// plain makes free text one line with no "[[" or "]]", so it stays plain
// text: control and format characters dropped, whitespace collapsed, runs
// of brackets cut to one.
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

// moveInto moves dir/name into dir/sub, never overwriting: a taken name
// there becomes "stem (2).md", "stem (3).md", …. A hard link places it
// (it fails on an existing name), then the original is removed; where hard
// links are unsupported, a rename after one more check. It returns the
// name used. With read set, the file must still be the one read: gtdd may
// rename a rewritten pending file over the name, and that newer version
// must stay for the next pass (errReplaced; a link made is taken back).
func moveInto(dir, sub, name string, read os.FileInfo) (string, error) {
	src := filepath.Join(dir, name)
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 1; n <= maxSuffix; n++ {
		cand := name
		if n > 1 {
			cand = fmt.Sprintf("%s (%d)%s", stem, n, ext)
		}
		dst := filepath.Join(dir, sub, cand)
		if read != nil {
			if cur, err := os.Lstat(src); err != nil || !os.SameFile(cur, read) {
				return "", errReplaced
			}
		}
		err := os.Link(src, dst)
		switch {
		case err == nil:
			if read != nil {
				if cur, err := os.Lstat(dst); err != nil || !os.SameFile(cur, read) {
					// Only the link just made is removed; the file stays at src.
					if err := os.Remove(dst); err != nil {
						return "", err
					}
					return "", errReplaced
				}
			}
			if err := os.Remove(src); err != nil {
				return "", err
			}
		case errors.Is(err, fs.ErrExist):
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
		return cand, syncDir(dir)
	}
	return "", fmt.Errorf("no free name for %s in %s/", name, sub)
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
