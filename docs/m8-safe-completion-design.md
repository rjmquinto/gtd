# M8 — Safe completion and undo (design + test plan)

Status: **built, tested and closed out.** Branch `m8-safe-completion`, off `main`
at `770dffe` (v1.1.0); shipped as `VERSION` 1.2.0. The durable contracts from this
document now live in `web/src/ui/DOX.md` (the row contract, the undo contract),
`web/DOX.md` (`undoDelete` / the `restore` flag / `spawned`), `internal/api/DOX.md`
and `internal/store/DOX.md` (un-tombstoning, now load-bearing) and the root
`DOX.md`. This file is the design record; the DOX chain is the contract.

The user's report, on the real deployment, in Engage → Next: *"Whenever I click
on a task body, it just disappears."*

**The finding, up front: M8 is client-only.** No Go production file, no SQL
migration, no `internal/domain` rule, no wire-format change, no Dexie
`db.version()` bump, no new query in `queries.ts`, no server endpoint, no new
keyboard verb. The Go↔TypeScript port count stays at **five pairs**. This is the
third client-only milestone in a row (M4, M5, M7); it is recorded so nobody
re-derives it.

The one thing M8 leans on that has never been leaned on before is
**un-tombstoning**, and it already works end to end:

- `internal/store/sync_apply.go::applyItem` copies `in.DeletedAt` **verbatim**
  into both the `UPDATE` and the `INSERT` path. There is no "once deleted,
  always deleted" rule anywhere in `Apply`.
- `upsert` is a pure lexical LWW compare on `updated_at`. A row arriving with a
  higher HLC and `deleted_at: null` therefore **resurrects** server-side.
- `web/src/db/schema.ts::toMirrorRow` derives `live` from `deleted_at`, so a
  pulled resurrection lands live in every other client's mirror with no special
  case in `applyRemote.ts`.
- `writeOp` already recomputes `row.live = row.deleted_at ? 0 : 1` after
  applying `op.set`, so a restore needs no new transaction site and no new HLC
  site.

That behaviour was incidental before M8 and is load-bearing after it, so §8.3
pins it with Go convergence tests. **Those are the only Go files M8 touches, and
they are test files.**

---

## 1. The bug, precisely

`web/src/ui/engage/ActionList.tsx:118-124`:

```tsx
<button
  type="button"
  className="flex-1 text-left text-base"
  onClick={() => void setItemStatus(r.id, 'done')}
>
  {r.title}
</button>
```

Six things are wrong at once, and they compound:

| # | Fault | Consequence |
| --- | --- | --- |
| 1 | The title is the row's **largest** tap target (`flex-1`) | The most likely tap is the destructive one |
| 2 | It carries **no affordance** — `text-base`, no underline, no box, no checkbox | Nothing signals that it is a control at all |
| 3 | The write is **immediate** — no confirm, no toast, no undo | One tap, done |
| 4 | `next` lists `next_action` only, and `EngageList` is `next \| waiting \| someday \| scheduled` | The row vanishes with no trace |
| 5 | A completed item **with no project is unreachable** — no screen anywhere lists `done` items | The thought is gone, which is the exact failure this product exists to prevent |
| 6 | If the row repeats, `setItemStatus` **mints the next instance in the same transaction** | An accidental tap silently advances the series |

And `project/ActionRow.tsx` does **not** behave this way — inert title, explicit
`done` control — so the two screens that show the same rows disagree.

Faults 1–3 are the mis-tap. Faults 4–6 are why the mis-tap is unrecoverable.
The user's two decisions map exactly onto the two halves: an inert title fixes
1–3, undo fixes 4–6.

---

## 2. Audit: every row component

Requested in the brief. What the "body is a destructive button" scan actually
found:

| Component | Body | Destructive controls | Verdict |
| --- | --- | --- | --- |
| `ui/engage/ActionList.tsx` | **`<button>` → `setItemStatus(done)`** | that button, and nothing else destructive | **The bug. Fixed (§4).** |
| `ui/project/ActionRow.tsx` | inert `<span>` | `done` (a 9 px `text-xs underline` link), menu → `Delete` | Pattern-clean, **target-hostile**. Fixed (§5). |
| `ui/ItemList.tsx` | inert `<span>` | `done` and `delete`, both **unlabelled** (no `aria-label`), both one-tap, on the Capture tab | Pattern-clean, **unlabelled and irreversible**. Fixed (§6). |
| `ui/inbox/Inbox.tsx` | plain `<li>` | none — the screen has no per-row control at all | **No change.** |
| `ui/clarify/ClarifyItem.tsx` | `<h2>` + `<p>`, inert | every verb is a labelled ≥48 px full-width row; undo already exists | **No change.** |
| `ui/clarify/Decompose.tsx`, `OrganizePanel.tsx` | inputs and labelled buttons | none reachable by mis-tap | **No change.** |
| `ui/project/ProjectList.tsx` | `<button>` → `navigate('/projects/<id>')` | none — navigation is not destructive | **No change.** |
| `ui/more/ContextManager.tsx` | a rename `<input>` | `Delete <name>`, labelled, cascades over links | Pattern-clean. **Cut** — see §11. |

One thing outside the row scan, reported because it is the same class of defect
and is cheaper to fix than to explain: **`ProjectDetail`'s "Delete project"
button deletes with no confirmation and immediately navigates away**, cascading
`project_id: null` onto every live child. It is correctly labelled, so it fails
no audit rule, but it is a one-tap unrecoverable cascade on a screen the user is
on constantly. §5.3 adds a two-step confirm using the confirm pattern that
already exists in that same file. Strike it at the gate if you want M8 narrower.

---

## 3. Decisions

### 3.1 The explicit completion control — a leading checkbox, on **both** screens

**Decision: a leading checkbox is the completion control in Engage *and* in the
project view. `ActionRow`'s `done` micro-link is replaced by the same checkbox.
Engage's row does not otherwise converge on M7's `done` + `⋯` shape.**

The brief names `ActionRow` as the consistency target. It is the right target for
*structure* (inert title, explicit control) and the wrong one for *the control
itself*: M7 spent a whole section arguing that a `text-xs underline` micro-link
is unreachable with a thumb, then left `done` as a `text-xs underline`
micro-link. Converging Engage onto that would replace a too-big destructive
target with a too-small one, on the screen most used from a phone. So the two
screens converge on the better control, not the existing one.

Why a checkbox rather than a labelled `done` button:

- It is the one universally-understood "this completes the thing" affordance.
  No user has ever mistaken a checkbox for a title.
- It is unambiguously *not* the row body, so the mis-tap class disappears rather
  than moving.
- It has an honest **checked** state, which the project view needs: in the
  collapsed "N completed" block the checkbox renders **checked**, and unchecking
  it reopens the row via `promoteNextAction` (`done → next_action`, legal since
  M4, surfaced in M7 as `Enter` / *Make it the next action*). One control, both
  directions, at both ends of the item's life.

Target: ≥44 CSS px hit area (a `min-h-[2.75rem] min-w-[2.75rem]` flex-centred
wrapper around a `h-6 w-6` input), accessible name `Complete <title>` on an open
row and `Reopen <title>` on a done row. The menu's `Reopen as next action` entry
stays — it is redundant with the checkbox and that is fine, because it *names*
the effect (the row becomes the leader) where the checkbox cannot.

**Tradeoff:** a checkbox implies a toggle, and in Engage the row leaves the list
the instant it is checked, so the "off" half of the toggle is never visible
there. That is what the undo bar is for, and it appears in the same frame.

### 3.2 The title — inert `<span>`, nothing else

**Decision: the Engage title becomes `<span className="flex-1 text-base">`. It
has no `onClick`, no `role`, no tab stop.**

Rejected alternative, recorded so it is not re-proposed: making the title open
the row's date editor, so the big region has a *safe* use. It fails on
consistency — the same title in the project view does nothing — and "tap the
words, get a date picker" is its own small surprise. An inert title cannot lose
data, and that is the whole point of the milestone.

**Tradeoff:** the largest region of an Engage row now does nothing. Accepted.

### 3.3 The two meanings of `⋯` — resolved, not deferred again

**Decision: Engage's expander stops rendering `⋯` and renders the word `dates`.
Its `aria-label` stays `Edit dates for <title>`, unchanged.**

M7 §5.7 and `web/src/ui/DOX.md` both record the inconsistency — `⋯` is a row
action menu in the project view and a date editor in Engage — and defer it. M8
resolves it for the cost of one string: after this change `⋯` has exactly one
meaning app-wide, and Engage's control says what it does, matching the project
menu's spelled-out `Dates: defer, due, repeat…`.

What M8 does **not** do is the other half of that deferral: Engage's expander
still contains only the date editor, with **no** status verbs. Putting `w` / `s`
/ Move into Engage is a much wider surface than this bug report, and it is still
the natural v2 unification. The DOX "known inconsistency" note is deleted at
closeout because the inconsistency itself is gone.

### 3.4 Undo's scope — completion and item deletion. Nothing else.

**In:**

- **Completion** (`setItemStatus(id, 'done')`) from every row-level site: the
  Engage checkbox, Engage's `Enter`, the project checkbox, the project's
  `Space`, and `ItemList`'s `done`. It is the reported bug, it hides the row,
  and it can mint a recurrence instance.
- **Item deletion** (`deleteItem`) from every row-level site: the project menu's
  `Delete`, the project's `#`, and `ItemList`'s `delete`. It is the other
  one-tap irreversible action reachable from a list, it tombstones the item
  **and every live link on it**, and nothing in the app lists tombstones, so an
  accidental delete is silent and total.

**Out, each with its reason:**

- **The M7 status verbs `w` (delegate) and `s` (park).** Their inverse is one
  visible keystroke and one visible menu entry (`Enter` / *Make it the next
  action*), the row **stays on screen** showing its new state, and nothing is
  hidden or lost. M7 §9 cut undo for them on exactly these grounds and the
  grounds have not changed. A second reversal mechanism for something already
  reversible is machinery, not safety.
- **Reopen** (`promoteNextAction` from the checkbox or the menu). Non-destructive,
  and its inverse is the same control tapped again.
- **"Complete all"** in the project view. Already behind an explicit confirm
  dialog that lists, by name, exactly which rows will be completed and which
  will be left as someday. That is the right guard for a bulk action.
  Undoing it needs a per-row `priorStatus` and a per-row mint set — a different
  `UndoEntry` shape for one dialog-guarded button.
- **`deleteProject`.** The cascade writes `project_id: null` onto every live
  child; undoing it means re-attaching N rows, which is a different and much
  larger transaction, and the button is not reachable by mis-tap. It gets a
  **confirm** instead (§5.3) — where undo is genuinely infeasible, confirmation
  is the honest substitute.
- **`deleteContext`.** Same cascade argument, plus: deleting a context loses
  tags, never items, and it lives on a settings screen. §11.

### 3.5 Undo's surface and lifetime — screen-local, single-level, **no timer**

**Decision: one shared presentational `UndoBar` component; the pending entry is
plain React state owned by the screen that performed the mutation. It lives
until the user undoes it, dismisses it, performs the next undoable mutation on
that screen, or navigates away. There is no timer and no expiry.**

*Why not app-level.* An app-level undo needs a provider above the screens, which
means a new static import in `App.tsx` — forbidden by the capture-latency
budget — and it needs cross-screen semantics ("undo the Engage completion, now
that I'm in Projects") that nobody asked for and that would make the bar's label
the only thing standing between the user and undoing something they cannot see.
Clarify's screen-local undo is the precedent and it has held since M4.

*Why no timer, stated honestly.* A timed toast is the conventional answer and I
am rejecting it:

- **This app has no timer-driven state anywhere.** The only two timers in the
  client are `useToday`'s midnight `setTimeout` (which writes nothing) and the
  sync loop's debounce. Introducing a timer that mutates React state creates a
  fire-after-unmount hazard, and the web suite **fails on a single
  `not wrapped in act` warning** — so the cost is not just the `setTimeout`, it
  is the cleanup discipline and the fake timers in every test that touches a
  completion.
- **A 5-second window loses exactly the user who needs it.** The mis-tap
  described in the report is noticed when the user looks back at the list and
  the row is not there. That is not reliably within five seconds.
- **"Until the next mutation" is strictly more forgiving and strictly less
  machinery.** The bar is bounded anyway: the next completion replaces it, and
  leaving the screen clears it.

Accepted cost: a stale bar can sit on screen for as long as the user stays put
without acting. It names the exact item, so it is never ambiguous, and it has a
Dismiss button.

*Single level.* One entry, like Clarify. Undoing clears the bar; there is no
redo and no stack.

*Not cleared by an Engage filter change.* The entry is id-based and stays valid,
and clearing it because the user tapped a tab to look at something would be its
own small betrayal. `ActionList` is not remounted by a filter change, so the bar
persists — deliberately.

### 3.6 Undo is a forward mutation. Always.

Non-negotiable and restated because it is the rule this whole feature could
break: **undo never rewinds an HLC and never re-stamps an existing one.** Both
inverses are ordinary `applyLocal` calls that stamp a *fresh, strictly greater*
HLC:

- `undoComplete` — already exists, already correct, **unchanged by M8**.
- `undoDelete` — new (§4.1), `set: { deleted_at: null }` via a new `restore`
  op flag.

Rewinding would turn last-writer-wins into last-syncer-wins, which is the one
client rule in `web/DOX.md` marked "the single most important".

---

## 4. `web/src/db/mutate.ts` — one new export, three additive signatures, one op flag

Signatures only. Nothing below is a `.go`, `.sql` or schema file.

### 4.1 The new inverse

```ts
// LocalOp gains the exact inverse of `tombstone`. writeOp handles it in ONE new
// line, placed after the tombstone line and before the `live` recompute:
//     if (op.restore) row.deleted_at = null
// No new transaction site, no new clock.now(), no new upsertOutboxEntry call —
// `everyDateMutationGoesThroughWriteOp`'s three source-scan counts are unchanged.
interface LocalOp {
  kind: Kind
  id: string
  set?: Record<string, unknown>
  tombstone?: boolean
  restore?: boolean        // NEW
  complete?: boolean
}

// NEW. The forward inverse of deleteItem: one applyLocal, one op per ref, each
// with `restore: true` and its own fresh HLC. Restores exactly the rows
// deleteItem tombstoned and nothing else — never "every link on the item", which
// would resurrect a link the user had removed separately, before the delete.
export async function undoDelete(refs: SpawnedRef[]): Promise<void>
```

**Why this does not contradict "`linkContext` never un-tombstones."** That rule
is about the *user asking for a tag*: a remove-then-re-add must survive as two
distinct changes, so `linkContext` mints a new id. `undoDelete` says something
different — *that deletion did not happen* — and restoring the original row id is
the only correct expression of it. Minting new link ids would leave both the
tombstone and a new live row, which is more rows on the wire and a worse
two-device story. `applyItemContext` already resolves a duplicate live
`(item, context)` pair by lower id, so even a collision converges. This
distinction goes into `web/DOX.md` at closeout, because the two rules read as
contradictory otherwise.

### 4.2 Three additive signature changes

```ts
// CHANGED (additive): also reports EVERY row the mint created — the minted item
// AND its re-minted context links — so an undo tombstones all of them.
// `spawned` is [] exactly when the soft guard suppressed the mint, which is what
// keeps undoCompleteTombstonesOnlyWhatItMinted true.
//   spawned = minted ? minted.ops.map(o => ({ kind: o.kind, id: o.id })) : []
export async function setItemStatus(
  id: string,
  status: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }>

export async function completeItem(
  id: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }>

export async function clarifyDoNow(
  id: string,
): Promise<{ mintedId: string | null; spawned: SpawnedRef[] }>

// CHANGED (additive): reports exactly what it tombstoned — the item, then each
// live link, in that order — so undoDelete restores exactly that set. Existing
// `void deleteItem(id)` call sites are unaffected.
export async function deleteItem(id: string): Promise<SpawnedRef[]>
```

**This fixes a latent bug found in the audit.** `Clarify.tsx:122-125` builds its
do-now undo entry as `mintedId ? [{ kind: 'item', id: mintedId }] : []` — the
minted **context links are not in `spawnedIds`**, so undoing a do-now on a
recurring item with contexts leaves live `item_contexts` rows pointing at a
tombstoned item. `mutate.test.ts::undoCompleteTombstonesOnlyWhatItMinted` passes
only because the test assembles the link ids by hand. Returning `spawned` from
the one completion entry point fixes it in one place and makes it impossible for
the three new callers to repeat the mistake.

### 4.3 Unchanged, explicitly

`undoComplete`, `undoClarify`, `UndoEntry`, `SpawnedRef`, `statusOp`,
`assertTransition`, `writeOp`'s HLC/outbox/`meta.hlc` body, `applyLocal`,
`captureShared`, `mintOps`'s mint rules and soft guard, `promoteNextAction`,
`delegateItem`, `moveAction`, every cascade. **`web/src/db/queries.ts` changes by
zero lines.** No `db.version(4)`.

`UndoEntry.priorCompletedAt` stays in the interface and stays unused by
`undoComplete` (`statusOp` clears `completed_at` for every non-`done` status).
Removing it is churn for no behaviour; leave it.

---

## 5. The UI

### 5.1 `web/src/ui/UndoBar.tsx` — NEW, presentational, imports only React

```ts
export interface UndoBarProps {
  label: string                 // 'Completed “Email Alex about the quote”'
  onUndo: () => void
  onDismiss: () => void
}
export function UndoBar({ label, onUndo, onDismiss }: UndoBarProps): JSX.Element
```

- Renders `<div role="status" aria-live="polite">` containing the label, an
  **Undo** button and a **Dismiss** (`×`, `aria-label="Dismiss"`). Both ≥44 px.
- **Zero Dexie, zero `mutate`, zero `queries`, zero `fetch`, zero hooks, zero
  timers.** Its only import is React. Pinned by a source scan
  (`undoBarImportsOnlyReact`) because `ItemList` puts it in the entry chunk.

### 5.2 `web/src/ui/useUndo.ts` — NEW, the shared one-entry state

```ts
export type PendingUndo =
  | { kind: 'complete'; label: string; entry: UndoEntry }
  | { kind: 'delete'; label: string; refs: SpawnedRef[] }

export function useUndo(): {
  pending: PendingUndo | null
  record: (u: PendingUndo) => void   // replaces any existing entry
  clear: () => void
  run: () => void                    // undoComplete | undoDelete, then clear
}
```

One hook, three screens, one label format, one place the two inverses are
dispatched. Imports `undoComplete` / `undoDelete` from `mutate.ts` and nothing
else. Lives as a loose file at `ui/` level, alongside `keys.ts` — not a new DOX
boundary.

### 5.3 `web/src/ui/engage/ActionList.tsx`

- Title: `<button>` → **inert `<span className="flex-1 text-base">`**.
- **New leading checkbox** per row: unchecked, `aria-label={`Complete ${r.title}`}`,
  ≥44 px wrapper, `onChange` → `completeRow(r)`.
- `completeRow(row)` — one helper used by the checkbox **and** by the `Enter`
  key handler, so there is exactly one completion path on this screen:
  ```ts
  const { spawned } = await setItemStatus(row.id, 'done')
  record({
    kind: 'complete',
    label: `Completed “${row.title}”`,
    entry: {
      sourceId: row.id,
      priorStatus: row.status,          // next_action on `next`, waiting_for on `waiting`
      priorCompletedAt: row.completed_at ?? null,
      spawnedIds: spawned,
    },
  })
  ```
- `⋯` glyph → `dates`. `aria-label` unchanged (`Edit dates for <title>`), so
  `EngageDates.test.tsx` is untouched.
- `<UndoBar>` renders directly under the overdue count and above the `<ul>`,
  only when `pending !== null`.
- Everything else — the project chip, `StatusBadge`, context chips,
  `DateBadges`, the pending/synced badge, `j`/`k` focus, the empty state — is
  unchanged.

### 5.4 `web/src/ui/project/ActionRow.tsx`

- The `done` micro-link is **removed**. The row gains the same **leading
  checkbox** as Engage: unchecked with `aria-label={`Complete ${title}`}` on an
  open row; **checked** with `aria-label={`Reopen ${title}`}` on a `done` row,
  where unchecking calls `promoteNextAction(item.id)`.
- **`ActionRow` no longer calls `setItemStatus(done)` or `deleteItem` itself.**
  Two new props replace those two call sites so the screen owns the undo record:
  ```ts
  interface ActionRowProps {
    // …existing: item, focused, isLeader, today, duplicateCount, panel, onPanel, onFocus
    onComplete: () => void   // NEW — the checkbox
    onDelete: () => void     // NEW — the menu's Delete entry
  }
  ```
- `moveAction`, `promoteNextAction`, `setItemStatus(id,'someday')` and the
  waiting panel stay in-row, unchanged — none is in undo scope.
- The `⋯` menu's entries, ordering and conditionals are otherwise **unchanged**.

### 5.5 `web/src/ui/project/ProjectDetail.tsx`

- `completeRow(item)` and `deleteRow(item)` — the single implementations, used
  by `ActionRow`'s two new props **and** by the `Space` and `#` key handlers.
  `deleteRow` records `{ kind: 'delete', label: `Deleted “${item.title}”`, refs }`
  from `deleteItem`'s new return value.
- `useUndo()` + `<UndoBar>`, rendered under the project header and above the
  "Next action" section.
- **"Delete project" becomes two-step** (§2): the button sets
  `confirmDeleteProject`, which renders a `role="dialog"`
  `aria-label="Delete project"` block — the same shape as the existing
  `confirmDone` block ten lines above it — with **Delete project** and
  **Cancel**. Only the confirm calls `deleteProject` + `navigate('/projects')`.
- `completeAll` is **unchanged** and records **no** undo entry (§3.4).
- Focus, groups, the stalled block and the panel discipline are unchanged.

### 5.6 `web/src/ui/ItemList.tsx`

- The two unlabelled buttons gain accessible names:
  `aria-label={`Complete ${it.title}`}` and `aria-label={`Delete ${it.title}`}`.
- Both route through `completeRow` / `deleteRow` helpers and `useUndo()`;
  `<UndoBar>` renders above the `<ul>`.
- The title is already an inert `<span>` and stays one.

**Capture-budget note.** `ItemList` is a *static* import in `App.tsx`, so
`UndoBar.tsx` and `useUndo.ts` land in the entry chunk. That is two leaf modules:
`UndoBar` imports only React, and `useUndo` imports only `mutate.ts`, which
`ItemList` already imports — **no new dependency edge reaches the entry chunk**.
`App.tsx`, `Capture.tsx`, `TabBar` and `GlobalKeys` gain **no** import; every
screen stays `React.lazy`. `screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`,
`tabBarNotInFirstCommit` and `globalKeysIsNotInTheFirstCommit` must keep passing
untouched.

### 5.7 `web/src/ui/clarify/Clarify.tsx`

One line: `doNowDecision` uses `spawned` from `clarifyDoNow` in place of
`mintedId ? [{ kind: 'item', id: mintedId }] : []` (§4.2). No other change; the
clarify undo, its `u` key, its draft and its queue are untouched.

### 5.8 `web/src/ui/keys.ts` — **unchanged**

**Decision: M8 adds no keyboard verb, not even `u`.**

- The reported bug is a **thumb** bug. A keyboard verb does not address it, and
  the fix must be reachable by tapping.
- `GlobalKeys.test.tsx::documentedScreenKeysAllHaveAnEffect` fires every
  documented key at a mounted screen and requires an observable effect. A
  documented `u` on Engage does nothing when no undo is pending, so it would
  fail — and the only way to satisfy the test would be to give `u` some effect
  when there is nothing to undo, which is worse than not having it. Clarify's
  `u` is documented only because an undo entry is always reachable in that flow;
  the precedent does not transfer.
- The Undo button is a normal focusable button, so a keyboard user reaches it
  with Tab.

`KEYMAP`, `keys.test.ts`, `GlobalKeys.test.tsx` and `ShortcutHelp` are
completely untouched.

---

## 6. Server side: nothing (but now load-bearing)

- `store.Apply` copies `deleted_at` verbatim on both the `INSERT` and the
  `UPDATE` path, and `upsert` is a pure LWW compare. An un-delete at a higher
  HLC therefore resurrects, and an insert-as-tombstone for an id the server has
  never seen is a plain `INSERT` with `deleted_at` set — both already work.
- `checkParents` accepts a **tombstoned** parent, so a restored link whose item
  or context is tombstoned still applies rather than being rejected
  `missing_parent`.
- `GET /api/sync` cursoring is unchanged: an undo is one changed row per
  affected id, one new `server_seq` each. No new kind, no new column, no new
  page shape.
- Restore recovery is unchanged: a post-snapshot undo is re-enqueued at its
  existing HLC by the `reset` re-pull, never re-stamped.
- `internal/domain` is untouched. **If the implementer finds themselves editing
  a `.go` production file or a `.sql` file, the design drifted.**

§8.3's Go additions are **test-only**, in the existing
`internal/api/sync_convergence_test.go`.

---

## 7. Edge cases, named

**The inert title and the new control**

1. Tapping an Engage title writes **nothing** — no mirror write, no outbox
   entry, `meta.hlc` unmoved.
2. The Engage checkbox is the only completion control on the row; `Enter` on the
   focused row goes through the same helper, so the two can never diverge.
3. The project view's checkbox on a `done` row is **checked**, names itself
   `Reopen <title>`, and unchecking runs `promoteNextAction` — which makes the
   row the leader, exactly as M7's menu entry does.
4. Reopening writes **one** row (`next_action`, `completed_at: null`,
   `sort_key` below every peer). The incumbent leader is **not** written.

**Undo of a completion**

5. **Without a mint** (non-recurring row): `spawned` is `[]`, undo writes
   **one** row — status restored, `completed_at: null`.
6. **With a mint** (recurring row): `spawned` is the minted item **plus every
   re-minted context link**; undo tombstones all of them and restores the
   source. Exactly `1 + len(spawned)` rows written.
7. **Guard-suppressed mint**: the series already had another open instance dated
   on or after today, so `mintedId` is `null` and `spawned` is `[]`. Undo
   tombstones **nothing** — the pre-existing instance is untouched.
   `undoCompleteTombstonesOnlyWhatItMinted` is the standing pin and must survive.
8. **Undo from Engage → Waiting** restores `waiting_for`, which is illegal
   directly from `done`. `undoComplete` already writes
   `done → next_action → waiting_for` as two ops in **one** transaction; the
   outbox coalesces on `[item+id]` so the intermediate never reaches the wire.
9. **`delegated_to` survives an undo** — provenance, never cleared by a status
   write.
10. **Undo after the completion has already been pushed.** The undo stamps a
    fresh HLC, strictly greater than the completion's, so it wins LWW on the
    server and on every other device. Nothing special is needed and nothing
    special is done.
11. **Undo when the row changed underneath from a pull** (another device moved
    it to `trash`, or edited its title). The undo is a forward write at a fresh
    HLC over the *current local row*, so it wins and no field is lost — the
    restored row carries the pulled title. No staleness check, deliberately: it
    would add a read and a failure mode nobody asked for.
12. **Undo of a completion whose minted instance another device already edited.**
    The tombstone is at a fresh HLC; whichever HLC is higher wins, deterministically.
13. **The bar's row is gone from the list** (another device deleted it) — undo
    still runs, because the entry is id-based and `undoComplete` writes by id.

**Undo of a delete**

14. Restores the item **and exactly the links `deleteItem` tombstoned** — never
    "every link on the item", which would resurrect a link removed separately
    before the delete.
15. Each restored row gets its **own** fresh HLC; `created_at` is preserved
    (the mirror row was never removed — the mirror keeps tombstones).
16. **Un-delete of a row the server has never seen** (captured offline, deleted,
    undone, all before a push): the outbox coalesces to **one** live entry and
    the server does a plain `INSERT`.
17. **Un-delete of a row the server has already tombstoned**: the server
    `UPDATE`s `deleted_at = NULL` at the higher HLC and the resurrection
    propagates to every other client on their next pull.
18. **A restored link whose context has since been deleted.** `deleteContext`
    only tombstones *live* links, so a link tombstoned earlier by `deleteItem`
    is not touched and can be restored live against a tombstoned context.
    `contextsForItems` filters `c.live === 1`, so the dangling link renders
    nothing and is harmless. Named, not "fixed" — the alternative is a
    parent-liveness check inside undo, which is more logic than the symptom.
19. **A restored link colliding with a live `(item, context)` link created
    elsewhere.** `applyItemContext` tombstones the higher id. Both devices
    converge on one live link, no duplicate chip.
20. `undoDelete` on refs that are **already live** (a pull resurrected them
    first) writes them again at a fresh HLC with their current field values.
    Idempotent, no data loss, deliberately unguarded.

**Outbox**

21. **Complete then undo, both before a push**: **one** outbox entry per
    affected id, at the later HLC. The minted instance's entry is created by the
    mint and updated in place by the tombstone — `upsertOutboxEntry` preserves
    `seq`, so the minted item still pushes **before** its links and
    `checkParents` is satisfied.
22. **Delete then undo, both before a push**: one entry per row, live, at the
    later HLC. No orphan and no `missing` rejection.
23. **No outbox entry is ever created for a row an undo did not write.**
24. If a batch boundary splits a restored link from its item, the link comes
    back `missing_parent`, which is the **one** rejection reason that does not
    clear the entry — it retries next cycle. Existing, documented, self-healing.

**Sync / convergence**

25. **Two devices, one completes and one undoes**, offline. Higher HLC wins;
    both mirrors agree on the row **and** on the derived project leader, because
    both recompute it from the same row set.
26. **Lost tombstone, undo edition**: A deletes X; B (offline) completes X and
    then undoes the completion. Higher HLC wins. If the tombstone wins, X is
    **not** resurrected by the undo's status write, and both devices agree.
27. **Undo-delete versus a re-delete**: A undoes the delete, B deletes again.
    Deterministic LWW; both devices agree on `live`.
28. **Two devices complete the same recurring task offline, one undoes.** A
    completes X and mints X′; B completes X and mints X″; A then undoes,
    tombstoning X′ and restoring X. After sync: X open, X′ tombstoned, X″ live
    — one open instance in the series, no duplicate badge, both mirrors
    identical. **Mandatory case.**
29. `server_seq` cursoring is unchanged — no new kind, no new column, no new
    page shape.
30. Restore recovery is unchanged — a post-snapshot undo re-enqueues at its
    existing HLC.

**The bar itself**

31. **One entry, single level.** A second undoable mutation replaces the first;
    the first is then unreachable and stays applied.
32. **No timer anywhere.** Source-scanned.
33. **Cleared on unmount** (navigation away from the screen), because it is
    plain component state.
34. **Not cleared by an Engage filter change** — deliberate (§3.5).
35. **Dismiss** clears the entry and writes nothing.
36. After **Undo**, the bar disappears. There is no redo.
37. The bar is `role="status" aria-live="polite"`, so a screen reader announces
    "Completed …" the moment the row vanishes — which is the same information
    the sighted user lost.

---

## 8. Test-case list

The implementer writes these. Every name below is the test's name.

### 8.1 Go domain (`internal/domain`) — **empty, deliberately**

M8 adds no domain rule. The 7×7 transition matrix, `LeadingNextAction`,
`IsStalled` and all five port fixture tables are untouched. **A new or edited
file under `internal/domain/` in this milestone is a signal the design drifted.**

### 8.2 Go store (`internal/store`) — **empty, deliberately**

No migration, no query change, no `Apply` change.

### 8.3 Go API — multi-client convergence (`internal/api/sync_convergence_test.go`)

Test-only. These pin the un-delete behaviour M8 now depends on, which was
incidental before.

Harness addition the implementer needs:
`func (c *fakeClient) RestoreItem(id string)` — clear `deleted_at` on the mirror
row, stamp a fresh HLC into `updated_at`, enqueue the outbox entry. (Mirrors the
existing `DeleteItem` helper.)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestSyncResurrectsATombstonedItem` | Client pushes item X, then a tombstone for X, then a row for X with `deleted_at: null` at a higher HLC | All three `applied`; `GET /api/sync?since=0` returns X with `deleted_at` **null** and the last `server_seq`. The un-delete contract, pinned |
| `TestSyncAcceptsAnInsertAsTombstone` | Client pushes an item id the server has never seen, with `deleted_at` already set | `applied`, not `invalid` and not `missing_parent`; the feed returns it tombstoned. This is the coalesced mint-then-undo case |
| `TestSyncAcceptsARestoredLinkForATombstonedItem` | Push a tombstoned item X, then an `item_context` for X with `deleted_at: null` | `applied` — `checkParents` accepts a tombstoned parent |
| `TestConvergeUndoDeleteVersusReDelete` | X synced on both. Offline: A restores X (higher HLC); B deletes X again (lower HLC). Both sync | Both mirrors: X `deleted_at == null`, live, identical field-for-field; both outboxes empty |
| `TestConvergeReDeleteBeatsAnEarlierUndoDelete` | Same, HLCs swapped | Both mirrors: X tombstoned, not resurrected, absent from live listings. **Mandatory lost-tombstone case** |
| `TestConvergeUndoCompleteVersusCompleteSameAction` | Project P, actions X (leader) and Y. Offline: A completes X then undoes it (restoring `next_action`, later HLC); B completes X (earlier HLC). Both sync | Both mirrors: X `next_action`, `completed_at` null; `leaderOf` returns X on **both**; Y's `server_seq` unchanged (no repair write); outboxes empty |
| `TestConvergeUndoCompleteLosesToALaterCompletion` | Same, HLCs swapped | Both mirrors: X `done` with `completed_at` set; `leaderOf` returns Y on both |
| `TestConvergeTwoDevicesCompleteARecurringTaskAndOneUndoes` | X recurring (`FREQ=WEEKLY…`), leader of P, synced. Offline: A completes X → mints X′; B completes X → mints X″; A then undoes, tombstoning X′ and restoring X. Both sync | Both mirrors hold **exactly three** rows in the series: X live and `next_action`, X′ **tombstoned**, X″ live. No fourth row, no id collision, both mirrors byte-identical, both outboxes empty. **Mandatory two-devices-and-a-recurring-task case** |
| `TestConvergeUndoDeleteRestoresTheLinkSet` | X with links L1 (live) and L2 (tombstoned earlier by the user). Offline: A deletes X (tombstoning X and L1), then undoes. Sync | Both mirrors: X live, **L1 live**, **L2 still tombstoned**. Undo restores what the delete took and nothing else |

### 8.4 Frontend unit — the write path (`web/src/db/mutate.test.ts`)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `deleteItemReportsWhatItTombstoned` | Live item X with two live links and one already-tombstoned link | Returns exactly three refs — X plus the **two live** links, X first; the tombstoned link is **absent** |
| `undoDeleteRestoresExactlyThoseRefs` | Delete X (per above), then `undoDelete(refs)` | X and the two links `live === 1`, `deleted_at === null`; the previously-tombstoned link **still** `live === 0` and **byte-identical** (`updated_at` unmoved) |
| `undoDeleteStampsFreshHlcsAndNeverRewinds` | Same | Every restored row's `updated_at` is **strictly greater** than its tombstone's, and than `meta.hlc` before the call; `meta.hlc` advanced; no row's `updated_at` ever decreases |
| `undoDeletePreservesCreatedAt` | Same | Each restored row's `created_at` equals its original — the mirror never removed the row, so `writeOp`'s `if (!existing)` branch is not taken |
| `deleteThenUndoLeavesOneLiveOutboxEntryPerRow` | Delete X + 2 links, then undo, **no push between** | Exactly **three** outbox entries on `[kind+id]`, one per row, each `updated_at` equal to the mirror row's; **zero** fetches |
| `undoDeleteIsIdempotentOnAlreadyLiveRows` | Call `undoDelete(refs)` twice | No throw; rows live both times; still exactly three outbox entries; the second call's HLCs are strictly greater |
| `restoreOpFlagIsTheOnlyWayToClearDeletedAt` | Source scan of `mutate.ts` | `deleted_at` appears in `writeOp` only, never inside any `set:` literal — no entry point smuggles a raw `deleted_at` through `set` |
| `everyDateMutationGoesThroughWriteOp` | **Existing test, must still pass unchanged** | `clock.now()` ×1, `key: 'hlc'` ×2, `upsertOutboxEntry(` ×1. The `restore` flag adds no site |
| `setItemStatusReportsEveryMintedRow` | Recurring item with two context links → `setItemStatus(id,'done')` | `mintedId` non-null; `spawned` has **three** refs — the minted item (`kind: 'item'`) and its **two** re-minted links (`kind: 'item_context'`), item first |
| `setItemStatusReportsNoSpawnWhenTheGuardSuppressedTheMint` | Series already has another open instance dated on or after today | `mintedId === null` **and** `spawned` is `[]` |
| `setItemStatusReportsNoSpawnForANonRecurringRow` | Plain `next_action` item → done | `mintedId === null`, `spawned === []`, exactly one row written |
| `undoCompleteTombstonesOnlyWhatItMinted` | **Existing test, must still pass unchanged**, in both the minted and the guard-suppressed case | Unchanged assertions |
| `undoCompleteTombstonesTheMintedLinksToo` | Complete a recurring item with contexts, feed `spawned` straight into the `UndoEntry`, undo | The minted item **and both minted links** `live === 0`; the source's own links **untouched** (`live === 1`, `updated_at` unmoved). Closes the `Clarify.tsx` orphan-link bug |
| `undoCompleteFromWaitingForWritesTwoOpsAndOneOutboxEntry` | `waiting_for` item completed, then `undoComplete` with `priorStatus: 'waiting_for'` | Final status `waiting_for`, `completed_at === null`, `delegated_to` preserved; exactly **one** outbox entry for `[item+id]` — the `next_action` intermediate never reaches the wire |
| `undoCompleteAfterAPushStampsAStrictlyGreaterHlc` | Complete X, simulate a successful push (clear the outbox entry), then undo | `updated_at` strictly greater than the completion's; a **new** outbox entry exists; **zero** re-stamps of any other row |
| `undoIsNeverARollback` | Source scan of `mutate.ts` | `undoComplete`, `undoClarify` and `undoDelete` all reach `applyLocal` and none writes `updated_at` from anything but `clock.now()` |

### 8.5 Frontend unit — the read path (`web/src/db/queries.test.ts`)

`queries.ts` is unchanged; these are behaviour pins.

| Name | Scenario | Expected |
| --- | --- | --- |
| `restoredItemReappearsInEveryList` | `next_action` item in `next`; delete it; undo | Absent from `engageList({list:'next'})` while tombstoned, **present again** afterwards, with the same position in the sort |
| `undoneCompletionReappearsInNext` | Complete a `next_action` row, then `undoComplete` | Absent from `next` while `done`, present again after the undo |
| `aRestoredLinkToATombstonedContextRendersNoChip` | Delete item X (tombstoning link L), delete context C, undo X | `contextsForItems([X])` returns `[]` for X — the dangling link is filtered by `c.live === 1`. Edge case 18 |
| `undoneCompletionOfALeaderReturnsItToTheSlot` | P with leader X and peer Y; complete X (Y becomes leader), then undo | `leadingNextActionId(P)` is X again; **Y was never written** (`updated_at`, `server_seq` byte-identical) |

### 8.6 Frontend component — Engage (`web/src/ui/engage/EngageSafeCompletion.test.tsx`, new)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `engageTitleIsNotAButton` | Engage → Next with one row | `getByText(title)` resolves to a **non-interactive** element: `tagName === 'SPAN'`, no `role`, and `queryByRole('button', { name: title })` is `null`. **The bug, pinned** |
| `clickingTheEngageTitleWritesNothing` | Click the title element directly | The row is **still present**; the mirror row byte-identical (`status`, `updated_at`, `completed_at`); **zero** outbox entries; `meta.hlc` unmoved; **zero** fetches |
| `engageRowHasACompletionCheckbox` | Engage → Next | Exactly one `checkbox` per row, accessible name `Complete <title>`, **unchecked** |
| `checkingTheBoxCompletesTheRow` | Check it | Mirror `status === 'done'`, `completed_at` set; the row leaves the list; **one** outbox entry; zero fetches |
| `engageEnterStillCompletesTheFocusedRow` | Focus row 2 with `j`, press `Enter` | Row 2 completed — the keyboard path is unchanged and goes through the same helper |
| `engageEllipsisIsNowLabelledDates` | Engage → Next | The expander's **visible text** is `dates`, not `⋯`; its accessible name is still `Edit dates for <title>`; `⋯` appears nowhere in the Engage DOM. §3.3 |
| `engageEllipsisStillOpensOnlyTheDateEditor` | Activate it | The date editor appears; **no** Waiting for… / Someday / Move / Delete entries. Pins the deliberate scope line |
| `undoBarAppearsAfterACompletion` | Complete a row | A `status` region containing `Completed “<title>”` and an **Undo** button |
| `undoRestoresTheRowToTheList` | Tap Undo | The row is back in `next` with `status === 'next_action'`, `completed_at === null`; the bar is gone; **two** item writes total (the completion and the undo) |
| `undoFromTheWaitingTabRestoresWaitingFor` | Engage → Waiting, complete a `waiting_for` row with `delegated_to: 'Alex'`, tap Undo | Row back in `waiting`, `status === 'waiting_for'`, `delegated_to === 'Alex'`, `completed_at === null`; **one** outbox entry for the row |
| `undoOfARecurringCompletionRemovesTheMintedInstance` | Recurring row (`FREQ=WEEKLY…`) with one context; complete it, then Undo | Source back to `next_action`; the minted instance `live === 0`; **its minted link** `live === 0`; the source's own link untouched; `duplicateSeriesIds` empty. Edge case 6 |
| `undoOfAGuardSuppressedCompletionTombstonesNothing` | Series already has a future open instance; complete the row, Undo | Source restored; the pre-existing instance **byte-identical** (`live === 1`, `updated_at` unmoved); item count unchanged. Edge case 7 |
| `undoAfterAPushWinsOnHlc` | Complete a row; stub a successful push that clears the outbox entry; Undo | The undo's `updated_at` is strictly greater than the completion's; a fresh outbox entry exists; the mirror shows the restored status. Edge case 10 |
| `undoLeavesNoOrphanOutboxEntries` | Complete a **recurring** row then Undo, no push between | Exactly one outbox entry per touched id (source, minted item, minted link) — **no id appears twice**, and no entry exists for an id the undo did not write. Edge case 21/23 |
| `undoBarIsReplacedByTheNextCompletion` | Complete A, then complete B | The bar names **B**; tapping Undo restores **only** B; A stays `done` with its `completed_at` intact. **The expiry rule** |
| `undoBarIsClearedByDismiss` | Complete, tap Dismiss | The bar is gone; the row stays `done`; **zero** further writes |
| `undoBarDoesNotSurviveLeavingTheScreen` | Complete a row, navigate to `/projects`, return to `/engage` | No `status` region and no Undo button; the row is still `done` |
| `undoBarSurvivesAFilterChange` | Complete a row on `next`, switch to the `waiting` tab | The bar is **still present** and still names the completed row. §3.5, deliberate |
| `undoBarUsesNoTimer` | Source scan of `UndoBar.tsx`, `useUndo.ts`, `ActionList.tsx` | No `setTimeout`, no `setInterval`, no `requestIdleCallback` in the undo path. §3.5 |
| `undoBarIsALiveRegion` | Complete a row | The bar's container has `role="status"` and `aria-live="polite"` |
| `engageIssuesZeroFetches` | Complete, undo, complete again, dismiss — one mount | `fetch` call count is **0** for the whole test |

### 8.7 Frontend component — project view (`web/src/ui/project/ProjectSafeCompletion.test.tsx`, new)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `projectRowUsesACheckboxNotADoneLink` | P with an open action | Exactly one `checkbox` named `Complete <title>`, **unchecked**; **no** button or link whose accessible name is `done` anywhere in the row |
| `projectRowTitleIsStillInert` | Same | `getByText(title).tagName === 'SPAN'`; `queryByRole('button', { name: title })` is `null` |
| `checkingTheProjectRowBoxCompletesIt` | Check it | `status === 'done'`, `completed_at` set; the row moves into the collapsed "N completed" block; one row written |
| `completedRowShowsACheckedReopenBox` | Expand the completed block | Its checkbox is **checked** and named `Reopen <title>` |
| `uncheckingAReopensTheRowAsTheLeader` | Uncheck it | `status === 'next_action'`, `completed_at === null`, `sort_key` below every peer; the row renders in the Next action slot; the previous leader **not written** |
| `projectRowMenuStillOffersReopen` | `done` row → `⋯` | `Reopen as next action` and `Delete` present; **no** Waiting for…, Someday, Dates or Move. M7 pin, unchanged |
| `spaceCompletesAndRaisesTheUndoBar` | Focus a row, press `Space` | Row `done`; the bar reads `Completed “<title>”`; Undo restores it |
| `hashDeletesAndRaisesTheUndoBar` | Focus a row, press `#` | Row tombstoned and gone from every group; the bar reads `Deleted “<title>”` |
| `undoRestoresADeletedActionAndItsLinks` | Row with two context links; delete via the menu; Undo | Row `live === 1` back in its group with its original `status` and `sort_key`; **both** links `live === 1` in the mirror. **Correction:** the original "and the chips render again" was wrong — `ActionRow` renders no context chips (they are an Engage-row feature), so the assertion is on the mirror rows only |
| `undoOfADeleteLeavesOneOutboxEntryPerRow` | Same, no push between | Exactly three outbox entries (row + two links), each at the restore's HLC; no duplicate `[kind+id]` |
| `deletingTheLeaderAndUndoingRestoresTheSlot` | P with leader X and peer Y; delete X; Undo | Stalled/leader flips to Y then back to X; **Y is never written** (`updated_at`, `server_seq` byte-identical); exactly two writes to X |
| `completeAllRaisesNoUndoBar` | P with three open rows; project status → done → **Complete all** | Every `next_action`/`waiting_for` row `done`, the someday row byte-identical, **and no `status` region / Undo button appears**. §3.4, asserted by absence |
| `deleteProjectAsksFirst` | Click **Delete project** | A `dialog` labelled `Delete project` appears; the project row is **byte-identical** (`live === 1`, `updated_at` unmoved); **zero** writes; **no** navigation |
| `deleteProjectCancelWritesNothing` | Open the confirm, click Cancel | Dialog gone; project and every child byte-identical; zero outbox entries |
| `deleteProjectConfirmDeletesAndNavigates` | Open the confirm, click **Delete project** | Project tombstoned; every live child's `project_id === null`; route is `/projects` |
| `projectViewIssuesZeroFetches` | Complete, undo, delete, undo, reopen — one mount | `fetch` call count is **0** |

### 8.8 Frontend component — ItemList (`web/src/ui/ItemList.test.tsx`, new)

`ItemList` has had **no test file at all** since M0.

| Name | Scenario | Expected |
| --- | --- | --- |
| `itemListButtonsAreNamed` | Capture tab with one recent item | Buttons with accessible names `Complete <title>` and `Delete <title>` — neither is a bare `done` / `delete` with no name |
| `itemListTitleIsInert` | Same | `getByText(title).tagName === 'SPAN'`; no button named after the title |
| `itemListDeleteIsUndoable` | Tap Delete, then Undo | Item `live === 1`, back in the list, `status === 'inbox'`; one outbox entry; zero fetches |
| `itemListCompleteIsUndoable` | Tap Complete, then Undo | `status === 'inbox'` (its prior status), `completed_at === null` |
| `undoBarImportsOnlyReact` | Source scan of `UndoBar.tsx` | Its only `import` is `react` (or none) — no Dexie, no `../db/`, no `fetch`, no timer. It sits in the entry chunk |
| `useUndoImportsOnlyMutate` | Source scan of `useUndo.ts` | Imports `react` and `../db/mutate` only — no `queries`, no `schema`, no `fetch` |

### 8.9 Clarify regression (`web/src/ui/clarify/RecurrenceUndo.test.tsx`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `clarifyDoNowUndoTombstonesTheMintedLinks` | Recurring inbox item with two contexts; `a` → `d` (do it now) → `u` (undo) | The minted instance **and both minted links** `live === 0`; the source back to `inbox`. **This currently fails** — §4.2's orphan-link bug |
| `clarifyUndoIsUnchangedOtherwise` | The existing clarify undo cases | All must keep passing unchanged — M8 touches one line of `Clarify.tsx` |

### 8.10 Capture-path and keymap regressions (must keep passing, unchanged)

`screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`, `tabBarNotInFirstCommit`,
`globalKeysIsNotInTheFirstCommit`, `globalKeysImportsNoDexie`,
`statusBadgeIsNotOnTheCapturePath`, `documentedScreenKeysAllHaveAnEffect`,
`noKeymapScopeBindsAKeyTwice`, `everyRouteKindHasAHelpEntry`,
`helpOverlayShowsTheProjectVerbs`, plus:

| Name | Expected |
| --- | --- |
| `keymapIsUnchangedByM8` | `KEYMAP.screen.engage` and `KEYMAP.screen.project` contain **no** `u` entry, and no scope gained a key. §5.8 |
| `captureFirstCommitIsUnchanged` | The first commit at `/` still renders `<Capture>` alone; all four startup steps at **zero** calls when `render()` returns |

### 8.11 Manual / not automated

Two new entries for the checklist in `docs/operations.md`:

- **M-16 — the reported bug, on the real device.** Physical Android, installed
  PWA, airplane mode. Engage → Next. Tap the middle of a task's text **ten
  times**. The list must be unchanged and the pending count must not move. Then
  tap the checkbox: the row leaves the list and the undo bar appears. Tap Undo:
  the row returns with its original status. Reconnect and confirm the desktop
  client shows it open within one sync interval.
- **M-17 — undo across two devices, offline.** Two browser profiles against
  `make run`, both offline. A completes recurring action X (minting X′) and then
  undoes. B completes X (minting X″). Both go online. Confirm both settle on:
  X open, X′ tombstoned, X″ live — one open instance, no duplicate-series badge,
  and an **empty outbox on both**.
- Capture latency (**M-7**) is **not** re-run: `App.tsx`, `Capture.tsx` and
  `main.tsx` are untouched and the two new modules are leaves with no new
  dependency edge. Re-run only if the implementer touches the boot path, which
  this design does not.

---

## 9. Docs and build chores

- `web/src/ui/DOX.md` — the row contract ("a row body is never a control; the
  destructive verb is a named, ≥44 px control"), the Engage screen rules (inert
  title, checkbox, `dates` label), the project-detail rules (checkbox replaces
  the `done` link; "Delete project" confirms), the undo contract and its
  lifetime, the Feature Map entry for undo. **Delete** the "Known
  inconsistency: `⋯` means two things" note — it is no longer true.
- `web/DOX.md` — "Current scope"; `mutate.ts`'s entry-point list gains
  `undoDelete` and the `restore` op flag; the `undoDelete` / `linkContext`
  distinction (§4.1); the note that `setItemStatus` now reports `spawned`; the
  note that `queries.ts` changed by zero lines and the schema is still v3.
- root `DOX.md` — Status paragraph (M8, client-only, the un-delete finding) and
  the "The GTD loop (client)" Feature Map entry.
- `docs/operations.md` — M-16 and M-17.
- `make build-web` + **`git add web/dist`** (never `git add -u`).
- `VERSION` → **1.2.0** (a bug fix plus a new user-visible capability; the PR
  gate enforces a bump).

---

## 10. What the implementer must not do

- Edit any `.go` production file, any `.sql` file, or anything under
  `internal/domain/`. The only Go change is test cases in
  `internal/api/sync_convergence_test.go`.
- Add a `db.version(4)`, a new index, or a new `queries.ts` export.
- Add a `KEYMAP` entry.
- Add a `setTimeout` to the undo path.
- Add an import to `App.tsx`, `Capture.tsx`, `TabBar.tsx` or `GlobalKeys.tsx`.
- Give `UndoBar` any knowledge of Dexie, `mutate` or the item shape. It takes a
  string and two callbacks.
- Re-implement the HLC, the outbox upsert or `meta.hlc` anywhere. `writeOp` gains
  **one line** and no new call site.

---

## 11. Explicitly cut (not deferred by accident)

- **A `done` list / "Recently completed" surface.** It is the honest answer to
  fault 5 (a completed item with no project is unreachable), and it is still
  cut: it needs a fifth `EngageList` value, a `routes.ts` change, an
  `engageList` branch and a new tab, and M8's job is to stop the accidental
  completion, not to build a review surface. Once completion requires an
  explicit checkbox, the accident essentially stops happening. This is the
  weekly review's list and belongs to **v2**. The shape when it lands:
  `EngageList` gains `'done'`, `statusForList` maps it, and the sort is
  `(completed_at desc, id)` — no new index, the `[live+status]` key already
  serves it.
- **Undo for delegate (`w`) and park (`s`).** §3.4.
- **Undo for "Complete all"** and for `deleteProject`. §3.4; `deleteProject`
  gets a confirm instead.
- **Undo for `deleteContext`.** Same cascade argument; deleting a context loses
  tags, never items, and it lives on a settings screen behind a labelled
  `Delete <name>` button. If it is ever wanted, the shape is identical to
  `undoDelete` — `deleteContext` returns its refs and the same hook restores
  them.
- **A timed toast.** §3.5, at length.
- **An app-level / cross-screen undo stack.** §3.5.
- **A redo.** Single level, matching Clarify.
- **A `u` keyboard verb.** §5.8.
- **Status verbs in Engage's expander** (`w` / `s` / Move / Delete). Still the
  natural v2 unification; M8 only removes the `⋯` ambiguity, not the feature
  gap.
- **Making the Engage title open the date editor.** §3.2.
- **A staleness check before running an undo.** Edge case 11.
- **A parent-liveness check inside `undoDelete`.** Edge case 18.
- **Bulk operations, multi-select, energy/time fields, any reminder or
  scheduler.** Cut in M4/M5/M7, still cut. There is still no cron, no server job
  and no notification anywhere in this product.
