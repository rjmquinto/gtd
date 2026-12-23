# internal/gtd/store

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
- `backup.go` — the `WithMigrationSnapshot(dir, maxBytes)` option,
  `(*DB).MigrationSnapshotPath()` and `snapshotBeforeMigrate`. The copy itself
  — `VacuumInto` / `VacuumIntoDB` — and `BackupTimeFormat` moved to
  `../../platform/sqlitex` in M28, unchanged. See "Backup and snapshots" below.
- `migrations/*.sql` — goose migration files, embedded via `//go:embed`. Applied
  in order on every `Open`; must be idempotent to re-run (goose's version row is
  the guard — `00005` cannot re-run at all, because its Up drops the column it
  reads).
- `seq.go` — `(*DB).withTx` and `nextSeq`: the transaction helper and the global
  change counter every write funnels through.
- `sync.go` — `Kind`, the `Change` tagged union, `(*DB).Changes` (the paged
  change feed), `MaxHLC`, `Clock()`, and the k-way merge over the five tables.
- `sync_apply.go` — `(*DB).Apply`: the merge-apply that folds a client's pushed
  rows into the store under last-writer-wins, plus the collision resolvers and
  `validateChange`. `sqliteTextLen(s)` mirrors SQLite's `length(X)` for TEXT —
  the rune count of the prefix **before the first `U+0000`** — and
  `storableText(field, v, max)` is the storage-shape gate built on it. See
  "Required text is bounded as stored" under Sync engine.
- `pinned.go` (M38) — `ValidatePin(pinAt *string, pinned bool)`: the pin
  marker is (nil, false), or a `pin_at` string `hlc.ParseHLC` accepts and
  whose `String()` is the same bytes with `pinned` either way. It
  lives here, not in `../domain`, because that package may not import
  `internal/platform/hlc`. `validateChange` calls it; a failure wraps
  `domain.ErrValidation`. `PinMarkerNewer(a, b)` is the marker's merge
  rule: the greater `pin_at` wins, nil lowest. `foldPinAt` rejects a
  synced `pin_at` more than the clock's max drift ahead of the server's
  wall clock (it is `clock.Update(pin_at)`), since such a marker would
  outrank every later pin or unpin: a per-row `invalid` in `one`, checked
  **after** the `updated_at` drift check so a fast device clock (`pin_at`
  == `updated_at`) is still `clock_drift` and the client shows its clock
  warning. An accepted `pin_at` is folded into the clock like `updated_at`.
- **REST never sets `pin_at` by value.** `ItemStore.Create` stores
  `pin_at` = its own `now` HLC when `Pinned`, else nil, ignoring any
  caller `PinAt`; `ItemStore.Update` with `ItemPatch.Pinned` stamps
  `pin_at` = that Update's `now` (the HLC it stamps `updated_at` with),
  inside its transaction. The server clock has folded in every synced
  `updated_at` and `pin_at`, so a REST pin or unpin is always newer than
  every stored marker and wins the merge; no forward-only check is needed.
  Only sync carries a client HLC.
- `templates.go` (M23) — `projectTemplateCols` and `scanProjectTemplate`, the
  column list and scanner the feed and `Apply` share. There is **no
  `TemplateStore`**: templates have no REST CRUD and are written only through
  `Apply`.
- `items.go`, `projects.go`, `contexts.go`, `item_contexts.go` — one store type
  per entity (`ItemStore`, `ProjectStore`, `ContextStore`, `ItemContextStore`),
  each with `NewXStore(db)` and `Create` / `Get` / `List` / `Update` /
  `SoftDelete` (or `Link` / `Unlink` / `ListForItem` for the join table), plus
  the `ItemFilter` / `ProjectFilter` and `ItemPatch` / `ProjectPatch` /
  `ContextPatch` argument structs. `ItemPatch` carries the five scheduling
  columns plus **four** clear flags — `ClearDeferDate`, `ClearRRule`,
  `ClearOccurrenceDate`, `ClearOccurrenceMinutes` — and M38's `Pinned`
  (pin or unpin, server-stamped). Each clear flag exists for the
  same reason: the state is settable, and a state the UI can enter must be one it
  can leave. There is deliberately **no `ClearSeriesID`**: clearing a rule or an
  anchor leaves series membership as provenance, and `ValidateItemDates`
  constrains only the forward direction (rule ⇒ anchor). **`ItemFilter` has no
  date field** — the server never filters by date, series, mode or length
  (`TestItemFilterStillHasNoDateFields` scans for a length or duration field
  too).
- `notes.go` (M26) — the notes hand-off ledger, `note_exports`:
  `PendingReferences`, `AbandonStaleNoteExports`, `BeginNoteExport`,
  `FinishNoteExport` (the conditional tombstone, one transaction) and
  `NoteExportFor`. The table is **server-only and unsynced**, like `account`
  and `tokens`: no `server_seq`, never in the feed. Its caller is
  `../notes`, which owns the invariants.
- **Legacy, frozen: the `account` and `tokens` tables** (`00002`). Since M28
  the account and the device tokens live in the shared `auth.db`
  (`../../platform/auth` owns that schema). These two tables are read once, by
  `auth.ImportLegacy` on the first 1.22 start, and never written again; they
  stay so a rollback to 1.21 still starts. A later release drops them — the
  first migration since `00005` that changes data, so it needs its own design.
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
  row (a **schema-only** migration must never look like a change event, or
  every device re-pulls its whole mirror). **`ALTER TABLE ... DROP COLUMN` is
  not the forbidden rebuild**: it never drops the table and never fires an FK
  action. SQLite refuses it on a PK, UNIQUE, indexed, CHECK-, partial-index-,
  generated- or FK-referenced column, so a column can only be dropped this way
  if none of those applies — check before relying on it. *(Flagged during M17:
  the CHECK-constrained case in this list is empirically **false** against
  this project's actual driver, `modernc.org/sqlite` — tested directly, a
  CHECK-constrained column drops cleanly. The other cases (PK, UNIQUE, indexed,
  partial-index, generated, FK-referenced) are unverified against this driver
  and this note does not vouch for them either way; this predates M17 and
  fixing it fully is out of that milestone's scope.)* Every migration that
  adds or drops a column carries the anti-cascade test: `items` **and**
  `item_contexts` row counts unchanged across Up **and** Down.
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
  (`due_date` no longer exists at head — `00005` dropped it — so
  `TestMigration00004DownOrderIsNotLoadBearing`'s raw permutation covers the
  remaining four.)
- **`00005_retire_due_date.sql` is the first migration that changes data, and
  it is irreversible.** It **migrates before it drops**: every row with a
  `due_date` and no `occurrence_date` gets `occurrence_date = due_date ||
  'T00:00'` — every such row, `done`, `trash` and tombstoned included, because a
  row skipped here loses its value the moment the column goes — and only then
  `ALTER TABLE items DROP COLUMN due_date`. A row that already had an
  `occurrence_date` keeps it and loses its due date; that is the one value the
  migration cannot preserve. Five statements, one goose transaction (the
  counter and the row seqs must commit together):
  1. Stage the matching ids with `row_number() OVER (ORDER BY id)` in a
     **`TEMP TABLE`, not a CTE** — a CTE may be re-evaluated mid-`UPDATE`, when
     already-updated rows no longer match and every later ordinal shifts.
  2. `UPDATE` the rows: carry the value across and give each its **own**
     `server_seq` = *counter* + *ordinal*. **`updated_at`, `created_at`,
     `deleted_at` and `status` are not in the `SET` list.**
  3. Raise the counter: `max(value, MAX(items.server_seq))` — self-correcting,
     and a no-op when nothing matched.
  4. `DROP TABLE` the temp table. 5. `DROP COLUMN due_date`.

  **Both halves of step 2 are load-bearing, in opposite directions:**
  - **A fresh `server_seq`, or no client ever sees the change.** The feed is
    `WHERE server_seq > ?`; a migrated row left at its old seq is invisible to
    every client whose cursor is past it — which is all of them.
  - **The old `updated_at`, or the migration beats every concurrent offline
    edit.** A migration cannot mint an HLC (HLCs come from the process `Clock`,
    not SQL), and a bumped one would win LWW against a device that renamed that
    task offline before the deploy — and `applyItem`'s `UPDATE` is **whole-row**,
    so the rename would be silently lost. Left alone, that device's push wins
    instead and the row simply ends with no date. See "Sync engine" for the
    same-HLC window this creates and how it closes.

  **The block comes from the counter, never from `MAX(items.server_seq)`.**
  This is the trap in this file, and it is the "simplification" someone will
  want to make. The counter is global across all four synced tables, so it sits
  **above** the items maximum whenever the last write touched a project, a
  context or a link — the everyday case. A block based on the items maximum then
  lands *at or below* seqs already issued, i.e. behind the cursor of every fully
  synced client, and the migrated rows never reach them. It survived the whole
  suite until the review caught it; `TestMigration00005GivesEachMigratedRowItsOwnServerSeq`
  and `TestConvergeMigratedRowReachesAClientAtAnOldCursor` now fail on exactly
  that mutation, because their fixtures put a project write above the items.

  **It is self-neutralising and was kept on purpose.** With nothing to migrate,
  the temp table is empty, the `UPDATE` touches nothing, the counter statement is
  a no-op — no row rewritten, no seq moved, no change event
  (`TestMigration00005DoesNotTouchTheCounterWhenNothingMigrates`). The user
  reported zero production rows with a `due_date`; the migrating `UPDATE` stays
  anyway, because the migration outlives that claim — it also runs against the
  dev database, every pre-M10 backup, and the restore drill (M-13), whose whole
  shape is "run the current binary against an older file". **Rejected, so it is
  not re-proposed:** a bare `DROP COLUMN` plus a `RAISE(ABORT)` guard refusing a
  non-empty column. It turns "an old backup is restored" into "the server will
  not boot", and under `compose.yml`'s `restart: unless-stopped` that is a silent
  crash loop — trading silent data loss for a silent outage.

  **The Down restores the shape, not the data**: `ADD COLUMN due_date TEXT`, NULL
  on every row, and the migrated `occurrence_date` values are not undone (the
  Down cannot tell them from typed ones). Down-then-Up is stable — the second Up
  matches nothing. The only recovery is a file restore, which is why the deploy
  runbook in `../../../docs/operations.md` requires a `gtdd backup` and a pre-flight
  count taken **against the old build** (after the deploy the wire has no
  `due_date` key and the count reads zero vacuously).
- **`00007_project_note.sql` (M20) is one `ALTER TABLE projects ADD COLUMN
  note TEXT NOT NULL DEFAULT ''` and one `DROP COLUMN` back.** It is additive
  and reversible like `00006`, with no index, no CHECK and no data change. The
  bound is `domain.ValidateProject`'s, applied through `validateChange`.
  Existing rows get `''` with `server_seq` and `updated_at` untouched. `note`
  sits after `outcome` in `projectCols`, the Create INSERT, `Update`'s SET,
  `applyProject`'s INSERT and UPDATE, and `scanProject`. **Bump
  `headSchemaVersion` in `project_note_test.go` with every new migration**,
  because the backup tests compare against it.
- **`00008_project_templates.sql` (M23) creates one new STRICT table,
  `project_templates`, and its `server_seq` index.** It touches no existing
  row, so no `server_seq` or `updated_at` moves and the counter is unchanged.
  It has **no CHECK and no REFERENCES**. `domain.ValidateProjectTemplate`
  (through `validateChange`) is the only gate, and with no length CHECK on
  `name` there is no `storableText` gate to keep in step. `actions` is
  `TEXT NOT NULL DEFAULT '[]'`, the client's JSON array kept verbatim. Its
  context ids are soft references, like `series_id`. The Down drops the index
  and then the table, so it **discards every template**. Nothing references
  the table, so no FK action fires and no other table loses a row.
  **It adds an index, so an index-set test must measure at its own migration,
  not at head.** The `00004`, `00005` and `00006` "adds no index" tests now
  `downTo` their own version before taking the "after" set; before M23 they
  compared head against N−1, which a later index-adding migration breaks.
- **`00006_occurrence_minutes.sql` is one `ALTER TABLE items ADD COLUMN
  occurrence_minutes INTEGER` and one `DROP COLUMN` back** — nullable, no
  default, **no index, no CHECK, no data change**. It is the anti-`00005`: purely
  additive, trivially reversible, and self-neutralising, so the deploy runbook
  needs no pre-flight count and no ordering rule. The implicit NULL default
  leaves `server_seq`, `updated_at`, `created_at` and `deleted_at` untouched on
  every existing row, so no device re-pulls its mirror.
  - **The absence of a CHECK matches the four existing scheduling columns'
    precedent, and this is the one thing to know about the file.** A CHECK here
    would turn a slipped value into a raw SQLite constraint error inside
    `Apply`'s single transaction — a 500 and a whole-batch rollback — which is
    the exact failure mode `validateChange` exists to replace with a clean,
    per-row rejection. `TestOccurrenceMinutesHasNoCheckConstraint` and
    `TestDateColumnsHaveNoCheckConstraints` both guard it. Do not "tighten" the
    column with a `BETWEEN 1 AND 1439`. *(An earlier draft of this section
    additionally claimed SQLite refuses `DROP COLUMN` on a CHECK-constrained
    column. Tested directly against this project's actual driver,
    `modernc.org/sqlite` — it does not; the column and its constraint drop
    cleanly. That claim is removed; the decision stands on the reason above
    alone. A related, broader claim about `DROP COLUMN` restrictions already
    existed above in this file before M17 — see the note added there.)*
  - **It is INTEGER, and `items` is `STRICT`**, so the column accepts only
    INTEGER or NULL. That is why `domain.Item.OccurrenceMinutes` is `*int` and
    never a float: a fractional value can never reach storage, because the JSON
    decode fails first — see the blast-radius note under "Sync engine".
- **`00010_pin_marker.sql` (M38) adds two columns to `items` — `pin_at TEXT`
  (nullable, no default) and `pinned INTEGER NOT NULL DEFAULT 0` — and drops
  both back**, in `00006`'s style: **no index, no CHECK, no data change**, so
  no row's `server_seq` or `updated_at` moves and no device re-pulls. The
  pair is the item's pin marker: `pin_at` is the HLC of its last pin or
  unpin, `pinned` which it was, both stored verbatim; `ValidatePin` is the
  only gate. **The server enforces neither "one pin" nor "only in Next"**:
  two devices may each push a pin offline, and the client resolves both
  rules at read time (the newest marker wins), so a server-side rule would
  only add a rejection that could wedge a row. `pin_at, pinned` sit after
  `occurrence_minutes` in `itemCols` and in all six hand-written places.
- **The pin marker merges as a register, apart from the row's LWW.** In
  `upsert`: a winning item row never lowers the stored marker (a stale copy
  from a device that edited offline before it saw an unpin, a device that
  never saw the pin, or an older client that sends no pin keys, which
  decode as nil) — `applyItem` gets the stored marker instead. A **stale**
  or **duplicate** row whose marker is newer still lands it:
  `adoptPinMarker` writes just `pin_at`, `pinned` and a fresh `server_seq`
  onto the stored row (its `updated_at` stays), and the rejection carries
  the merged row back. The applied echo and the feed always carry the
  merged row. The client applies the same rule on pull.
- **Every migration shifts every single-`goose.Down` test by one step.**
  `goose.Down` reverts exactly one migration, so a test that Downs once to reach
  schema *N* silently starts testing *N+1* the moment a new migration lands —
  and it keeps passing, which is what makes it dangerous. **The fix is in
  place**: `downTo(t, db, target)` in `migrate_test.go` loops `goose.Down` until
  `goose.GetDBVersion` reports `target`, failing on any error, and **`downToErr`
  (its T-free core) rejects a `target` above the current version** rather than
  no-op'ing — a wrong target must be loud. Every down test is on it
  (`downTo(…, 2)` for 00003, `downTo(…, 3)` for 00004, `downTo(…, 4)` for
  00005), so a new migration needs no per-test audit — just the right `target`.
  Do not add a hand-counted `goose.Down` chain again. A `downTo(…, 3)`-then-Up
  test now replays **two** migrations on the way back, so its fixture must be
  deliberately free of anything a later migration transforms
  (`TestMigration00004PreservesExistingRows` is due-date-free on purpose).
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
- **`sqlitex.VacuumInto(ctx, src, dst)` never calls `Open`.** `Open` writes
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
  `MAX(updated_at)` across the five synced tables; (3)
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
Every **synced** row (`items`, `projects`, `contexts`, `item_contexts` and,
since M23, `project_templates`) carries
`id` (UUIDv7 TEXT), `created_at`, `updated_at`, `deleted_at` (NULL = live), and
`server_seq` (INTEGER). The legacy `account` and `tokens` tables are
server-local and deliberately carry none of these.

`items` additionally carries `delegated_to TEXT NOT NULL DEFAULT ''`,
`sort_key REAL NOT NULL DEFAULT 0.0` and `source_item_id TEXT`; `projects`
carries `source_item_id TEXT` (migration `00003_clarify.sql`). There is **no
`energy` and no `time_minutes` column** — those were considered for M4 and
**cut, not deferred**; do not add them back speculatively.

`items` also carries **five** scheduling columns, all nullable — four `TEXT`
(migration `00004_dates.sql`; `00005` dropped a fifth TEXT column, `due_date`)
and one `INTEGER` (`00006_occurrence_minutes.sql`):
`defer_date` (`YYYY-MM-DD` local day), `occurrence_date` (`YYYY-MM-DDTHH:MM`
local wall time, no zone, no seconds, **never a bare date**), `rrule`
(canonical `FREQ=…` or `AFTER=…`), `series_id`, and `occurrence_minutes` (the
occurrence's **length** in whole minutes, `0 < n < 1440`). An `occurrence_date`
with no `rrule` is a **one-off**; with one it is a series anchor.
An `occurrence_minutes` with no `occurrence_date` is legal and **inert** — the
`series_id` precedent, not the `rrule` one; the reasoning and the
undeletable-row hazard it avoids are in `../domain/DOX.md`. **`projects`
carries none of them** — dates are items only. The four TEXT columns are
nullable and never
empty-string: `''` sorts below every real date, so an undated row would sort as
the earliest-dated one.

- **`occurrence_minutes` stores a LENGTH, never an end datetime**, and the store
  must not grow a derived end column, an index on it, or any arithmetic over it.
  It exists as a duration precisely so that no partial write of
  `occurrence_date` can leave a row this layer would reject — the full argument
  is in `../domain/DOX.md`.

- **`series_id` has no `REFERENCES` clause and is excluded from `checkParents`**,
  on exactly the same terms as `source_item_id`: it is a soft grouping key that
  may point at a row in the same batch or at nothing, and a `missing_parent`
  rejection would wedge a whole completion over a bookkeeping field.
- **The store is mode-agnostic and mints nothing.** It never inspects which
  recurrence mode a rule is in, never rolls a series forward, never computes a
  completion interval and never dedupes a series. It stores four strings. The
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
  `domain.ActionLess` and `web/gtd/src/domain/actions.ts`. A project's action order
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
- The counter is global across all five synced tables, so `server_seq` totally
  orders every write in the database — that is what makes a single cursor work.
- **Every row a write touches gets its own fresh `server_seq`**, including
  cascaded rows. A cascade that reuses one seq for several rows, or leaves a
  touched row's seq alone, silently hides those rows from the next pull.
- **Anything that assigns seqs without `nextSeq` must reserve its block above
  the counter and then raise the counter past it** — never base the block on
  one table's `MAX(server_seq)`, which can sit below the counter. Only migration
  `00005` does this today; see "Database".

### Sync engine

**`Changes(ctx, since, limit)`** — the pull feed. Five `WHERE server_seq > ?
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
- `limit` defaults to 500, clamps to 1000. The five selects run in one read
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
- **Migration `00005` is the one controlled place where two different row
  contents carry the same HLC** — the server's migrated row versus a stale
  client's pre-migration copy. It converges through existing machinery, not new
  code: a stale client pushing its copy back gets `duplicate` with the
  **server's** row attached (`rejectWithStored`), which the client's loop adopts;
  a client that has not pushed adopts the migrated row on its next pull, because
  a local row only wins when **strictly** newer. A client with a **strictly
  newer** pending edit wins whole-row and the row ends with no date — the
  accepted cost of not bumping `updated_at`, and why the runbook says sync every
  device first when the pre-flight count is non-zero. Pinned by
  `TestConvergeMigratedRowReachesAClientAtAnOldCursor`,
  `TestConvergeStaleClientPushesTheOldRowAndAdoptsTheMigratedOne` and
  `TestConvergeAPendingOfflineEditBeatsTheMigration` in
  `../api/retire_due_date_convergence_test.go`. Do not add a second such
  migration without the same analysis.
- The stored-row lookup (`getForSync`) **includes tombstones**. Using the
  tombstone-filtering `Get` would treat a re-sent row for a deleted id as a
  fresh insert (PK violation) and silently drop the tombstone.
- A tombstone is **not special** — `deleted_at` is just another column under
  LWW. Newer edit resurrects; newer delete tombstones; both directions.
  **This is load-bearing, not incidental.** `applyItem` copies the incoming
  `DeletedAt` verbatim on both the `INSERT` and the `UPDATE` path, and `upsert`
  is a pure lexical compare, so a row arriving live at a higher HLC resurrects.
  The client's undo-delete is built directly on it (`undoDelete` in
  `../../../web/gtd/src/db/mutate.ts`), and `checkParents` accepting a **tombstoned**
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
  `domain.ValidateItemDates(DeferDate, Rrule, SeriesID, OccurrenceDate, OccurrenceMinutes)`,
  so an
  over-long `delegated_to`, a non-finite `sort_key`, a malformed date, a
  bare-date `occurrence_date`, a non-canonical or **mixed** rule, a rule with
  no anchor, or an **out-of-range `occurrence_minutes`** is a per-row `invalid`
  here (`TestApplyRejectsAnOutOfRangeOccurrenceMinutes`), and so is a
  pin marker that is not (nil, false) or (canonical HLC, either)
  (`ValidatePin`, M38). A malformed date or
  rule is a **normal
  per-row `invalid`, never a batch 400** — both are JSON strings and always
  decode, unlike the non-finite `sort_key` case.
  - **`occurrence_minutes` is the second field with `sort_key`'s blast radius,
    and the only other numeric one.** An *out-of-range* integer decodes and is a
    per-row `invalid`; a **non-integer** (`90.5`, `"90"`, `1e400`) fails
    `json.Unmarshal` into `*int` before any per-row path runs, which is a
    **400 for the whole batch** — stall mechanism 2, the entire outbox, not one
    row. It is unreachable from the real client by construction (the value is
    computed with integer arithmetic over two-digit substrings, then bounded by
    `checkOccurrenceMinutes`, then re-asserted by `assertStorable` in
    `writeOp`), exactly as `finiteKey()` closes `sort_key`. **That client-side
    guard is load-bearing; do not simplify it away**, and do not "fix" this by
    decoding into a float here — that trades a guarded impossibility for an
    unguarded rounding question. `../api/occurrence_minutes_test.go`'s
    `TestCreateItemRejectsANonIntegerOccurrenceMinutes` states the boundary
    executably.
  - A **retired** key a stale
  client still sends (`due_date`, and `energy`/`time_minutes` before it) never
  reaches this function: `json.Unmarshal` drops it, there being no
  `DisallowUnknownFields`, and the row applies normally
  (`TestApplyAcceptsARowCarryingAStrayDueDateKey`). Rejecting it would be an
  `invalid` that never clears — and, since this gate runs before `deleted_at`
  is read, a row that can never be deleted either.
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
- **`applyItem` and `applyProject` (and `ItemStore.Create` / `Update`)
  hand-write their column lists — a hazard class, not a one-off.** The
  `INSERT`s take their column names from the `*Cols` constants but hand-count
  their `?` placeholders and argument lists; the `UPDATE ... SET` lists and
  `scanItem`'s bindings are entirely by hand. Both directions fail:
  - **Adding** a column and missing a list silently drops that field on every
    merge.
  - **Removing** a column and leaving its name in a list is a SQL error inside
    `Apply`'s single transaction — an HTTP **500**, the whole batch rolled back,
    and the client's 5xx backoff retrying the same doomed batch forever (stall
    mechanism 3, reachable by *any* push, not a crafted row). This is what M10's
    `due_date` removal risked.
  So any column change edits `itemCols`, the `Create` and `Apply` `INSERT`
  placeholders and args, both `UPDATE` lists and `scanItem` in one change —
  **six places**, and M17's `occurrence_minutes` is the worked example of all
  six moving together.
  `applyItem`'s `UPDATE` carries all **five** scheduling columns;
  `TestApplyItemUpdatesEveryDateColumn` is the guard and its **nil-error**
  assertion is the point — a returned error *is* the 500. It also asserts the
  change feed emits the field, which is what catches a missed `scanItem`
  binding (the silent-drop direction).
  `../api/retire_due_date_scan_test.go` (`TestNoDueDateAnywhereInGo`) keeps the
  retired name out of every non-test `.go`/`.sql` file except `00004` and
  `00005`.
- **Referential integrity**: rows are dependency-sorted
  (`contexts → projects → items → item_contexts → project_templates`, the last
  having no parent) *and* `checkParents`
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
- `ProjectStore.SoftDelete` deletes the project's child items too (M24; until
  then it detached them). It tombstones every live child, whatever its status,
  and each child's live `item_contexts` rows (via `tombstoneItemLinks`), one
  fresh `server_seq` each. Already-tombstoned children are left completely
  untouched — no seq bump — so a cascade never resurrects or re-broadcasts a
  dead row. The client's `deleteProject` writes the same set; the server never
  cascades on sync, so a child added offline elsewhere survives, pointing at the
  tombstoned project.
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
- `go test ./internal/gtd/store/` against a real temp-file SQLite database — covers
  migration application, pragma state, idempotent re-open, CRUD, filters, the
  global `server_seq` interleave across the synced tables, and the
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
  covers the surviving columns round-tripping through `Create`/`Get`/
  `Update` in **both rule grammars** (`TestItemUpdateWritesAllFiveColumns` —
  renamed from `…AllFourColumns` when M17 added the fifth),
  `ClearRRule` leaving `series_id` and `occurrence_date` intact,
  `TestItemPatchClearsOccurrenceDate` (NULLs the anchor, leaves `rrule` and
  `series_id` untouched, one fresh `server_seq`), `TestItemPatchHasNoDueDateFields`
  (reflection: no `DueDate`/`ClearDueDate`, `ClearOccurrenceDate` present),
  `ItemFilter` still having no date field, `series_id` accepting a dangling id,
  and `Apply` updating all **five** with a **nil error**, rejecting a malformed
  date / bare-date occurrence / malformed rule in either grammar / mixed grammar
  / rule-without-anchor as a per-row `invalid`, **not** treating `series_id` as
  a parent, and writing **exactly one row** for a completed recurring instance
  in either mode (the store never mints).
- `project_note_test.go` covers migration `00007` (Up backfills `''` with the
  sync columns and the counter unchanged, and Down keeps every row), the
  store's round trip, and `Apply` carrying, defaulting and bounding `note`.
- `pin_test.go` covers migration `00010` (`pin_at` nullable TEXT with no
  default, `pinned` INTEGER NOT NULL DEFAULT 0, no CHECK, no index change,
  rows and counter untouched, Down-then-Up stable), `Create` / `Update`
  server-stamping the marker (`TestItemStoreServerStampsThePinMarker`),
  `Apply` storing a pin and an unpin marker, and a
  malformed pair as a per-row `invalid` (`TestPinMarkerRejectsMalformed`).
  The register merge is covered end to end in `../api/pin_test.go`
  (`TestAWinningRowNeverLowersThePinMarker`,
  `TestAStaleRowStillLandsANewerPinMarker`).
- `occurrence_minutes_test.go` covers migration `00006` and the fifth column. It
  must keep asserting: Up adds exactly that column as nullable **INTEGER** with
  no default, `projects` gains nothing, and **no column named
  `occurrence_end` / `occurrence_end_time` / `duration` ever appears** (the
  design's rejected alternatives, pinned so a later milestone does not quietly
  switch storage shapes); the index set is unchanged across the Down; **no CHECK
  references the column** (the guard that keeps the Down possible at all); Up
  leaving every pre-existing row's `created_at`, `updated_at`, `deleted_at`,
  `status` and `server_seq` byte-identical with `counters.server_seq` unmoved and
  the new column NULL everywhere; the anti-cascade `items` **and**
  `item_contexts` row counts across **both** Up and Down; Down-then-Up stable
  with the column NULL again; a `Create`→`Get`→`Update`→`Get` round trip (the
  `scanItem`-binding guard); `ClearOccurrenceMinutes` NULLing it while leaving
  `rrule` / `series_id` / `occurrence_date` untouched with one fresh
  `server_seq`; an out-of-range value a per-row `invalid` with the rest of the
  batch **applied** and nothing stored; a value with **no** `occurrence_date`
  **applied** and stored (the orphan rule); and a row whose field is simply unset
  applying with the column NULL and every other column intact (the pre-M17-client
  case). Its down tests use **`downTo(t, db, 5)`**; its `atV5` helper opens at
  head and reverts, so a row can be seeded exactly as a pre-M17 server stored it.
- `retire_due_date_test.go` covers migration 00005 against real due-dated rows —
  **do not delete these because production has none**; they are what keeps a
  dormant branch trustworthy. It must keep asserting: a row with a due date and
  no occurrence migrated to `<due>T00:00`, one with both keeping its occurrence,
  and no `due_date` column afterwards; `created_at`, `updated_at`, `deleted_at`
  and `status` **byte-identical** on every row; each migrated row a **distinct**
  seq strictly above the pre-migration counter, non-migrating rows' seqs
  unchanged, and the counter equal to the maximum assigned — **with the counter
  seeded above the items maximum by a later project write** (the fixture is the
  test: equal counters would let a `MAX(items.server_seq)` block pass); the
  counter and every row untouched when nothing matches; tombstoned and `done`
  rows migrated with `deleted_at`/`status`/`completed_at` unchanged; the
  anti-cascade row counts across Up **and** `downTo(…, 4)`; the Down restoring
  the column NULL on every row while leaving the migrated occurrences;
  Down-then-Up matching nothing; and the `items` index set unchanged.
- `sync_apply_test.go`'s `TestApplyAcceptsARowCarryingAStrayDueDateKey`: a
  pushed item carrying `due_date` is `applied`, nil error, nothing stored, every
  other column intact.
- Tombstone durability is asserted with raw SQL (row still present,
  `deleted_at` non-NULL, `server_seq` bumped) for items, projects, and
  contexts. Swapping any `SoftDelete` for a hard `DELETE` must fail the suite —
  that is the check keeping M2's pull cursor honest.
- `templates_test.go` (M23) covers migration `00008` (the table exists with no
  CHECK or REFERENCES; the Down drops only it and leaves the counter and every
  other row alone) and the fifth kind through `Apply` and the feed: `actions`
  stored and fed **verbatim**, whole-row LWW (stale, duplicate, newer
  replaces), tombstone then resurrect with the row kept, five malformed
  templates each a per-row `invalid` with a **nil error** and the good row
  applied, a context id that names nothing still applied (not a parent), and
  `MaxHLC` seeing the table.
- `sync_test.go` covers the feed (all four original kinds, tombstones, cursor advance,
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
  - **Five of its assertions hard-code the head schema version** as
    `gooseVersionRaw(…) != N`, so **every new migration must bump them**. This is
    the one file a migration touches that has nothing to do with the columns
    being added, and M17's change list missed it for exactly that reason: a sweep
    for the *field* shape (`occurrence_date`, `itemCols`, `table_info`) cannot
    match a bare integer literal. **A migration's data shape includes the head
    version number.** Sweep `grep -rn "gooseVersionRaw\|GetDBVersion" . --include=*_test.go`
    alongside the column greps. `downTo(t, db, N)` call sites are *not* affected —
    `downTo` loops to an absolute target, which is precisely why it exists.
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
- **Backup and pre-migration snapshot** — the always-on `VACUUM INTO`
  snapshot before any pending migration, size-guarded and abort-on-failure,
  through `sqlitex.VacuumIntoDB`. Start: `backup.go`. Files: `store.go`. The
  read-only copy behind `gtdd backup` is `../../platform/sqlitex`. The `gtdd backup` CLI wrapper is in `../../../cmd/gtdd`.
- **Change counter** — the global, transactional `server_seq` that orders every
  write and drives the sync cursor. Start: `seq.go`. Files:
  `migrations/00002_domain.sql`.
- **Sync change feed** — the paged, k-way-merged pull feed over all five synced
  tables, tombstones included. Start: `sync.go`. Files: `templates.go`.
- **Project template persistence (M23)** — the fifth synced table: one row
  per template with its ordered actions as verbatim JSON, written only
  through `Apply` (plain whole-row LWW, no parent, no uniqueness rule, no
  cascade) and validated per row. Start: `sync_apply.go`
  (`applyProjectTemplate`). Files: `templates.go`,
  `migrations/00008_project_templates.sql`, `templates_test.go`.
- **Notes hand-off ledger (M26)** — the unsynced `note_exports` table and the
  conditional tombstone: an item is tombstoned (with its links, one
  transaction) only while it is still a live reference at the exported HLC.
  Start: `notes.go`. Files: `migrations/00009_note_exports.sql`,
  `notes_test.go`. The exporter is `../notes`.
- **Sync merge-apply** — folds a client's pushed rows in under HLC
  last-writer-wins: tombstone-inclusive lookup, FK pre-validation, deterministic
  collision resolution, one transaction. Start: `sync_apply.go`. Files:
  `sync.go`.
- **Storage-shape gate** — `validateChange`'s guarantee that no row it passes
  can fail a table CHECK, so a single bad push can never 500 and roll back the
  whole batch: `sqliteTextLen` reproduces SQLite's NUL-truncated `length()`, and
  `storableText` bounds required text as stored. Start: `sync_apply.go`. Files:
  `migrations/00002_domain.sql`. The client half is
  `../../../web/gtd/src/domain/validate.ts`.
- **Item persistence** — item CRUD, status/project filters, the M4 detail
  columns (`delegated_to`, `sort_key`, `source_item_id`), the five scheduling
  columns (`defer_date`, `rrule`, `series_id`, `occurrence_date` and
  `occurrence_minutes` — the occurrence's length, not an end datetime) with their
  four clear flags, (M38) the `pin_at` / `pinned` pin marker with its clear
  flag and shape check, and the soft-delete cascade onto context links. Start:
  `items.go`. Files: `migrations/00004_dates.sql`,
  `migrations/00005_retire_due_date.sql`,
  `migrations/00006_occurrence_minutes.sql`, `pinned.go`,
  `migrations/00010_pin_marker.sql`.
- **`due_date` retirement** — the one data-changing migration: carries every
  due date into `occurrence_date` at `T00:00`, gives each migrated row a fresh
  `server_seq` from a block above the counter while leaving its `updated_at`
  alone, then drops the column; irreversible, self-neutralising when nothing
  matches. Start: `migrations/00005_retire_due_date.sql`. Files:
  `retire_due_date_test.go`, `../api/retire_due_date_convergence_test.go`,
  `../../../docs/operations.md` (the deploy runbook).
- **Project persistence** — project CRUD (title, outcome and, since M20, the
  `note` description) plus the child-item listing in next-action order
  (`sort_key, created_at, id`) and the delete-nulls-children cascade. Start:
  `projects.go`. Files: `migrations/00007_project_note.sql`.
- **Context persistence** — context CRUD with case-insensitive unique live
  names. Start: `contexts.go`.
- **Item/context links** — idempotent link, tombstoning unlink, and the live
  contexts for an item. Start: `item_contexts.go`.

## Child DOX Index
- (none)
