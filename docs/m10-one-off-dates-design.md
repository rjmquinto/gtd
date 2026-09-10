# M10 — One-off dated items, and the removal of `due_date` (design + test plan)

Status: **design, awaiting the review gate.** Branch `m10-one-off-dates`, off
`main` at `9933a8b` (v1.3.1); ships as `VERSION` **1.4.0**. PR #10 (v1.3.2) is
green and unmerged and touches `web/src/ui/ItemList.tsx`, its test and
`web/src/ui/DOX.md` only — **no overlap**; if it lands first, 1.4.0 still
increments cleanly.

**The decision, up front.** `due_date` is deleted from the schema, the wire, the
domain, the queries and the UI — and **every existing `due_date` value is
migrated into `occurrence_date` at `T00:00` rather than discarded.** That single
choice is what makes the two halves of this milestone one change: the field that
survives is exactly the field the new one-off feature uses, so "this is for that
day" is preserved as "this happens on that day", and the user loses a *deadline
flavour* rather than a *date*.

**This is the first milestone that removes a shipped feature and the first with a
real data migration.** It is therefore also the first that is irreversible.
Section 12 is the summary for the approval gate; read it first if you are
approving rather than building.

Scope facts, stated so they are not re-derived: **one new SQL migration**
(`00005`), **one Dexie `db.version(4)`** (the first since M5), **one wire-format
change** (a field removed), **`internal/domain` loses one struct field and one
function parameter and gains zero production lines otherwise**, and there is
still **no scheduler, no cron, no server job, no reminder and no new endpoint.**

---

## 1. What the user asked for

Two halves, one milestone:

1. **A one-off dated item.** Today the app can say *"defer until Tuesday"*
   (a tickler: hide it until then) but cannot say *"this happens on Tuesday at
   14:00"* (a meeting, a flight, a bin collection). The user's framing, which
   this design adopts verbatim: **like a recurring task in that it uses
   `occurrence_date`, but it does not repeat.**
2. **Remove `due_date` entirely** — the column, the field, the wire key, the
   overdue count, the overdue and due-today badges, and every related artifact.

Half 2 is what makes this a milestone: ~360 references across ~40 files
(`internal/domain` 17, `internal/store` 49, `internal/api` 51, `web/src` 144,
`docs` 98), and `due_date` is **on the sync wire**.

---

## 2. What is already true — verified, not re-derived

Every claim below was checked against the code at `9933a8b`. The point of this
section is that **half 1 is almost entirely already built**; only a UI path is
missing.

| Claim | Where | Verified |
| --- | --- | --- |
| `occurrence_date` **without** an `rrule` is legal | `internal/domain/validate.go:76-90` | Yes. `ValidateItemDates` is one-directional: a non-nil `rrule` requires `series_id` **and** `occurrence_date`; the reverse implication is never checked. A lone `occurrence_date` that parses as `YYYY-MM-DDTHH:MM` passes. |
| `engageList`'s `scheduled` filter already admits it | `web/src/db/queries.ts` (`engageList`, the `f.list === 'scheduled'` branch) | Yes — `isDeferred(r, today) \|\| r.due_date !== null \|\| r.occurrence_date !== null`. The occurrence clause is **date-blind**, so a past one-off does not vanish. |
| `scheduledKey` already falls back to the occurrence | same file | Yes — `defer_date ?? due_date ?? dateOf(occurrence_date) ?? '9999-12-31'`. |
| A one-off completes cleanly with **no** successor minted | `web/src/db/mutate.ts:402` | Yes — `mintOps` returns `null` unless `cur.rrule && cur.occurrence_date && cur.series_id` all hold. `setItemStatus` then reports `mintedId: null, spawned: []`, and `undoComplete` tombstones nothing. |
| The store is mode-agnostic and mints nothing | `internal/store/DOX.md`, "Sync engine" | Yes — `Apply` copies the five strings verbatim and shape-validates only. |
| **The only thing missing is a UI path** | `web/src/ui/dates/` | Yes. `occurrence_date` is reachable **solely** through `RepeatFields`, whose mode toggle is `Does not repeat` / `FREQ=` / `AFTER=`, and whose `none` branch emits `null`, which `setRecurrence(id, null)` turns into "clear the rule, keep the anchor". There is no way to *set* an anchor without a rule, and **no way to clear an anchor at all** (`ItemPatch` has no `ClearOccurrenceDate`; `setRecurrence` never writes `occurrence_date: null`). |

Two further facts that shape the design and were **not** in the brief:

- **There is no way to clear `occurrence_date` today.** Making a one-off settable
  therefore obliges M10 to add a clear path, on both the client and the REST
  surface. A write side with no un-write side is the same defect M7 refused for
  `reference`/`inbox`. See §3.6.
- **`due_date` is not in any shared port fixture.** `web/src/domain/` contains
  **zero** occurrences of "due"; `dates.ts`/`dates.go` are pure civil-date
  arithmetic and know nothing of it; the 40-row `textFixture` has no date column;
  `mode1Fixture`/`mode2Fixture` carry no due dates. The only Go table that does is
  the `ValidateItemDates` accept/reject table in
  `internal/domain/recurrence_test.go:520-540`, which is **Go-only**. So
  **§5 of the brief resolves to: port parity is not affected at all.** Six pairs
  before, six pairs after, no fixture edited on one side. That is the one piece of
  good news in a 40-file removal, and it is worth stating loudly so nobody goes
  hunting for a TypeScript twin that does not exist.

---

## 3. Decisions

### 3.1 Existing `due_date` values are migrated into `occurrence_date`, not dropped

**Ruling: migrate.** `UPDATE items SET occurrence_date = due_date || 'T00:00'
WHERE due_date IS NOT NULL AND occurrence_date IS NULL`.

Why:

- The deployment is real and in daily use. Dropping the column destroys data with
  no undo except a snapshot restore, and a restore costs every device a full
  `reset` re-pull.
- It is the **same intent** in the field that survives. A due date says "this is
  for that day"; an occurrence says "this happens on that day". The day — the
  part the user typed — is preserved exactly.
- It makes the milestone one change instead of two. Without it, half 2 is a
  deletion and half 1 is an unrelated feature; with it, half 2 *feeds* half 1.
- The transform is a **pure function of the row**, which is what makes it safe
  under restore (§7, E25): re-running it on a restored pre-migration copy
  produces byte-identical output, so the server and every mirror agree.

The predicate is `occurrence_date IS NULL`, so a row that already has an anchor
(every recurring instance the mint gave a due offset to) is **left alone** and
its `due_date` is simply dropped. That is the one data loss, named in §12.

The migration runs on **every** matching row — `done`, `trash` and tombstoned
included. One rule, no exceptions to explain, and a row skipped here loses its
value irrecoverably the moment the column drops.

### 3.2 The migrated rows get a fresh `server_seq` and keep their `updated_at`

This is the load-bearing sync decision of the milestone.

- **`server_seq` must be bumped**, or the change never reaches a client: the pull
  feed is `WHERE server_seq > ? ORDER BY server_seq`. Each migrated row gets its
  **own distinct** seq from a reserved block above the counter, and the counter is
  then raised past the block. Duplicate seqs would let a page boundary skip rows
  forever.
- **`updated_at` must NOT be bumped**, for three reasons that reinforce each
  other:
  1. A migration cannot mint an HLC. HLCs come from the process `Clock`
     (`db.clock.Now()`); goose migrations are SQL. Leaving `updated_at` alone is
     what keeps the whole migration expressible in SQL, which is the repo's only
     migration mechanism.
  2. Bumping it would make the migration **win last-writer-wins against every
     concurrent offline edit**, and `applyItem`'s `UPDATE` is whole-row: a device
     that renamed that task offline before the deploy would silently lose the
     rename. Not bumping it inverts the failure into the far smaller one: that
     device's push wins, and the row simply ends with no date.
  3. It keeps `updated_at` honest as a causal token. Nothing about the migration
     is a user event.

The cost, stated plainly: **the migration is the one controlled place in this
system where two different row contents carry the same HLC** (the server's
migrated copy versus a stale client's mirror copy). It converges anyway, and by
an existing mechanism rather than a new one: a stale client that pushes its copy
back gets `duplicate`, and `rejectWithStored` attaches the **server's**
authoritative row, which `loop.ts`'s `case 'duplicate'` adopts. A client that has
not yet pulled adopts the migrated row on the next page, because `applyRemoteRow`
skips a remote row only when the local one is **strictly** newer.

This must be recorded in `internal/store/DOX.md` at closeout — it bends a stated
invariant once, deliberately.

### 3.3 The column is dropped, not retired

**Ruling: `ALTER TABLE items DROP COLUMN due_date`.** Available and safe here,
checked:

- `modernc.org/sqlite v1.57.0` bundles SQLite well past 3.35, where `DROP COLUMN`
  landed — and the repo **already proves it**: `00004_dates.sql`'s Down drops all
  five date columns, and `TestMigration00004DownOrderIsNotLoadBearing` executes a
  raw permuted `DROP COLUMN due_date` today.
- SQLite refuses `DROP COLUMN` on a PK, UNIQUE, indexed, CHECK-referenced,
  partial-index-referenced, generated or FK-referenced column. **None applies:**
  `00004` created "no index and no CHECK" over the five date columns (its own
  file says so, and `dates_test.go` asserts the index set is unchanged), and the
  only partial index on `items` is `idx_items_project_next` over
  `(project_id, sort_key)`.
- `DROP COLUMN` is **not** the forbidden table rebuild. The `internal/store/DOX.md`
  prohibition is on the `DROP TABLE`-based rebuild recipe, which with
  `foreign_keys=ON` hard-deletes every `item_contexts` row with no tombstones.
  `ALTER TABLE ... DROP COLUMN` never drops the table and never fires an FK
  action. The test that proves it is the same one `00003`/`00004` already carry:
  assert the `items` **and** `item_contexts` row counts are unchanged across both
  directions.

"Keep the column, retire the field" is rejected: it leaves a dead column that
every `itemCols` list, every hand-written `UPDATE` and every future reader has to
know to ignore — precisely the class of stale artifact the user asked to remove —
and it buys nothing, because **neither** option can restore the values (see
below).

### 3.4 The migration is irreversible, and the Down says so

`00005`'s Down is one statement: `ALTER TABLE items ADD COLUMN due_date TEXT;`.
It restores the **shape**, all NULL. It cannot restore the values, and it cannot
distinguish a migrated `occurrence_date` from one the user typed. That must be
stated in the migration file itself, not just here.

The recovery path is the **pre-migration snapshot**, which is on by default
(`GTD_MIGRATION_SNAPSHOT=on`) and fires automatically here because the deployed
DB will be at version 4 with an embedded head of 5. It is size-guarded
(`GTD_MIGRATION_SNAPSHOT_MAX_BYTES`, 1 GiB) and a snapshot failure aborts `Open`.

**That is not sufficient on its own** and the deploy step is not optional: the
user takes an explicit `gtdd backup` first, because the snapshot can be disabled
by env, is skipped above the size guard, and lives in the same volume as the
database it protects. See §12.

### 3.5 Wire compatibility: accept and drop, in both directions

- **An installed PWA that has not picked up the new service worker keeps sending
  `due_date`.** The server **ignores it**. This needs no code: neither the sync
  decoder nor the REST decoder sets `DisallowUnknownFields`, and
  `internal/api/DOX.md` already records the behaviour for the cut
  `energy`/`time_minutes` keys. M10 pins it for `due_date` with a test.
- **Rejecting is not an option, decisively.** A rejection is `invalid`, which
  never clears the outbox entry (deliberate, post-M9) — and because
  `validateChange` runs *before* `deleted_at` is read and has no tombstone
  exemption, the row also becomes **undeletable**. Turning a stale client's
  harmless extra key into a permanently stuck, permanently undeletable row is the
  worst available outcome. `400`-ing the batch is worse still: the loop has no
  400 branch, so the **entire outbox** wedges.
- **A stale client completing a recurring instance** still mints a `due_date` on
  the new row; ignored, so the minted row simply has no due date. No wedge.
- **The other direction has one visible defect, accepted:** a **pre-M10 client**
  pulling a **post-M10** server receives item rows with no `due_date` key.
  `toMirrorRow` spreads the wire row, so `row.due_date` is `undefined`, and
  `DateBadges`'s guard is `row.due_date !== null` — which is **true** for
  `undefined`. That old client renders a gray **`Due undefined`** chip on any row
  it pulls fresh. It is cosmetic, it is confined to the user's own devices, and
  it self-heals on the next cold launch when the new service worker takes over.
  **Ruled: do not keep `due_date` on the wire as an always-null field "for one
  release."** A deprecated key with no scheduled removal outlives the milestone
  whose subject is completeness, and this app ships one binary containing one
  `dist/`, so a genuine two-phase deploy is not available anyway. Named in §12 as
  something the user may see once.

### 3.6 A one-off must be clearable, so `occurrence_date` gains a clear path

Making the anchor settable without making it clearable would create a state the
UI can enter and not leave. So:

- **Client:** the single `setWhen(id, w)` entry point writes `occurrence_date:
  null` in its `none` branch (§5.2).
- **REST:** `ItemPatch` gains `ClearOccurrenceDate bool` and `patchItem` honours
  `PATCH {"occurrence_date": null}` instead of ignoring it. Six lines. Without it
  `internal/api/DOX.md`'s sentence — "`series_id` and `occurrence_date` have no
  clear path, so an explicit null on them is ignored" — becomes a lie the moment
  the client can do what REST cannot.
- **`series_id` keeps no clear path.** It stays provenance, exactly as
  `ClearRRule` leaves it today. There is still no `ClearSeriesID`.

### 3.7 `sortNext` becomes `(occurrence_date, created_at, id)`

```ts
function sortNext(a: ItemRow, b: ItemRow): number {
  return (
    cmpStr(a.occurrence_date ?? NEXT_DT, b.occurrence_date ?? NEXT_DT) ||
    byCreatedThenId(a, b)
  )
}
```

The old key was `(due_date ?? '9999-12-31', occurrence_date ?? '9999-12-31T00:00',
created_at, id)`. Dropping the first term promotes the second to primary and
leaves the shape intact:

- Dated rows still float above undated ones (`NEXT_DT` is the same sentinel).
- Undated rows still keep M4's oldest-first order among themselves —
  `engageUndatedOrderIsUnchangedFromM4` must pass **unmodified**.
- The key is now datetime-precision, so 14:00 sorts above 16:00 within a day.
  That was already the second-level tiebreak; it is now the first.

### 3.8 `scheduled` loses one of its three conditions; `scheduledKey` loses one branch

```ts
// membership
isDeferred(r, today) || r.occurrence_date !== null
// key
defer_date ?? dateOf(occurrence_date) ?? '9999-12-31'
```

Nothing else about the tickler changes. Membership stays **date-blind** on
`occurrence_date`, which is what keeps a past one-off visible rather than
silently gone.

### 3.9 "Overdue" is deleted and nothing replaces it — the sort is the surfacing

`isOverdue`, `isDueToday`, `overdueCount`, the Engage header count and the
Overdue / Due-today badges all go. Nothing takes their place.

The reasoning, because "just delete it" is not an answer on its own:

- The user asked for the overdue count to go.
- The existing invariant — **an occurrence's time never makes anything
  overdue**, because minute-resolution overdue would need a minute-resolution
  ticker and this product has no ticker — stays **literally true**. We are not
  weakening it; we are deleting the only thing that ever produced an overdue
  state. A date-only "occurrence overdue" variant would technically work
  (`useToday` already ticks at midnight) but it would re-import the whole
  boundary-semantics problem (`=== today` is not overdue) and its test set under
  a new name, to give back the feature the user just removed.
- **A one-off whose day has passed is not lost, it is at the top.** It is a live,
  non-deferred `next_action`, so it is in the `next` list, and `sortNext` now
  keys on `occurrence_date` — the smallest date sorts first. The affordance
  overdue provided (past-dated work at the top of the list you actually look at)
  survives as an ordering property rather than a badge. It is also still in
  `scheduled`, date-blind.
- **No red or amber styling for a past occurrence either.** That is overdue under
  another name. The chip stays gray; the date itself is the signal.

### 3.10 The one-off is a fourth mode on the existing "When" control, not a new field

`RepeatFields` is renamed `WhenFields` and its mode toggle grows from three tabs
to four:

`No date` · **`On a date`** · `On a schedule` · `After I complete it`

Rejected alternative: a separate "Happens on" date+time field beside "Defer
until". It duplicates the date/time/`add a time` UI and — worse — creates **two
components that write `occurrence_date`**, which can disagree. One control owns
the whole "when does this happen" fact; that is also why the rename is right
rather than churn, and why `setRecurrence` is replaced by `setWhen` (§5.2).

**Defer stays a separate field.** It is orthogonal — "don't show me until" applies
to rows with and without an occurrence — and folding it in would make one control
mean two things.

---

## 4. Migration `00005_retire_due_date.sql`

Five statements Up, one Down. Each `-- +goose StatementBegin/End`-wrapped; goose
runs the file in one transaction, which is required (the counter and the row seqs
must commit together).

**Up, in order:**

1. **Stage the row set with its ordinal.**
   `CREATE TEMP TABLE m10_due AS SELECT id, row_number() OVER (ORDER BY id) AS n
   FROM items WHERE due_date IS NOT NULL AND occurrence_date IS NULL;`
   A temp table rather than a CTE **on purpose**: a CTE may be re-evaluated
   mid-`UPDATE`, at which point the already-updated rows no longer match the
   predicate and every remaining `n` shifts. Materialising it first removes the
   question. (`SetMaxOpenConns(1)` means the temp table is on the one connection
   goose is using.)
2. **Carry the value across and assign each row its own seq from the reserved
   block.**
   `UPDATE items SET occurrence_date = due_date || 'T00:00',
   server_seq = (SELECT value FROM counters WHERE name='server_seq')
   + (SELECT n FROM m10_due WHERE m10_due.id = items.id)
   WHERE id IN (SELECT id FROM m10_due);`
   `updated_at`, `created_at`, `deleted_at` and `status` are **not** in the SET
   list. That is the §3.2 decision, and it is the single most important line in
   the file.
3. **Raise the counter past the block.**
   `UPDATE counters SET value = max(value, (SELECT COALESCE(MAX(server_seq),0)
   FROM items)) WHERE name = 'server_seq';`
   Written as a `max()` so it is self-correcting and a no-op when nothing was
   migrated.
4. `DROP TABLE m10_due;`
5. `ALTER TABLE items DROP COLUMN due_date;`

**Down:** `ALTER TABLE items ADD COLUMN due_date TEXT;` — and a comment saying, in
the file, that this restores the **shape only**: the values are not recoverable
from the database, and the migrated `occurrence_date` values are not undone.
(Down-then-Up is stable: the second Up matches zero rows, because
`occurrence_date` is no longer NULL on those rows.)

**Re-running is impossible**, so the "idempotent to re-run" rule is satisfied by
construction: after the Up the column does not exist. goose's version row is the
guard.

**Down ordering is not load-bearing** — one statement, no index — but say so in
the file the way `00004` does, rather than leaving the next reader to wonder.

**`maxEmbeddedMigrationVersion` becomes 5**, so a deployed DB at version 4 gets
its pre-migration snapshot automatically. No change to `backup.go` is needed.

---

## 5. File by file — signatures, not code

### 5.1 Go

**`internal/domain/item.go`**
- Remove `DueDate *string` from `Item`. (Field removal only; the package still
  imports nothing but stdlib + `github.com/google/uuid`, and `dates.go` /
  `recurrence.go` are untouched, so the no-`time` and no-hash scans are
  unaffected.)

**`internal/domain/validate.go`**
- `func ValidateItemDates(deferDate, rrule, seriesID, occurrenceDate *string) error`
  — 5 params to 4. Positional-drop is compile-safe: the arity change breaks every
  call site loudly. Three call sites (`api/items.go` create, `api/items.go`
  patch, `store/sync_apply.go`).
- Delete the `due_date` parse branch and its error string.
- Delete the "no relation is enforced between `defer_date` and `due_date`"
  comment — the claim dies with the field.

**`internal/store/migrations/00005_retire_due_date.sql`** — new, §4.

**`internal/store/items.go`**
- `ItemPatch`: remove `DueDate *string` and `ClearDueDate bool`; **add
  `ClearOccurrenceDate bool`**.
- `const itemCols` loses `due_date`.
- `Create`'s INSERT arg list, `Update`'s hand-written `UPDATE ... SET` list and
  `scanItem`'s column binding all lose `due_date`; `Update` gains the
  `ClearOccurrenceDate` case beside the existing `ClearRRule` case.

**`internal/store/sync_apply.go`**
- `applyItem`'s hand-written `INSERT` and `UPDATE` column lists lose `due_date`.
  **This is the most dangerous edit in the milestone**: a `due_date=?` left in
  the `UPDATE` against a dropped column is not a silently dropped field, it is a
  SQL error inside `Apply`'s single transaction — an HTTP 500, the whole batch
  rolled back, and the client's 5xx backoff retrying the same doomed batch
  forever. Stall mechanism 3, resurrected. `TestApplyItemUpdatesEveryDateColumn`
  is the guard and must be reduced to four columns, not deleted.
- `validateChange`'s `domain.ValidateItemDates(...)` call drops its second
  argument.

**`internal/api/render.go`** — `itemDTO` loses `DueDate *string \`json:"due_date"\``
and its mapping line.

**`internal/api/sync.go`** — `syncItemRow` loses the same field and both mapping
lines (to-DTO and from-DTO).

**`internal/api/items.go`**
- `createItemReq` loses `DueDate`; the `domain.ValidateItemDates` call and the
  `domain.Item{...}` literal lose it.
- `patchItem`: delete the `raw["due_date"]` block; add the `raw["occurrence_date"]
  == null → patch.ClearOccurrenceDate = true` branch alongside the existing
  set-branch; the post-patch `effectivePtr` for `due` goes and `occ` gains
  `patch.ClearOccurrenceDate` as its clear flag.
- `datePatchTouched`'s key list becomes
  `{"defer_date", "rrule", "series_id", "occurrence_date"}`. Leaving `due_date`
  in it is a dead branch, which is exactly what "the removal is complete" forbids.

### 5.2 TypeScript — `web/src/`

**`sync/types.ts`** — `WireItem` loses `due_date: string | null`.

**`db/schema.ts`**
- `emptyRow('item')` loses `due_date: null`.
- **`this.version(4)`** — the first bump since M5. `.stores({...})` is
  **byte-identical to v3** (every key carried forward; removing a key from a
  version drops that index), plus an `.upgrade()` that does exactly one thing:
  `delete r.due_date` on every `items` row.
  It **must not** touch `updated_at` / `created_at` / `deleted_at` / `live` /
  `server_seq`, **must not** add or modify an outbox entry, **must not** call
  `ensureClock` / `writeOp` / anything in `mutate.ts`, **must not** touch
  `projects`, and — the M10-specific clause — **must not write
  `occurrence_date`.** The client does not replicate the server migration; those
  values arrive through the ordinary change feed. Two independent migrations of
  one fact is the divergence the whole design exists to prevent.
  Deleting the key matters: `toWireRow` only strips `live`, so a mirror row that
  keeps `due_date` would push a dead key forever.

**`db/queries.ts`** (M7 and M8 changed this file by zero lines; M10 legitimately
does not)
- Delete `isOverdue`, `isDueToday`, `overdueCount`.
- `sortNext` → §3.7. `scheduledKey` and the `scheduled` membership filter → §3.8.
- The `isDeferred` boundary rule (`defer_date === today` is **not** deferred) is
  untouched and its tests must survive unmodified.

**`db/mutate.ts`**
- `setItemDates(id, d: { deferDate?: string | null }): Promise<void>` — the
  `dueDate` key goes. Keep the entry point and the name; it is the defer path.
- **`setRecurrence` is replaced by one entry point that owns the whole "when"
  fact:**
  ```ts
  export type WhenValue =
    | { kind: 'none' }
    | { kind: 'once'; occurrenceDate: string }
    | { kind: 'repeat'; rrule: string; occurrenceDate: string }

  export async function setWhen(id: string, w: WhenValue): Promise<void>
  ```
  Writes, in one `applyLocal`, exactly:
  - `none` → `{ rrule: null, occurrence_date: null }` (`series_id` untouched —
    provenance, matching the existing `ClearRRule` rule)
  - `once` → `{ rrule: null, occurrence_date: occ }`, after `parseDateTime(occ)`
  - `repeat` → `{ rrule, series_id: cur.series_id ?? id, occurrence_date: occ }`,
    after `parseRule(rrule)` and `parseDateTime(occ)`
  Validation throws **before** the transaction opens, as `setRecurrence` did.
  `WhenValue` is declared here, not in `ui/` (`mutate.ts` may not import from
  `ui/`) and not in `src/domain/` (that folder is ports only — a non-port module
  there would reopen the "no DOX.md for `src/domain`" decision).
- `ClarifyOrganize`: `dueDate` removed; `recurrence?: {...} | null` replaced by
  `when?: WhenValue`. `clarifyToNextAction` validates and applies it the same way
  `setWhen` does, still inside the one status-change transaction.
- `mintOps`: delete `dueOffset` and the `due_date:` line from the minted op.
  `deferOffset` stays. The carried-forward set becomes `title` (elided),
  `note`, `project_id`, `sort_key` (verbatim — still load-bearing),
  `delegated_to`, `rrule`, `series_id`, `occurrence_date`, `defer_date` offset,
  `status: 'next_action'`, `source_item_id`, `completed_at: null`.
- **No new transaction site, no new `clock.now()`, no new `meta.hlc` write, no
  new `upsertOutboxEntry` call.** `everyDateMutationGoesThroughWriteOp`'s three
  source-scan counts stay **1 / 2 / 1**.

**`ui/dates/RepeatFields.tsx` → `ui/dates/WhenFields.tsx`**
- Export `WhenFields`; the `RecurrenceValue` type is gone (the control now takes
  and reports `WhenValue` from `db/mutate`).
- `EditorState.mode` gains `'once'`; the tablist gains a second tab (§6).
- The tablist becomes `flex flex-wrap` so four labels wrap to two rows on a phone
  rather than crushing; each tab keeps `min-h-[2.75rem]`.
- `AnchorRow` is reused unchanged for `once`, labelled **`On`**.

**`ui/dates/DateBadges.tsx`**
- Delete the Overdue / Due today / Due `<date>` block and the `isOverdue` /
  `isDueToday` imports.
- The occurrence chip reads **`On <date>[, <time>]` when `row.rrule === null`**
  and stays bare `<date>[, <time>]` when it is not — so a one-off reads
  "On Mon 9 Mar, 2pm" and a repeat reads "Mon 9 Mar, 2pm · Repeats every Monday".
  That is the at-a-glance tell (§6).
- `Deferred until <date>`, `Repeats …` and the duplicate-series chip are
  unchanged. The `T00:00` → date-only display rule is unchanged.

**`ui/dates/InlineDateEditor.tsx`**
- One `DateField` ("Defer until"); the "Due" field goes.
- `WhenFields` seeded from the row: `repeat` when `rrule && occurrence_date`,
  `once` when `occurrence_date` alone, `none` otherwise.
- Save: `setItemDates(id, { deferDate })`, then `setWhen(id, when)` **only when
  the value differs from the seeded one**, so an untouched panel opened to change
  a defer date cannot clear an existing schedule. That guard exists today and
  must survive the rewrite.
- The `try`/`catch` + inline `role="alert"` + editor-stays-open pattern is
  unchanged (M9 contract).

**`ui/clarify/OrganizePanel.tsx`**
- `OrganizeSelection`: `dueDate` removed, `recurrence` → `when: WhenValue`.
- The "Due" `DateField` and `dueRef` go; **the `u` key goes**; `r` now focuses the
  When control. `c` / `j` / `d` / `Enter` / `Esc` unchanged.
- The panel drops from **five** controls to **four** (contexts, project, defer,
  when) and still has no minutes/energy control.
- **`KEYMAP` is not touched.** The organize panel's `c`/`j`/`d`/`u`/`r` are
  panel-local and were never in `KEYMAP.screen.clarify`, so
  `documentedScreenKeysAllHaveAnEffect` and `keymapIsUnchangedByM8` both stay
  green and **must not be edited**. Only the hand-kept keyboard table in
  `web/src/ui/DOX.md` changes.

**`ui/clarify/Clarify.tsx`** — `sel.dueDate` sites removed; `sel.when` threaded
into `clarifyToNextAction`.

**`ui/engage/ActionList.tsx`** — the `overdueCount` import, the `useLiveQuery` for
it, and **both** `{overdue} overdue` header lines (mobile and desktop) go.

**`ui/project/ActionRow.tsx`** — the `⋯` menu entry text becomes
**`Dates: defer, when…`**. The Engage expander's visible glyph stays `dates` and
its accessible name stays `Edit dates for <title>` (M8 contract).

### 5.3 Capture-latency budget

Nothing on the boot path changes. `App.tsx`, `Capture.tsx`, `main.tsx`,
`TabBar` and `GlobalKeys` are **untouched**; every changed module sits inside an
already-lazy screen or in `ui/dates/`, which is already off the cold path.
`screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`, `tabBarNotInFirstCommit`,
`globalKeysIsNotInTheFirstCommit` and `captureFirstCommitIsUnchanged` must all
pass unmodified. `ItemList.tsx` is a static import in `App.tsx` and touches no
date module today — it must not start.

M-7 (capture latency) is **not** re-run for M10 on those grounds; record the
reasoning in `web/DOX.md` the way M7 and M8 did.

---

## 6. The one-off UI, concretely

**The control.** `WhenFields`, mounted in the same three places as today: the
clarify organize panel, the Engage `dates` expander, and the project row's
`⋯ → Dates`. Four tabs:

| Tab | Emits | Effect |
| --- | --- | --- |
| `No date` | `{ kind: 'none' }` | clears `rrule` **and** `occurrence_date`; `series_id` kept as provenance |
| **`On a date`** | `{ kind: 'once', occurrenceDate }` | sets the anchor, no rule. Anchor row labelled **`On`**, helper *"The day — and, if you want, the time — this happens."* Date defaults to `today`; `add a time` / `remove time` exactly as the repeat anchors |
| `On a schedule` | `{ kind: 'repeat', rrule: 'FREQ=…', occurrenceDate }` | unchanged |
| `After I complete it` | `{ kind: 'repeat', rrule: 'AFTER=…', occurrenceDate }` | unchanged |

Switching between the two repeat modes still discards the other mode's qualifiers
and keeps the anchor. Switching **to** `On a date` from either repeat mode keeps
the anchor and drops the rule — which is the natural "it turned out to be a
one-off" edit. Switching **from** `On a date` to a repeat mode keeps the anchor
as the first occurrence.

**Telling a one-off from a repeat at a glance.** Two independent signals, both
free:

- The badge row. A one-off shows exactly one chip, prefixed: **`On Mon 9 Mar,
  2pm`**. A repeat shows two: **`Mon 9 Mar, 2pm`** and **`Repeats every
  Monday`**. The prefix is what makes the single-chip case read as a sentence
  rather than as a bare date.
- The panel. Whichever tab is selected is the answer, spelled out.

**Where a one-off appears.** No new list, no new tab, no new route:

- `next` — it is a live `next_action`, so it is there, sorted by its occurrence.
  A past one-off sorts to the very top (§3.9).
- `scheduled` — the tickler admits it on `occurrence_date !== null`, date-blind.
- The project view — an ordinary action; `IsStalled` and the leader rule stay
  **date-blind**, so a one-off leads its project exactly as any other action does.

**Lifecycle.** No state-machine change. `inbox → next_action` (with a `when`) →
`done`. Completion runs `setItemStatus(id,'done')` → `mintOps` returns `null`
because `rrule` is null → **no successor is minted** → the undo bar's entry has
`spawnedIds: []` → `undoComplete` restores the prior status and tombstones
nothing.

---

## 7. Edge cases, named

Ordered roughly by how quietly each one breaks.

- **E1 — a row with both `due_date` and `occurrence_date`.** Every recurring
  instance the mint gave a due offset to. The migration skips it
  (`occurrence_date IS NULL` fails) and its `due_date` is dropped. **This is the
  data loss**: the due offset within a recurrence. Named in §12.
- **E2 — a tombstoned row with a `due_date`.** Migrated like any other. Its
  `server_seq` bumps, so it re-appears in the feed as a tombstone — harmless,
  tombstones are always in the feed. `deleted_at` untouched, so nothing
  resurrects.
- **E3 — a `done` or `trash` row with a `due_date`.** Migrated; gains an
  `occurrence_date`. No screen lists `done`, so no visible effect. Migrated
  anyway, because a skipped row loses the value forever.
- **E4 — `server_seq` uniqueness and the cursor.** The migrated block is
  `base+1 … base+k`, strictly above every seq in every table and **distinct
  within `items`**. `Changes` pages per table with `WHERE server_seq > ? LIMIT ?`
  before the k-way merge, so a duplicate seq at a page boundary would skip rows
  forever. The counter is then raised past the block so `nextSeq` never re-issues
  one. All of it in one transaction.
- **E5 — `updated_at` deliberately unmoved.** Four consequences, all intended
  (§3.2): a client behind the cursor adopts the row (equal HLC is not *strictly*
  newer, so remote wins); a client with no pending edit likewise; a client with a
  **strictly newer pending edit** wins and pushes, and that row ends with **no
  date** — which is why the deploy step is "let every device sync first"; a
  client that pushes the row back unchanged gets `duplicate` and adopts the
  server's authoritative copy via `rejectWithStored`. The last one is what makes
  the same-HLC-different-content window converge rather than persist.
- **E6 — a pre-M10 client pushing `due_date`.** Ignored by `json.Unmarshal`
  (no `DisallowUnknownFields` on either decoder). Applied normally, nothing
  stored, **never** a rejection — because a rejection is a stuck *and
  undeletable* row.
- **E7 — a pre-M10 client completing a recurring instance after the deploy.**
  Its `mintOps` still computes a due offset and mints `due_date`; ignored. The
  minted row simply has no due date. No wedge.
- **E8 — a post-M10 mirror row that still carries `due_date`.** `toWireRow` only
  strips `live`, so without the v4 upgrade's `delete r.due_date` the client would
  push a dead key forever. Harmless but not *removed*, which is the milestone's
  subject.
- **E9 — the Dexie v4 upgrade is the most dangerous code in the client.** It may
  not touch `updated_at`/`created_at`/`deleted_at`/`live`/`server_seq`, may not
  add or modify an outbox entry, may not call `ensureClock`/`writeOp`/anything in
  `mutate.ts`, may not touch `projects`, and **may not write `occurrence_date`**.
  Opened against a **real v3 database** in test, exactly as v2 and v3 are.
- **E10 — `emptyRow('item')`.** An op against an id not in the mirror builds from
  it; forgetting to remove `due_date` there leaves the key on newly-created rows
  even after the v4 upgrade cleaned the old ones.
- **E11 — a one-off's completion mints nothing.** `mintOps` returns `null` on
  `rrule === null`, so `mintedId` is `null` **and** `spawned` is `[]`, so
  `undoComplete` tombstones nothing. Must be pinned, not assumed.
- **E12 — a one-off that used to be a repeat** (`series_id` non-null, `rrule`
  cleared). `mintOps` still returns `null`. But `openInstancesOfSeries` and
  `duplicateSeriesIds` still count it, so it can be badged "Repeating: N open —
  keep one" beside a live sibling. **Accepted, not a bug**: the row *is* still a
  member of that series and the badge is asking the right question. Named so
  nobody "fixes" it by clearing `series_id`, which would destroy provenance.
- **E13 — clearing a one-off in a live series.** `No date` writes
  `occurrence_date: null`, which drops the row out of
  `openInstancesOfSeries(sid, today)` (that filter requires a non-null
  occurrence), so it no longer suppresses a mint. Correct: a row with no date is
  not "a future open instance".
- **E14 — a past one-off must stay visible.** It is in `next` (live,
  non-deferred `next_action`) **at the top**, and in `scheduled` (membership is
  date-blind). Both halves pinned.
- **E15 — undated ordering must not move.** `engageUndatedOrderIsUnchangedFromM4`
  passes **unmodified** after `sortNext` loses its first term.
- **E16 — a row with a future `defer_date` *and* an `occurrence_date`.** It is
  deferred: out of `next`, in `scheduled`, keyed on the **defer** date. Unchanged
  behaviour; the only difference is that `due_date` is no longer a middle key.
- **E17 — `applyItem`'s hand-written `UPDATE` list.** A stale `due_date=?`
  against a dropped column is a SQL error inside `Apply`'s one transaction — a
  **500**, the whole batch rolled back, the whole outbox wedged behind the 5xx
  backoff. The mirror image of the store DOX's "a missed column silently drops a
  field", and strictly worse. `TestApplyItemUpdatesEveryDateColumn` is the guard.
- **E18 — `ValidateItemDates` arity.** 5 → 4 `*string` params. Safe to reorder by
  deletion **only because the arity changes**, which the compiler catches at all
  three call sites. Do not preserve the parameter as an ignored `_`.
- **E19 — `datePatchTouched`.** Its key list must lose `due_date`, or a
  `PATCH {"due_date": …}` still triggers post-patch date validation: a dead
  branch that no test would notice.
- **E20 — REST `PATCH {"occurrence_date": null}`** now clears. Previously
  ignored. `internal/api/DOX.md` states the old behaviour and must be corrected.
- **E21 — restore of a pre-migration backup onto a post-M10 binary.** `Open`
  takes a fresh snapshot, runs `00005` against the restored file, and every
  client's cursor is now ahead → `reset: true` → full re-pull in re-enqueue mode.
  It converges because the transform is a **pure function of the row**: the
  re-migrated `occurrence_date` is byte-identical to the one the clients already
  hold. A re-enqueued row from a *pre-M10* mirror carries a dead `due_date` key,
  which the server ignores (E6).
- **E22 — `GTD_MIGRATION_SNAPSHOT=off`, or a DB over the size guard.** No
  automatic snapshot, and `DROP COLUMN` is then unrecoverable. This is why the
  manual `gtdd backup` is a **required** deploy step and not a suggestion.
- **E23 — the existing 00004 down tests now traverse 00005 first.**
  `TestMigration00004DownOrderIsNotLoadBearing` executes **raw** `DROP COLUMN`s
  on a head database and includes `due_date` in its permutation — after M10 that
  column no longer exists there, so the test **fails**. It must have `due_date`
  removed from its list; its claim (no ordering constraint among the remaining
  four) is unchanged. Every other `downTo(t, db, 3)` call site in `dates_test.go`
  must be re-read: `downTo` loops correctly, but `TestMigration00004PreservesExistingRows`
  now re-applies **two** migrations on the way back up, and only passes because
  its fixture rows have no due date — make that explicit rather than incidental.
- **E24 — `applyRemote.ts` is not validated** and must not become so. A missing
  `due_date` key on a pulled row is simply absent; nothing to handle.
- **E25 — a pre-M10 client rendering `Due undefined`.** §3.5. Cosmetic, one cold
  launch, accepted, named in §12.
- **E26 — port parity.** Unaffected. Six pairs before, six after; no shared
  fixture contains a due date (§2). `dates.ts`/`dates.go` and
  `recurrence.ts`/`recurrence.go` are not edited at all, so the no-`Date`,
  no-`time`, no-hash source scans are untouched.
- **E27 — `web/dist` is committed build output.** `make build-web` then
  `git add web/dist` (never `git add -u`), or the served app 404s its own
  JavaScript while compiling and deploying cleanly.
- **E28 — historical design docs are not rewritten.** `docs/m5-dates-recurrence-design.md`
  (42 `due_date` references) and `docs/m4-clarify-engage-design.md` (1) are dated
  records of what those milestones built and stay exactly as they are. **DOX.md
  files are contracts and are updated** (§9). Conflating the two is how a repo
  ends up with a rewritten history and a stale contract.

---

## 8. Test-case list

Six layers. Every case below is named; the implementer writes them.

### 8.1 Go domain unit — `internal/domain/`

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `TestValidateItemDatesTableAfterDueDateRemoval` | `recurrence_test.go` | The existing `ValidateItemDates` table with the `due` column deleted, the `"defer after due is legal"` and `"malformed due_date"` rows removed, and the remaining rows unchanged | Same accept/reject verdicts as today for every surviving row |
| `TestValidateItemDatesAcceptsAnOccurrenceWithNoRule` | same | `ValidateItemDates(nil, nil, nil, sp("2026-03-09T14:00"))` | `nil` — a one-off is legal, and this is now a **named** pin rather than an incidental consequence |
| `TestValidateItemDatesStillRequiresAnAnchorForARule` | same | `ValidateItemDates(nil, sp("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO"), nil, nil)` and the same with `series_id` but no occurrence | Error wrapping `ErrValidation` in both — the one-directional rule is unchanged |
| `TestValidateItemDatesRejectsABareDateOccurrence` | same | `occurrenceDate = "2026-03-09"` | Error — a one-off still stores `T00:00`, never a bare date |
| `TestItemHasNoDueDateField` | `item_test.go` (or an existing struct test) | Reflect over `domain.Item` field names | No field named `DueDate`; the four remaining scheduling fields present |

### 8.2 Go store integration — `internal/store/`, real temp-file SQLite

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `TestMigration00005MigratesDueDateIntoOccurrence` | `retire_due_date_test.go` (new) | At the 00004 schema, seed three items: A `due_date='2026-03-09'`, `occurrence_date=NULL`; B `due_date='2026-04-01'`, `occurrence_date='2026-04-05T09:00'`; C both NULL. Migrate up | A: `occurrence_date == '2026-03-09T00:00'`. B: `occurrence_date` **unchanged** (`'2026-04-05T09:00'`). C: still NULL. `items` has **no** `due_date` column |
| `TestMigration00005LeavesUpdatedAtAndCreatedAtByteIdentical` | same | Snapshot `id, created_at, updated_at, deleted_at, status` for every seeded row before the Up | All five byte-identical afterwards, for migrated and non-migrated rows alike |
| `TestMigration00005GivesEachMigratedRowItsOwnServerSeq` | same | Seed five migrating rows and three non-migrating; record `counters.server_seq` before | Each migrated row's `server_seq` is **distinct**, strictly greater than the pre-migration counter, and ≤ the post-migration counter; the three non-migrating rows' `server_seq` are **unchanged**; the counter equals the maximum assigned |
| `TestMigration00005DoesNotTouchTheCounterWhenNothingMigrates` | same | No row has a `due_date` | `counters.server_seq` byte-identical across the Up |
| `TestMigration00005MigratesTombstonedAndDoneRows` | same | A tombstoned row and a `done` row, each with a `due_date` and no occurrence | Both migrated; `deleted_at`, `status` and `completed_at` unchanged; `server_seq` bumped |
| `TestMigration00005IsNotATableRebuild` | same | Seed an item, a context and a live `item_contexts` link; count `items` and `item_contexts` before | Both counts unchanged after Up **and** after `downTo(t, db, 4)` — the anti-cascade guard, the same one `00003` and `00004` carry |
| `TestMigration00005DownRestoresTheShapeNotTheData` | same | Migrate up, then `downTo(t, db, 4)` | `items` has a `due_date` column again; it is **NULL on every row**; `occurrence_date` still holds the migrated values (the Down does not undo them) |
| `TestMigration00005DownThenUpIsStable` | same | Up, Down, Up again | Second Up matches zero rows; `occurrence_date` unchanged; `server_seq` and the counter unchanged across the second Up |
| `TestMigration00005IndexSetIsUnchanged` | same | Read `sqlite_master` for `items` indexes before and after | Identical set (`idx_items_project_next` and friends survive `DROP COLUMN`) |
| `TestMigration00004DownOrderIsNotLoadBearing` | `dates_test.go` | **Amended, not deleted**: `due_date` removed from the permuted raw-drop list | The remaining four still drop in any order |
| `TestMigration00004PreservesExistingRows` | same | **Re-read**: the `downTo(3)`-then-Up path now replays 00004 **and** 00005 | Still passes, and the fixture is made explicitly due-date-free so the pass is not accidental |
| `TestApplyItemUpdatesEveryDateColumn` | `dates_test.go` | **Amended**: four columns, not five. Apply an update touching `defer_date`, `rrule`, `series_id`, `occurrence_date` | Every one lands; `Apply` returns a **nil error** (a returned error *is* the 500 that wedges the batch) |
| `TestApplyAcceptsARowCarryingAStrayDueDateKey` | `sync_apply_test.go` | Apply a `KindItem` change whose JSON carried `due_date` (decoded and dropped) | `applied`, nil error, nothing stored, the other columns intact |
| `TestItemPatchClearsOccurrenceDate` | `dates_test.go` | `Update` with `ClearOccurrenceDate: true` on a row with an occurrence | `occurrence_date` NULL; `rrule` and `series_id` **untouched**; one fresh `server_seq` |
| `TestItemPatchHasNoDueDateFields` | same | Reflect over `ItemPatch` | No `DueDate`, no `ClearDueDate`; `ClearOccurrenceDate` present |
| `TestNoRowThatValidateChangePassesCanFailATableCheck` | `sync_apply_test.go` | **Existing M9 invariant, must still pass unmodified** | Unchanged |

### 8.3 Go API — wire surface and multi-client convergence

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `TestSyncItemRowHasNoDueDateKey` | `dates_test.go` | `GET /api/sync` after creating an item with an occurrence | The item row JSON has **no** `due_date` key at all (not `null`); `defer_date`, `rrule`, `series_id`, `occurrence_date` are all present as explicit keys |
| `TestRestItemDTOHasNoDueDateKey` | same | `GET /api/items/<id>` | Same, on the REST DTO |
| `TestSyncIgnoresADueDateFromAStaleClient` | same | `POST /api/sync` with an item row carrying `"due_date": "2026-03-09"` alongside valid fields | **200**, that row `applied` (**never** `invalid`, never a 400); the feed returns the row with no `due_date` and the other fields byte-identical |
| `TestRestIgnoresADueDateOnCreateAndPatch` | same | `POST /api/items` and `PATCH /api/items/<id>` with a `due_date` key | 201 / 200; nothing stored; no 400, no 422 |
| `TestPatchClearsOccurrenceDateOnExplicitNull` | same | `PATCH {"occurrence_date": null}` on a one-off | 200; the DTO's `occurrence_date` is `null`; `rrule` and `series_id` untouched |
| `TestPatchOmittingOccurrenceDateDoesNotClearIt` | same | `PATCH {"note": "x"}` on a one-off | `occurrence_date` unchanged — the clear-wins convention only fires on an explicit null |
| `TestPatchARuleWithNoAnchorIsStill422` | same | `PATCH {"rrule": "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO"}` on a row with no occurrence | 422 — the post-patch validation still runs after `datePatchTouched` loses its `due_date` key |
| `TestSyncAcceptsAOneOffOccurrenceWithNoRule` | same | Push an item with `occurrence_date` set and `rrule`/`series_id` null | `applied`; a `GET` returns it byte-identical; POSTing it straight back is `duplicate` |
| **`TestConvergeMigratedRowReachesAClientAtAnOldCursor`** | `sync_convergence_test.go` | Rig at the 00004 schema with a due-dated row synced to client A (cursor at that row). Re-open the store on the post-M10 binary so `00005` runs. A pulls from its old cursor | A's mirror row gains `occurrence_date == '<due>T00:00'`, its `updated_at` is **unchanged**, and A enqueues **nothing** (a normal pull never enqueues) |
| **`TestConvergeStaleClientPushesTheOldRowAndAdoptsTheMigratedOne`** | same | Same setup; A pushes its unchanged pre-migration copy (same HLC, still carrying `due_date`) | Response is `rejected: duplicate` with the **server's** row attached; **zero** writes server-side; A adopts it and clears the outbox entry — the same-HLC-different-content window closes in one cycle |
| **`TestConvergeAPendingOfflineEditBeatsTheMigration`** | same | A edits the row's title offline at a **strictly greater** HLC before the deploy, then syncs after it | A's row wins whole-row LWW; the server row ends with the new title and **no** occurrence date; **no** error, **no** rejection, and A's outbox drains. The documented, accepted consequence of §3.2 |
| **`TestConvergeTwoDevicesCompleteTheSameOneOff`** | same | A and B both offline complete the same one-off (`occurrence_date` set, `rrule` null); both go online | Exactly **one** item row, `status: done`, identical on both mirrors; **zero** rows minted on either side (contrast the recurring case, which yields two valid instances); both outboxes empty |
| **`TestNoLostTombstoneWhenTheOtherDeviceEditsAOneOffsDate`** | same | A deletes a one-off; B changes its `occurrence_date`. Asserted in **both** HLC orders | Higher HLC wins in both directions; no resurrection when the tombstone is later, no lost tombstone when it is earlier. A tombstone is **ordered, not privileged** |
| `TestConvergeUndoDeleteOfAOneOff` | same | A deletes a one-off, then undoes; B re-deletes at a higher HLC | Converges to tombstoned on both, with the un-tombstoning path (M8) intact |
| **`TestConvergeTwoDevicesCompleteARecurringTaskAndOneUndoes`** | same | **Existing mandatory M8 case, must still pass** with the due offset removed from `completeInstance` | Exactly **three** rows in the series (source live, the undoer's mint tombstoned, the other's mint live), identical on both mirrors |
| `TestConvergeRecurringMintCarriesTheDeferOffsetOnly` | `recurrence_convergence_test.go` | `completeInstance` amended: the due half deleted, the defer half kept. Complete a recurring instance with a defer offset | The minted row's `defer_date` keeps its whole-day offset from the new occurrence; there is no `due_date` anywhere in the row |
| `TestRecurrenceConvergenceSuiteStillPasses` | same | **The whole existing file**: two devices completing the same instance → two valid instances; deleting a twin is a one-action fix with the survivor byte-identical; completing a twin mints no third; reopen-and-recomplete mints nothing in either mode; a stale overdue open instance does not block | All unchanged. These are the cases that must never be weakened |

### 8.4 Frontend unit — `web/src/db/`

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `v4UpgradeDeletesDueDateFromEveryItemRow` | `schema.test.ts` | Open a **real v3** database seeded with items carrying `due_date`, then open at v4 | Every `items` row has **no** `due_date` key (`'due_date' in row === false`) |
| `v4UpgradeLeavesTheSyncColumnsUntouched` | same | Snapshot `updated_at`, `created_at`, `deleted_at`, `live`, `server_seq` for every seeded row | All byte-identical across the upgrade, on `items` **and** `projects` |
| `v4UpgradeLeavesTheOutboxByteIdentical` | same | Seed outbox entries with non-default `seq`, `attempts`, `last_error` | Byte-identical afterwards — including `seq`; **zero** entries added, modified or removed |
| `v4UpgradeDoesNotWriteOccurrenceDate` | same | Seed a v3 row with `due_date` set and `occurrence_date` null | `occurrence_date` is **still null** after the upgrade — the client does not replicate the server migration |
| `v4UpgradeTouchesProjectsNotAtAll` | same | Snapshot every `projects` row | Byte-identical |
| `v4UpgradeStampsNoHlc` | same | Record `meta.hlc` before | Unmoved; `ensureClock` never called; zero `clock.now()` |
| `seriesIdIndexOmitsNonRecurringRows` | same | **Existing M5 pin, must still pass** | Unchanged |
| `emptyRowItemHasNoDueDateKey` | same | `emptyRow('item', 'X')` | No `due_date` key; the four scheduling keys present and null |
| `wireItemTypeHasNoDueDate` | `sync/types.test.ts` or a source scan | Scan `sync/types.ts` | No `due_date` anywhere in the file |
| `sortNextKeysOnOccurrenceThenCreated` | `queries.test.ts` | `next` list with: X occurrence `2026-03-09T16:00`, Y occurrence `2026-03-09T09:00`, Z undated created before both, W undated created after Z | Order `Y, X, Z, W` — occurrence ascending including the time, then undated in `(created_at, id)` order |
| `engageUndatedOrderIsUnchangedFromM4` | same | **Existing M5 pin, must pass UNMODIFIED** | Unchanged — this is the proof that dropping the first sort term moved nothing for undated rows |
| `aPastOneOffSortsToTheTopOfNext` | same | A one-off dated last week beside a one-off dated next week and two undated rows | The past one-off is **first**. This is what replaces the overdue badge |
| `aPastOneOffIsStillInScheduled` | same | Same fixture, `list: 'scheduled'` | The past one-off is present — membership is date-blind on `occurrence_date` |
| `scheduledNoLongerAdmitsARowOnADueDateAlone` | same | A row with **no** defer and **no** occurrence (a stale client could still create one) | Absent from `scheduled`; present in `next`, ordered as undated |
| `scheduledKeyFallsBackToTheOccurrenceDay` | same | A one-off with no defer date, beside a deferred row | Sorted by `defer_date ?? dateOf(occurrence_date)`, then by `occurrence_date` (so 09:00 precedes 16:00 on the same day), then `(created_at, id)` |
| `deferredBoundaryIsUnchanged` | same | **Existing M5 pin**: `defer_date === today` is **not** deferred | Unchanged and unmodified |
| `queriesExportsNoOverduePredicate` | same | Source scan of `queries.ts` | No `isOverdue`, no `isDueToday`, no `overdueCount`, no `due_date` anywhere in the file |
| `setWhenOnceWritesTheAnchorAndNoRule` | `mutate.test.ts` | `setWhen('X', { kind:'once', occurrenceDate:'2026-03-09T14:00' })` | One mirror write, one outbox entry on `[item+X]`, **zero** fetches; `occurrence_date` set, `rrule` **null**, `series_id` **unchanged** |
| `setWhenNoneClearsBothRuleAndAnchor` | same | A recurring row, then `setWhen('X', { kind:'none' })` | `rrule` null **and** `occurrence_date` null; `series_id` **retained** as provenance; one outbox entry |
| `setWhenRepeatSeedsSeriesIdFromTheItemId` | same | A row with `series_id` null, then `setWhen` with a `repeat` value | `series_id === 'X'` (the item's own id — the first instance is the series root); an existing `series_id` is **not** overwritten |
| `setWhenThrowsBeforeOpeningTheTransaction` | same | `setWhen` with a bare-date `occurrenceDate`, and separately with a non-canonical `rrule` | Both reject; **zero** mirror writes, **zero** outbox entries, `meta.hlc` unmoved |
| `setItemDatesTakesNoDueDate` | same | Source scan + `setItemDates('X', { deferDate: '2026-03-09' })` | Writes `defer_date` only; no `due_date` key anywhere in `mutate.ts` |
| `completingAOneOffMintsNothing` | same | A one-off (`occurrence_date` set, `rrule` null, `series_id` null), `setItemStatus(id,'done')` | Returns `{ mintedId: null, spawned: [] }`; **exactly one** row written; **one** outbox entry; zero fetches |
| `undoCompleteOfAOneOffTombstonesNothing` | same | Complete the one-off, then `undoComplete(entry)` with `spawnedIds: []` | The row is back at its prior status with `completed_at` null; **no** row anywhere is tombstoned; the `updated_at` is **strictly greater** than the completion's (undo is a forward write, never a rollback) |
| `completingAOneOffThatWasOnceRecurringMintsNothing` | same | `series_id` set, `rrule` **null**, `occurrence_date` set (E12) | No mint — the guard is `rrule && occurrence_date && series_id`, all three |
| `mintCarriesTheDeferOffsetAndNoDueDate` | same | Complete a recurring row with `occurrence_date` and a `defer_date` two days earlier | The minted row's `defer_date` is two days before the **new** occurrence; the minted op contains no `due_date` key |
| `mintGuardBehaviour` | same | **Existing six-case M5 table, run in both modes** | Unchanged |
| `everyDateMutationGoesThroughWriteOp` | same | **Existing source-scan counts** | Still exactly **1** `clock.now()`, **2** `key: 'hlc'`, **1** `upsertOutboxEntry(` |
| `assertStorableStillGuardsTheWholeTransaction` | same | **Existing M9 pin** | Unchanged |
| `mutateExportsNoSetRecurrence` | same | Source scan | No `setRecurrence` export; `setWhen` is the only entry point that writes `occurrence_date` or `rrule` (exactly one `occurrence_date:` write site outside `mintOps` and `clarifyToNextAction`) |

### 8.5 Frontend component — `web/src/ui/`

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `whenControlHasFourModes` | `dates/WhenFields.test.tsx` (renamed from the M5 repeat tests) | Render `WhenFields` | Four tabs, in order: `No date`, `On a date`, `On a schedule`, `After I complete it`; each ≥44 px |
| `onADateEmitsAnAnchorWithNoRule` | same | Pick `On a date`, set the date to `2026-03-09`, `add a time` → `14:00` | `onChange` receives `{ kind:'once', occurrenceDate:'2026-03-09T14:00' }` — and **no** `rrule` |
| `onADateWithNoTimeEmitsT0000` | same | Pick `On a date`, set the date, do not add a time | `occurrenceDate` ends `T00:00` — one canonical form, never a bare date |
| `switchingRepeatToOnceKeepsTheAnchorAndDropsTheRule` | same | Seed a `FREQ=WEEKLY…` value, switch to `On a date` | Emits `{ kind:'once', occurrenceDate: <the seeded anchor> }` |
| `switchingOnceToRepeatKeepsTheAnchorAsTheFirstOccurrence` | same | Seed a `once` value, switch to `On a schedule` | The anchor is preserved; the rule is built fresh |
| `noDateEmitsTheClearValue` | same | Seed any value, pick `No date` | Emits `{ kind:'none' }` |
| `repeatControlStillEmitsCanonicalStrings` | same | **Existing M5 table, unchanged**: weekly, ordinal weekday, last weekday, last day of month, yearly, completion | Every shape still emits a canonical string, built through the port and never by hand; the mode toggle still discards the other repeat mode's qualifiers |
| `aTimeLandsInTheAnchorAndNotInTheRule` | same | **Existing M5 pin** | Unchanged |
| `oneOffBadgeReadsOnDate` | `dates/DateBadges.test.tsx` | A row with `occurrence_date='2026-03-09T14:00'`, `rrule` null | Exactly one date chip, reading **`On Mon 9 Mar, 2pm`** |
| `recurringBadgeKeepsTheBareChipBesideRepeats` | same | Same occurrence with an `rrule` | Two chips: `Mon 9 Mar, 2pm` (no `On `) and `Repeats …` |
| `oneOffAtMidnightRendersDateOnly` | same | `occurrence_date='2026-03-09T00:00'`, no rule | `On Mon 9 Mar` — no time |
| `noOverdueOrDueBadgeAnywhere` | same | A row dated in the past, a row dated today, a row dated in the future | **No** chip contains `Overdue`, `Due today` or `Due `; the past row's chip is the same gray class as the future row's |
| `engageHeaderShowsNoOverdueCount` | `engage/EngageDates.test.tsx` | Engage with several past-dated rows | No element matching `/overdue/i` anywhere on the screen, in either the mobile or the desktop header |
| `engageInlineEditorHasNoDueField` | same | Open a row's `dates` expander | A `Defer until` field and a `Repeat`-mode control; **no** control labelled `Due` |
| `engageInlineEditorSetsAOneOff` | same | Open the expander, pick `On a date`, set date + time, Save | One mirror write, one outbox entry, zero fetches; the row's badge becomes `On …`; the panel closes |
| `engageInlineEditorClearsAOneOff` | same | On a one-off row, pick `No date`, Save | `occurrence_date` and `rrule` both null; the date chip is gone; the row is still in `next` |
| `anUntouchedPanelDoesNotClearAnExistingSchedule` | same | Open the expander on a recurring row, change **only** the defer date, Save | `rrule` and `occurrence_date` byte-identical; exactly one item row written |
| `engageEllipsisStillOpensOnlyTheDateEditor` | same | **Existing M8 pin** | Unchanged — the expander still contains no `w`/`s`/Move/Delete |
| `organizePanelHasFourControls` | `clarify/OrganizeDates.test.tsx` | Open the organize panel | Contexts, Attach to project, Defer until, When — **four**; **no** `Due` control and still **no** minutes/energy control |
| `organizePanelRFocusesTheWhenControl` | same | Press `r` with the panel open and nothing focused | The When control's first tab has focus |
| `organizePanelHasNoUKey` | same | Press `u` with the panel open | **Nothing happens** — no focus move, no write. (The panel's keys were never in `KEYMAP`, so `documentedScreenKeysAllHaveAnEffect` is unaffected) |
| `clarifyCommitsAOneOffInOneTransaction` | `clarify/Clarify.test.tsx` | Clarify → `n` (next action) with a `when` of `{kind:'once'}` and a context selected | One `applyLocal`; the item and the link written together; zero fetches; the item carries `occurrence_date` and `rrule: null` |
| `projectRowMenuSaysDatesDeferWhen` | `project/ProjectDates.test.tsx` | Open a project row's `⋯` | The entry reads `Dates: defer, when…` and opens the inline editor |
| `projectSlotIgnoresAOneOffsDate` | same | A project whose leading `next_action` is a past-dated one-off, plus a later peer | The one-off still fills the Next action slot; the project is **not** stalled; `leadingNextActionId` stays date-blind |
| `keymapIsUnchangedByM10` | `keys.test.ts` | The engage and project binding sets, and the absence of `u` in both | Identical to what `keymapIsUnchangedByM8` asserts — M10 adds and removes **no** `KEYMAP` entry. (Rename the existing test or add this one beside it; do not weaken it) |
| `captureFirstCommitIsUnchanged` / `screensAreLazyLoaded` / `recurrenceNotOnTheCapturePath` / `tabBarNotInFirstCommit` / `globalKeysIsNotInTheFirstCommit` | `App.test.tsx` | **Existing pins, must pass UNMODIFIED** | Unchanged |
| `noDueDateAnywhereInTheClient` | `App.test.tsx` (source scan) | Scan every file under `web/src/` excluding `*.test.*` | **Zero** occurrences of `due_date`, `dueDate`, `isOverdue`, `isDueToday`, `overdueCount`, `RepeatFields` or `RecurrenceValue`. This is the "the removal is genuinely complete, not a dead branch" gate |
| `noDueDateAnywhereInGo` | `internal/api/embed_test.go` or a small new Go scan test | Scan every `.go` and `.sql` file outside `*_test.go` and `migrations/00004*.sql` | **Zero** occurrences of `due_date` / `DueDate`. `00004_dates.sql` and `00005`'s Down are the only permitted mentions, and only inside `migrations/` |

### 8.6 Manual / not automated

Filed as new items in `docs/operations.md`:

- **M-18 — the migration on the live deployment (the acceptance test for M10).**
  Before deploying: `docker exec gtdd gtdd backup`, record the path, and record
  `SELECT COUNT(*) FROM items WHERE due_date IS NOT NULL AND occurrence_date IS
  NULL` and a couple of `(id, title, due_date)` rows. Let every device sync to
  empty. Deploy. Confirm: the startup log names a `pre-migration-4-*.db`
  snapshot; those exact rows now carry `occurrence_date = '<due>T00:00'`; the
  desktop client shows them dated within one sync interval **with no cursor
  reset**; and the pending count is zero on every device.
- **M-19 — a one-off end to end, offline, on the phone.** Physical Android,
  installed PWA, airplane mode. Capture "dentist", clarify → next action → When →
  `On a date` → tomorrow, `add a time` → 14:00. Confirm the `On <date>, 2pm`
  badge, the row in Engage → Scheduled, and the row in Engage → Next in
  date order. Reconnect; confirm it on the desktop client within one sync
  interval. Complete it; confirm **no** second instance appears and the undo bar
  restores it unchanged.
- **M-7 (capture latency) is not re-run.** `App.tsx`, `Capture.tsx`, `main.tsx`,
  `TabBar` and `GlobalKeys` are untouched and every changed module is inside an
  already-lazy chunk. Record the reasoning, as M7 and M8 did.
- Two browser profiles against `make run`, both offline: A edits a migrated row's
  title, B edits its occurrence date. Both go online. Both settle on the same row
  with an empty outbox on each.

---

## 9. Docs, DOX and build chores

**Build:** `make build-web` and `git add web/dist` (never `git add -u`).
`VERSION` → **1.4.0**. `make test` is the gate.

**DOX delta** — the closeout pass, listed so the implementer knows what the
architect will change and does not pre-empt it:

- **root `DOX.md`** — the M10 status paragraph (first feature removal, first data
  migration, what was migrated and what was lost); the **Dates & recurrence**
  Feature Map entry loses "due dates" and "overdue surfacing" and gains one-off
  dated items; the "no scheduler, no cron" claim is re-affirmed; the cut list
  gains M10's cuts (§11).
- **`internal/domain/DOX.md`** — `Item` carries **four** M5 scheduling fields;
  `ValidateItemDates`'s signature and its "no relation between defer and due"
  sentence go; state that `occurrence_date` **without** an `rrule` is the
  one-off, and that the rule → anchor implication remains one-directional.
- **`internal/store/DOX.md`** — the `items` column list; `ItemPatch`'s clear
  flags (**two**, plus the new `ClearOccurrenceDate`); a new bullet under
  Database recording that `00005` is the first migration to **change data**, that
  `ALTER TABLE ... DROP COLUMN` is not the forbidden rebuild and why, and — under
  Sync engine — the §3.2 rule that the migration bumps `server_seq` and
  deliberately leaves `updated_at`, with the same-HLC-different-content window
  and how `duplicate` closes it. Verification gains the `00005` cases.
- **`internal/api/DOX.md`** — both DTO sets carry **four** scheduling fields;
  correct the sentence saying `occurrence_date` has no clear path; record that a
  stale client's `due_date` is accepted and dropped, with the reason rejection is
  not an option (`invalid` ⇒ stuck **and** undeletable).
- **`web/DOX.md`** — the Dexie schema block becomes **version 4** with the v4
  upgrade's prohibitions (including "must not write `occurrence_date`"); the
  `queries.ts` surface list loses `isOverdue`/`isDueToday`/`overdueCount`; the
  "`next` list sorts (due_date …)" sentence is rewritten; the mint's carried
  fields lose the due offset; the "Date boundaries are strict and asserted"
  bullet keeps only the defer boundary; the port table is **unchanged** (six
  pairs) and should say so explicitly; the M10 scope paragraph.
- **`web/src/ui/DOX.md`** — the hand-kept keyboard table (organize `d`/`r`, no
  `u`); the `dates/` ownership line and the Feature Map entry
  (`RepeatFields.tsx` → `WhenFields.tsx`); the "No overdue badge on the tab bar"
  bullet is **deleted as stale** rather than reworded; the project row menu
  wording.
- **`docs/operations.md`** — the M10 upgrade note (backup, sync to empty, deploy,
  cold-launch each installed client once) and checklist items **M-18** / **M-19**.
- **Left unchanged, deliberately:** `docs/m4-clarify-engage-design.md` and
  `docs/m5-dates-recurrence-design.md`. They are dated records of what those
  milestones built, not contracts. `.gitea/DOX.md`, `internal/auth/DOX.md`,
  `cmd/gtdd/DOX.md` and `.claude/agents/DOX.md` are untouched by this change.

---

## 10. What the implementer must not do

- **Do not skip the migration's data half.** If `00005` turns out to be
  inconvenient, stop and come back — silently dropping the column is the one
  outcome this design exists to prevent.
- **Do not bump `updated_at` in the migration.** §3.2. If you find yourself
  wanting an HLC in SQL, the design is being re-derived.
- **Do not rebuild the `items` table.** `DROP COLUMN` only.
- **Do not reject or 400 an unknown `due_date` on the wire.** §3.5.
- **Do not replicate the migration in the Dexie v4 upgrade**, and do not let that
  upgrade touch `updated_at`/`created_at`/`deleted_at`/`live`/`server_seq`, the
  outbox, or anything in `mutate.ts`.
- **Do not leave `due_date=?` in `applyItem`'s hand-written `UPDATE`.** E17.
- **Do not add a second component or entry point that writes `occurrence_date`.**
  One control, one `setWhen`.
- **Do not reintroduce "overdue" under another name** — no past-occurrence
  colour, no "late" chip, no count.
- **Do not touch `KEYMAP`**, `dates.ts`/`dates.go`, `recurrence.ts`/`recurrence.go`
  or any shared port fixture. If a port fixture needs editing, the design is
  wrong (§2).
- **Do not rewrite `docs/m5-dates-recurrence-design.md`.**
- **Do not delete an existing test to make a change pass.** Two are legitimately
  *amended* (`TestMigration00004DownOrderIsNotLoadBearing`,
  `TestApplyItemUpdatesEveryDateColumn`); everything else in §8 marked
  "existing pin" must pass unmodified.

---

## 11. Explicitly cut — not deferred by accident

- **Any form of "overdue".** Not on `occurrence_date`, not date-only, not as a
  colour, not as a count. §3.9.
- **Migrating `due_date` into `defer_date` instead.** A due date is not a "hide
  this until"; that migration would make every dated row *disappear* until its
  day, which is worse than losing the flavour.
- **Keeping `due_date` on the wire as an always-null field "for one release."**
  §3.5 — a deprecation with no removal date outlives the milestone whose subject
  is completeness, and a single-artifact deploy cannot phase it anyway.
- **A client-side replication of the data migration.** §5.2, E9.
- **A separate "Happens on" field beside "Defer until."** §3.10.
- **A new Engage tab, nav tab or route for one-offs.** `scheduled` already holds
  them and `next` already sorts them.
- **`ClearSeriesID`.** Series membership stays provenance.
- **Any time-of-day filtering, reminder, notification, cron or server job.**
  Still none anywhere in this product.
- **A repair sweep for rows a stale client writes with only a `due_date` after
  the deploy.** The key is dropped on arrival, so there is nothing to repair.
- **Renaming `defer_date`.** It is unchanged and correct.

---

## 12. Summary for the approval gate

**What M10 does.** Adds a one-off dated item — *"this happens on Tuesday at
14:00"*, as distinct from the existing *"defer until Tuesday"* — and removes
`due_date` completely: the column, the wire field, the overdue count and the
overdue / due-today badges.

**How half 2 pays for half 1.** Every existing due date is **migrated into
`occurrence_date` at `T00:00`**, which is the field the new feature uses. The
day you typed is preserved; the deadline flavour is not.

**Irreversible, and where the line is.** Migration `00005` drops the `due_date`
column. Its Down restores the column's *shape*, all NULL — **the values cannot be
recovered from the database.** The only recovery is a file restore from a backup,
and a restore costs every device a full `reset` re-pull (which works, and is
drilled — M-13 passes).

**What you must do before deploying — not optional:**

1. **`docker exec gtdd gtdd backup`** and note the path. The automatic
   pre-migration snapshot will also fire, but it can be disabled by env, is
   skipped above a size guard, and lives in the same volume as the database it is
   protecting.
2. **Let every device sync until the pending count is zero**, then deploy. A row
   with an unsynced offline edit at the moment of the migration will have that
   edit win last-writer-wins — and will end up with **no date at all**.
3. After `docker compose up -d`, **cold-launch each installed client once** so it
   picks up the new service worker.

**What you will lose, exactly — three things, all small and all named:**

1. **The due offset on a recurring task.** A repeating item whose due date sat a
   few days before its occurrence keeps the occurrence and loses the offset. Only
   rows that had *both* are affected; rows with a due date and no occurrence are
   migrated intact.
2. **The overdue and due-today badges, and the Engage header's overdue count.**
   Nothing replaces them. Past-dated work is not lost: a one-off whose day has
   passed sorts to the **top of the Next list** and stays in Scheduled, which is
   the job the badge was doing.
3. **A row you edit offline across the deploy window** (step 2 above) ends with no
   date. One row, avoidable by syncing first.

**One thing you may see once, then not again:** a device still running the old
app after the deploy can render a gray **`Due undefined`** chip on rows it pulls
fresh. It is cosmetic and disappears the moment that device cold-launches onto
the new service worker.

**What does not change:** no scheduler, no cron, no server job, no reminder, no
new endpoint. The six Go↔TypeScript port pairs are untouched — no shared fixture
contains a due date. The capture path, the boot order and the 500 ms budget are
untouched, so capture latency is not re-measured. `KEYMAP` gains and loses
nothing.

**Ships as `VERSION` 1.4.0** on branch `m10-one-off-dates` off `main` at
`9933a8b`.

---

# Amendment A1 — production `due_date` is empty; rebase to v1.3.2

Raised after the design above was written and before the approval gate. Nothing
in §1–§11 is rewritten; this section amends §12 outright and adds a required
pre-flight step. Read §12 as **superseded by A1.6**.

## A1.0 Rebase

`main` is now **`57bdbe8` = v1.3.2** — PR #10 (the capture-list row contract) is
merged. **Branch M10 off `57bdbe8`, not `9933a8b`.** Still ships as `VERSION`
**1.4.0**. PR #10 touched `web/src/ui/ItemList.tsx`, its test and
`web/src/ui/DOX.md`; M10 touches none of the three, so the rebase is mechanical.
Everywhere §1–§11 says "off `main` at `9933a8b` (v1.3.1)", read `57bdbe8`
(v1.3.2).

## A1.1 The new fact

> "In production data, `due_date` is unused in all rows. We can consider dropping
> the column itself, as it's a safe operation."

If that holds, `00005`'s migrating `UPDATE` matches **zero rows** on the live
deployment. Everything downstream of it collapses with it: no rows to give a
fresh `server_seq`, no same-HLC window (§3.2), no LWW race against a concurrent
offline edit, no deploy-window hazard (E5), and nothing in "what you lose"
except overdue itself.

**That is a change to the risk profile, not to the code.** The distinction is
the whole of this amendment.

## A1.2 Ruling: the migrating `UPDATE` stays

**Keep it.** Reasons, in order of weight:

1. **The claim is about one database at one moment; the migration outlives
   both.** It will also be run against the gitignored `make run` dev database
   (which was built while M5's due-date UI was the only way to date a task, so it
   almost certainly *does* have due dates), against any backup taken before M10,
   and against any future second deployment. And the repo has a *documented,
   drilled routine* — the restore drill, M-13, which passes — whose entire shape
   is "run the current binary against an older file". A migration that is only
   correct against today's production database is not correct.
2. **It is self-neutralising, and provably so.** With zero matching rows the temp
   table is empty, the `UPDATE ... WHERE id IN (SELECT id FROM m10_due)` touches
   nothing, and the counter statement is `max(value, MAX(server_seq))` — a no-op.
   No row is rewritten, no `server_seq` is bumped, no change event is emitted.
   The cost of keeping it is **design, test and documentation surface, not
   runtime behaviour**, and that surface is already written and already reviewed.
3. **Deleting reviewed safety machinery to save surface, on the strength of an
   unverified claim, is the wrong trade for an irreversible operation.** A1.3
   turns the claim into a measurement — but even a measurement that reads zero
   only licenses the *deploy ceremony* to shrink, not the migration to lose its
   only guard.
4. **What a plain `DROP COLUMN` would silently lose:** on any non-empty
   database, every `due_date` value, with **no error, no log line, and no way to
   tell afterwards that anything was ever there.** That is the failure class this
   repo names most often — invisible, unrecoverable — and it would be the only
   place in the codebase where data is destroyed without leaving a tombstone.
   Every other destructive path here is a soft delete.

**Rejected alternative, recorded so it is not re-proposed:** `DROP COLUMN` plus a
`RAISE(ABORT)` guard that refuses to migrate a non-empty column. It is cheaper
than the `UPDATE` and it is loud rather than silent — but it converts "a stale
backup is restored" into "the server will not boot", on a self-hosted personal
deployment with `restart: unless-stopped`, which `compose.yml` already warns
turns a startup failure into a silent crash loop. Trading silent data loss for a
silent crash loop is not an improvement.

**No test is deleted on the strength of A1.1.** §8.2's `00005` cases seed real
due-dated rows and exercise the data half against real SQLite; that is exactly
what keeps a never-firing branch trustworthy. Removing them because production
will not hit the path is how a dormant branch rots into a live bug the first time
someone restores an old file.

## A1.3 Pre-flight check — required, whichever way the count comes out

The claim gates an irreversible operation, so it is measured, not trusted.

**The live database file cannot be read directly, and it is worth saying why.**
It is WAL-mode with a live writer; a WAL *reader* needs write access to the
`-shm` file, so a `-v gtd-data:/data:ro` helper container fails with an opaque
"unable to open database file" — the same gotcha `docs/operations.md` already
records for `gtdd backup` ("run it as the user that owns the DB file"). And the
image ships no `sqlite3` and `gtdd` has no SQL subcommand. So there are exactly
two honest routes, and both are clean:

**Route 1 (primary) — the sync feed.** Uses only the running server and the same
wire the client uses. No volume access, works against the tunnel hostname.

```sh
HOST=https://gtd.example.com
TOKEN=$(curl -sS -X POST "$HOST/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"username":"<you>","password":"<pw>","device_name":"preflight"}' \
  | jq -r .token)

cursor=0; migrate=0; dropped=0
while :; do
  page=$(curl -sS -H "Authorization: Bearer $TOKEN" "$HOST/api/sync?since=$cursor&limit=1000")
  migrate=$(( migrate + $(jq '[.changes[]|select(.kind=="item")|.row
              |select(.due_date != null and .occurrence_date == null)]|length' <<<"$page") ))
  dropped=$(( dropped + $(jq '[.changes[]|select(.kind=="item")|.row
              |select(.due_date != null and .occurrence_date != null)]|length' <<<"$page") ))
  [ "$(jq -r .has_more <<<"$page")" = true ] || break
  cursor=$(jq -r .cursor <<<"$page")
done
echo "will migrate: $migrate   will lose a due offset: $dropped"
```

**Expected output: `will migrate: 0   will lose a due offset: 0`.**

Two things about it that matter:

- **It must be run before the deploy, against the OLD binary.** After the deploy
  the wire has no `due_date` key at all and both counts read `0` **vacuously**.
  A check that cannot fail is not a check.
- The feed at `since=0` includes tombstones and `done` rows, which is exactly the
  population the migration touches. That is deliberate, not a leak.

**Route 2 (confirmation, free) — count inside the backup you are taking anyway.**
`gtdd backup` writes a WAL-free, `journal_mode=delete` file, so a read-only
`sqlite3` opens it without the `-shm` problem:

```sh
BACKUP=$(docker exec "$(docker compose ps -q gtdd)" gtdd backup)   # -> /data/backups/gtd-….db
docker run --rm --volumes-from "$(docker compose ps -q gtdd)" alpine:3 sh -c \
  "apk add --no-cache sqlite >/dev/null 2>&1 && sqlite3 '$BACKUP' \
   'SELECT COUNT(*) FILTER (WHERE occurrence_date IS NULL),
           COUNT(*) FILTER (WHERE occurrence_date IS NOT NULL)
    FROM items WHERE due_date IS NOT NULL;'"
```

`--volumes-from` avoids having to know the compose-prefixed volume name
(`compose.yml` declares `gtd-data`, which Docker names `<project>_gtd-data`).
**Expected output: `0|0`.**

**The check selects the deploy path; it is not a gate that must read zero.**

| Result | Meaning | Do this |
| --- | --- | --- |
| `0 0` | The claim holds. The migration will match nothing and emit no change events | Deploy on the **short path** (A1.6). No sync-to-empty ceremony |
| `migrate > 0` | Those rows will gain `occurrence_date = '<due>T00:00'` and each gets a fresh `server_seq`, so every device re-pulls them | Deploy on the **full path**: let every device sync to a zero pending count **first** (E5), then deploy |
| `dropped > 0` | Those rows have *both* a due date and an occurrence; the migration keeps the occurrence and the due date is discarded (E1) | List them (same query, `SELECT id, title, due_date, occurrence_date`) and decide before deploying. This is the one value the migration cannot preserve |

## A1.4 What A1.1 changes in the design, exactly

- **§4 (the migration), §5 (file-by-file), §7 (edge cases) and §8 (tests):
  unchanged.** Every edge case stays reachable on *some* database and every test
  stays worth writing; E1, E2, E3, E5 and E21 simply become dev-database and
  restored-backup cases on this deployment rather than production ones.
- **§8.6's M-18** gains A1.3 as its first step, before the backup, and its
  expected result becomes "both counts zero; the startup log names a
  `pre-migration-4-*.db` snapshot; **no** device reports a changed row and no
  cursor moves". On a zero count, "the desktop client shows them dated within one
  sync interval" has nothing to observe — say so rather than leaving an
  unfalsifiable step.
- **§12 is superseded by A1.6.**

## A1.5 The one thing that does not change

`internal/store/sync_apply.go:160` hand-writes `due_date=?` in `applyItem`'s
`UPDATE` column list. Verified again. Left stale against a dropped column it is
not a silently missing field — it is a SQL error inside `Apply`'s single
transaction: **HTTP 500, the whole batch rolled back, and the client's 5xx
backoff retrying the same doomed batch forever.** Stall mechanism 3, resurrected,
and reachable by any push at all rather than by a crafted row. It is the most
dangerous line in this milestone whichever way A1.2 had gone, and it is
completely independent of how much data the column holds.
`TestApplyItemUpdatesEveryDateColumn` (§8.2, reduced to four columns) is the
guard, and `store.Apply` returning a **nil error** is the assertion that must not
be weakened.

## A1.6 Summary for the approval gate (replaces §12)

**What M10 does.** Adds a one-off dated item — *"this happens on Tuesday at
14:00"*, as distinct from the existing *"defer until Tuesday"* — and removes
`due_date` completely: the column, the wire field, the overdue count and the
overdue / due-today badges.

**Good news, and it changes the deploy.** You reported that no row in production
uses `due_date`. If the pre-flight check below confirms it, the migration matches
**zero rows**: nothing is rewritten, no row's `server_seq` moves, no device
re-pulls anything, and there is **no data to lose**. The elaborate deploy
ceremony an earlier draft of this summary called for is then unnecessary.

**Required first step — one command, before deploying.** Run the sync-feed count
in A1.3 against the **running old build** (it reads `0 0` vacuously once the new
build is live, so it cannot be done afterwards). Expected:
`will migrate: 0   will lose a due offset: 0`.

- **If it reads `0 0` — the short path.** Take a `gtdd backup` (routine, not
  ceremony), `docker compose up -d`, then cold-launch each installed client once
  so it picks up the new service worker. That is the whole deploy.
- **If either number is above zero**, the migration is doing real work: follow
  the full path in A1.3 — let every device sync to a zero pending count *before*
  deploying, and review any row in the second count, which is the one case the
  migration cannot fully preserve.

**Still genuinely irreversible, and unchanged by any of the above.** Migration
`00005` drops the `due_date` column. Its Down restores the column's *shape*, all
NULL — **column values cannot be recovered from the database**, only from a file
restore. The automatic pre-migration snapshot fires (the log names the file), but
take the explicit `gtdd backup` anyway: the snapshot can be disabled by env, is
skipped above a size guard, and lives in the same volume as the database it
protects.

**What you lose, assuming the check reads `0 0`: one thing.** The overdue and
due-today badges and the Engage header's overdue count. Nothing replaces them —
that is what you asked for, and past-dated work is not hidden: a one-off whose
day has passed sorts to the **top of the Next list** and stays in Scheduled,
which is the job the badge was doing.

**One thing you may see once, then not again:** a device still running the old
app after the deploy can render a gray `Due undefined` chip on rows it pulls
fresh. Cosmetic; it disappears the moment that device cold-launches onto the new
service worker.

**Why the migration is still in the design even though it will do nothing here.**
It costs nothing at runtime when it matches nothing, and it is the difference
between *moving* your data and *deleting* it on every other database this binary
will ever open — your dev database, any backup taken before today, and the
restore drill you already run. Deleting it would make a plain `DROP COLUMN` the
only place in this codebase that destroys data with no error and no tombstone.

**What does not change:** no scheduler, no cron, no server job, no reminder, no
new endpoint. The six Go↔TypeScript port pairs are untouched — no shared fixture
contains a due date. The capture path, the boot order and the 500 ms budget are
untouched, so capture latency is not re-measured. `KEYMAP` gains and loses
nothing.

**Ships as `VERSION` 1.4.0** on branch `m10-one-off-dates` off `main` at
**`57bdbe8`** (v1.3.2).
