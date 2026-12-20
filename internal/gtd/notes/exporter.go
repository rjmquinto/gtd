package notes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/gtd/store"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

const (
	// SettleDelay is how long a reference version must sit unchanged, on
	// gtdd's own clock from the moment a pass first saw it, before it is
	// handed off, so an immediate undo or re-clarify never races the export.
	// The item's HLC is not used: a device's clock may run slow or fast.
	// Clarify's Undo for a reference expires HANDOFF_UNDO_WINDOW_MS (10 s)
	// after the device first tries to push the filing, this minus a 5 s margin
	// (web/gtd/src/db/handoff.ts): change both together.
	SettleDelay = 15 * time.Second
	// Interval is the safety-net pass period.
	Interval = time.Minute
	// batch is how many references one query loads.
	batch = 100
	// staleSighting is how old a sighting a failing pass did not repeat may
	// be before that pass drops it.
	staleSighting = time.Hour
	// maxSuffix bounds the " (n)" collision suffix.
	maxSuffix = 999
	// fileMode and dirMode let the reader (stratad, or another uid in the
	// same group)
	// edit what gtdd writes.
	fileMode fs.FileMode = 0o664
	dirMode  fs.FileMode = 0o775
)

// Exporter writes live references into dir and then tombstones them.
type Exporter struct {
	db  *store.DB
	dir string
	log *slog.Logger
	now func() time.Time
	loc *time.Location

	mu sync.Mutex // one pass at a time
	// seen is when a pass first saw each pending reference version
	// ("id@updated_at"); it settles SettleDelay later. In memory only:
	// after a restart every pending version waits one SettleDelay.
	seen map[string]time.Time

	// beforeFinish is a test hook run between the file write and
	// FinishNoteExport.
	beforeFinish func(id string)
}

// Option configures an Exporter.
type Option func(*Exporter)

// WithNow overrides the wall clock (tests).
func WithNow(f func() time.Time) Option { return func(e *Exporter) { e.now = f } }

// WithLocation sets the zone the captured date is written in (default
// time.Local, which follows TZ).
func WithLocation(l *time.Location) Option { return func(e *Exporter) { e.loc = l } }

// New returns an Exporter for the inbox folder dir.
func New(db *store.DB, dir string, log *slog.Logger, opts ...Option) *Exporter {
	e := &Exporter{db: db, dir: dir, log: log, now: time.Now, loc: time.Local, seen: map[string]time.Time{}}
	for _, o := range opts {
		o(e)
	}
	return e
}

// PrepareInbox checks the inbox folder at startup. dir must be absolute and
// its parent must already exist: only the last path element is created, so an
// unmounted handoff volume fails loudly instead of quietly collecting pages
// nobody will see. dir must be writable (a probe file is written and removed).
func PrepareInbox(dir string) error {
	if dir == "" {
		return errors.New("GTD_NOTES_INBOX is not set: set it to Strata's hand-off drop folder (the Docker image uses /handoff/inbox; mount the handoff volume at /handoff)")
	}
	if !filepath.IsAbs(dir) {
		return fmt.Errorf("GTD_NOTES_INBOX %q must be an absolute path", dir)
	}
	dir = filepath.Clean(dir)
	parent := filepath.Dir(dir)
	if st, err := os.Stat(parent); err != nil || !st.IsDir() {
		return fmt.Errorf("hand-off folder %s does not exist: mount the handoff volume there (GTD_NOTES_INBOX=%s)", parent, dir)
	}
	if err := os.Mkdir(dir, dirMode); err != nil && !errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("create notes inbox %s: %w", dir, err)
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return fmt.Errorf("notes inbox %s is not a folder", dir)
	}
	probe, err := os.CreateTemp(dir, ".gtdd-probe-*")
	if err != nil {
		return fmt.Errorf("notes inbox %s is not writable: %w", dir, err)
	}
	name := probe.Name()
	probe.Close()
	if err := os.Remove(name); err != nil {
		return fmt.Errorf("notes inbox %s: remove probe: %w", dir, err)
	}
	return nil
}

// Run passes at start, on every poke, on the Interval ticker, and when the
// earliest unsettled reference settles, until ctx is done. Pass errors are
// logged; the next pass retries.
func (e *Exporter) Run(ctx context.Context, poke <-chan struct{}) {
	tick := time.NewTicker(Interval)
	defer tick.Stop()
	settle := time.NewTimer(time.Hour)
	settle.Stop()
	defer settle.Stop()
	for {
		n, next, err := e.pass(ctx)
		if err != nil && ctx.Err() == nil {
			e.log.Error("notes hand-off pass failed", "err", err)
		} else if n > 0 {
			e.log.Info("notes hand-off", "sent", n)
		}
		settle.Stop()
		if !next.IsZero() {
			settle.Reset(max(next.Sub(e.now()), time.Second))
		}
		select {
		case <-ctx.Done():
			return
		case <-poke:
		case <-tick.C:
		case <-settle.C:
		}
	}
}

// RunOnce runs one pass and reports how many references it handed off.
func (e *Exporter) RunOnce(ctx context.Context) (int, error) {
	n, _, err := e.pass(ctx)
	return n, err
}

// pass hands off every settled reference. It returns the count, and when the
// earliest still-unsettled reference will settle (zero if none).
func (e *Exporter) pass(ctx context.Context) (int, time.Time, error) {
	e.mu.Lock()
	defer e.mu.Unlock()

	if _, err := e.db.AbandonStaleNoteExports(ctx); err != nil {
		return 0, time.Time{}, err
	}
	sent := 0
	var next time.Time
	skip := map[string]bool{}
	seen := map[string]time.Time{} // this pass's sightings
	// fail keeps the sightings a failing pass may still need, so a pass that
	// keeps failing never restarts a recent version's wait. It drops an older
	// version of an id this pass saw at a new one, and any sighting this pass
	// did not repeat that is older than staleSighting (a pass that fails
	// early cannot tell whether that id is still pending; if it is, its wait
	// restarts once), so a long run of failures cannot grow the map. Success
	// prunes to what is pending.
	fail := func(err error) (int, time.Time, error) {
		ids := map[string]bool{}
		for k := range seen {
			ids[sightingID(k)] = true
		}
		now := e.now()
		for k, v := range e.seen {
			if _, cur := seen[k]; !cur && (ids[sightingID(k)] || now.Sub(v) > staleSighting) {
				delete(e.seen, k)
			}
		}
		for k, v := range seen {
			e.seen[k] = v
		}
		return sent, next, err
	}
	// Page until every pending reference has been examined, so each gets its
	// first sighting now. Every full page holds at least batch rows not yet
	// in skip (all handled rows are exported or skipped), so this ends.
	for {
		limit := batch + len(skip)
		refs, err := e.db.PendingReferences(ctx, limit)
		if err != nil {
			return fail(err)
		}
		for _, r := range refs {
			if skip[r.ID] {
				continue
			}
			key := r.ID + "@" + r.UpdatedAt
			// The clock is read per reference, not once per pass: a version
			// first seen after slow exports earlier in this pass waits a full
			// SettleDelay from its own sighting.
			first, known := e.seen[key]
			if !known {
				first = e.now()
			}
			seen[key] = first
			due := first.Add(SettleDelay)
			if e.now().Before(due) {
				skip[r.ID] = true
				if next.IsZero() || due.Before(next) {
					next = due
				}
				continue
			}
			ok, err := e.export(ctx, r)
			if err != nil {
				return fail(fmt.Errorf("item %s: %w", r.ID, err))
			}
			if ok {
				sent++
			} else {
				skip[r.ID] = true // moved on mid-export; the next pass retries
			}
		}
		if len(refs) < limit {
			e.seen = seen // every pending reference was examined: prune
			return sent, next, nil
		}
	}
}

// sightingID is the item id of a seen key ("id@updated_at").
func sightingID(key string) string {
	id, _, _ := strings.Cut(key, "@")
	return id
}

// settledAt is the wall time of an HLC (used for created_at, the captured
// date).
func settledAt(updatedAt string) (time.Time, error) {
	h, err := hlc.ParseHLC(updatedAt)
	if err != nil {
		return time.Time{}, err
	}
	return h.Time(), nil
}

// export writes one reference and tombstones it. ok is false when the item
// changed between the write and the tombstone (its row stays pending).
func (e *Exporter) export(ctx context.Context, r store.PendingReference) (bool, error) {
	captured, err := settledAt(r.CreatedAt)
	if err != nil {
		return false, err
	}
	captured = captured.In(e.loc)
	content := Render(Page{
		ID: r.ID, Title: r.Title, Note: r.Note, Captured: captured, ProjectTitle: r.ProjectTitle,
	})
	digest := sha256.Sum256(content)
	sum := hex.EncodeToString(digest[:])

	name, overwrite, err := e.choosePath(r, captured)
	if err != nil {
		return false, err
	}
	if err := e.db.BeginNoteExport(ctx, r.ID, name, r.UpdatedAt, sum); err != nil {
		return false, err
	}
	if err := writeFile(e.dir, name, content, overwrite); err != nil {
		return false, err
	}
	if e.beforeFinish != nil {
		e.beforeFinish(r.ID)
	}
	return e.db.FinishNoteExport(ctx, r.ID, r.UpdatedAt)
}

// choosePath picks the file name. A pending row's own file is reused (and may
// be replaced) while it is missing or still exactly what gtdd wrote; anything
// else gets a fresh, unused name, so a page the user has touched — or one from
// an earlier, finished hand-off of the same item — is never overwritten.
func (e *Exporter) choosePath(r store.PendingReference, captured time.Time) (string, bool, error) {
	if x := r.Export; x != nil && x.State == store.NoteExportPending {
		b, err := os.ReadFile(filepath.Join(e.dir, x.Path))
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return x.Path, false, nil
		case err != nil:
			return "", false, err
		}
		d := sha256.Sum256(b)
		if hex.EncodeToString(d[:]) == x.SHA256 {
			return x.Path, true, nil
		}
	}
	base := captured.Format("2006-01-02") + " " + SafeTitle(r.Title)
	for n := 1; n <= maxSuffix; n++ {
		name := base + ".md"
		if n > 1 {
			name = fmt.Sprintf("%s (%d).md", base, n)
		}
		_, err := os.Lstat(filepath.Join(e.dir, name))
		if errors.Is(err, fs.ErrNotExist) {
			return name, false, nil
		}
		if err != nil {
			return "", false, err
		}
	}
	return "", false, fmt.Errorf("no free file name for %q", base)
}

// writeFile writes content to dir/name durably: a temp file in dir, fsync,
// chmod, then into place, then an fsync of dir. With overwrite false it never
// replaces an existing file (a hard link fails on an existing name); with
// overwrite true it renames over the old file atomically. The reader never
// sees a half-written page either way.
func writeFile(dir, name string, content []byte, overwrite bool) error {
	tmp, err := os.CreateTemp(dir, ".gtdd-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) //nolint:errcheck // gone after a rename; best effort otherwise
	if _, err := tmp.Write(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(fileMode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	final := filepath.Join(dir, name)
	if overwrite {
		err = os.Rename(tmpName, final)
	} else {
		err = os.Link(tmpName, final)
	}
	if err != nil {
		return err
	}
	return syncDir(dir)
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// sha256Sum is the hex digest the ledger stores.
func sha256Sum(b []byte) string {
	d := sha256.Sum256(b)
	return hex.EncodeToString(d[:])
}
