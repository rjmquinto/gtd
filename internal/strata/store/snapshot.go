package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

// OpenReadOnly opens an existing strata.db for reading only: no migration, no
// clock, no pragma that writes, so a CLI read (stratad export) never changes
// the file a running server owns. It is the way platform/sqlitex.VacuumInto
// opens a backup source. The handle has no clock: use it for reads such as
// Snapshot, never for Apply.
func OpenReadOnly(path string) (*DB, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, fmt.Errorf("strata db: %w", err)
	}
	sqlDB, err := sql.Open("sqlite", sqlitex.ReadOnlyDSN(path))
	if err != nil {
		return nil, fmt.Errorf("open strata db: %w", err)
	}
	sqlDB.SetMaxOpenConns(1)
	if _, err := sqlDB.Exec("PRAGMA busy_timeout = 5000"); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("strata db pragma: %w", err)
	}
	return &DB{DB: sqlDB}, nil
}

// Snapshot returns every live page and every live block, read in one
// transaction so the result is one point in time. Tombstoned rows are left
// out; a live block whose page is missing or tombstoned is returned, and
// callers decide what to do with it.
func (db *DB) Snapshot(ctx context.Context) ([]Page, []Block, error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback() //nolint:errcheck // read-only: nothing to commit
	rows, err := tx.QueryContext(ctx,
		`SELECT `+pageCols+` FROM pages WHERE deleted_at IS NULL ORDER BY created_at, id`)
	if err != nil {
		return nil, nil, err
	}
	pages := []Page{}
	for rows.Next() {
		p, err := scanPage(rows)
		if err != nil {
			rows.Close()
			return nil, nil, err
		}
		pages = append(pages, p)
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	rows, err = tx.QueryContext(ctx,
		`SELECT `+blockCols+` FROM blocks WHERE deleted_at IS NULL ORDER BY page_id, sort_key, id`)
	if err != nil {
		return nil, nil, err
	}
	blocks := []Block{}
	for rows.Next() {
		b, err := scanBlock(rows)
		if err != nil {
			rows.Close()
			return nil, nil, err
		}
		blocks = append(blocks, b)
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return pages, blocks, nil
}
