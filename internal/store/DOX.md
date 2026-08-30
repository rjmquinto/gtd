# internal/store

## Purpose
Owns the SQLite database: connection setup, pragmas, schema migrations, and
(from M1 on) the generated type-safe query layer. This is the only package that
issues SQL.

## Ownership
- `store.go` — `Open(path)`: opens the DB, applies pragmas, runs migrations,
  returns `*DB` (an embedded `*sql.DB`).
- `migrations/*.sql` — goose migration files, embedded via `//go:embed`. Applied
  in order on every `Open`; must be idempotent to re-run.
- Not owned: domain rules (`internal/domain`), HTTP concerns (`internal/api`).

## Local Contracts
- Driver: `modernc.org/sqlite` (pure Go — keeps `CGO_ENABLED=0`).
- Migrations run with `github.com/pressly/goose/v3` as a library, dialect
  `sqlite3`, embedded FS. Never shell out to the goose CLI.
- Every migration has matching `-- +goose Up` / `-- +goose Down` and wraps
  statements in `StatementBegin/End`.
- Fixed pragmas on open: `journal_mode=WAL`, `foreign_keys=ON`,
  `busy_timeout=5000`, `synchronous=NORMAL`.
- `SetMaxOpenConns(1)` — one writer; do not raise without a concurrency plan.
- New tables use `STRICT`.
- Sync columns (M2): every synced row carries `id` (UUIDv7), `updated_at` (HLC
  string), `deleted_at` (tombstone — soft-delete only, never `DELETE`), and
  `server_seq` (INTEGER, server-assigned).

## Verification
- `go test ./internal/store/` — covers migration application, pragma state, and
  idempotent re-open.

## Feature Map
- **Database lifecycle** — open, configure, and migrate the SQLite file. Start:
  `store.go`. Files: `migrations/`.

## Child DOX Index
- (none)
