package store

import (
	"context"
	"database/sql"
)

// txFn runs inside a single write transaction.
type txFn func(context.Context, *sql.Tx) error

// withTx opens a transaction, runs fn, and commits — rolling back on any error.
// Every mutating store call funnels through here so the global counter bump and
// the row write land atomically.
func (db *DB) withTx(ctx context.Context, fn txFn) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after a successful Commit
	if err := fn(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

// nextSeq bumps the global server_seq counter and returns the new value. It must
// be called inside the same transaction as the row write it stamps.
func nextSeq(ctx context.Context, tx *sql.Tx) (int64, error) {
	var v int64
	err := tx.QueryRowContext(ctx,
		`UPDATE counters SET value = value + 1 WHERE name = 'server_seq' RETURNING value`,
	).Scan(&v)
	return v, err
}
