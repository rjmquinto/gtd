# internal/store

## Purpose
Owns the SQLite database: connection setup, pragmas, schema migrations, the
hand-written query layer for every entity, and the sync engine (the change feed
and the merge-apply). This is the only package that issues SQL.

## Ownership
- `store.go` — `Open(path, ...Option)`: opens the DB, applies pragmas, takes the
  pre-migration snapshot (when `WithMigrationSnapshot` is set), runs migrations,
  builds (or accepts via `WithClock`) the process HLC `Clock`, and returns `*DB`
  (an embedded `*sql.DB` plus an unexported `clock` and
  `migrationSnapshotPath`). Also `ensureNodeID` and `bootstrapClock`.
- `backup.go` — `VacuumInto(ctx, src, dst)` (the standalone read-only backup
  copy behind `gtdd backup`), the `WithMigrationSnapshot(dir, maxBytes)` option,
  `(*DB).MigrationSnapshotPath()`, `snapshotBeforeMigrate`, and
  `const BackupTimeFormat = "20060102T150405Z"`. See "Backup and snapshots"
  below.
- `migrations/*.sql` — goose migration files, embedded via `//go:embed`. Applied
  in order on every `Open`; must be idempotent to re-run.
- `seq.go` — `(*DB).withTx` and `nextSeq`: the transaction helper and the global
  change counter every write funnels through.
- `sync.go` — `Kind`, the `Change` tagged union, `(*DB).Changes` (the paged
  change feed), `MaxHLC`, `Clock()`, and the k-way merge over the four tables.
- `sync_apply.go` — `(*DB).Apply`: the merge-apply that folds a client's pushed
  rows into the store under last-writer-wins, plus the collision resolvers and
  `validateChange`. `sqliteTextLen(s)` mirrors SQLite's `length(X)` for TEXT —
  the rune count of the prefix **before the first `U+0000`** — and
  `storableText(field, v, max)` is the storage-shape gate built on it. See
  "Required text is bounded as stored" under Sync engine.
- `items.go`, `projects.go`, `contexts.go`, `item_contexts.go` — one store type
  per entity (`ItemStore`, `ProjectStore`, `ContextStore`, `ItemContextStore`),
  each with `NewXStore(db)` and `Create` / `Get` / `List` / `Update` /
  `SoftDelete` (or `Link` / `Unlink` / `ListForItem` for the join table), plus
  the `ItemFilter` / `ProjectFilter` and `ItemPatch` / `ProjectPatch` /
  `ContextPatch` argument structs. `ItemPatch` carries the five M5 columns plus
  **three** clear flags — `ClearDeferDate`, `ClearDueDate`, `ClearRRule`. There
  is deliberately **no `ClearSeriesID` and no `ClearOccurrenceDate`**: clearing
  a rule leaves the series membership and the schedule anchor as provenance, and
  `ValidateItemDates` constrains only the forward direction (rule ⇒ anchor).
  **`ItemFilter` gains nothing** — the server never filters by date, series or
  mode.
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
- **Never rebuild a synced table in a migration.** SQLite's rebuild recipe needs
  `DROP TABLE`, and with the fixed `foreign_keys=ON` pragma dropping `items`
  cascade-**deletes** every `item_contexts` row — hard deletes, no tombstones,
  invisible to every other device forever. `00003_clarify.sql` is four
  `ALTER TABLE ... ADD COLUMN`s with constant defaults for exactly this reason,
  which also leaves `server_seq` and `updated_at` untouched on every existing
  row (a migration must never look like a change event, or every device
  re-pulls its whole mirror).
- **`00003` Down order is load-bearing**: `DROP INDEX idx_items_project_next`
  must come **before** the `DROP COLUMN`s, because the index references
  `sort_key`. Reversed, SQLite fails with
  `error in index idx_items_project_next after drop column`.
- **`00004_dates.sql` is five `ALTER TABLE items ADD COLUMN`s and nothing
  else** — `defer_date`, `due_date`, `rrule`, `series_id`, `occurrence_date`,
  all nullable `TEXT`, no default, **no index and no CHECK**. Two recurrence
  modes added no column: the mode is the `rrule` string's first token
  (`FREQ=` / `AFTER=`), and a `recurrence_mode` column would duplicate a fact
  already in the rule with no rule for resolving a disagreement.
  **Because 00004 creates no index, its Down has no ordering constraint** —
  the five `DROP COLUMN`s may be permuted freely, unlike 00003's. Say so in the
  file rather than letting someone "tidy" the order later and assume it matters.
- **Every migration shifts every single-`goose.Down` test by one step.**
  `goose.Down` reverts exactly one migration, so a test that Downs once to reach
  schema *N* silently starts testing *N+1* the moment a new migration lands —
  and it keeps passing, which is what makes it dangerous. **The fix is in
  place**: `downTo(t, db, target)` in `migrate_test.go` loops `goose.Down` until
  `goose.GetDBVersion` reports `target`, failing on any error, and **`downToErr`
  (its T-free core) rejects a `target` above the current version** rather than
  no-op'ing — a wrong target must be loud. Every 00003 and 00004 down test is
  converted onto it (`downTo(…, 2)` for the 00003 tests, `downTo(…, 3)` for
  00004), so a new migration needs no per-test audit — just the right `target`.
  Do not add a hand-counted `goose.Down` chain again.
- Fixed pragmas on open: `journal_mode=WAL`, `foreign_keys=ON`,
  `busy_timeout=5000`, `synchronous=NORMAL`. DSN sets `_txlock=immediate` so a
  write transaction takes its lock at `BEGIN`. `Apply` additionally sets
  `defer_foreign_keys=ON` inside its own transaction.
- `SetMaxOpenConns(1)` — one writer; do not raise without a concurrency plan.
- New tables use `STRICT`.
- SQL is hand-written and lives beside its store type. No ORM, and no code
  generator: the query surface is small enough that generated code would cost
  more than it saves.
- `Open` takes functional `Option`s. `WithClock(c)` injects a pre-built
  `domain.Clock` — tests use it to pin the wall-clock source; production never
  passes it. With no option, `Open` calls `bootstrapClock`.
  `WithMigrationSnapshot(dir, maxBytes)` enables the pre-migration snapshot.
  `store` reads **no** environment: `cmd/gtdd` reads `GTD_*` and supplies these.

### Backup and snapshots (`backup.go`)
- **`VacuumInto(ctx, src, dst)` never calls `Open`.** `Open` writes
  (`ensureNodeID` inserts a row, migrations run), and a backup command must not
  mutate the database it is copying. `VacuumInto` opens the source with
  `sql.Open("sqlite", "file:<src>?mode=ro")`, sets only `PRAGMA busy_timeout`,
  and issues a single `VACUUM INTO ?` (modernc supports the parameterised form).
  `?mode=ro` is deliberately stronger than the "open read-write, issue no
  writes" the design allowed — a hot WAL is still recovered into the copy
  because SQLite may recreate `-shm`; only a non-writable *directory* fails it,
  which is the wrong-uid case `docs/operations.md` already warns about
  (`hintUnwritableDir` annotates the opaque error).
- The destination is claimed with `os.OpenFile(dst, O_CREATE|O_EXCL|O_WRONLY)`.
  `O_EXCL` is both the refuse-to-overwrite check **and** the ownership proof: a
  later failure only ever `removeQuietly`s a file this call created, so two
  `gtdd backup` runs racing the same name cannot delete each other's output.
  The copy is `fsync`ed; no directory fsync.
- **Pre-migration snapshot** (`snapshotBeforeMigrate`, called from `Open`
  between the pragmas and `migrate()`): a `VacuumInto` copy to
  `<dir>/pre-migration-<fromVersion>-<UTC stamp>.db`, taken **iff** the option
  is set **and** `0 < currentVersion < maxEmbeddedMigrationVersion` **and** the
  file is ≤ `maxBytes`. A fresh DB (`currentVersion == 0` — the real guard; the
  file is already ~4 KiB by then from `journal_mode=WAL`), an at-head DB, and a
  non-goose DB are all skipped without failing. **A snapshot failure aborts
  `Open`** — it returns the error and does not migrate. `maxEmbeddedMigrationVersion`
  parses the leading integer of every `migrations/*.sql` name.
- `(*DB).MigrationSnapshotPath()` reports the snapshot this `Open` wrote, or
  `""`. `cmd/gtdd` logs it.

### The process clock
- Every synced-row write stamps `updated_at` (and `completed_at`) from
  `db.clock.Now().String()`. `domain.Now()` no longer exists.
- `bootstrapClock`: (1) read-or-create `meta['node_id']` — 16 hex chars from
  `crypto/rand`, written with `INSERT ... ON CONFLICT DO NOTHING` because a
  migration cannot portably generate randomness; (2) `MaxHLC(ctx)` =
  `MAX(updated_at)` across the four synced tables; (3)
  `domain.NewClock(nodeID, WithSeed(maxHLC))`. Step 2 is the restart guard: a
  server whose wall clock steps backwards (NTP, container restart, VM restore)
  must not re-issue HLCs below rows it already wrote.
- `MaxHLC` returns the **zero HLC** when there are no synced rows *or* a stored
  `updated_at` fails to parse as an HLC. The second case only arises for an
  **M1-era database**, which cannot be carried into M2: RFC3339 strings begin
  with `2` and lexically outrank every HLC (`0…`/`1…`), so those rows would win
  LWW permanently and be unreachable through sync. An M1 database must be
  discarded, not migrated. M1 was dev-only, so there is no migration for this.
- `Clock().Now()` is also used for the `server_hlc` field the API returns on
  every sync request (including reads); a read advances only in-memory clock
  state, which is not persisted and is reseeded from `MaxHLC` on restart.

### Sync columns
Every **synced** row (`items`, `projects`, `contexts`, `item_contexts`) carries
`id` (UUIDv7 TEXT), `created_at`, `updated_at`, `deleted_at` (NULL = live), and
`server_seq` (INTEGER). The `account` and `tokens` tables are server-local and
deliberately carry none of these.

`items` additionally carries `delegated_to TEXT NOT NULL DEFAULT ''`,
`sort_key REAL NOT NULL DEFAULT 0.0` and `source_item_id TEXT`; `projects`
carries `source_item_id TEXT` (migration `00003_clarify.sql`). There is **no
`energy` and no `time_minutes` column** — those were considered for M4 and
**cut, not deferred**; do not add them back speculatively.

`items` also carries the five M5 scheduling columns, all nullable `TEXT`
(migration `00004_dates.sql`): `defer_date` and `due_date` (`YYYY-MM-DD` local
days), `occurrence_date` (`YYYY-MM-DDTHH:MM` local wall time, no zone, no
seconds, **never a bare date**), `rrule` (canonical `FREQ=…` or `AFTER=…`) and
`series_id`. **`projects` carries none of them** — M5 dates are items only.
Nullable and never empty-string: `''` sorts below every real date and would
silently make every undated item overdue.

- **`series_id` has no `REFERENCES` clause and is excluded from `checkParents`**,
  on exactly the same terms as `source_item_id`: it is a soft grouping key that
  may point at a row in the same batch or at nothing, and a `missing_parent`
  rejection would wedge a whole completion over a bookkeeping field.
- **The store is mode-agnostic and mints nothing.** It never inspects which
  recurrence mode a rule is in, never rolls a series forward, never computes a
  completion interval and never dedupes a series. It stores five strings. The
  mint is client-side, inside the same transaction as the completion.

- **`source_item_id` has no `REFERENCES` clause and is deliberately excluded
  from `checkParents`.** It is a soft provenance breadcrumb recording which
  inbox item a clarify decomposition spawned the row from. A real FK would force
  `checkParents` to validate a *self-referential* parent inside the same push
  batch, and a `missing_parent` rejection would wedge an entire decomposition
  over a cosmetic field. It may dangle; nothing cascades on it.
- **The new columns carry no CHECK constraints.** `domain.ValidateItemDetail`
  and `domain.ValidateItemDates` (via `validateChange` on the sync path, and via
  `../api` on the REST path) are the enforcement — consistent with the rule
  below that a CHECK must never be what catches a bad row. It also keeps each
  migration's Down to plain `DROP COLUMN`s instead of a version-dependent table
  rebuild.

- `updated_at` holds an HLC string (fixed-width, lexically sortable — see
  `../domain/DOX.md`). It **may** be string-compared for last-writer-wins and
  for clock seeding. It is still **not a cursor and must never be `ORDER BY`-ed**
  — `server_seq` is the cursor and the only total order over writes.
- `List` queries order by `created_at, id`. Display order only; `created_at` is
  an HLC too, so this is now genuinely sorted, but nothing downstream may depend
  on it.
- **`ProjectStore.ListItems` is the exception**: it orders by
  `sort_key, created_at, id` — byte-for-byte the same total order as
  `domain.ActionLess` and `web/src/domain/actions.ts`. A project's action order
  is real product state, and the first row under this order is that project's
  derived next action. Changing this ORDER BY without changing all three
  implementations makes two screens disagree about the next action.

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

### Sync engine

**`Changes(ctx, since, limit)`** — the pull feed. Four `WHERE server_seq > ?
ORDER BY server_seq LIMIT ?` queries, one per table, **k-way merged in Go** by
`server_seq`. There is deliberately **no `change_log` table**: the live tables
already are the log (`server_seq` is globally unique and monotone, each id
appears once at its current state, `idx_*_server_seq` exist), and a log would
add a second write per mutation, a pruning policy, and a second copy of the
truth that can drift.
- Tombstones are **always** included — no `deleted_at IS NULL` filter. That is
  the only way a delete propagates.
- `Cursor` is the highest `server_seq` **actually emitted**, never the counter
  value — returning the counter on a truncated page would skip rows.
- `limit` defaults to 500, clamps to 1000. The four selects run in one read
  transaction for a single snapshot.
- `MaxSeq` on the result is the current counter value; the API layer uses
  `since > MaxSeq` to tell a client its cursor is ahead of the server (restore
  from backup) and it should reset to 0.

**`Apply(ctx, []Change)`** — the push merge. One SQLite transaction for the
whole batch; rejections are **not** errors and don't roll back (only I/O or a
real constraint failure does).
- Per-id last-writer-wins by HLC string compare: absent → insert; incoming
  `updated_at` **>** stored → update every column; **==** → `duplicate`, zero
  writes; **<** → `stale`, zero writes. `duplicate`/`stale` doing nothing is
  what makes a re-pushed batch idempotent (counter included).
- The stored-row lookup (`getForSync`) **includes tombstones**. Using the
  tombstone-filtering `Get` would treat a re-sent row for a deleted id as a
  fresh insert (PK violation) and silently drop the tombstone.
- A tombstone is **not special** — `deleted_at` is just another column under
  LWW. Newer edit resurrects; newer delete tombstones; both directions.
  **This is load-bearing, not incidental.** `applyItem` copies the incoming
  `DeletedAt` verbatim on both the `INSERT` and the `UPDATE` path, and `upsert`
  is a pure lexical compare, so a row arriving live at a higher HLC resurrects.
  The client's undo-delete is built directly on it (`undoDelete` in
  `../../web/src/db/mutate.ts`), and `checkParents` accepting a **tombstoned**
  parent is what lets a restored link land before its item does. Do not add a
  "once deleted, always deleted" rule anywhere in `Apply`.
  `../api/sync_convergence_test.go` pins all three.
- **`Apply` never cascades.** A pushed item-tombstone does not touch the item's
  links — the client already tombstoned them locally and pushes them in the
  same batch. A server cascade would broadcast rows nobody asked for.
- Incoming `server_seq` is ignored; every applied row gets a fresh one.
  `created_at` comes from the winning row (the client minted it offline).
- **Required text is bounded as stored, not just as trimmed.** `validateChange`
  runs `storableText` on `items.title`, `projects.title` and `contexts.name` —
  the three columns carrying a `length(col) BETWEEN 1 AND max` CHECK — **on the
  raw incoming value**, in addition to `domain.Validate*`'s trimmed check. The
  two disagree in both directions, and each direction is a real stall:
  - `"Buy milk" + U+0085` is 9 as stored but 8 trimmed. The domain check passes;
    at exactly 500 + a trailing space the CHECK fails.
  - A title of one `U+0000` is 1 rune to `utf8.RuneCountInString` but
    `length()` **0** to SQLite, which truncates TEXT at the first NUL. The
    domain check passes; the CHECK's `>= 1` fails.

  This is what makes the rule below — *a CHECK constraint must never be what
  catches a bad row* — true rather than aspirational. Until it existed a CHECK
  failure inside `Apply`'s **single transaction** was an HTTP 500 that rolled
  back every other row in the push, and the client's loop treats 500 as a
  generic retry: one bad row wedged the whole outbox, reachable with plain
  ASCII. `TestNoRowThatValidateChangePassesCanFailATableCheck` states the
  invariant executably. Add a CHECK to a synced column and you must add the
  matching `storableText`-style gate here in the same change.
- `Apply` does not enforce status transitions (it cannot see the client's prior
  state) — only that the status *value* is recognised. `validateChange`
  rejects an unstorable required-text field, an over-length optional field, an
  unknown status, an unparseable HLC, or an unknown `kind` as `invalid` on
  **that row only**; a CHECK constraint must never be what catches these. For
  `KindItem` it also calls
  `domain.ValidateItemDetail(DelegatedTo, SortKey)` and
  `domain.ValidateItemDates(DeferDate, DueDate, Rrule, SeriesID,
  OccurrenceDate)`, so an over-long `delegated_to`, a non-finite `sort_key`, a
  malformed date, a bare-date `occurrence_date`, a non-canonical or **mixed**
  rule, or a rule with no anchor is a per-row `invalid` here. A malformed date
  or rule is a **normal per-row `invalid`, never a batch 400** — both are JSON
  strings and always decode, unlike the non-finite `sort_key` case.
- **Adding a status is a two-sided change.** The `items.status` and
  `projects.status` CHECKs in `00002_domain.sql` enumerate the same values as
  `domain.Status.Valid()` / `ProjectStatus.Valid()`. A value that `Valid()`
  accepts and the CHECK omits passes `validateChange` and then **500s the whole
  batch on INSERT** — the same mechanism as above, with no per-row rejection to
  soften it. `TestStatusCheckMatchesDomainValid` parses the literals out of
  `sqlite_master` and compares both directions against
  `itemStatusMirror` / `projectStatusMirror`, self-guarding the mirror with a
  near-miss set that must fail `Valid()`.
  **Known and deliberate residual:** an 8th case added to `Valid()`'s `switch`
  and to *neither* the mirror nor the CHECK still passes. Enumerating a Go
  `switch` needs an exported slice that `Valid()` reads, which is production
  code in `../domain` — a package M9 held at zero new production lines. Ruled
  acceptable, because adding a status is not a quiet edit: it requires a
  migration widening the CHECK, a TypeScript port change and a fixture change,
  and the migration is the real gate. **The obligation this leaves:** whoever
  adds a status updates the mirror here and the CHECK in a migration. Recorded
  in `../domain/DOX.md` too, next to the enum.
- **`applyItem` and `applyProject` hand-write their `UPDATE` column lists.**
  Adding a synced column means editing those statements as well as the `*Cols`
  constants — the `INSERT`s pick the column up from the constant automatically,
  the `UPDATE`s do not, and a missed one silently drops that field on every
  merge. `applyItem`'s `UPDATE` carries all five M5 columns;
  `TestApplyItemUpdatesEveryDateColumn` is the guard.
- **Referential integrity**: rows are dependency-sorted
  (`contexts → projects → items → item_contexts`) *and* `checkParents`
  pre-validates each FK against the batch-plus-DB (a tombstoned parent
  satisfies it). A dangling reference is rejected `missing_parent` for that row
  only; the rest of the batch still applies. Deferred FKs alone would fail the
  COMMIT and block the device forever.
- **Deterministic uniqueness collisions** (two offline devices), lower `id`
  wins (UUIDv7 → earliest-created survives, every node computes the same
  answer):
  - **Context name** — the higher-id context is stored tombstoned; then any
    live `item_contexts` row pointing at a **tombstoned** context whose name is
    held by a **live** context is redirected to that live context
    (`repointContextLinks` at resolution time for links already present,
    `liveNameWinnerFor` on apply for links arriving later or in the same
    batch). The rule is broader than "collision loser": it also fixes the
    ordinary delete-`@home`-then-recreate-`@home` case, keeping the item tagged.
    Without it a name race silently un-tags items — this is the one place the
    engine does more than pure row LWW, and it earns it.
  - **`item_contexts` pair** — the higher-id link row is stored **tombstoned**,
    the lower stays live. Both rows exist and appear in the feed, so every
    device converges. The partial unique index must never fire.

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
- `completed_at` is maintained by the store, not by callers: stamped from the
  process clock (`db.clock.Now().String()`, an HLC) when an item or project
  enters `done`, cleared when it leaves. Re-saving an already-`done` row does
  not move it.
- `contexts.name` is unique case-insensitively among **live** rows only
  (`CREATE UNIQUE INDEX ... ON contexts (lower(name)) WHERE deleted_at IS NULL`),
  enforced in code as `ErrDuplicateContext`, which wraps `domain.ErrValidation`
  so `../api` maps it to 422. Soft-deleting a context frees its name for reuse.
- `idx_items_project_next` — a partial index on `items (project_id, sort_key)`
  `WHERE deleted_at IS NULL AND status = 'next_action'`: the covering index for
  "this project's live next actions in leader order", which is the query behind
  the derived next action and the stalled-project flag.
- Status transitions are **not** enforced here. `../api` checks
  `domain.CanTransitionTo` before calling `Update`.

## Verification
- `go test ./internal/store/` against a real temp-file SQLite database — covers
  migration application, pragma state, idempotent re-open, CRUD, filters, the
  global `server_seq` interleave across all four synced tables, and the
  soft-delete cascades. The store opens with an injected fake-wall clock
  (`WithClock`) so HLCs are deterministic.
- `clarify_test.go` covers migration 00003 in both directions and must keep
  asserting: Up adds exactly the four columns and the index and **no** `energy`
  or `time_minutes`; Down succeeds and leaves the `items` **and**
  `item_contexts` row counts unchanged (the guard against a rebuild-and-cascade);
  Up leaves every pre-existing row's `created_at`, `updated_at`, `deleted_at`
  and `server_seq` byte-identical and `counters.server_seq` unmoved. It also
  covers the new columns round-tripping through `Create`/`Get`/`Update`,
  `ListItems` ordering agreeing with `domain.ActionLess`, `source_item_id`
  accepting a dangling id and surviving its source's tombstone untouched, and
  `Apply` updating all three new columns, rejecting an over-long
  `delegated_to` / non-finite `sort_key` per row, and **not** treating
  `source_item_id` as a parent. **Its 00003 down tests use `downTo(t, db, 2)`**
  (see the migration-Down trap above) and must keep asserting both the `items`
  **and** `item_contexts` row counts after the Down — the anti-cascade guard.
- `dates_test.go` covers migration 00004 in both directions and must keep
  asserting: Up adds exactly the five columns as nullable `TEXT` with no default
  and **no `recurrence_mode`**, `projects` gains none of them, and the **index
  set is unchanged**; the five `DROP COLUMN`s succeed in a permuted order (the
  no-ordering-constraint claim — `TestMigration00004DownOrderIsNotLoadBearing`
  keeps a raw permuted DROP, kept alongside the `downTo(t, db, 3)`-converted
  tests because it asserts a different claim); Up leaves every pre-existing row's
  `created_at`, `updated_at`, `deleted_at` and `server_seq` byte-identical and
  `counters.server_seq` unmoved; no CHECK references any of the five. It also
  covers the five round-tripping through `Create`/`Get`/`Update` in **both rule
  grammars**, `ClearRRule` leaving `series_id` and `occurrence_date` intact,
  `ItemFilter` still having no date field, `series_id` accepting a dangling id,
  and `Apply` updating all five, rejecting a malformed date / bare-date
  occurrence / malformed rule in either grammar / mixed grammar / rule-without-
  anchor as a per-row `invalid`, **not** treating `series_id` as a parent, and
  writing **exactly one row** for a completed recurring instance in either mode
  (the store never mints).
- Tombstone durability is asserted with raw SQL (row still present,
  `deleted_at` non-NULL, `server_seq` bumped) for items, projects, and
  contexts. Swapping any `SoftDelete` for a hard `DELETE` must fail the suite —
  that is the check keeping M2's pull cursor honest.
- `sync_test.go` covers the feed (all four kinds, tombstones, cursor advance,
  paging, k-way merge across kinds, the 500 default / 1000 clamp), and `Apply`
  (fresh seq per row, newer-HLC-wins, stale/duplicate no-ops, idempotent
  re-push with the counter unchanged, resurrect, insert-shaped row for a
  tombstoned id, dependency ordering, `missing_parent` isolation, both
  collision resolvers, single-transaction rollback, clock-drift rejection, and
  `MaxHLC` seeding across a simulated restart including the empty-DB zero case).
  It also covers the restore/reset server half:
  `TestRestoredBackupServesResetToAnAheadClient` (a real `VacuumInto` copy
  served by a second rig replies `reset:true, cursor:0` to `?since=<ahead>` and
  the re-pull still carries the tombstone),
  `TestResetIsFalseWhenCursorEqualsMaxSeq` (the boundary), and
  `TestRestoredBackupKeepsTheServerNodeID` (a `VacuumInto` copy carries
  `meta['node_id']` and the `MaxHLC` floor, so a restored server is not a fresh
  sync node).
- `backup_test.go` covers `VacuumInto` (never creates `node_id`, never writes
  the source, refuses an existing destination, creates the dest dir, deletes its
  own partial on failure but leaves a pre-existing file untouched, stays
  internally consistent under a concurrent writer, and a same-name race yields
  exactly one winner) and `snapshotBeforeMigrate` (the version window and size
  guard, fresh/at-head/non-goose all skipped, and a snapshot failure aborting
  `Open` **and** the migration).
- `sync_apply_test.go` owns the storage-shape invariant:
  `TestSqliteTextLenMatchesSqliteLength` (differential — `sqliteTextLen` vs a
  real `SELECT length(?)` over ASCII, astral, NUL-only, NUL-in-the-middle and
  trailing-space cases), `TestNoRowThatValidateChangePassesCanFailATableCheck`
  (ten title shapes × items and projects, ten name shapes × contexts; `Apply`
  must return a **nil error** and the row must be either applied or rejected
  `invalid` — never a raw constraint failure), and
  `TestStatusCheckMatchesDomainValid`. Do not weaken the nil-error assertion to
  "an error is fine": a returned error *is* the 500.
- `migrate_test.go` owns `downTo` / `downToErr` and
  `TestDownToReachesTheRequestedVersion` (lands exactly at target, no-op at
  target, loud on a too-high target).

## Feature Map
- **Database lifecycle** — open, configure, migrate the SQLite file, and build
  the process HLC clock (node id + max-HLC seed). Start: `store.go`. Files:
  `migrations/`.
- **Backup and pre-migration snapshot** — `VacuumInto`, a consistent compacted
  WAL-free copy of the file taken through a read-only handle (never `Open`,
  never a source write); plus the always-on `VACUUM INTO` snapshot before any
  pending migration, size-guarded and abort-on-failure. Start: `backup.go`.
  Files: `store.go`. The `gtdd backup` CLI wrapper is in `../../cmd/gtdd`.
- **Change counter** — the global, transactional `server_seq` that orders every
  write and drives the sync cursor. Start: `seq.go`. Files:
  `migrations/00002_domain.sql`.
- **Sync change feed** — the paged, k-way-merged pull feed over all four synced
  tables, tombstones included. Start: `sync.go`.
- **Sync merge-apply** — folds a client's pushed rows in under HLC
  last-writer-wins: tombstone-inclusive lookup, FK pre-validation, deterministic
  collision resolution, one transaction. Start: `sync_apply.go`. Files:
  `sync.go`.
- **Storage-shape gate** — `validateChange`'s guarantee that no row it passes
  can fail a table CHECK, so a single bad push can never 500 and roll back the
  whole batch: `sqliteTextLen` reproduces SQLite's NUL-truncated `length()`, and
  `storableText` bounds required text as stored. Start: `sync_apply.go`. Files:
  `migrations/00002_domain.sql`. The client half is
  `../../web/src/domain/validate.ts`.
- **Item persistence** — item CRUD, status/project filters, the M4 detail
  columns (`delegated_to`, `sort_key`, `source_item_id`), the M5 scheduling
  columns (`defer_date`, `due_date`, `rrule`, `series_id`, `occurrence_date`)
  with their three clear flags, and the soft-delete cascade onto context links.
  Start: `items.go`. Files: `migrations/00004_dates.sql`.
- **Project persistence** — project CRUD plus the child-item listing in
  next-action order (`sort_key, created_at, id`) and the delete-nulls-children
  cascade. Start: `projects.go`.
- **Context persistence** — context CRUD with case-insensitive unique live
  names. Start: `contexts.go`.
- **Item/context links** — idempotent link, tombstoning unlink, and the live
  contexts for an item. Start: `item_contexts.go`.

## Child DOX Index
- (none)
