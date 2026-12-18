// Package sqlitex is the SQLite plumbing every app in this repo shares: one
// way to open a database (the DSN, the single connection and the pragmas), one
// way to apply embedded goose migrations without goose's package-global state,
// and the VACUUM INTO backup copy. It knows nothing about any app's schema.
package sqlitex

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite" // the pure-Go driver, registered as "sqlite"
)

// BackupTimeFormat is the timestamp layout for auto-named backup and
// pre-migration snapshot files: RFC3339 with the colons and dashes removed so
// the name is filesystem- and shell-safe while still sorting chronologically.
const BackupTimeFormat = "20060102T150405Z"

// Pragmas are applied, in order, on every Open. WAL lets readers run beside the
// one writer; busy_timeout covers a second process writing the same file (the
// shared auth.db); foreign keys are always on.
var Pragmas = []string{
	"PRAGMA journal_mode = WAL",
	"PRAGMA foreign_keys = ON",
	"PRAGMA busy_timeout = 5000",
	"PRAGMA synchronous = NORMAL",
}

// Open opens (creating if absent) the SQLite file at path with the shared DSN,
// a single connection, and Pragmas. _txlock=immediate takes the write lock at
// BEGIN instead of on first write, so concurrent writers wait on busy_timeout
// rather than failing with "database is locked" mid-transaction.
func Open(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_txlock=immediate", path))
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite allows a single writer. One open connection keeps write ordering
	// simple and predictable; reads are fast enough for a single-user app.
	db.SetMaxOpenConns(1)
	for _, p := range Pragmas {
		if _, err := db.Exec(p); err != nil {
			db.Close()
			return nil, fmt.Errorf("%s: %w", p, err)
		}
	}
	return db, nil
}

// Migrate applies every pending goose migration found at the root of fsys
// (the *.sql files of an embed.FS sub-tree). It uses a goose Provider, which
// holds its own state: two apps' migrations in one process cannot see or
// clobber each other's base FS, dialect or logger. It is idempotent.
func Migrate(ctx context.Context, db *sql.DB, fsys fs.FS) error {
	p, err := goose.NewProvider(goose.DialectSQLite3, db, fsys)
	if err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	if _, err := p.Up(ctx); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	return nil
}

// ReadOnlyDSN is the DSN that opens the file at path read-only
// (mode=ro). The path is escaped as an SQLite URI needs: a "%", "?" or "#"
// in it would otherwise start an escape, the query or a fragment. Open
// keeps its unescaped DSN: escaping it would change which file an existing
// path with a "%XX" in it opens.
func ReadOnlyDSN(path string) string {
	return "file:" + uriPath.Replace(path) + "?mode=ro"
}

var uriPath = strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23")

// VacuumInto writes a consistent, compacted, WAL-free copy of the database at
// srcPath to dstPath. The source is opened read-only: no migrations run and no
// pragma that writes is issued, so the copy never mutates the database it is
// backing up. It is safe to call while a server is writing — VACUUM INTO takes
// a WAL read transaction that neither blocks nor is blocked by the writer.
// dstPath must not already exist.
func VacuumInto(ctx context.Context, srcPath, dstPath string) error {
	if _, err := os.Stat(srcPath); err != nil {
		return fmt.Errorf("backup source: %w", err)
	}
	src, err := sql.Open("sqlite", ReadOnlyDSN(srcPath))
	if err != nil {
		return fmt.Errorf("open backup source: %w", err)
	}
	defer src.Close()
	src.SetMaxOpenConns(1)
	if _, err := src.ExecContext(ctx, "PRAGMA busy_timeout = 5000"); err != nil {
		return hintUnwritableDir(fmt.Errorf("backup source pragma: %w", err))
	}
	return hintUnwritableDir(VacuumIntoDB(ctx, src, dstPath))
}

// hintUnwritableDir annotates SQLite's opaque "unable to open database file (14)"
// with the usual cause for a backup: a directory the running uid cannot write.
// A read-only WAL source still needs to create the database's -shm sidecar, and
// VACUUM INTO needs to create the output file — both fail this way.
func hintUnwritableDir(err error) error {
	if err == nil {
		return nil
	}
	m := err.Error()
	if strings.Contains(m, "unable to open database file") || strings.Contains(m, "(14)") {
		return fmt.Errorf("%w — the uid running the server must be able to write both the database's own directory "+
			"(a WAL reader creates the -shm sidecar) and the backup destination directory; "+
			"run the backup inside the container (`docker exec <service> <binary> backup`), not from the host", err)
	}
	return err
}

// Execer is the one method VacuumIntoDB needs: a *sql.DB or *sql.Conn.
type Execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// VacuumIntoDB runs VACUUM INTO dstPath on an already-open handle. It must not
// be called inside a transaction. It is a pure read of the committed state. It
// refuses to overwrite: dstPath is claimed with O_EXCL first, which also makes
// cleanup after a failure safe (the file it removes is provably its own).
func VacuumIntoDB(ctx context.Context, e Execer, dstPath string) error {
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o750); err != nil {
		return fmt.Errorf("backup destination dir: %w", err)
	}
	f, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("backup destination already exists: %s", dstPath)
		}
		if errors.Is(err, fs.ErrPermission) {
			return fmt.Errorf("backup destination %s: %w — the directory must be writable by the uid running the server", filepath.Dir(dstPath), err)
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
