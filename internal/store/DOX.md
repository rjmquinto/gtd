# internal/store

## Purpose
Owns the SQLite database: connection setup, pragmas, schema migrations, and the
hand-written query layer for every entity. This is the only package that issues
SQL.

## Ownership
- `store.go` — `Open(path)`: opens the DB, applies pragmas, runs migrations,
  returns `*DB` (an embedded `*sql.DB`).
- `migrations/*.sql` — goose migration files, embedded via `//go:embed`. Applied
  in order on every `Open`; must be idempotent to re-run.
- `seq.go` — `(*DB).withTx` and `nextSeq`: the transaction helper and the global
  change counter every write funnels through.
- `items.go`, `projects.go`, `contexts.go`, `item_contexts.go` — one store type
  per entity (`ItemStore`, `ProjectStore`, `ContextStore`, `ItemContextStore`),
  each with `NewXStore(db)` and `Create` / `Get` / `List` / `Update` /
  `SoftDelete` (or `Link` / `Unlink` / `ListForItem` for the join table), plus
  the `ItemFilter` / `ProjectFilter` and `ItemPatch` / `ProjectPatch` /
  `ContextPatch` argument structs.
- The `account` and `tokens` schema lives in `migrations/` here, but the code
  that reads and writes those tables belongs to `../auth`.
- Not owned: domain rules and status transitions (`../domain`), HTTP concerns
  and status-code mapping (`../api`).

## Local Contracts

### Database
- Driver: `modernc.org/sqlite` (pure Go — keeps `CGO_ENABLED=0`).
- Migrations run with `github.com/pressly/goose/v3` as a library, dialect
  `sqlite3`, embedded FS. Never shell out to the goose CLI.
- Every migration has matching `-- +goose Up` / `-- +goose Down` and wraps
  statements in `StatementBegin/End`.
- Fixed pragmas on open: `journal_mode=WAL`, `foreign_keys=ON`,
  `busy_timeout=5000`, `synchronous=NORMAL`. DSN sets `_txlock=immediate` so a
  write transaction takes its lock at `BEGIN`.
- `SetMaxOpenConns(1)` — one writer; do not raise without a concurrency plan.
- New tables use `STRICT`.
- SQL is hand-written and lives beside its store type. No ORM, and no code
  generator: the query surface is small enough that generated code would cost
  more than it saves.

### Sync columns
Every **synced** row (`items`, `projects`, `contexts`, `item_contexts`) carries
`id` (UUIDv7 TEXT), `created_at`, `updated_at`, `deleted_at` (NULL = live), and
`server_seq` (INTEGER). The `account` and `tokens` tables are server-local and
deliberately carry none of these.

- `updated_at` holds `domain.Now()` today and an HLC string from M2.
  **Never `ORDER BY` it, never string-compare it, and never use it as a sync
  cursor** — `server_seq` is the cursor. Today's RFC3339Nano value is not
  lexically sortable (a whole-second timestamp has no fractional part, so
  `...:00Z` sorts after `...:00.5Z`). The M2 HLC must be fixed-width and
  zero-padded so that changes; until it is, this rule is load-bearing.
- `List` queries order by `created_at, id`. That is display order only and
  carries the same string-ordering caveat; nothing downstream may depend on it.

### The change counter
- `server_seq` comes from a single global counter row in `counters`
  (`name = 'server_seq'`), bumped by `nextSeq` with
  `UPDATE ... SET value = value + 1 ... RETURNING value`.
- **The counter bump and the row write must happen in the same transaction.**
  Every mutating method funnels through `(*DB).withTx` for exactly this reason.
  A row written outside a transaction, or stamped with a counter value fetched
  outside it, can be missed by a `?since=` pull forever.
- The counter is global across all four synced tables, so `server_seq` totally
  orders every write in the database — that is what makes a single cursor work.
- **Every row a write touches gets its own fresh `server_seq`**, including
  cascaded rows. A cascade that reuses one seq for several rows, or leaves a
  touched row's seq alone, silently hides those rows from the next pull.

### Soft delete and cascades
- **Never `DELETE`.** Deletion sets `deleted_at` and bumps `server_seq`; the row
  stays. A hard delete destroys the tombstone and the change is invisible to
  every other device forever. `Get` and `List` filter `deleted_at IS NULL`, so a
  tombstoned row is `domain.ErrNotFound` to callers while remaining on disk.
- `ItemStore.SoftDelete` also tombstones every active `item_contexts` row for
  that item, one fresh `server_seq` each.
- `ContextStore.SoftDelete` likewise tombstones every active `item_contexts` row
  for that context.
- `ProjectStore.SoftDelete` does **not** delete child items. It sets their
  `project_id` to NULL and bumps each child's `server_seq`. Already-tombstoned
  children are left completely untouched — no seq bump, no null-out — so a
  cascade never resurrects or re-broadcasts a dead row.
- The FK actions in the schema (`ON DELETE SET NULL` / `ON DELETE CASCADE`) are
  a backstop for a hard delete that must never happen. They are not the cascade
  mechanism; the explicit code above is, because only it assigns `server_seq`.
- Re-linking an unlinked item/context pair inserts a **new row with a new id**
  rather than clearing the old tombstone, so both the removal and the re-add
  survive as separate changes. `Link` is idempotent while a live link exists.

### Derived columns
- `completed_at` is maintained by the store, not by callers: set to
  `domain.Now()` when an item or project enters `done`, cleared when it leaves.
  Re-saving an already-`done` row does not move it.
- `contexts.name` is unique case-insensitively among **live** rows only
  (`CREATE UNIQUE INDEX ... ON contexts (lower(name)) WHERE deleted_at IS NULL`),
  enforced in code as `ErrDuplicateContext`, which wraps `domain.ErrValidation`
  so `../api` maps it to 422. Soft-deleting a context frees its name for reuse.
- Status transitions are **not** enforced here. `../api` checks
  `domain.CanTransitionTo` before calling `Update`.

## Verification
- `go test ./internal/store/` against a real temp-file SQLite database — covers
  migration application, pragma state, idempotent re-open, CRUD, filters, the
  global `server_seq` interleave across all four synced tables, and the
  soft-delete cascades.
- Tombstone durability is asserted with raw SQL (row still present,
  `deleted_at` non-NULL, `server_seq` bumped) for items, projects, and
  contexts. Swapping any `SoftDelete` for a hard `DELETE` must fail the suite —
  that is the check keeping M2's pull cursor honest.

## Feature Map
- **Database lifecycle** — open, configure, and migrate the SQLite file. Start:
  `store.go`. Files: `migrations/`.
- **Change counter** — the global, transactional `server_seq` that orders every
  write and drives the M2 sync cursor. Start: `seq.go`. Files:
  `migrations/00002_domain.sql`.
- **Item persistence** — item CRUD, status/project filters, and the soft-delete
  cascade onto context links. Start: `items.go`.
- **Project persistence** — project CRUD plus the child-item listing and the
  delete-nulls-children cascade. Start: `projects.go`.
- **Context persistence** — context CRUD with case-insensitive unique live
  names. Start: `contexts.go`.
- **Item/context links** — idempotent link, tombstoning unlink, and the live
  contexts for an item. Start: `item_contexts.go`.

## Child DOX Index
- (none)
