// Package store owns Strata's SQLite database: its migrations, the two synced
// tables (pages, blocks), the server_seq change counter, the process HLC
// clock, the paged change feed and the last-writer-wins merge. It is the only
// Strata package that issues SQL.
package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// DB is Strata's database handle. It is safe for concurrent use.
type DB struct {
	*sql.DB
	clock *hlc.Clock
}

// Option configures Open.
type Option func(*DB)

// WithClock injects a pre-built clock (tests pin the wall time with it).
func WithClock(c *hlc.Clock) Option { return func(db *DB) { db.clock = c } }

// Open opens (creating if absent) the database at path, applies Strata's
// migrations, and builds the process clock: the node id from meta (minted
// once), seeded from the greatest HLC already stored so a stepped-back wall
// clock can never issue a smaller one.
func Open(path string, opts ...Option) (*DB, error) {
	sqlDB, err := sqlitex.Open(path)
	if err != nil {
		return nil, err
	}
	sub, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		sqlDB.Close()
		return nil, err
	}
	if err := sqlitex.Migrate(context.Background(), sqlDB, sub); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("strata db: %w", err)
	}
	db := &DB{DB: sqlDB}
	for _, o := range opts {
		o(db)
	}
	if db.clock == nil {
		if db.clock, err = db.bootstrapClock(context.Background()); err != nil {
			sqlDB.Close()
			return nil, err
		}
	}
	return db, nil
}

// Clock returns the process clock every write stamps from.
func (db *DB) Clock() *hlc.Clock { return db.clock }

func (db *DB) bootstrapClock(ctx context.Context) (*hlc.Clock, error) {
	var node string
	err := db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = 'node_id'`).Scan(&node)
	if errors.Is(err, sql.ErrNoRows) {
		node = hlc.NewNodeID()
		if _, err := db.ExecContext(ctx, `INSERT INTO meta (key, value) VALUES ('node_id', ?)`, node); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	max, err := db.MaxHLC(ctx)
	if err != nil {
		return nil, err
	}
	return hlc.NewClock(node, hlc.WithSeed(max)), nil
}

// MaxHLC returns the greatest updated_at across both tables, or the zero HLC.
func (db *DB) MaxHLC(ctx context.Context) (hlc.HLC, error) { return maxHLC(ctx, db) }

func maxHLC(ctx context.Context, q querier) (hlc.HLC, error) {
	var s sql.NullString
	if err := q.QueryRowContext(ctx, `
		SELECT MAX(u) FROM (SELECT MAX(updated_at) AS u FROM pages
		                    UNION ALL SELECT MAX(updated_at) FROM blocks)`).Scan(&s); err != nil {
		return hlc.HLC{}, err
	}
	if !s.Valid {
		return hlc.HLC{}, nil
	}
	h, err := hlc.ParseHLC(s.String)
	if err != nil {
		return hlc.HLC{}, nil
	}
	return h, nil
}

// MaxSeq returns the current server_seq counter.
func (db *DB) MaxSeq(ctx context.Context) (int64, error) {
	var v int64
	err := db.QueryRowContext(ctx, `SELECT value FROM counters WHERE name = 'server_seq'`).Scan(&v)
	return v, err
}

func nextSeq(ctx context.Context, tx *sql.Tx) (int64, error) {
	var v int64
	err := tx.QueryRowContext(ctx,
		`UPDATE counters SET value = value + 1 WHERE name = 'server_seq' RETURNING value`).Scan(&v)
	return v, err
}
