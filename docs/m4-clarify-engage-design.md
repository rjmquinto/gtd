# M4 — Clarify & Engage (design + test plan)

Status: **implemented and closed out.** `make test` green (Go suite plus 172
frontend tests). Kept as the milestone's design record; the DOX tree is the
living contract.

**Revision 2 (scope change, pre-implementation): `time_minutes` and `energy` are
dropped from M4 entirely** — the user does not filter by time available or
energy. They are **not deferred to a later milestone; they are cut.** Do not
re-add them speculatively. `delegated_to`, `sort_key` and `source_item_id` all
stay. Migration 00003 is now **four columns** (three on `items`, one on
`projects`), and the engage filter set is **list + contexts only**.

M4 turns the app from "a capture box with a list" into the GTD loop: process the
inbox one item at a time, keep projects honest about their single next action,
and pick work from a filtered list of next actions. Everything M3 bought stays
bought — **icon tap → caret in the capture field under 500 ms** is still the
binding constraint, and every rule below is subordinate to it.

`internal/domain` gains real M4 content (the detail validator and the
action-ordering rule) and stays free of DB and HTTP imports — the only new
stdlib import is `math`.

---

## 1. Decisions (each one, and why)

| Question | Decision | Tradeoff taken |
| --- | --- | --- |
| **"Enforced single next action"** | **Structural, not stored.** Every action in a project keeps its own status. *The* next action is **derived**: the live `next_action` item of that project with the lowest `(sort_key, created_at, id)`. Promoting an action writes its `sort_key` below the incumbent's — one row, one write. | The invariant becomes unbreakable: it is a `min()` over a set, so two devices promoting different actions offline **converge with no repair step**. The status-based alternative (demote the incumbent) needs a status that means "project action, not next" — which we do not have, and adding one means widening the `items.status` CHECK, which in SQLite means a table rebuild, which with `foreign_keys=ON` would cascade-delete every `item_contexts` row. Cost: `GET /api/items?status=next_action` over-reports (it returns every project's whole queue, not just leaders). Accepted — REST is the dev console; the client reads `/api/sync`. |
| **`sort_key` type** | `REAL NOT NULL DEFAULT 0.0`. Midpoint insertion; renumber `1.0…N` when neighbours collapse below `1e-9`. | Simple, no lexicographic-key library. Cost: an occasional O(N) renumber that enqueues N outbox entries. Projects are small; accepted. |
| **Does M4 ship drag-reorder?** | **No.** `[` / `]` (move up / move down) inside a project view only, plus "make this the next action". | Drag-and-drop on a PWA is touch-event work with no GTD payoff. The column ships now so the reorder UI is a pure client change later. |
| **Engage list ordering** | Oldest first: `(created_at, id)`. `sort_key` is **project-scoped and is not used in engage**. | GTD's answer to "which one" is context plus judgement, not a priority field, and M4 adds no priority column. Oldest-first surfaces what has been sitting. Pure client sort — changeable with no schema cost. |
| **What happens to a decomposed inbox item?** | **`trash`.** | `done` would stamp `completed_at` on something that was never done and would inflate any future completion count. `trash` is the GTD-correct "this note is no longer needed", the row survives and syncs (it is a *status*, not a tombstone), and `trash -> inbox` restores it. |
| **When does clarify spawn vs. re-status?** | **A decision that produces exactly one entity re-statuses the source item in place** (`s`, `r`, `t`, `d`, `w`, `n`). **A decision that produces more than one entity spawns them and trashes the source** (`p` = project + first action, `x` = decompose). | One rule, no special cases. Cost: every project created from clarify leaves one trashed item behind. That trashed item is the provenance record, so the cost buys something. |
| **`source_item_id` provenance link** | **Yes — on `items` and `projects`. A plain nullable `TEXT`, with NO `REFERENCES` clause and NOT checked by `checkParents`.** | The user named the exact workflow ("doctor consultation" → 2 projects + 1 standalone action), so the weekly-review value is real. But a real FK would force `checkParents` to validate a **self-referential** parent inside the same push batch, and a `missing_parent` rejection would wedge an entire decomposition over a cosmetic breadcrumb. Soft link: the UI resolves it with a Dexie `.get()` and renders nothing if the row is absent. |
| **Which deferred M1 columns land?** | **Three: `delegated_to`, `sort_key`, `source_item_id`** (plus `source_item_id` on `projects`). **`energy` and `time_minutes` are cut, not deferred** — the user does not filter by time available or energy, so the columns, the validation, the DTO fields, the Dexie keys and the filter UI all simply do not exist. | Nothing to re-add later "for completeness". If a time/energy filter is ever wanted it is a fresh migration with a fresh decision behind it — not a half-built feature sitting in the schema. |
| **`delegated_to`** | **Free-text `TEXT NOT NULL DEFAULT ''`**, max 200 runes. Not structured. | A "person" entity is a fifth synced table, a fifth `Kind`, a fifth collision resolver, and a fifth Dexie store — for one user with no contact list. Free text is the whole feature. |
| **New columns carry CHECK constraints?** | **No.** `domain.ValidateItemDetail` and `store.validateChange` are the enforcement. | `internal/store/DOX.md` already says "a CHECK constraint must never be what catches these". Without CHECKs, migration Down is four clean `DROP COLUMN`s (verified against SQLite 3.45); with them, Down becomes version-dependent. Cost: raw SQL could write an over-long `delegated_to`; nothing outside `internal/store` writes SQL. |
| **New status values?** | **None.** Item statuses stay exactly the seven M1 defined. | Avoids the `items` table rebuild and the `foreign_keys=ON` cascade landmine described above, and leaves the 7×7 transition matrix untouched. |
| **Stalled-project detection: M4 or M6?** | **M4 ships the passive indicator** — an active project with zero live `next_action` items shows a "no next action" badge in the project list and an empty-state prompt in the project view. **M6/v2 keeps the review *workflow*** (a dedicated stalled screen, ordering, sweep). | The badge is a one-line derived query over data the next-action enforcement already computes. Shipping a project view that silently lets you stall would be shipping the bug. |
| **Navigation model** | **Five tabs, bottom bar on mobile / top row on desktop, same component:** Capture (`/`) · Inbox (`/inbox`) · Engage (`/engage`) · Projects (`/projects`) · More (`/more`). Clarify (`/clarify`) is entered *from* Inbox, not a peer tab. | Bottom bar is thumb reach. Capture stays the app's home and the `start_url`, so the cold-start destination is unchanged. |
| **Router** | **~40 hand-written lines**: `routes.ts` grows its (still pure) route table; a new `nav.ts` owns `navigate()` / `useRoute()` over `history.pushState` + `popstate`. No router library. | `web/DOX.md` forbids a router library. Deep links work offline already — the Go SPA fallback and the SW `navigateFallback` both serve `index.html` for any extensionless path, so **`internal/api/static.go` needs no change**. |
| **Engage filter state** | **URL query params** on `/engage` (`?list=&ctx=`). | Survives reload for free, is bookmarkable, needs no schema and no `meta` key. |
| **Server endpoints for engage/clarify/projects** | **None.** 100 % Dexie reads through a new read-only `src/db/queries.ts`; all writes through `mutate.ts`. | The UI never reads the network. Existing REST endpoints grow the new fields only so the dev console stays usable. |
| **Clarify draft persistence** | The **decompose draft** persists to `meta.clarify_draft`, debounced 500 ms, cleared inside the commit transaction. The clarify queue position and the skip set are **session-only React state**. | `meta` is not a mirror table and needs no `db.version()` bump; writing it stamps no HLC and enqueues nothing, so it is **not a second write path**. A 30-second decomposition lost to an Android tab eviction is exactly the failure this product exists to prevent. The queue *position* is not state — the queue is derived from Dexie, and a reload should legitimately re-show skipped items. |
| **`src/ui/` DOX boundary** | **Yes — create `web/src/ui/DOX.md`** (`web/DOX.md`'s recorded M4 revisit trigger). Screen sub-folders (`clarify/`, `engage/`, `project/`, `inbox/`, `more/`, `nav/`) get **no** docs. | `src/ui/` goes from 5 files to ~20 with a genuinely different audience and its own contract (no Dexie writes except through `mutate.ts`, the keyboard verb table, the first-commit rule). The sub-folders are grouping folders whose doc would only repeat the parent. |
| **`src/sync/` split** | **Not yet.** `web/DOX.md` said "`src/ui/` first, then `src/sync/` if the loop outgrows one file." M4 does not touch the loop. | Deferred to M5, where recurrence may genuinely grow it. |
| **Manifest / service worker / `index.html`** | **Unchanged.** No new shortcut, no new `share_target`, no SW change. | The manifest's `id` and `start_url` are load-bearing for install identity; changing it for an "Inbox" shortcut buys nothing against the capture budget. |

---

## 2. Schema

### 2.1 Migration `internal/store/migrations/00003_clarify.sql`

**Four** `ADD COLUMN`s — three on `items`, one on `projects` — and one partial
index. **No table rebuild** — a rebuild would need `DROP TABLE items`, and with
`foreign_keys=ON` (our fixed pragma) that cascade-deletes every `item_contexts`
row, hard-deleting rows that must only ever be tombstoned. Verified against
SQLite 3.45: every statement below succeeds, and the Down succeeds in the stated
order.

```sql
-- +goose Up
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN delegated_to TEXT NOT NULL DEFAULT '';
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN sort_key REAL NOT NULL DEFAULT 0.0;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN source_item_id TEXT;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE projects ADD COLUMN source_item_id TEXT;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_items_project_next ON items (project_id, sort_key)
  WHERE deleted_at IS NULL AND status = 'next_action';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX idx_items_project_next;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE projects DROP COLUMN source_item_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN source_item_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN sort_key;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN delegated_to;
-- +goose StatementEnd
```

**Down ordering is load-bearing.** `idx_items_project_next` is a partial index
over `(project_id, sort_key)` with `status` in its `WHERE`, so **the index must
be dropped first** or `DROP COLUMN sort_key` fails with
`error in index idx_items_project_next after drop column`. `project_id` and
`status` are pre-existing columns and are not dropped, so no other ordering
constraint applies; the three item columns and the one project column may be
dropped in any order once the index is gone. Verified against SQLite 3.45.

**The migration must not touch `server_seq` or `updated_at` on any row.**
`ADD COLUMN` with a constant default does not — that is precisely why it is used
instead of a rebuild-and-copy. A migration that bumped `server_seq` would make
every device re-pull its entire mirror on the next sync.

### 2.2 Dexie `db.version(2)` — `web/src/db/schema.ts`

```
items:         'id, live, status, [live+status], project_id,
                [live+project_id], [live+status+project_id]'
projects:      'id, live, status, [live+status]'
contexts:      'id, live, name'
item_contexts: 'id, live, item_id, context_id, [item_id+context_id],
                [live+item_id], [live+context_id]'
outbox:        '++seq, kind, id, [kind+id]'
meta:          'key'
```

**This is the final index list.** Dropping the time/energy filters removes no
index — none of them existed for those filters. Every listed key earns its place:

| Key | Used by |
| --- | --- |
| `[live+status]` | inbox queue; the engage status set (`next`/`waiting`/`someday`) |
| `[live+status+project_id]` | the leader query — live `next_action` items of project P |
| `[live+project_id]` | a project's full action list; the `deleteProject` live-children cascade |
| `[live+context_id]` | the engage context OR-filter |
| `[live+item_id]` | context chips for a set of items; the `deleteItem` / `unlinkContext` cascades |
| `project_id`, `live`, `status`, `name`, `item_id`, `context_id`, `[item_id+context_id]` | carried over from v1 unchanged; removing a key from a Dexie version drops the index, so they are retained rather than pruned |

Version 1 is **never edited in place**. The upgrade function backfills defaults:

```ts
.upgrade(async (tx) => {
  await tx.table('items').toCollection().modify((r) => {
    if (r.delegated_to === undefined) r.delegated_to = ''
    if (r.sort_key === undefined) r.sort_key = 0
    if (r.source_item_id === undefined) r.source_item_id = null
  })
  await tx.table('projects').toCollection().modify((r) => {
    if (r.source_item_id === undefined) r.source_item_id = null
  })
})
```

**The single most dangerous thing in this milestone.** The upgrade MUST NOT:
- change any row's `updated_at`, `created_at`, `deleted_at`, `live` or `server_seq`;
- add, remove or modify any `outbox` entry;
- call `ensureClock()`, `writeOp()` or anything in `mutate.ts`.

If it stamped an HLC and enqueued, every device would push its entire mirror on
upgrade and the last device to upgrade would win LWW on every row in the
database. This is a schema fix, not a mutation.

**New `meta` key:** `clarify_draft` — `{ source_id, children: [...], at }`.
`meta` is keyed on `key` alone, so this needs no version bump.

**The compound-index null trap.** IndexedDB does not index `null`, so
`[live+project_id]` and `[live+status+project_id]` **silently omit every row with
`project_id === null`** — i.e. every standalone next action. The "no project"
case is queried as `[live+status]` plus a JS `project_id === null` filter, and
**never** through a compound index containing `project_id`. Named, and tested.

### 2.3 Wire and DTO changes

`internal/api/sync.go` `syncItemRow` gains, in both directions:

```go
DelegatedTo  string  `json:"delegated_to"`
SortKey      float64 `json:"sort_key"`
SourceItemID *string `json:"source_item_id"`
```

`syncProjectRow` gains `SourceItemID *string \`json:"source_item_id"\``.

`internal/api/render.go` `itemDTO` gains the same three; `projectDTO` gains
`source_item_id`. REST DTOs still omit `deleted_at`; the guard test
`TestGetSyncItemRowIsNotTheRESTDTO` still holds.

`web/src/sync/types.ts` `WireItem` gains `delegated_to: string`,
`sort_key: number`, `source_item_id: string | null`; `WireProject` gains
`source_item_id: string | null`. No `energy` field, no `time_minutes` field
anywhere on the wire.

**Mixed-version behaviour, stated so nobody "fixes" it:** a v1 client re-pushing
a row it pulled preserves the unknown keys verbatim (the mirror stores the whole
wire object), so nothing is lost. A row that genuinely lacks the keys decodes to
Go zero values — including `sort_key: 0.0`, which would move that action to the
front of its project. That only happens when the old client's HLC is newer, i.e.
the user really did edit it there, so losing the ordering is the honest LWW
outcome. **No special-casing.**

---

## 3. `internal/domain`

### 3.1 `item.go`

**No new type.** `Item` gains exactly three fields:

```go
DelegatedTo  string
SortKey      float64
SourceItemID *string
```

`Project` gains `SourceItemID *string`.

There is **no `Energy` type**, no energy constants, and no `TimeMinutes` field.

### 3.2 `validate.go`

```go
const maxDelegatedLen = 200

// ValidateItemDetail checks the M4 detail fields. Every failure wraps
// ErrValidation.
func ValidateItemDetail(delegatedTo string, sortKey float64) error
```

Kept as its own function rather than folded into `ValidateItem`: `ValidateItem`
is called from paths that patch only `title`/`note` and have no opinion on
`sort_key`, and widening its signature would force every one of them to invent a
sort key. Two small validators, each called where its fields are actually being
written.

- `delegatedTo` trimmed ≤ 200 runes; empty allowed.
- `sortKey` must be **finite**: `math.IsNaN` or `math.IsInf` → `ErrValidation`.
  A NaN makes the action comparator non-total and the derived next action
  nondeterministic across devices — this is the guard that keeps the enforced
  single next action enforceable.

`maxTimeMinutes` does not exist. `math` is the only new stdlib import; the
package still has no DB or HTTP imports.

### 3.3 `actions.go` (new)

The GTD rule that "enforced single next action" and "stalled project" are both
derived from. Pure, no DB, no HTTP.

```go
// ActionLess is the TOTAL order over a project's actions:
// SortKey asc, then CreatedAt asc (HLC byte compare), then Id asc.
// Id is a unique UUIDv7, so this is total and identical on every device.
func ActionLess(a, b Item) bool

// LeadingNextAction returns the id of the project's single next action: the
// first element, under ActionLess, of the live items with Status ==
// StatusNextAction. Returns "" when there is none.
//
// Callers pass the project's items; this function does no filtering by
// ProjectID (the caller already scoped the slice) but DOES skip tombstoned
// rows and any status other than next_action.
func LeadingNextAction(items []Item) string

// IsStalled reports whether an active project has no next action.
func IsStalled(p Project, items []Item) bool
```

**Port obligation.** `web/src/domain/actions.ts` is a behaviour-identical TS port,
asserted against the **same fixture table** in both suites — the same contract
the HLC port carries. Two implementations that disagree means two devices pick
different next actions from the same data.

`web/src/domain/transitions.ts` is likewise a behaviour-identical port of
`internal/domain/transitions.go`, asserted against the **same 7×7 matrix** in both
suites. **This closes a real hole**: `mutate.ts` performs no transition check and
`store.Apply` deliberately performs none either, so an illegal transition written
offline today syncs cleanly and permanently.

---

## 4. `internal/store` and `internal/api`

### 4.1 `internal/store/items.go`

- `itemCols` gains exactly `delegated_to, sort_key, source_item_id`.
  `scanItem` scans them (`source_item_id` via `sql.NullString`).
- `ItemPatch` gains `DelegatedTo *string`, `SortKey *float64`,
  `SourceItemID *string`, `ClearSourceItemID bool` (same "clear wins" convention
  as `ClearProjectID`).
- **`ItemFilter` needs no M4 change at all** — it stays `Status` + `ProjectID`.
  With time and energy cut there is nothing new to filter on, and the client
  never reads REST.
- `Update`'s `UPDATE` statement must list all three new columns. **Not adding one
  silently drops that field on every REST edit.**
- `List` keeps `ORDER BY created_at, id`. Unchanged.

### 4.2 `internal/store/projects.go`

- `projectCols` gains `source_item_id`; `scanProject` scans it;
  `ProjectPatch` gains `SourceItemID *string` / `ClearSourceItemID bool`.
- **`ListItems` changes to `ORDER BY sort_key, created_at, id`** — the same total
  order as `domain.ActionLess`. This is the one place project-scoped ordering is
  a store concern.
- `SoftDelete` is unchanged: it nulls children's `project_id`, never deletes them,
  and leaves already-tombstoned children completely alone.

### 4.3 `internal/store/sync_apply.go`

- `applyItem`'s hand-written `UPDATE` gains all three columns; the `INSERT` picks
  them up from `itemCols` automatically. `applyProject`'s `UPDATE` gains
  `source_item_id`.
- `validateChange` calls
  `domain.ValidateItemDetail(c.Item.DelegatedTo, c.Item.SortKey)` for `KindItem`.
- **`checkParents` deliberately does NOT validate `source_item_id`.** Add a
  comment saying so at the call site. It is a soft breadcrumb; making it a parent
  would let a missing breadcrumb reject a real decomposition row.

### 4.4 `internal/api`

- `items.go` — `createItem` / `patchItem` accept the three fields (`patchItem`
  through the existing `map[string]json.RawMessage` absent-vs-null path;
  `"source_item_id": null` clears). Validation via `domain.ValidateItemDetail`
  before the store call, 422 on failure. **`listItems` gains no new query
  parameters** — no `?energy=`, no `?max_minutes=`; its filter surface is
  unchanged from M1.
- `projects.go` — `createProject` / `patchProject` accept `source_item_id`.
- `sync.go`, `render.go` — DTO fields as in §2.3.

**No new routes.** No new endpoint of any kind in M4.

**Non-finite `sort_key` on `POST /api/sync` is a 400 for the whole batch, not a
per-row `invalid`.** JSON has no `NaN`/`Infinity` literal and Go's decoder
rejects an out-of-range float literal, so `json.Unmarshal` fails before any
per-row path runs. This matters because 400 is **not** one of the statuses the
client's sync loop handles — it falls into the catch-all retry branch, so the
outbox is never cleared and **the entire outbox wedges behind that one row**.
Tolerable only because the web client is the sole producer and guards finiteness
before pushing (`finiteKey()` / `renumberProject()` in `mutate.ts`): **that guard
is load-bearing and must not be simplified away.** A JS client cannot normally
reach it — `JSON.stringify` emits `null` for `NaN`/`Infinity`, which decodes to
`0.0`. Per-row rejection of a non-finite `sort_key` that *does* decode is covered
in the store by `validateChange`.

---

## 5. Frontend

### 5.1 Routes — `web/src/routes.ts` (pure) + `web/src/nav.ts` (new)

```
/                                    -> { kind: 'app' }        capture screen
/capture                             -> { kind: 'capture' }    unchanged
/share?title&text&url                -> { kind: 'share' }      unchanged
/inbox                               -> { kind: 'inbox' }
/clarify                             -> { kind: 'clarify' }
/engage?list&ctx                     -> { kind: 'engage', filters }
/projects                            -> { kind: 'projects' }
/projects/<id>                       -> { kind: 'project', id }
/more                                -> { kind: 'more' }
anything else                        -> { kind: 'app' }        never a 404 in the SPA
```

`readRoute(loc)` stays **pure** — no DOM writes, no Dexie — as `web/DOX.md`
requires. `parseEngageFilters(search)` lives beside it and is pure too:

```ts
export interface EngageFilters {
  list: 'next' | 'waiting' | 'someday'   // default 'next'
  contextIds: string[]                    // OR within; [] = all
}
export function parseEngageFilters(search: string): EngageFilters
export function engageSearch(f: EngageFilters): string   // inverse, for navigate()
```

`nav.ts` owns everything that touches the DOM:

```ts
export function navigate(path: string, opts?: { replace?: boolean }): void
export function useRoute(initial: Route): Route   // popstate + internal event
```

`useRoute` takes the already-parsed initial route so nothing reads
`window.location` during the first render.

**`/share` behaviour is untouched**, including
`history.replaceState(null, '', '/')` after ingest and the three-layer
double-fire defence.

### 5.2 `web/src/App.tsx` — the first-commit rule survives

```tsx
const r = useRoute(route)
const isCapture = r.kind === 'app' || r.kind === 'capture' || r.kind === 'share'
return (
  <main>
    {full && <SyncStatus />}
    {isCapture && <Capture initialValue={boot.value} autoSubmit={boot.submitted} />}
    {r.kind === 'share' && <ShareTarget payload={r.payload} />}
    {full && <Screen route={r} />}     {/* React.lazy + Suspense */}
    {full && <TabBar route={r} />}
    {full && signedOut && <Login />}
  </main>
)
```

- Cold start at `/` → the first commit is **`<Capture>` alone**, exactly as today.
  `main.tsx` is unchanged: no `await` before `render()`, four startup steps still
  in `afterFirstPaint`.
- Cold start at a deep link (`/engage`) → the first commit is an **empty
  `<main>`**; the screen and the tab bar arrive with `full` on the next tick. A
  deep link is never the icon-tap path (`start_url` is `/`).
- **Every screen module is `React.lazy`-imported**; only `Capture` is static. The
  clarify/engage/project module graph — Dexie queries, filter parsing, the action
  comparator — must not be in the entry chunk.
- `ItemList.tsx` is retained as the Capture tab's "recently captured"
  confirmation and narrowed to **the 10 newest live `inbox` items** (one query
  change). It is not the Inbox screen.

### 5.3 `web/src/db/queries.ts` (new) — read-only

Every screen reads through here. **No writes, ever.**

```ts
export function inboxQueue(): Promise<ItemRow[]>              // live && status==='inbox', (created_at,id) asc
export function engageList(f: EngageFilters): Promise<ItemRow[]>
export function projectActions(projectId: string): Promise<ItemRow[]>   // ActionLess order
export function leadingNextActionId(projectId: string): Promise<string | null>
export function projectSummaries(): Promise<ProjectSummary[]>  // + stalled flag + open count
export function contextsForItems(ids: string[]): Promise<Map<string, ContextRow[]>>
export function liveContexts(): Promise<ContextRow[]>
```

`engageList` composition, in order:
1. status set by `f.list` → `db.items.where('[live+status]').equals([1, status])`.
2. if `f.list === 'next'`: compute each project's leading next action **over the
   full status set from step 1, BEFORE any context narrowing**. One JS pass
   grouping the already-loaded array — no extra queries.
3. if `f.contextIds.length`: `db.item_contexts.where('[live+context_id]').anyOf(f.contextIds.map(id => [1, id]))` → item-id set → intersect (OR within contexts).
4. if `f.list === 'next'`: keep an item **only if** `project_id === null` **or**
   it is its project's leader from step 2.
5. sort `(created_at, id)` ascending.

**The leader is a property of the project, not of a filtered view** — steps 2
and 4 are deliberately split around the context filter. Computing the leader
inside the filtered slice would make two devices with different filters show
different next actions for the same project, and would make the engage list
contradict the project view — repealing the §1 invariant the whole derived-`min`
design rests on. Accepted consequence: a project whose leader is `@home` does not
appear in an `@errands` list even if it has an `@errands` action further down. If
that errand were doable now it should have been promoted — one keystroke in the
project view.

That is the whole pipeline. Two filter dimensions — **list** and **contexts** —
composing with **AND across dimensions and OR within contexts**. There is no
time filter and no energy filter, in the query or in the UI.

### 5.4 `web/src/db/mutate.ts` — new entry points, ONE write path

Every one of these builds a `LocalOp[]` and calls the **existing** `applyLocal`.
None of them duplicates the HLC / outbox / `meta.hlc` logic. `writeOp` is
unchanged.

```ts
// --- shared helper: completed_at follows status, matching ItemStore.Update ---
function statusOp(id: string, status: string, extra?: Record<string, unknown>): LocalOp

export async function setItemStatus(id: string, status: string): Promise<void>
export async function updateItemText(id: string, t: {title?: string; note?: string}): Promise<void>
export async function setDelegatedTo(id: string, to: string): Promise<void>

// attachToProject sets project_id and appends: sort_key = maxKey(project) + 1.0.
// Pass null to detach (project_id: null, sort_key untouched).
export async function attachToProject(itemId: string, projectId: string | null): Promise<void>

// clarify — single-entity branches (re-status in place)
export async function clarifyToSomeday(id: string): Promise<void>
export async function clarifyToReference(id: string): Promise<void>
export async function clarifyToTrash(id: string): Promise<void>
export async function clarifyDoNow(id: string): Promise<void>            // -> done
export async function clarifyDelegate(id: string, to: string): Promise<void>  // -> waiting_for + delegated_to
export async function clarifyToNextAction(
  id: string,
  organize?: { contextIds?: string[]; projectId?: string },
): Promise<void>

// clarify — multi-entity branches (spawn + trash the source)
export async function clarifyToProject(
  sourceId: string,
  p: { title: string; outcome: string; firstAction: string },
): Promise<{ projectId: string; actionId: string }>

export interface DecomposeChild {
  kind: 'item' | 'project'
  title: string
  status?: string          // items only: next_action | waiting_for | someday | reference
  firstAction?: string     // projects only, optional
  contextIds?: string[]    // items only, optional
}
export async function clarifyDecompose(
  sourceId: string,
  children: DecomposeChild[],
): Promise<string[]>

export async function undoClarify(entry: UndoEntry): Promise<void>

// projects
export async function createProject(p: {title: string; outcome?: string}): Promise<string>
export async function updateProject(id: string, p: Partial<...>): Promise<void>
export async function deleteProject(id: string): Promise<void>
export async function addProjectAction(projectId: string, title: string): Promise<string>
export async function promoteNextAction(itemId: string): Promise<void>
export async function moveAction(itemId: string, dir: 'up' | 'down'): Promise<void>

// contexts
export async function createContext(name: string): Promise<string>
export async function renameContext(id: string, name: string): Promise<void>
export async function deleteContext(id: string): Promise<void>
export async function linkContext(itemId: string, contextId: string): Promise<void>
export async function unlinkContext(itemId: string, contextId: string): Promise<void>
```

Rules each of these must obey:

- **`statusOp` clears `completed_at`.** `set.completed_at = null` for any
  non-`done` status; `complete: true` for `done`. This fixes an **existing M3
  bug**: `setItemStatus(id, 'next_action')` on a done item today leaves
  `completed_at` set, `Apply` copies the client row verbatim, and the stale
  timestamp becomes authoritative. The store's `ItemStore.Update` already gets
  this right; the client did not.
- **`clarifyToProject` is ONE `applyLocal`** of three ops: create project (with
  `source_item_id = sourceId`), create item (`status: 'next_action'`,
  `project_id`, `sort_key: 1.0`, `source_item_id = sourceId`), source →
  `status: 'trash'`. Three outbox entries, all-or-nothing.
- **`clarifyDecompose` is ONE `applyLocal`** of `(1 or 2 ops per child) + 1` ops.
  A `project` child with a `firstAction` writes two rows; without one it writes
  the project only and it lands **stalled and badged**. Every spawned row carries
  `source_item_id = sourceId`. Source → `trash` last.
- **`deleteContext` cascades client-side**: tombstone the context **and every
  live `item_contexts` row pointing at it**, in the same transaction, one op each.
  The server never cascades on sync. Omitting this leaves live links whose
  context is tombstoned, which the server's `liveNameWinnerFor` would then
  re-point onto whatever live context shares the name — surprising re-tagging.
- **`deleteProject` cascades client-side**: tombstone the project and set
  `project_id: null` on every **live** child item (one op each, fresh HLC each).
  Already-tombstoned children are not touched — no resurrect, no re-broadcast.
  Mirrors `ProjectStore.SoftDelete`.
- **`linkContext` never un-tombstones.** If a live link exists → no-op. Otherwise
  **insert a new row with a new UUIDv7**, matching the store's rule so both the
  removal and the re-add survive as separate changes. `unlinkContext` tombstones
  the live row.
- **Setting a project to `done` does not complete its actions.** The project view
  shows the open actions and offers an explicit "complete all" that writes N ops
  in one transaction. A silent bulk complete under LWW is unreviewable.
- **`delegated_to` is never cleared** by a later status change. It is provenance.
- Every status-writing entry point calls `canTransitionTo` from
  `web/src/domain/transitions.ts` first and **throws** on an illegal move.

`promoteNextAction(itemId)`:

```
item   = items.get(itemId)
peers  = live items, project_id == item.project_id, status == 'next_action', id != itemId
newKey = peers.length ? min(peers.sort_key) - 1.0 : item.sort_key
if (!Number.isFinite(newKey)) { renumberProject(); recompute }
applyLocal([{ kind:'item', id:itemId, set:{ status:'next_action', completed_at:null, sort_key:newKey } }])
```

One op, one row, one outbox entry. The incumbent is **not written** — it stops
being the leader because the comparator says so.

`moveAction(itemId, dir)` takes the midpoint between the two neighbours it is
moving between (`neighbour.sort_key ∓ 1.0` at the ends). If the gap collapses
below `1e-9` or the result is non-finite, `renumberProject(projectId)` rewrites
the whole ordered list to `1.0 … N` in one transaction and the move retries once.

**A non-finite `sort_key` must never leave the client.** `validateChange` would
reject it `invalid`, and the loop's `invalid` branch bumps `attempts` and
**never clears the outbox entry** — the row would wedge the outbox forever.
Guard on both sides.

### 5.5 Screens — `web/src/ui/`

New DOX boundary: `web/src/ui/DOX.md`. Sub-folders, no docs of their own:

```
src/ui/
  DOX.md                        <- new boundary
  Capture.tsx  ItemList.tsx  Login.tsx  ShareTarget.tsx  SyncStatus.tsx   (existing)
  nav/TabBar.tsx
  inbox/Inbox.tsx
  clarify/Clarify.tsx  ClarifyItem.tsx  Decompose.tsx  OrganizePanel.tsx
          useClarifyQueue.ts   draft.ts
  engage/Engage.tsx  FilterBar.tsx  ActionList.tsx  useEngageFilters.ts
  project/ProjectList.tsx  ProjectDetail.tsx  ActionRow.tsx  AddAction.tsx
  more/More.tsx  ContextManager.tsx
```

**Keyboard verbs (desktop).** One `useEffect` key handler per screen, on
`document`, disabled whenever an `input`/`textarea` has focus.

| Screen | Key | Verb |
| --- | --- | --- |
| Clarify L1 | `a` | actionable → level 2 |
| | `s` / `r` / `t` | someday / reference / trash |
| | `e` | edit title + note in place |
| | `k` | skip (session-only; leaves it in the inbox) |
| | `u` / `Esc` | undo the last decision |
| | `?` | key help |
| Clarify L2 | `d` | do it now → `done` |
| | `w` | delegate → `waiting_for` + who |
| | `n` | next action |
| | `p` | make it a project |
| | `x` | decompose |
| | `Backspace` | back to level 1 |
| Organize | `c` / `j` | contexts / attach to project |
| | `Enter` / `Esc` | commit / skip organize |
| Project detail | `a` `[` `]` `Enter` `space` `#` | add action / move up / move down / promote / complete / delete |
| Engage | `/` `j` `k` `Enter` `1..9` | focus filter / down / up / complete / toggle context chip N |

**Mobile.** The same components; every verb is a full-width ≥48 px row with an
icon and a label, stacked in the **bottom half** of the screen (thumb zone), with
the item title and note pinned at the top. Font size ≥16 px on every input so
Android does not zoom. No key handling on touch.

**Undo.** Single level, session-only. Each committed decision pushes an
`UndoEntry { sourceId, priorStatus, priorCompletedAt, spawnedIds: [{kind,id}],
referenceIds }`. It has no timer, except for a decision that files a
reference (`r`, or a decompose with reference pieces; `referenceIds` lists
them): gtdd hands those off to Strata, so that Undo expires once they are
handed off — see `web/gtd/src/ui/DOX.md`, "Clarify's Undo and the hand-off".
`undoClarify` is a **new forward mutation**, never a rollback: tombstone every
spawned entity and restore the source's status. If the source is now `done`, the
restore is written as **two ops in one transaction** — `done -> next_action`, then
`next_action -> inbox` — because `done -> inbox` is not a legal transition and the
state machine is a settled contract that will not be loosened for one UI
affordance. The intermediate state never reaches the wire: the outbox coalesces
on `[kind+id]` and the pushed row is `inbox`.

**Clarify draft resume.** `Decompose` writes `meta.clarify_draft` on a 500 ms
debounce. On mount, `Clarify` reads it; the draft is restored only if
`source_id` still resolves to a **live `inbox`** item (another device may have
clarified it), otherwise it is discarded. The draft is deleted inside the same
transaction that commits the split. Writing `meta` stamps no HLC and enqueues
nothing — **it is not a mutation and must not be routed through `writeOp`**.

**Stalled indicator.** `ProjectList` badges any `status === 'active'` project
whose `leadingNextActionId` is `null`; `ProjectDetail` shows an empty next-action
slot with an inline "add the next action" input focused. That is the whole M4
feature — no stalled screen, no sweep, no review workflow.

---

## 6. What M4 explicitly does NOT do

- **No time-available and no energy — anywhere.** No `time_minutes` column, no
  `energy` column, no `Energy` type, no wire fields, no Dexie keys, no filter UI,
  no clarify organize fields. **These are cut, not deferred:** the user does not
  filter by them. Do not add them back "for symmetry" or "since we're in there
  anyway" — a future want is a fresh migration with a fresh decision behind it.
- **No `defer_date`, `due_date`, RRULE or recurrence** — M5. No columns, no UI,
  no "defer until" in the clarify tree. Clarify's defer branch means only
  "→ `next_action`" or "→ `someday`".
- **No weekly review** — v2.
- **No stalled-project review *workflow*** — a passive badge only; the screen and
  the sweep stay in M6/v2.
- **No drag-and-drop reorder** — `[` / `]` inside a project only.
- **No priority field, no tags beyond contexts, no attachments, no notifications.**
- **No new server endpoints**, no manifest change, no service-worker change, no
  `internal/api/static.go` change, no `web/index.html` change.
- **No new item status and no change to the 7×7 transition matrix.**
- **No `src/sync/` DOX split** — deferred to M5.

---

## 7. Files to create / change

**Backend — change**
`internal/domain/item.go`, `internal/domain/project.go`,
`internal/domain/validate.go`, `internal/store/items.go`,
`internal/store/projects.go`, `internal/store/sync_apply.go`,
`internal/api/sync.go`, `internal/api/render.go`, `internal/api/items.go`,
`internal/api/projects.go`

**Correction (post-implementation):** an earlier draft of this list also named
`internal/store/sync.go`. It needs **no change**. Its four feed queries build
their column lists from the `itemCols` / `projectCols` constants and scan through
`scanItem` / `scanProject`, all of which are updated; `mergeChanges` orders on
`ServerSeq()` alone; `MaxHLC` touches only `updated_at`; and `Change` is a union
of `*domain.Item` / `*domain.Project` with no field enumeration. The new columns
flow through transitively.

**Backend — create**
`internal/store/migrations/00003_clarify.sql`, `internal/domain/actions.go`

**Frontend — change**
`web/src/sync/types.ts`, `web/src/db/schema.ts`, `web/src/db/mutate.ts`,
`web/src/routes.ts`, `web/src/App.tsx`, `web/src/ui/ItemList.tsx`

**Frontend — create**
`web/src/nav.ts`, `web/src/db/queries.ts`, `web/src/domain/transitions.ts`,
`web/src/domain/actions.ts`, `web/src/ui/DOX.md`, `web/src/ui/nav/TabBar.tsx`,
`web/src/ui/inbox/Inbox.tsx`, `web/src/ui/clarify/{Clarify,ClarifyItem,Decompose,OrganizePanel}.tsx`,
`web/src/ui/clarify/{useClarifyQueue.ts,draft.ts}`,
`web/src/ui/engage/{Engage,FilterBar,ActionList}.tsx`,
`web/src/ui/engage/useEngageFilters.ts`,
`web/src/ui/project/{ProjectList,ProjectDetail,ActionRow,AddAction}.tsx`,
`web/src/ui/more/{More,ContextManager}.tsx`

**Unchanged, deliberately:** `web/index.html`, `web/src/main.tsx`,
`web/src/boot.ts`, `web/public/manifest.webmanifest`, `web/src/pwa/`,
`web/src/sync/loop.ts`, `web/src/sync/client.ts`, `web/src/db/applyRemote.ts`,
`internal/api/static.go`, `internal/api/api.go` routing.

**Remember `make build-web` + `git add web/dist`** (never `git add -u`) — Vite
fingerprints new asset filenames and deletes the old ones.

---

## 8. User flows (structured, for diagramming)

### 8.1 Entry points

| Entry | Lands on | Notes |
| --- | --- | --- |
| Home-screen icon (`start_url: /`) | Capture tab | The 500 ms path. First commit is `<Capture>` alone. |
| Long-press → "Quick capture" shortcut (`/capture`) | Capture tab | Identical render path. |
| Android share sheet (`/share?…`) | Capture tab + `ShareTarget` ingest | Writes one inbox item, then `history.replaceState(…, '/')`. |
| Tab bar | Capture / Inbox / Engage / Projects / More | `pushState`, no reload. |
| Deep link / bookmark (`/engage?…`, `/projects/<id>`) | That screen | Served by the SW `navigateFallback` offline, the Go SPA fallback online. First commit is empty; screen mounts next tick. |
| Inbox → "Process inbox" | `/clarify` | The only way into clarify. |

### 8.2 Clarify flow

```
START  /clarify
  |
  v
[Q0] queue = live items, status == 'inbox', order (created_at, id),
     minus the session skip-set
  |-- empty --> TERMINAL "Inbox zero" ---> [nav] Engage
  |
  v
CURRENT = queue[0];  restore meta.clarify_draft if draft.source_id == CURRENT.id
                     and CURRENT is still a live inbox item, else discard it
  |
  v
[D1] "Is it actionable?"
  |
  |-- t  TRASH        --> WRITE item(CURRENT).status = 'trash'            --> [ADV]
  |-- s  SOMEDAY      --> WRITE item(CURRENT).status = 'someday'         --> [ADV]
  |-- r  REFERENCE    --> WRITE item(CURRENT).status = 'reference'       --> [ADV]
  |-- e  EDIT         --> WRITE item(CURRENT).{title,note}               --> [D1]
  |-- k  SKIP         --> session skip-set += CURRENT.id, no write       --> [Q0]
  |-- u  UNDO         --> [UNDO]
  |-- a  ACTIONABLE   --> [D2]
  |
  v
[D2] "One step, or more than one?"
  |
  |-- d  DO IT NOW (<2 min)
  |       WRITE item(CURRENT).status='done', completed_at=<hlc>          --> [ADV]
  |
  |-- w  DELEGATE
  |       [P-WHO] one text input: "who?"  (blank allowed)
  |       WRITE item(CURRENT).status='waiting_for', delegated_to=<who>   --> [ORG?] --> [ADV]
  |
  |-- n  NEXT ACTION
  |       WRITE item(CURRENT).status='next_action'                       --> [ORG?] --> [ADV]
  |
  |-- p  PROJECT                                                          --> [SUB-P]
  |
  |-- x  DECOMPOSE                                                        --> [SUB-X]
  |
  |-- Backspace --> [D1]

[ORG?] optional organize panel (next_action and waiting_for only; Esc skips)
  TWO fields only:
    c  contexts  multi-select over live contexts, type-ahead creates a new one
    j  project   attach to an existing project
  WRITE N item_context rows (new row + new id each; never un-tombstones)
        + if a project was chosen: item.project_id and
          item.sort_key = maxKey(project) + 1.0
  Enter commits, Esc skips (nothing written)                              --> [ADV]

[SUB-P] "Make it a project"
  fields: project title (pre-filled from item title), outcome (optional),
          FIRST NEXT ACTION title (required, pre-filled from item title)
  ONE transaction, three ops:
    1. CREATE project { title, outcome, status:'active', source_item_id: CURRENT.id }
    2. CREATE item    { title: firstAction, status:'next_action',
                        project_id: <new>, sort_key: 1.0,
                        source_item_id: CURRENT.id }
    3. WRITE  item(CURRENT).status = 'trash'
  --> [ADV]

[SUB-X] "Decompose"  (the doctor-consultation case)
  loop, STAGED IN REACT STATE ONLY — nothing written to Dexie yet:
    add child row -> { type: n | w | s | r | p , title,
                       (p only) optional first-action title }
    Enter commits the row and opens a fresh empty row
    meta.clarify_draft written on a 500 ms debounce (no HLC, no outbox)
  "Done splitting" ->
  ONE transaction:
    for each child of type n/w/s/r:  CREATE item { title, status,
                                       source_item_id: CURRENT.id }
    for each child of type p:        CREATE project { title, status:'active',
                                       source_item_id: CURRENT.id }
                                     + if first-action given, CREATE item
                                       { status:'next_action', project_id,
                                         sort_key: 1.0, source_item_id: CURRENT.id }
                                     + if not, the project lands STALLED (badged)
    WRITE item(CURRENT).status = 'trash'
    DELETE meta.clarify_draft
  --> [ADV]

[ADV] advance
  push UndoEntry { sourceId, priorStatus, priorCompletedAt, spawnedIds[] }
  (single level, session-only)                                            --> [Q0]

[UNDO] one new forward transaction:
  tombstone every spawnedId (items and projects)
  restore source status -> 'inbox'
    if source is currently 'done':  two ops, done -> next_action -> inbox
                                    (done -> inbox is not a legal transition)
  clear completed_at                                                      --> [Q0]
```

**Terminal states and what each writes**

| Branch | Entities written | Source item ends as |
| --- | --- | --- |
| `t` trash | 1 item (status change) | `trash` |
| `s` someday | 1 item | `someday` |
| `r` reference | 1 item | `reference` |
| `d` do now | 1 item (+ `completed_at`) | `done` |
| `w` delegate | 1 item (+ `delegated_to`) | `waiting_for` |
| `n` next action | 1 item (+ optional N context links, optional project) | `next_action` |
| `p` project | 1 project + 1 item + source | `trash` |
| `x` decompose | N items and/or projects (+ optional first actions) + source | `trash` |
| `k` skip | nothing | `inbox` |

### 8.3 Engage flow

```
START  tab "Engage"  ->  /engage?list=next   (default: next actions,
                          all contexts)
  |
  v
[FILTERS] TWO dimensions, all client-side, both in the URL,
          AND across dimensions, OR within contexts
  |-- list        next | waiting | someday        (single-select tabs)
  |-- contexts    multi-select chips over live contexts    ([] = all)
  each change -> navigate(engageSearch(filters), { replace: true })
  (there is no time filter and no energy filter)
  |
  v
[QUERY] queries.engageList(filters)   — Dexie only, zero network
  1. [live+status] == [1, statusFor(list)]
  2. list=='next' only: compute each project's leader over the FULL live
     next_action set — BEFORE any context narrowing
  3. context OR-intersect via [live+context_id]
  4. list=='next' only: keep project_id === null, or id === its project's
     leader from step 2   (the enforced single next action, derived)
  5. sort (created_at, id)
  |
  v
[LIST] each row: title, project chip, context chips, pending/synced badge
  |
  |-- tap / Enter        --> WRITE status='done', completed_at=<hlc>
  |                          (row leaves the list on the next liveQuery tick)
  |-- open               --> item detail sheet: edit title / note / contexts
  |                          (+ delegated_to when status is waiting_for)
  |-- "-> project"       --> pick a project; WRITE project_id + sort_key=maxKey+1
  |-- swipe / #          --> WRITE tombstone (item + every live link, one tx)
  |
  v
TERMINAL: list empties -> "Nothing matches. Loosen a filter." + one-tap
          "clear all filters"
```

### 8.4 Project flow

```
START  tab "Projects"  ->  /projects
  |
  v
[LIST] live projects, grouped: active (stalled first) | someday | done | dropped
  each row: title, THE next action title  OR  "no next action" badge (stalled),
            open-action count
  |-- "+ New project"  --> WRITE project { title, status:'active' }
  |-- tap row          --> /projects/<id>
  |
  v
[DETAIL] /projects/<id>
  header:  title (inline edit)  |  outcome (inline edit)
           status: active | someday | done | dropped
  |
  [NEXT ACTION SLOT] = domain.LeadingNextAction(actions)
      present  -> shown at the top, highlighted
      absent   -> STALLED: empty slot with a focused "add the next action" input
  |
  [ACTION LIST] live actions, order (sort_key, created_at, id), completed
                collapsed at the bottom
      |-- a       add action   --> WRITE item { status:'next_action', project_id,
      |                             sort_key: maxKey + 1.0 }
      |-- Enter   PROMOTE      --> WRITE this.sort_key = min(peer sort_keys) - 1.0
      |                             (+ status -> next_action if it was not)
      |                            ONE row written. The incumbent is NOT written;
      |                            it stops leading because the comparator says so.
      |-- [ / ]   move up/down --> WRITE this.sort_key = midpoint(neighbours)
      |                            gap < 1e-9 or non-finite -> renumber 1..N
      |                            (one transaction) and retry once
      |-- space   complete     --> WRITE status='done', completed_at=<hlc>
      |                            (the next action slot re-derives automatically)
      |-- #       delete       --> WRITE tombstone item + its live links (one tx)
  |
  [PROJECT -> done]
      confirm sheet lists the open actions
      |-- "Just the project"  --> WRITE project.status='done', completed_at
      |-- "Complete all"      --> WRITE project + N items, ONE transaction
      (never a silent bulk complete)
  |
  [PROJECT -> delete]
      WRITE project tombstone + project_id=null on every LIVE child
      (one op each, fresh HLC each; tombstoned children untouched)
```

### 8.5 Contexts (More tab)

```
/more -> [Contexts]  live contexts, alphabetical
  |-- create   pre-check the mirror for a case-insensitive live duplicate
  |            (advisory only — the server's lower-id-wins resolver is
  |             authoritative); WRITE context { name }
  |-- rename   WRITE context.name
  |-- delete   WRITE context tombstone + EVERY live item_contexts row on it,
  |            ONE transaction. The server never cascades on sync.
/more also holds: sync status, storage-persistence state, device tokens, logout.
```

---

## 9. Test plan

Layers: **domain** (table-driven Go, no DB) · **store** (real temp-file SQLite) ·
**api** (real handler + httptest) · **sync multi-client** (two in-memory clients
that diverge offline and reconcile) · **frontend-unit** (vitest + jsdom +
fake-indexeddb, `fetch` hand-stubbed) · **frontend-integration** (App + router +
Dexie together) · **manual** (the checks that actually decide the milestone).

Every existing assertion listed in `web/DOX.md` and each backend `DOX.md`
Verification section **must still pass unchanged**. Nothing below replaces them.

**133 named automated cases** — domain 11, store 21, api 12, sync multi-client 8,
frontend-unit 55, frontend-integration 26 — plus **9 manual checks**.

### 9.1 Domain — `internal/domain/`

| Name | Scenario / input | Expected |
| --- | --- | --- |
| `TestValidateItemDetailDelegatedLength` | 200 runes; 201 runes; 201 astral runes; `"   "` | 200 OK; both 201 cases `ErrValidation`; blank OK |
| `TestValidateItemDetailRejectsNonFiniteSortKey` | `math.NaN()`, `+Inf`, `-Inf`, `0`, `-1e300` | first three `ErrValidation`; last two OK |
| `TestActionLessTotalOrder` | fixture of 6 items: distinct keys; equal keys/different `created_at`; equal keys **and** `created_at`/different `id` | strict weak ordering holds; sorting the slice twice from two different shuffles yields the **identical** sequence |
| `TestLeadingNextActionPicksLowestSortKey` | 3 live `next_action` items, keys `2.0`, `1.0`, `3.0` | returns the `1.0` item's id |
| `TestLeadingNextActionTieBreaksByCreatedThenId` | 2 items, both `sort_key = 1.0`, same `created_at`, ids `0189…AAA` / `0189…BBB` | returns the `AAA` id |
| `TestLeadingNextActionSkipsTombstonesAndOtherStatuses` | one tombstoned `next_action` with key `0.0`, one `waiting_for` with key `0.5`, one live `next_action` with key `9.0` | returns the `9.0` item |
| `TestLeadingNextActionEmptyIsStalled` | active project, only `done` + `waiting_for` items | `LeadingNextAction == ""`, `IsStalled == true` |
| `TestIsStalledOnlyAppliesToActiveProjects` | `someday`/`done`/`dropped` project with no next action | `IsStalled == false` for all three |
| `TestTransitionMatrixUnchanged` | the existing full 7×7 | byte-for-byte the same expectations as M1 — M4 must not loosen the state machine |
| `TestDoneToInboxStillRejected` | `done.CanTransitionTo(inbox)` | `false` (the undo path's two-hop requirement) |
| `TestDomainHasNoDBOrHTTPImports` | `go list -deps ./internal/domain` | no `database/sql`, `net/http`, `internal/store`; `math` now expected |

### 9.2 Store — `internal/store/`

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestMigration00003Up` | open a fresh DB | `items` has exactly `delegated_to, sort_key, source_item_id` added and **no `energy`, no `time_minutes`**; `projects` has `source_item_id`; `idx_items_project_next` exists (checked via `PRAGMA table_info` / `sqlite_master`) |
| `TestMigration00003Down` | migrate up, then goose `Down` one step | succeeds with **no error**; the four columns and the index are gone; `items` and `item_contexts` **still contain every row** (proves no rebuild, no FK cascade). Asserting the index is dropped *before* the columns is implicit — reordering the Down makes this test fail |
| `TestMigration00003PreservesExistingRows` | seed 3 items + 2 projects at 00002, then migrate up | every row's `id`, `updated_at`, `created_at`, `deleted_at` and **`server_seq` are unchanged**; new columns are `''`/`0.0`/`NULL` |
| `TestMigration00003DoesNotBumpCounter` | note `counters.server_seq`, migrate up | counter value unchanged |
| `TestMigrationIdempotentReopen` | `Open` twice | no error, no duplicate index |
| `TestItemCreateRoundTripsNewColumns` | `Create` with all three set | `Get` returns them exactly, `sort_key` as a `float64` equal to the input |
| `TestItemUpdatePatchesEachNewColumn` | patch each of the three independently | only the patched column changes; the others keep their values; a fresh `server_seq` and `updated_at` each time |
| `TestItemUpdateClearSourceItemID` | set then `ClearSourceItemID: true` | column is `NULL` |
| `TestItemFilterUnchanged` | `ItemFilter{Status}` and `ItemFilter{ProjectID}` | behave exactly as at M1 — M4 adds no filter field, so this is the guard that nobody added one |
| `TestProjectListItemsOrderedBySortKey` | 4 actions with keys `3,1,2,1` (the two `1`s differing in `created_at`) | order matches `domain.ActionLess` exactly |
| `TestSourceItemIDIsNotAForeignKey` | `Create` an item with `source_item_id` pointing at a non-existent id | succeeds — no FK error |
| `TestSourceItemIDSurvivesSourceTombstone` | source item soft-deleted | the spawned rows' `source_item_id` is untouched, no cascade, no seq bump on them |
| `TestApplyItemUpdatesEveryNewColumn` | store a row, then `Apply` a newer-HLC row changing all three | all three are updated in the DB (guards the hand-written `UPDATE` column list) |
| `TestApplyProjectUpdatesSourceItemID` | same for `projects` | `source_item_id` updated |
| `TestApplyRejectsOverlongDelegatedTo` | push `delegated_to` of 201 runes | `invalid` for that row only; the rest of the batch applies |
| `TestApplyRejectsNonFiniteSortKey` | push a row whose `sort_key` decodes to `+Inf` | `invalid`, that row only, nothing written |
| `TestApplyDoesNotCheckSourceItemIDParent` | push an item whose `source_item_id` names an id the server has never seen | **applied**, not `missing_parent` |
| `TestApplyDependencySortsDecompositionBatch` | one batch containing the child item **before** its project, plus the source-item trash | all three applied, zero `missing_parent`, each with its own fresh `server_seq` |
| `TestApplyIdempotentRepushOfDecomposition` | push the decomposition batch twice | second push: every row `duplicate`, zero writes, `counters.server_seq` unchanged |
| `TestApplyMissingNewFieldsDecodeToZero` | push an item row whose JSON omits all three new keys, HLC newer | applied with `''`/`0.0`/`NULL` — documents the v1-client behaviour |
| `TestApplyIgnoresUnknownRowFields` | push an item row carrying stray `energy` / `time_minutes` keys (e.g. from a stale build) | applied, keys ignored, no `invalid`, nothing stored — the wire has no such fields |

### 9.3 API — `internal/api/`

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestSyncItemRowCarriesNewFields` | `GET /api/sync` for an item with all three set | JSON has exactly `delegated_to`, `sort_key`, `source_item_id` with the stored values, **and no `energy` or `time_minutes` key** |
| `TestSyncItemRowRoundTripsAsDuplicate` | take a row from `GET /api/sync` and `POST` it back unmodified | rejected `duplicate`, zero writes — the GET and POST shapes are identical |
| `TestSyncProjectRowCarriesSourceItemID` | project with `source_item_id` | present in the GET row and accepted on POST |
| `TestGetSyncItemRowIsNotTheRESTDTO` | existing guard | still passes — sync row has `deleted_at`, no `contexts`; REST DTO has `contexts`, no `deleted_at`; both now carry the three fields |
| `TestSourceItemIDIsExplicitNullNotAbsent` | item with no source | `"source_item_id": null` present as a key in both the sync and REST JSON |
| `TestCreateItemAcceptsDetailFields` | `POST /api/items` with all three | 201, DTO echoes them |
| `TestCreateItemRejectsOverlongDelegatedTo` | `POST` with 201 runes of `delegated_to` | 422, body `{"error": …}` |
| `TestPatchItemRejectsOverlongDelegatedTo` | `PATCH` with 201 runes | 422 |
| `TestPatchItemClearsSourceItemID` | `PATCH {"source_item_id": null}` | 200, DTO has `null`; omitting the key leaves it untouched (two requests, both asserted) |
| `TestListItemsQueryParamsUnchanged` | `GET /api/items?status=…&project_id=…`, plus `?energy=low` and `?max_minutes=15` | the first two behave as at M1; the last two are **ignored, not errors** — no such filter exists |
| `TestItemEndpointsStillRequireAuth` | `POST` / `PATCH` carrying the new fields, no bearer token | 401, not 200 and not 404 |
| `TestEmbedStillConsistent` | existing `embed_test.go` | still green after `make build-web` — this is the guard that catches a skipped frontend build |

### 9.4 Sync multi-client — `internal/api/sync_convergence_test.go`

Two in-memory clients (A and B) against one real handler; each diverges offline
then reconciles push-then-pull until quiescent. **Every case asserts full
convergence: A's row set == B's row set == the server's, including tombstones.**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestTwoDevicesPromoteDifferentNextActions` | project P with actions X (`sort_key 1.0`) and Y (`2.0`). Offline: A promotes Y (`Y.sort_key = 0.0`); B promotes X (`X.sort_key = 0.0`). Reconcile. | **Mandatory.** Both rows survive with `sort_key 0.0`; both clients and the server compute the **same** `LeadingNextAction` via the `(sort_key, created_at, id)` tiebreak; **exactly one** leader; no repair write is needed and none occurs |
| `TestTwoDevicesClarifySameInboxItemDifferently` | A: → `someday`. B: → `next_action` with a later HLC. Reconcile. | Per-entity LWW: the later HLC wins on both devices; **one** item row, no duplicate spawned entity (single-entity branches re-status in place) |
| `TestTwoDevicesDecomposeSameInboxItem` | A splits the source into 2 items; B splits it into 1 item + 1 project. Reconcile. | **Not a bug, and asserted as such:** all 4 spawned entities survive (client-minted UUIDv7s cannot collide), the source is `trash` on both, all spawned rows carry the same `source_item_id`, and A and B agree row-for-row. No server-side dedupe exists or is added |
| `TestLostTombstoneOnConcurrentContextDelete` | A deletes context `@home` (tombstoning it + 3 links). B, offline, tags a fourth item with `@home`. Reconcile. | **Mandatory lost-tombstone case.** The 3 link tombstones survive on both clients and the server; B's new link is present as its own row; nothing is hard-deleted; the pull carries every tombstone |
| `TestConcurrentProjectDeleteAndActionAdd` | A deletes project P (tombstone + nulls 2 live children). B, offline, adds a third action to P. Reconcile. | P is tombstoned everywhere; A's two children have `project_id = null`; B's new action keeps `project_id = P` (its FK parent exists, tombstoned) and is **not** rejected `missing_parent`; both clients agree |
| `TestDecompositionPushedOfflineArrivesIntact` | A offline: decompose into 2 projects + 1 standalone action (the doctor-consultation case). Reconnect. | One push batch; every entity applied; zero `missing_parent`; `source_item_id` preserved on all four rows; A's outbox is empty afterwards |
| `TestConcurrentCompleteAndReopen` | A completes action X; B (offline, later HLC) reopens it to `next_action`. Reconcile. | X is `next_action` on both **and `completed_at` is `null`** — the reopen must have cleared it |
| `TestRepushAfterConvergenceIsNoOp` | after any of the above, both clients push their whole mirror again | every row `duplicate`; `counters.server_seq` unchanged; zero writes |

### 9.5 Frontend unit — `web/src/`

**Schema / upgrade** (`db/schema.test.ts`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `upgradeBackfillsDefaults` | build a v1 DB with 3 items + 2 projects lacking the new keys, close, open at v2 | every item has `delegated_to:''`, `sort_key:0`, `source_item_id:null` **and no `energy` or `time_minutes` key**; every project has `source_item_id:null` |
| `upgradeDoesNotTouchSyncColumns` | same fixture, recorded before/after | every row's `updated_at`, `created_at`, `deleted_at`, `live`, `server_seq` identical |
| `upgradeDoesNotEnqueue` | v1 DB with 2 pre-existing outbox entries + 5 rows, open at v2 | outbox contains **exactly** the same 2 entries — same `seq`, `updated_at`, `attempts` |
| `upgradePreservesUnknownKeys` | a v1 row that already carries extra keys | keys survive verbatim |
| `newCompoundIndexesQueryable` | insert rows and query `[live+context_id]`, `[live+item_id]`, `[live+status+project_id]` | expected rows returned |
| `compoundProjectIndexOmitsNullProject` | 2 items with `project_id: null`, 1 with a project; query `[live+project_id]` | returns **only 1** — documents the null trap that `queries.ts` must route around |

**Domain ports** (`domain/transitions.test.ts`, `domain/actions.test.ts`)

| Name | Expected |
| --- | --- |
| `transitionsMatchGoMatrix` | the full 7×7, values identical to `internal/domain/domain_test.go`'s table |
| `actionLessMatchesGoFixture` | the **same fixture rows** as `TestActionLessTotalOrder`, same resulting order |
| `leadingNextActionMatchesGoFixture` | same fixtures as the Go `LeadingNextAction` cases, same ids returned |

**Write path** (`db/mutate.test.ts`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `setItemStatusClearsCompletedAt` | complete an item, then `setItemStatus(id, 'next_action')` | mirror row `completed_at === null`, `status === 'next_action'`, one outbox entry |
| `setItemStatusRejectsIllegalTransition` | `trash` item → `setItemStatus(id, 'done')` | throws; **zero** mirror writes and **zero** outbox entries |
| `clarifyToProjectWritesThreeRowsOneTransaction` | inbox item → project + first action | `projects` +1, `items` +1, source `status === 'trash'`; **3** outbox entries; 3 strictly increasing HLCs; `meta.hlc` == the last |
| `clarifyToProjectRollsBackAsOne` | force the third `put` to throw | zero new project, zero new item, source still `inbox`, **zero** outbox entries |
| `clarifyDecomposeWritesEveryChildAndTrashesSource` | 2 projects (one with a first action, one without) + 1 standalone action | 2 project rows, 2 item rows, source `trash`; every spawned row has `source_item_id === sourceId`; 5 outbox entries; the first-action-less project is stalled |
| `clarifyDecomposeIssuesZeroFetches` | offline, `navigator.onLine === false` | `fetch` called **0** times; everything in Dexie and the outbox |
| `clarifyDelegateStoresWho` | delegate to `"Bob"` | `status === 'waiting_for'`, `delegated_to === 'Bob'` |
| `delegatedToSurvivesLaterStatusChange` | delegated item → `next_action` | `delegated_to` still `"Bob"` — provenance is never cleared |
| `undoClarifyOfDoNowGoesThroughNextAction` | complete an item, then undo | final mirror row `status === 'inbox'`, `completed_at === null`; **one** coalesced outbox entry; the intermediate `next_action` never appears in the outbox |
| `undoClarifyTombstonesSpawnedEntities` | project decision, then undo | project and first action both `live === 0` with a `deleted_at`; source back to `inbox`; all in one transaction |
| `promoteNextActionWritesOnlyThePromotedRow` | project with X(`1.0`) and Y(`2.0`), promote Y | **only Y** is written (`sort_key === 0.0`); X's `updated_at` and `server_seq` untouched; exactly 1 outbox entry; `leadingNextActionId` now Y |
| `promoteAlsoSetsStatusWhenNotNextAction` | promote a `waiting_for` action | one op sets both `status: 'next_action'` and the new `sort_key` |
| `moveActionUsesMidpoint` | keys `1,2,3`, move the third up | new key strictly between 1 and 2; order is `1st, 3rd, 2nd` |
| `moveActionRenumbersOnCollapse` | neighbours `1.0` and `1.0 + 1e-12` | project renumbered `1.0…N`, one transaction, N outbox entries, resulting order correct |
| `sortKeyIsAlwaysFinite` | 200 successive `promoteNextAction` calls | every stored `sort_key` passes `Number.isFinite`; no NaN, no `-Infinity` reaches the mirror |
| `deleteContextCascadesToLinks` | context with 3 live links | 4 tombstones (`live === 0`) and 4 outbox entries in **one** transaction |
| `deleteProjectNullsLiveChildrenOnly` | project with 2 live + 1 tombstoned child | project tombstoned; the 2 live children get `project_id: null` and a fresh HLC each; the tombstoned child is **byte-identical** afterwards (no seq bump, no `updated_at` change) |
| `linkContextIsIdempotentAndNeverUnTombstones` | link, unlink, link again | third call inserts a **new** row with a **new** id; the tombstoned row still exists; second call is a no-op |
| `everyMutationGoesThroughWriteOp` | spy/inspection over the module | no entry point stamps an HLC, writes `meta.hlc`, or touches `outbox` outside `writeOp` |

**Queries** (`db/queries.test.ts`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `inboxQueueExcludesTombstonesAndOtherStatuses` | 2 live inbox, 1 tombstoned inbox, 1 `next_action`, 1 `trash` | exactly the 2 live inbox items, `(created_at, id)` ascending |
| `engageReturnsOnlyLiveRows` | one tombstoned `next_action` and one `trash`-status item alongside 2 live ones | exactly the 2 live ones — both exclusions asserted separately |
| `engageIncludesStandaloneAndLeadingActions` | project P with 3 `next_action` items + 2 standalone `next_action` items with `project_id: null` | **3 results**: both standalones + P's leader only. Directly asserts the compound-index null trap did not swallow the standalones |
| `engageContextFilterIsOr` | items tagged `@home`, `@work`, both, neither; filter `[home, work]` | the three tagged items, no duplicates |
| `engageContextAndListCompose` | 8 items covering every combination of `{next, waiting}` × `{@home, @work, both, untagged}`; filter `list=waiting & ctx=[@home]` | exactly the `waiting_for` items tagged `@home` — AND across the two dimensions, OR within contexts |
| `engageLeaderIsProjectWideNotFilterScoped` | project P with `p-home` (`sort_key 1`, `@home`) and `p-errand` (`sort_key 2`, `@errands`), plus standalone `s1` (`@errands`); filter `ctx=[@errands]` | exactly `['s1']` — `p-errand` is absent because P's leader is `p-home`. Pins that the leader is computed **before** the context filter |
| `engageWaitingAndSomedayLists` | `list=waiting` / `list=someday` | only that status; the leading-action rule is **not** applied to these lists |
| `engageContextFilterIgnoresTombstonedLinks` | item tagged then untagged (link tombstoned), filter on that context | item absent |
| `projectActionsUseActionLess` | keys `3,1,2` with a tie broken by `created_at` | order matches the shared fixture |
| `leadingNextActionIdNullWhenStalled` | active project, all actions `done` | `null` |
| `projectSummariesFlagStalled` | 3 projects: one with a next action, one without, one `someday` without | only the active-without flagged `stalled` |

**Routing** (`routes.test.ts`, `nav.test.ts`)

| Name | Expected |
| --- | --- |
| `readRouteTable` | table over `/`, `/capture`, `/share?…`, `/share` (blank → capture), `/inbox`, `/clarify`, `/engage`, `/engage?list=waiting&ctx=a,b`, `/projects`, `/projects/`, `/projects/0189-abc`, `/nonsense` → the exact `Route` values, `/nonsense` → `{kind:'app'}` |
| `parseEngageFiltersDefaults` | empty search → `list:'next'`, `contextIds:[]` — and no other keys on the object |
| `parseEngageFiltersRejectsGarbage` | `?list=zzz&ctx=` and legacy `?time=15&energy=low&est=1` → falls back to defaults, ignores the unknown params, never throws |
| `engageSearchRoundTrips` | `parseEngageFilters(engageSearch(f)) === f` for 5 fixtures |
| `readRouteIsPure` | calling it does not touch `document`, `history` or Dexie |
| `navigatePushesAndPops` | `navigate('/engage')` → `useRoute` yields the engage route; `history.back()` → previous route |
| `navigateReplaceDoesNotGrowHistory` | `navigate(x, {replace:true})` ×3 → one `history.back()` returns to the original |

**Boot budget** (`main.test.ts`, `App.test.tsx`)

| Name | Expected |
| --- | --- |
| `startupStepsStillZeroAtRender` | existing assertion, unchanged: `ensureClock`, `requestPersistence`, `registerServiceWorker`, `startSync` all at **0** calls when `render()` returns, then in that exact order |
| `startupStepsZeroForDeepLink` | **new** — the same assertion with `location = /engage?list=waiting&ctx=abc` |
| `firstCommitIsCaptureAloneAtRoot` | at `/`, the first commit renders the capture input and **no** `TabBar`, `SyncStatus`, `ItemList` or screen |
| `firstCommitIsEmptyForDeepLink` | at `/engage`, the first commit renders no Dexie-backed component; the screen appears after the `full` tick |
| `screensAreLazyLoaded` | the module `App.tsx` does not statically import Clarify/Engage/Project/More modules |
| `noLoginWhileAuthUnresolved` | existing assertion — still no `<Login>` while the auth liveQuery is `undefined` |
| `captureStillWorksSignedOut` | existing assertion, unchanged |
| `bootShellAdoptedAndRemoved` | existing assertions, unchanged |
| `tabBarNotInFirstCommit` | `TabBar` appears only in the second commit |

### 9.6 Frontend integration — `web/src/ui/`

| Name | Scenario | Expected |
| --- | --- | --- |
| `clarifyQueueAdvancesAfterEachDecision` | 3 inbox items; press `s`, `r`, `t` | queue shows item 1, 2, 3 in `(created_at, id)` order; after the third, "Inbox zero" |
| `clarifySkipDoesNotWrite` | press `k` | zero Dexie writes, zero outbox entries; the item moves out of the session queue but is still `status:'inbox'` |
| `clarifySkipSetIsSessionOnly` | skip an item, remount `Clarify` | the skipped item is at the head of the queue again |
| `clarifyEveryBranchWritesCorrectEntityAndStatus` | table-driven over `t/s/r/d/w/n` | one item row each, with exactly the status from §8.2's terminal table; `d` also sets `completed_at`; `w` also sets `delegated_to` |
| `clarifyOrganizePanelHasContextsAndProjectOnly` | open the organize panel on an `n` decision | exactly two controls — contexts and project. **No minutes control, no energy control.** Committing writes only context links and (if chosen) `project_id` + `sort_key` |
| `clarifyProjectBranchWritesProjectPlusAction` | press `p`, fill the form, submit | one project (`active`, `source_item_id`), one item (`next_action`, `project_id`, `sort_key 1.0`, `source_item_id`), source `trash` — **one** transaction |
| `clarifyDecomposeUiToDexie` | press `x`, add 3 children (2 items + 1 project with a first action), "Done splitting" | 2 items + 1 project + 1 first action written, source `trash`, 5 outbox entries, **0** fetch calls |
| `clarifyDecomposeDraftPersistsAndResumes` | type 2 children, advance fake timers past 500 ms, **remount** `Clarify` | the 2 staged children are restored from `meta.clarify_draft`; nothing was written to `items`/`projects`; the outbox is empty |
| `clarifyDraftDiscardedWhenSourceGone` | draft exists, then the source item is remotely set to `someday`, remount | the draft is discarded, not restored; the queue moves on |
| `clarifyDraftClearedOnCommit` | commit the split | `meta.clarify_draft` is absent after the commit transaction |
| `clarifyDraftWriteIsNotAMutation` | while the draft debounce fires | zero outbox entries created, `meta.hlc` unchanged |
| `clarifyUndoRestoresSourceAndRemovesSpawned` | `p` then `u` | source back to `inbox`, project and action tombstoned, all in one new transaction |
| `clarifyKeyboardVerbsIgnoredWhileTyping` | focus the edit input, press `t` | a literal `t` is typed; no trash write |
| `projectDetailShowsDerivedNextAction` | project with 3 `next_action` items | the lowest-`sort_key` one renders in the highlighted slot; the other two render in the list |
| `promoteDemotesTheIncumbentVisually` | promote the third action | the slot now shows the third; the previous leader moves into the list; **only one row was written** |
| `stalledProjectBadged` | active project with no `next_action` | "no next action" badge in the list **and** the focused add-input in the detail |
| `stalledBadgeAbsentForNonActiveProjects` | `someday`/`done`/`dropped` projects with no next action | no badge |
| `completingTheNextActionRederivesTheSlot` | complete the leader | the slot re-renders with the next-lowest action, with no explicit promote write |
| `projectDoneOffersCompleteAll` | set project → `done` with 2 open actions | a confirm listing both; "Just the project" writes 1 row; "Complete all" writes 3 rows in one transaction |
| `engageDefaultView` | open `/engage` | `list=next`, no context filter, ordered `(created_at, id)`; **no time or energy control is rendered at all** |
| `engageFilterChipsUpdateUrlAndList` | toggle `@home`, then switch the list tab to `waiting` | URL becomes `?list=waiting&ctx=<id>`; the list narrows correctly |
| `engageFiltersSurviveReload` | set filters, remount `App` with that URL | identical filter state and identical list |
| `engageCompleteRemovesRow` | press `Enter` on the focused row | item `done` with `completed_at`; the row leaves on the next liveQuery tick |
| `contextManagerDeleteCascades` | delete `@home` with 3 tagged items | the 3 items lose the chip; 4 tombstones; one transaction |
| `contextManagerWarnsOnDuplicateName` | create `@Home` when `@home` is live | an advisory warning; creation is still permitted (the server's lower-id-wins resolver is authoritative) |
| `tabNavigationDoesNotReload` | tap each of the 5 tabs | `location.reload` never called; each screen mounts; the capture field is still present on the Capture tab |

### 9.7 Manual — the checks that decide the milestone

Run on the real tunnel hostname, not localhost. Record results in `web/DOX.md`.

1. **Capture latency, unchanged budget.** Screen-record at 60 fps: cold start
   from the icon and from the Quick-capture shortcut, tap → caret visible.
   **< 500 ms.** Re-measure after M4 and record the number; a regression here
   fails the milestone regardless of everything else.
2. **Offline clarify on the phone.** Airplane mode, kill from recents, relaunch.
   Capture three items. Process the inbox: trash one, make one a project with a
   first action, decompose one into 2 projects + 1 action. Reconnect. Confirm on
   the desktop app: every entity present, the source items `trash`, the project
   next actions correct.
3. **Two-device next-action race.** Both devices offline on the same project;
   each promotes a different action. Reconnect both. **Both must show the same
   next action.**
4. **Decompose, kill the app mid-split, relaunch.** The staged children are
   restored from `meta.clarify_draft` and nothing was half-written.
5. **Thumb reach.** Every clarify verb reachable one-handed on the phone;
   no input smaller than 48 px; no Android zoom on focus (16 px inputs).
6. **Deep link offline.** Airplane mode, open `/projects/<id>` from a bookmark —
   the SW `navigateFallback` must serve the shell and the project must render
   from Dexie.
7. **Lighthouse PWA audit** still passes (installable, offline `start_url` 200,
   no `Cache-Control` warning on `sw.js`).
8. **Deploy twice** and confirm an installed client picks up the new service
   worker on the second launch.
9. **Migration on a real M2/M3 database.** Copy the live DB, run the new binary,
   confirm 00003 applies, `counters.server_seq` is unchanged, and an existing
   installed client does **not** re-pull its entire mirror on the next sync.
