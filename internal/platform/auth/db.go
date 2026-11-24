package auth

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"time"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/sqlitex"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// Open opens the shared credentials database at path (created if absent),
// with the shared SQLite settings, and applies auth's own migrations. Every
// app that logs users in opens the same file; SQLite's busy_timeout covers
// two processes writing it.
func Open(path string) (*sql.DB, error) {
	db, err := sqlitex.Open(path)
	if err != nil {
		return nil, err
	}
	sub, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		db.Close()
		return nil, err
	}
	if err := sqlitex.Migrate(context.Background(), db, sub); err != nil {
		db.Close()
		return nil, fmt.Errorf("auth db: %w", err)
	}
	return db, nil
}

// ImportLegacy copies the account and every token (revoked ones included, so
// the device history survives) from src — a database that predates the shared
// auth.db and still carries its own account and tokens tables — into dst, in
// one dst transaction, keeping ids, hashes and timestamps, so every device
// that was signed in stays signed in.
//
// It runs at most once in dst's life — only while dst has no account, has
// never imported before (meta.legacy_import), and src has an account — so it
// can never overwrite or merge, and deleting dst's account later (the
// password-reset procedure) does not bring the frozen legacy one back. imported reports whether it copied, and n
// how many tokens. src is read by table and column name only: no app package
// is involved.
func ImportLegacy(ctx context.Context, dst, src *sql.DB) (imported bool, n int, err error) {
	dstHas, err := NewStore(dst).AccountExists(ctx)
	if err != nil || dstHas {
		return false, 0, err
	}
	if done, err := alreadyImported(ctx, dst); err != nil || done {
		return false, 0, err
	}
	var tables int
	if err := src.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('account', 'tokens')`,
	).Scan(&tables); err != nil {
		return false, 0, err
	}
	if tables != 2 {
		return false, 0, nil
	}
	var a Account
	err = src.QueryRowContext(ctx,
		`SELECT username, password_hash, created_at FROM account WHERE id = 1`,
	).Scan(&a.Username, &a.PasswordHash, &a.CreatedAt)
	if err == sql.ErrNoRows {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}

	type tokenRow struct {
		id, hash, device, created string
		lastUsed, revoked         sql.NullString
	}
	rows, err := src.QueryContext(ctx,
		`SELECT id, token_hash, device_name, created_at, last_used_at, revoked_at FROM tokens ORDER BY created_at, id`)
	if err != nil {
		return false, 0, err
	}
	var toks []tokenRow
	for rows.Next() {
		var t tokenRow
		if err := rows.Scan(&t.id, &t.hash, &t.device, &t.created, &t.lastUsed, &t.revoked); err != nil {
			rows.Close()
			return false, 0, err
		}
		toks = append(toks, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, 0, err
	}

	tx, err := dst.BeginTx(ctx, nil)
	if err != nil {
		return false, 0, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	// Re-check inside the write transaction: another process sharing dst may
	// have created the account since the check above.
	var has int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM account WHERE id = 1`).Scan(&has); err != nil {
		return false, 0, err
	}
	if has > 0 {
		return false, 0, nil
	}
	var imports int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM meta WHERE key = 'legacy_import'`).Scan(&imports); err != nil {
		return false, 0, err
	}
	if imports > 0 {
		return false, 0, nil
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO account (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)`,
		a.Username, a.PasswordHash, a.CreatedAt); err != nil {
		return false, 0, fmt.Errorf("import account: %w", err)
	}
	for _, t := range toks {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO tokens (id, token_hash, device_name, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)`,
			t.id, t.hash, t.device, t.created, t.lastUsed, t.revoked); err != nil {
			return false, 0, fmt.Errorf("import token %s: %w", t.id, err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO meta (key, value) VALUES ('legacy_import', ?)`,
		time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return false, 0, err
	}
	if err := tx.Commit(); err != nil {
		return false, 0, err
	}
	return true, len(toks), nil
}

// alreadyImported reports whether dst has recorded a legacy import.
func alreadyImported(ctx context.Context, dst *sql.DB) (bool, error) {
	var n int
	err := dst.QueryRowContext(ctx, `SELECT COUNT(*) FROM meta WHERE key = 'legacy_import'`).Scan(&n)
	return n > 0, err
}
