package store

import (
	"context"
	"database/sql"
	"errors"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/hlc"
)

// Tx is one write transaction (Update). A caller that must read and write
// atomically, such as the SilverBullet import's collision check, uses it; a
// plain push uses Apply.
type Tx struct {
	db  *DB
	ctx context.Context
	tx  *sql.Tx
}

// Update runs fn in one write transaction: committed when fn returns nil,
// rolled back otherwise. The write lock is taken at BEGIN (sqlitex.Open's
// _txlock=immediate), so another process writing the same file waits on the
// busy timeout instead of failing mid-transaction. It needs a handle from
// Open (a clock), never one from OpenReadOnly.
func (db *DB) Update(ctx context.Context, fn func(*Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	if err := fn(&Tx{db: db, ctx: ctx, tx: tx}); err != nil {
		return err
	}
	return tx.Commit()
}

// Apply is DB.Apply inside this transaction: the same validation, LWW merge
// and per-row rejection.
func (t *Tx) Apply(in []Change) (ApplyResult, error) {
	var res ApplyResult
	for _, c := range in {
		if err := t.db.applyOne(t.ctx, t.tx, c, &res); err != nil {
			return ApplyResult{}, err
		}
	}
	return res, nil
}

// Pages returns every page, tombstones included, as this transaction sees
// them.
func (t *Tx) Pages() ([]Page, error) { return pages(t.ctx, t.tx) }

// MaxHLC is DB.MaxHLC as this transaction sees it.
func (t *Tx) MaxHLC() (hlc.HLC, error) { return maxHLC(t.ctx, t.tx) }

// LiveBlocks returns the live blocks of one page as this transaction sees
// them.
func (t *Tx) LiveBlocks(pageID string) ([]Block, error) { return liveBlocks(t.ctx, t.tx, pageID) }

// LiveBlocks returns the live blocks of one page.
func (db *DB) LiveBlocks(ctx context.Context, pageID string) ([]Block, error) {
	return liveBlocks(ctx, db, pageID)
}

func liveBlocks(ctx context.Context, q querier, pageID string) ([]Block, error) {
	rows, err := q.QueryContext(ctx,
		`SELECT `+blockCols+` FROM blocks WHERE page_id = ? AND deleted_at IS NULL ORDER BY sort_key, id`, pageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Block{}
	for rows.Next() {
		b, err := scanBlock(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// Pages returns every page, tombstones included, in (created_at, id) order.
func (db *DB) Pages(ctx context.Context) ([]Page, error) { return pages(ctx, db) }

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func pages(ctx context.Context, q querier) ([]Page, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+pageCols+` FROM pages ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Page{}
	for rows.Next() {
		p, err := scanPage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// GetMeta returns the server-only meta row at key, as this transaction sees
// it; ok is false when there is none. Meta rows are never synced.
func (t *Tx) GetMeta(key string) (value string, ok bool, err error) {
	err = t.tx.QueryRowContext(t.ctx, `SELECT value FROM meta WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// SetMeta writes the meta row at key in this transaction, replacing any.
func (t *Tx) SetMeta(key, value string) error {
	_, err := t.tx.ExecContext(t.ctx,
		`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}
