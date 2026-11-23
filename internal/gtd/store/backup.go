package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/pressly/goose/v3"
)

// BackupTimeFormat is the timestamp layout for auto-named backup and
// pre-migration snapshot files: RFC3339 with the colons and dashes removed so
// the name is filesystem- and shell-safe while still sorting chronologically.
const BackupTimeFormat = "20060102T150405Z"

// VacuumInto writes a consistent, compacted, WAL-free copy of the database at
// srcPath to dstPath. The source is opened read-only: no migrations run, no
// pragmas that write are issued, and the clock is never bootstrapped, so the
// command never mutates the database it is backing up (in particular it never
// creates meta.node_id, which Open does). It is safe to call while a server is
// writing — VACUUM INTO takes a WAL read transaction that neither blocks nor is
// blocked by the writer. dstPath must not already exist.
func VacuumInto(ctx context.Context, srcPath, dstPath string) error {
	if _, err := os.Stat(srcPath); err != nil {
		return fmt.Errorf("backup source: %w", err)
	}
	src, err := sql.Open("sqlite", "file:"+srcPath+"?mode=ro")
	if err != nil {
		return fmt.Errorf("open backup source: %w", err)
	}
	defer src.Close()
	src.SetMaxOpenConns(1)
	if _, err := src.ExecContext(ctx, "PRAGMA busy_timeout = 5000"); err != nil {
		return hintUnwritableDir(fmt.Errorf("backup source pragma: %w", err))
	}
	return hintUnwritableDir(runVacuumInto(ctx, src, dstPath))
}

// hintUnwritableDir annotates SQLite's opaque "unable to open database file (14)"
// with the usual cause for `gtdd backup`: a directory the running uid cannot
// write. A read-only WAL source still needs to create the database's -shm
// sidecar, and VACUUM INTO needs to create the output file — both fail this way.
// See the wrong-uid warning in docs/operations.md.
func hintUnwritableDir(err error) error {
	if err == nil {
		return nil
	}
	m := err.Error()
	if strings.Contains(m, "unable to open database file") || strings.Contains(m, "(14)") {
		return fmt.Errorf("%w — the uid running gtdd must be able to write both the database's own directory "+
			"(a WAL reader creates the -shm sidecar) and the backup destination directory; "+
			"run `docker exec gtdd gtdd backup`, not from the host", err)
	}
	return err
}

// vacuumInto runs VACUUM INTO on this already-open handle. It must not be called
// inside a transaction. It is a pure read of the current committed state.
func (db *DB) vacuumInto(ctx context.Context, dstPath string) error {
	return runVacuumInto(ctx, db.DB, dstPath)
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func runVacuumInto(ctx context.Context, e execer, dstPath string) error {
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o750); err != nil {
		return fmt.Errorf("backup destination dir: %w", err)
	}

	// Claim the destination atomically. O_EXCL is the refuse-to-overwrite check
	// AND the ownership marker: if this succeeds we created the (empty) file, so
	// removing it on a later failure cannot delete another concurrent backup
	// that raced us to the same name. VACUUM INTO writes into the empty file.
	f, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("backup destination already exists: %s", dstPath)
		}
		if errors.Is(err, fs.ErrPermission) {
			return fmt.Errorf("backup destination %s: %w — the directory must be writable by the uid running gtdd", filepath.Dir(dstPath), err)
		}
		return fmt.Errorf("backup destination: %w", err)
	}
	f.Close()

	// modernc.org/sqlite supports the parameterised form of VACUUM INTO.
	if _, err := e.ExecContext(ctx, "VACUUM INTO ?", dstPath); err != nil {
		removeQuietly(dstPath) // safe: O_EXCL above proved this file is ours
		return fmt.Errorf("VACUUM INTO: %w", err)
	}

	if err := fsyncFile(dstPath); err != nil {
		removeQuietly(dstPath)
		return fmt.Errorf("sync backup: %w", err)
	}
	return nil
}

func removeQuietly(dstPath string) {
	_ = os.Remove(dstPath)
	_ = os.Remove(dstPath + "-wal")
	_ = os.Remove(dstPath + "-shm")
}

func fsyncFile(path string) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// --- pre-migration snapshot ------------------------------------------------

type migrationSnapshot struct {
	dir      string
	maxBytes int64
}

// WithMigrationSnapshot enables the pre-migration snapshot into dir, skipping any
// source database larger than maxBytes. The zero-value option (never supplied)
// leaves the feature disabled. Configuration is the caller's job: store never
// reads the environment.
func WithMigrationSnapshot(dir string, maxBytes int64) Option {
	return func(o *openOptions) { o.snapshot = &migrationSnapshot{dir: dir, maxBytes: maxBytes} }
}

// MigrationSnapshotPath reports the pre-migration snapshot this Open wrote, or ""
// when none was taken.
func (db *DB) MigrationSnapshotPath() string { return db.migrationSnapshotPath }

// snapshotBeforeMigrate writes a VacuumInto snapshot of srcPath before any
// pending migration runs, when the option is set and:
//   - its recorded goose version is in (0, maxEmbeddedVersion) — there is a
//     pending migration and something already on disk,
//   - the file is no larger than the configured size guard.
//
// A snapshot failure is returned so Open aborts rather than migrating without
// the safety net.
func (db *DB) snapshotBeforeMigrate(srcPath string, cfg *migrationSnapshot) error {
	if cfg == nil {
		return nil
	}

	fi, err := os.Stat(srcPath)
	if errors.Is(err, fs.ErrNotExist) || (err == nil && fi.Size() == 0) {
		// Missing or byte-empty: definitely nothing to lose. Note a genuine
		// fresh DB is already ~4 KiB by now (Open ran PRAGMA journal_mode=WAL,
		// which writes the file header), so the real fresh-database guard is the
		// currentVersion > 0 check below — this branch only catches a `touch`ed
		// or truncated file.
		return nil
	}
	if err != nil {
		return fmt.Errorf("snapshot stat: %w", err)
	}
	if fi.Size() > cfg.maxBytes {
		return nil // over the size guard: skip, do not fail
	}

	maxEmbedded, err := maxEmbeddedMigrationVersion()
	if err != nil {
		return fmt.Errorf("snapshot version scan: %w", err)
	}

	// goose needs its dialect configured before any version query; migrate()
	// does this too, but the snapshot check runs first.
	goose.SetBaseFS(migrationsFS)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("sqlite3"); err != nil {
		return fmt.Errorf("snapshot goose dialect: %w", err)
	}

	current, err := goose.GetDBVersionContext(context.Background(), db.DB)
	if err != nil {
		// Not a goose-managed database yet (or unreadable): nothing to snapshot.
		return nil
	}
	if !(current > 0 && current < maxEmbedded) {
		return nil // fresh (0) or already at head
	}

	stamp := time.Now().UTC().Format(BackupTimeFormat)
	dst := filepath.Join(cfg.dir, fmt.Sprintf("pre-migration-%d-%s.db", current, stamp))
	if err := db.vacuumInto(context.Background(), dst); err != nil {
		return fmt.Errorf("pre-migration snapshot: %w", err)
	}
	db.migrationSnapshotPath = dst
	return nil
}

// maxEmbeddedMigrationVersion parses the leading integer of every
// migrations/*.sql name in the embedded FS.
func maxEmbeddedMigrationVersion() (int64, error) {
	entries, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		return 0, err
	}
	var max int64
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".sql") {
			continue
		}
		i := strings.IndexByte(name, '_')
		if i <= 0 {
			continue
		}
		n, err := strconv.ParseInt(name[:i], 10, 64)
		if err != nil {
			continue
		}
		if n > max {
			max = n
		}
	}
	return max, nil
}
