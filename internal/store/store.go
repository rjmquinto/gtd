// Package store owns the SQLite database: connection setup, schema migrations,
// the hand-written query layer for every entity, and the sync engine (change
// feed and merge-apply). Nothing above this package talks to SQL directly.
package store

import (
	"context"
	"database/sql"
	"embed"
	"fmt"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"

	"gitea.internal.joshquinto.com/josh/gtd/internal/domain"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// DB wraps the SQLite handle. It is safe for concurrent use.
type DB struct {
	*sql.DB
	clock                 *domain.Clock
	migrationSnapshotPath string
}

// Option configures Open.
type Option func(*openOptions)

type openOptions struct {
	clock    *domain.Clock
	snapshot *migrationSnapshot
}

// WithClock injects a pre-built clock instead of the one Open would construct.
// Tests use it to pin the physical time source; production never does.
func WithClock(c *domain.Clock) Option {
	return func(o *openOptions) { o.clock = c }
}

// Open opens the SQLite database at path (created if absent), applies the
// pragmas the app relies on, and runs every pending migration.
func Open(path string, opts ...Option) (*DB, error) {
	var oo openOptions
	for _, o := range opts {
		o(&oo)
	}

	// _txlock=immediate avoids "database is locked" under concurrent writers by
	// taking the write lock at BEGIN instead of on first write.
	dsn := fmt.Sprintf("file:%s?_txlock=immediate", path)
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}

	// SQLite allows a single writer. One open connection keeps write ordering
	// simple and predictable; reads are fast enough for a single-user app.
	sqlDB.SetMaxOpenConns(1)

	for _, pragma := range []string{
		"PRAGMA journal_mode = WAL",
		"PRAGMA foreign_keys = ON",
		"PRAGMA busy_timeout = 5000",
		"PRAGMA synchronous = NORMAL",
	} {
		if _, err := sqlDB.Exec(pragma); err != nil {
			sqlDB.Close()
			return nil, fmt.Errorf("%s: %w", pragma, err)
		}
	}

	db := &DB{DB: sqlDB}

	// Snapshot the pre-migration state before the first write of any kind
	// (migrations, ensureNodeID). A snapshot failure aborts Open.
	if err := db.snapshotBeforeMigrate(path, oo.snapshot); err != nil {
		sqlDB.Close()
		return nil, err
	}

	if err := db.migrate(); err != nil {
		sqlDB.Close()
		return nil, err
	}

	if oo.clock != nil {
		db.clock = oo.clock
	} else {
		clk, err := db.bootstrapClock(context.Background())
		if err != nil {
			sqlDB.Close()
			return nil, err
		}
		db.clock = clk
	}
	return db, nil
}

// Clock returns the process clock every write path stamps HLCs from.
func (db *DB) Clock() *domain.Clock { return db.clock }

// bootstrapClock builds the default process clock: a stable per-database node
// id from meta, seeded from the maximum HLC already on disk so a stepped-back
// server wall clock cannot re-issue timestamps below rows it has written.
func (db *DB) bootstrapClock(ctx context.Context) (*domain.Clock, error) {
	nodeID, err := db.ensureNodeID(ctx)
	if err != nil {
		return nil, err
	}
	maxHLC, err := db.MaxHLC(ctx)
	if err != nil {
		return nil, err
	}
	return domain.NewClock(nodeID, domain.WithSeed(maxHLC)), nil
}

// ensureNodeID reads meta['node_id'], generating and persisting one on first
// run. A migration cannot generate randomness portably, so this lives in Go.
func (db *DB) ensureNodeID(ctx context.Context) (string, error) {
	if _, err := db.ExecContext(ctx,
		`INSERT INTO meta (key, value) VALUES ('node_id', ?) ON CONFLICT DO NOTHING`,
		domain.NewNodeID()); err != nil {
		return "", fmt.Errorf("bootstrap node_id: %w", err)
	}
	var id string
	if err := db.QueryRowContext(ctx,
		`SELECT value FROM meta WHERE key = 'node_id'`).Scan(&id); err != nil {
		return "", fmt.Errorf("read node_id: %w", err)
	}
	return id, nil
}

func (db *DB) migrate() error {
	goose.SetBaseFS(migrationsFS)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("sqlite3"); err != nil {
		return fmt.Errorf("goose dialect: %w", err)
	}
	if err := goose.Up(db.DB, "migrations"); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	return nil
}
