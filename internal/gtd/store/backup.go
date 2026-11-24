package store

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/pressly/goose/v3"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

// vacuumInto runs VACUUM INTO on this already-open handle (the pre-migration
// snapshot). It must not be called inside a transaction. The copy itself, and
// the standalone read-only VacuumInto behind `gtdd backup`, live in
// internal/platform/sqlitex since M28.
func (db *DB) vacuumInto(ctx context.Context, dstPath string) error {
	return sqlitex.VacuumIntoDB(ctx, db.DB, dstPath)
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

	stamp := time.Now().UTC().Format(sqlitex.BackupTimeFormat)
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
