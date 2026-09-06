# M7 — Action kinds inside a project (design + test plan)

Status: **awaiting user review** (milestone review gate, root `DOX.md`). Nothing
is implemented.

The user's report: *"I want to be able to create different kinds (scheduled,
waiting) of tasks under a project. Right now, I can't seem to be able to do
that. Is this a current limitation?"*

**The finding, up front: this is a client-only milestone.** No Go file, no SQL
migration, no `internal/domain` rule, no wire-format change, no Dexie
`db.version()` bump, no server endpoint, no new query in `queries.ts`. Verified:

- `internal/store/sync_apply.go` copies a client item row verbatim and validates
  **shape only** (`ValidateItem`, `ValidateItemDetail`, `ValidateItemDates`,
  `Status.Valid()`). It performs **no** transition check and **no** cross-field
  check, so `status='waiting_for'` with a non-null `project_id` already
  round-trips today.
- `00002_domain.sql` has no `CHECK` and no index tying `status` to `project_id`.
- `domain.LeadingNextAction` already skips every status but `next_action`, and
  `domain.IsStalled` is already active-only and date-blind. Both stay
  **untouched**, so the Go↔TS port count stays at **five pairs** and no fixture
  table moves.

Everything M7 adds is in `web/src/ui/` plus **one** new exported function in
`web/src/db/mutate.ts`.

---

## 1. What actually exists today, and what is missing

| Capability | State today | Verdict |
| --- | --- | --- |
| A **scheduled** (deferred) action under a project | **Works.** `ActionRow` has a `dates` text link → `InlineDateEditor` → Defer until. The row then badges "Deferred until …", the project still shows it as the next action (date-blind leader), and it appears in Engage → Scheduled. | Built, **undiscoverable**. |
| A **waiting-for** action under a project — read side | **Works.** `queries.projectActions` queries `[live+project_id]` with **no status filter**; `ProjectDetail`'s `open` filter is `status !== 'done' && status !== 'trash'`; `ActionRow` already renders a `waiting` chip. | Built. |
| A **waiting-for** action under a project — write side | **Missing.** `addProjectAction` hardcodes `status: 'next_action'`; `ActionRow`'s only status control is `done`. The single existing route is Clarify's `w` branch → organize panel → project select. | **The real gap.** |
| A **someday** action under a project | **No route at all.** Clarify's `s` branch commits straight to `clarifyToSomeday` with no organize panel, so nothing can attach a someday item to a project. The read side handles it correctly regardless. | Gap. |
| `delegated_to` displayed anywhere | **Nowhere.** A grep for `delegated_to` across `web/src/ui/` finds it only in a test assertion. You delegate to Alex in Clarify and the name is never shown again. | Silent data loss of intent. |
| Reopening a completed project action | **Impossible from the UI.** `ActionRow` hides `promote` behind `!done`, and `done → next_action` is legal. | Gap, fixed here. |

So: the user is right that waiting-for is a limitation, wrong that scheduled is —
and the reason they were wrong is a **six-text-link row** where every verb is a
9-pixel underlined word. Discoverability is therefore in scope and is the larger
half of this milestone.

---

## 2. Scope decisions

### 2.1 Which statuses are settable from the project view?

**Decision: `next_action`, `waiting_for` and `someday`, plus the existing `done`
and delete. `inbox` and `reference` are never offered.**

- **`waiting_for`** — the request. Everything downstream already works: it leaves
  the leader set, it counts as open in `projectSummaries.openCount`, and it shows
  in Engage → Waiting (the leader rule applies to the `next` list only).
- **`someday`** — **included**, and here is why it is coherent rather than
  confusing. It is the only non-destructive way to park a sub-action you have
  already thought of but do not want diluting the ordered next-action list. The
  alternatives available today are *delete* (loses the thought — exactly the
  failure this product exists to prevent) or *leave it as a `next_action`*, which
  pollutes the list the whole single-next-action design exists to keep short. The
  read path, the stalled rule and the Engage someday list all already handle it
  with zero changes. The confusion risk — "is this project active or parked?" —
  is answered by **grouping**: a someday action sits in its own collapsed group
  (§4.3), never mixed into the ordered list.
- **`inbox`** — an item inside a project is by definition already clarified.
  Offering "send back to inbox" would create a second, competing inbox path and
  `next_action → inbox` would silently strip the item from the project view
  (`Inbox` reads `[live+status]`, project-blind). Not offered.
- **`reference`** — project support material is a real GTD concept, but this app
  has no reference surface at all (no screen lists `reference` items; they are
  reachable through nothing). Adding the write side without a read side is how
  you lose data. Not offered; revisit when a reference list exists.

**Tradeoff:** three open statuses in a project view is more state than the
"single next action" design nominally wants, in exchange for the two states GTD
genuinely needs to distinguish (blocked-on-someone vs parked-by-me). Committing.

### 2.2 How is the "who" (`delegated_to`) captured?

**Decision: an inline, row-local form — the exact shape of `InlineDateEditor`.
No modal, no focus trap, no new Escape semantics.**

Pressing `w` on the focused row (or choosing **Waiting for…** from the row's
`⋯` menu) expands a panel *inside that row* containing a "Waiting for who?"
input (`autoFocus`, prefilled with the current `delegated_to`) plus **Save** and
**Cancel** buttons. `Enter` submits via the form's `onSubmit`.

Why this fights nothing:

- The input takes focus, so `keys.ts::isTyping(document.activeElement)` is true
  and **both** `ProjectDetail`'s document handler and the global layer go quiet
  automatically. No handler needs to know the panel exists.
- **No Escape handling is added.** `InlineDateEditor` has none either; the global
  layer's Escape blurs the field, and Cancel is a visible ≥48 px button. A
  `KEYMAP.screen.project` entry for `Esc` would fail
  `documentedScreenKeysAllHaveAnEffect` (fired with no panel open it does
  nothing), which is the test telling us not to add it.
- **The "who" is optional.** Save with an empty field is legal and writes
  `delegated_to: ''` — you wait for parts to ship as well as for people. The
  badge then reads `waiting` instead of `waiting · Alex`.
- The panel state is **owned by `ProjectDetail`**, not by `ActionRow` (§5.4), so
  `w` can open a specific row's panel and at most one panel is ever open.

### 2.3 Can `AddAction` create a non-`next_action` item directly?

**Decision: no. Create-then-convert. `AddAction` is unchanged — one text input,
one Add button, always `next_action`.**

A project exists to have a next action; that is the right default and it should
cost one Enter. A status picker on the capture row would be a second place status
is chosen, and "add as waiting" would need the who-field inline in the add form,
which is three controls on the one path that must stay one control. Converting is
`w` + a name + Enter immediately afterwards. Fewer controls on the capture path
is the virtue here and it wins.

### 2.4 The row is too crowded. Fix it now?

**Decision: yes, now — collapse the per-row controls behind one `⋯` expander,
matching the pattern Engage already uses.**

Today's row carries six controls (`[`, `]`, `promote`, `done`, `dates`, `#`), all
`text-xs underline`. That is why the user never found `dates`, and adding two
more verbs to it would be indefensible. After M7 the row shows **two** always-
visible controls — `done` and `⋯` — and the `⋯` panel is a vertical list of
full-width ≥48 px labelled rows, which is what `web/src/ui/DOX.md`'s Mobile
contract asks for and what the six micro-links never were.

**Tradeoff:** reordering and deleting by touch cost one extra tap (open the
panel). Repeated reorders cost one tap each after the first, because the panel
stays open; and on desktop `[` / `]` / `#` are unchanged. Findable verbs are
worth one tap. Committing.

---

## 3. The invariants, and exactly what moves around them

### 3.1 The derived leader

`leadingNextActionId` is `min(sort_key, created_at, id)` over **live
`next_action`** rows, never stored, and deliberately date-blind. M7 does not
touch it. What M7 does is give the user a one-keystroke way to **remove a row
from the leader set**, so:

- Delegating or parking the **leader** re-derives the slot to the next
  `next_action` row, or to `null`. **Exactly one row is written** — the delegated
  one. There is no repair write, no write to the new leader, and no write to the
  project. This is the whole point of the derived design and is the first
  mandatory test.
- Delegating or parking a **non-leader** leaves the leader untouched — its
  `updated_at` and `server_seq` must be byte-identical afterwards.
- `Enter` (`promoteNextAction`) is already the inverse and is already legal:
  `waiting_for → next_action` and `someday → next_action` are both
  active→active, and `done → next_action` is the reopen edge. It writes one row
  with `status: 'next_action'`, `completed_at: null` and a `sort_key` below every
  peer. **One verb for un-waiting, un-parking and reopening**, and it lands the
  row in the leader slot — which is the only reason you un-wait something.

### 3.2 The stalled flag and "Needs a next action (N)"

`IsStalled` = active project with no `next_action`. **Unchanged, deliberately.**
The consequence, stated plainly because the user will meet it on day one:

> A project whose remaining items are all `waiting_for` **is stalled** and gets
> pinned to the top of the Projects list.

That is correct GTD — a project blocked on someone else still needs a next action
*from you*, even if that action is "follow up with Alex", which you express as a
deferred next action. The alternative (teach `IsStalled` about `waiting_for`)
would be a change to `internal/domain/actions.go` + its TypeScript port + both
fixture tables, to weaken the one signal the pinned section carries. Rejected.

**Presentational softening only, and only where it is free:** `ProjectDetail`
already holds the full action list, so its stalled block changes from a bare
`STALLED` to `STALLED — no next action` plus, when the project has waiting rows,
a second line `N waiting on someone else`. `ProjectList` is **not** touched —
adding a waiting count there would need a new field on `ProjectSummary` and a
`queries.ts` change, and this milestone changes `queries.ts` by zero lines. See
§9 for the exact shape if the pin turns out to be noisy in practice.

### 3.3 The one local write path

Every new verb goes through `mutate.ts` → `applyLocal` → `writeOp`: one Dexie
transaction, one fresh HLC, one outbox upsert on `[kind+id]`. M7 adds **one**
exported entry point (`delegateItem`) and **no** new op shape, no new transaction
site, no second write path. `someday` uses the existing `setItemStatus`.

### 3.4 The capture-latency budget

`ProjectDetail` is already behind `React.lazy`; `StatusBadge` is imported only by
`project/ActionRow.tsx` and `engage/ActionList.tsx`, both inside lazy screens.
`App.tsx`, `Capture.tsx`, `TabBar` and `GlobalKeys` gain **no** import. The
`keys.ts` change is two entries in a pure data structure. `screensAreLazyLoaded`
and `recurrenceNotOnTheCapturePath` must keep passing untouched.

---

## 4. The UI

### 4.1 Row anatomy (`project/ActionRow.tsx`)

```
┌────────────────────────────────────────────────────────────────┐
│ Email Alex about the quote   [waiting · Alex] [Due 12 Sep]  done  ⋯ │
└────────────────────────────────────────────────────────────────┘
```

- Title (a `<span>`; the project row's title is **not** a completion target —
  that is Engage's rule and it stays Engage's).
- `<StatusBadge item>` — new, §5.3.
- `<DateBadges row today duplicateCount>` — unchanged.
- `done` — unchanged verb, hidden on a `done` row.
- `⋯` — `aria-label={`Actions for ${item.title}`}`, ≥48 px hit area.

### 4.2 The `⋯` menu

Rendered as `<div role="group" aria-label={`Action menu for ${item.title}`}>` —
note the label differs from the button's, so `getByLabelText` stays unambiguous.
Entries, in this order, each a full-width ≥48 px button, each conditional:

| Entry | Shown when | Calls |
| --- | --- | --- |
| `Move up` / `Move down` | `status === 'next_action'` | `moveAction(id, 'up' \| 'down')` |
| `Make it the next action` | not the leader and `status !== 'done'` | `promoteNextAction(id)` |
| `Reopen as next action` | `status === 'done'` | `promoteNextAction(id)` |
| `Waiting for…` | `status ∈ {next_action, waiting_for, someday}` | opens the who panel |
| `Someday` | `status ∈ {next_action, waiting_for}` | `setItemStatus(id, 'someday')` |
| `Dates: defer, due, repeat…` | `status !== 'done'` | opens `InlineDateEditor` |
| `Delete` | always | `deleteItem(id)` |

Move up/down are hidden on non-`next_action` rows because `orderActions` filters
to `next_action`, so `moveAction` would find `idx === -1` and silently write
nothing. A control that provably does nothing is worse than no control.

`Dates: defer, due, repeat…` is spelled out rather than "Dates" precisely because
"Defer" is the word that answers the user's "scheduled" question.

### 4.3 Groups in `ProjectDetail`

Sections, in DOM order; a section with zero rows is **omitted entirely**
(matching `ProjectList`'s stalled section):

1. **Next action** — the leader, or the stalled block (`STALLED — no next
   action`, the optional `N waiting on someone else` line, and the auto-focused
   `AddAction`). Unchanged except the copy.
2. **Other actions** — remaining live `next_action` rows in `actionLess` order.
   (Today this section is unlabelled and mixes statuses; it gains a header.)
3. **Waiting for** — live `waiting_for` rows, `actionLess` order.
4. **Someday** — live `someday` rows inside a `<details>`, collapsed, same as the
   completed block. Parked means out of the way.
5. **N completed** — unchanged.

There is deliberately **no "Scheduled" group**. A deferred `next_action` still
leads and is still the next action; putting it in a separate group would tell the
user the opposite and visually repeal the date-blind leader rule. A deferred row
stays where it is and carries its "Deferred until …" badge.

### 4.4 Keyboard (`ProjectDetail` + `keys.ts`)

`KEYMAP.screen.project` gains two entries and re-words one:

| Key | Label | Action |
| --- | --- | --- |
| `w` | Waiting for someone | `classify` |
| `s` | Park as someday | `classify` |
| `Enter` | **Make it the next action (also un-waits, un-parks, reopens)** | `promote` |

`w` and `s` collide with nothing on this screen (`a [ ] j k Enter Space #`) and
`g` remains chord-only. Both are suppressed while `isTyping()`, like every
existing screen verb. `s` writes immediately with no confirmation, consistent
with `#` (delete) and `Space` (complete) on this same screen.

**Focus becomes id-based, not index-based.** Today `ProjectDetail` holds
`focus: number` into `ordered`. M7 makes a status change reorder `ordered` under
the cursor, so `s` followed by `#` could delete a *different* row than the one
that was highlighted. That is a wrong-row deletion introduced by this milestone,
so it is fixed here: state becomes `focusId: string | null`, the index is derived
(`ordered.findIndex(o => o.id === focusId)`), `j`/`k` move through `ordered`, and
when the focused id leaves `ordered` (completed, deleted, or the last row
removed) focus falls back to the nearest remaining index. Opening a panel or
moving focus closes any other open panel.

`ordered` (the focus ring) is `[leader?, ...otherNext, ...waiting, ...someday]` —
completed rows stay out of it, exactly as today.

### 4.5 Complete-all, revisited

`ProjectDetail.commitStatus('done')` currently confirms and then calls
`setItemStatus(a.id, 'done')` for every row in `open`. With someday rows now
possible, `open` includes them.

**Decision: `completeAll` completes only `next_action` and `waiting_for` rows.
Someday rows are left alone and are named in the dialog.** `done` stamps
`completed_at`; stamping it on something that was never started is a false record
that then sorts into the completed list. The dialog gains two labelled lists —
*Will be completed:* and *Left as someday:* — so nothing is silent, and a parked
idea outliving its project is the honest outcome. `waiting_for → done` is legal
(active → done), so the delegated rows are still completed.

---

## 5. File-by-file changes

Signatures only. **No file below is a `.go`, `.sql` or schema file.**

### 5.1 `web/src/db/mutate.ts` — one new export, one one-line refactor

```ts
// NEW: the general delegate entry point. Body is today's clarifyDelegate:
//   checkDelegatedTo(to)
//   assertTransition(id, 'waiting_for')
//   applyLocal([statusOp(id, 'waiting_for', { delegated_to: to })])
export async function delegateItem(id: string, to: string): Promise<void>

// CHANGED: becomes a one-line alias so the clarify vocabulary survives with one
// implementation. No behaviour change; Clarify's tests are untouched.
export async function clarifyDelegate(id: string, to: string): Promise<void>
```

Unchanged and explicitly **not** touched: `addProjectAction` (still
`next_action`), `setItemStatus`, `promoteNextAction`, `moveAction`,
`setDelegatedTo`, `deleteItem`, `statusOp`, `assertTransition`, `writeOp`,
`applyLocal`. No wrapper is added for someday — `ProjectDetail` calls
`setItemStatus(id, 'someday')` directly, exactly as Engage calls
`setItemStatus(id, 'done')`.

`delegated_to` remains **provenance**: it is never cleared by a later status
change, so un-waiting a row keeps the name. That is intended and is why the who
panel prefills.

### 5.2 `web/src/db/queries.ts` — **zero lines changed**

`projectActions` already returns every live row in the project. Grouping is
component-level, derived from `item.status`. No new query, no new index, no
`ProjectSummary` field.

### 5.3 `web/src/ui/StatusBadge.tsx` — new, ~20 lines, presentational

```ts
export function StatusBadge({ item }: { item: ItemRow }): JSX.Element | null
```

- `waiting_for` → chip `waiting · <delegated_to>`, or bare `waiting` when
  `delegated_to` is empty.
- `someday` → chip `someday`.
- every other status → `null`.

No Dexie, no `mutate`, no `fetch`, no hooks. Lives at `src/ui/` top level (not in
`dates/`) because it is not a date control; it is not a new DOX boundary.

Consumers: `project/ActionRow.tsx` and `engage/ActionList.tsx` (one line, beside
the project chip). On Engage's `waiting` and `someday` tabs the chip is redundant
with the tab name — accepted, because the `· Alex` suffix is the entire reason
the component exists and `delegated_to` is currently invisible everywhere.

### 5.4 `web/src/ui/project/ActionRow.tsx` — rewritten, fully controlled

```ts
type RowPanel = 'menu' | 'dates' | 'waiting'

interface ActionRowProps {
  item: ItemRow
  focused: boolean
  isLeader: boolean
  today: string
  duplicateCount?: number
  panel: RowPanel | null          // NEW — owned by ProjectDetail
  onPanel: (p: RowPanel | null) => void  // NEW
  onFocus: () => void
}
```

Panel state is lifted so `w` can target a specific row and so at most one panel
is open list-wide (the same single-id discipline as Engage's `expanded`).

The who form: `<form aria-label="Waiting for">` with
`<input aria-label="Waiting for who" autoFocus>` prefilled from
`item.delegated_to`, Save (submit) and Cancel. On submit it calls
`delegateItem(item.id, who.trim())` — **trimmed at the call site**, so a
whitespace-only entry writes `''`. On throw (over 200 scalars) it renders the
message inline and keeps the panel open, matching `InlineDateEditor`'s error
handling.

`InlineDateEditor` mounts at `panel === 'dates'` with
`onClose={() => onPanel('menu')}` — closing the date editor returns you to the
menu, not to nothing.

### 5.5 `web/src/ui/project/ProjectDetail.tsx`

- Derive `otherNext`, `waiting`, `someday` from `actions` by status; keep
  `completed` as-is; `ordered = [leader?, ...otherNext, ...waiting, ...someday]`.
- `focusId: string | null` replaces `focus: number` (§4.4), with the clamp effect
  rewritten accordingly.
- `openRow: { id: string; panel: RowPanel } | null` state; cleared on focus move
  and on route change.
- Key handler gains `w` (open the focused row's who panel) and `s`
  (`setItemStatus(focused.id, 'someday')`); `Enter`, `Space`, `[`, `]`, `#`, `a`,
  `j`, `k` unchanged.
- Render the four sections of §4.3.
- Stalled block copy per §3.2.
- `completeAll` and the confirm dialog per §4.5.

### 5.6 `web/src/ui/keys.ts`

Two entries added to `KEYMAP.screen.project`, one label re-worded (§4.4). Still
zero imports; still pure.

### 5.7 `web/src/ui/engage/ActionList.tsx`

One line: `<StatusBadge item={r} />` beside the project chip. Engage's `⋯` keeps
its current meaning (dates only) and its current `aria-label`
(`Edit dates for …`), so its whole test file is untouched. **Accepted
inconsistency:** `⋯` opens an action menu on a project row and a date editor on
an Engage row. Unifying them means putting the status verbs into Engage too,
which is a bigger surface than the user asked for — see §9.

### 5.8 Docs and build chores

- `web/src/ui/DOX.md` — keyboard verb table (+`w`, +`s`, re-worded `Enter`),
  Project-detail screen rules, Feature Map entry for the project row menu and
  `StatusBadge`.
- `web/DOX.md` — "Current scope"; the `mutate.ts` entry-point list gains
  `delegateItem`; note that `queries.ts` did not change.
- root `DOX.md` — Status paragraph and the "The GTD loop (client)" Feature Map
  entry.
- `make build-web` + **`git add web/dist`** (never `git add -u`).
- `VERSION` → **1.1.0** (new user-visible feature; the PR gate enforces a bump).

---

## 6. Server side: nothing

Stated explicitly because it is a useful finding, not an omission.

- `POST /api/sync` (`store.Apply`) accepts `waiting_for`/`someday` with a
  `project_id` today; §0's verification stands.
- `GET /api/sync` cursoring is unchanged — a delegated row is one changed row
  with one new `server_seq`, no new kind, no new column.
- `internal/domain` is untouched: no new rule, no fixture edit, no port work. If
  the implementer finds themselves editing a `.go` file, the design drifted.
- `internal/api/projects.go` computes the leader with the same
  `domain.LeadingNextAction`, which already ignores `waiting_for`.

---

## 7. Edge cases, named

**Leader and stalled**

1. **Delegating the leader stalls the project** when it was the only
   `next_action` — one row written, no repair write, no project write.
2. **Delegating a non-leader** leaves the leader's `updated_at` and `server_seq`
   byte-identical.
3. **Delegating the leader with peers** re-derives the slot to the next
   `actionLess` row with **zero** writes to that row.
4. **A project of only `waiting_for` rows is stalled** and is pinned in
   `ProjectList`. Intended (§3.2).
5. **A project of only `someday` rows is stalled** too. Same rule.
6. **A deferred leader is still the leader and the project is not stalled** — M5
   rule, unaffected, must not regress.
7. **`Enter` on a waiting/someday/done row** writes one row: `next_action`,
   `completed_at: null`, `sort_key` = min(peers) − 1, or its own key when there
   are no peers.
8. **`Enter` un-waits but keeps `delegated_to`** — provenance, by design.

**Transitions**

9. `next_action ↔ waiting_for ↔ someday` are all active↔active and legal.
10. `done → waiting_for` and `done → someday` are **illegal**: the controls are
    not rendered for a done row, and if invoked anyway `setItemStatus` throws
    with **zero** writes and **zero** outbox entries.
11. `trash` rows render in no section (neither `open` nor `completed`).
12. A `delegated_to` over 200 Unicode scalars throws before any write; the panel
    shows the error and stays open. `Array.from(...).length` (client) and
    `utf8.RuneCountInString` (server) both count code points, so a value the
    client accepts can never be rejected `invalid` server-side and wedge the
    outbox.
13. Whitespace-only "who" is trimmed at the call site to `''`.

**Dates and recurrence**

14. **Waiting + deferred** — a `waiting_for` row with a future `defer_date` is
    dropped from Engage → Waiting and appears in Engage → Scheduled. This is the
    literal "scheduled waiting-for" the user asked for and it already works.
15. **Someday + deferred** — kept in Engage → Someday (the review list shows
    deferred rows on purpose).
16. **Delegating a recurring row mints nothing** — the mint is `done`-only.
    `rrule`, `series_id` and `occurrence_date` survive untouched and the
    "Repeats …" badge stays.
17. **Completing a delegated recurring row** (`waiting_for → done`) mints
    normally, in the same transaction, with `sort_key` carried verbatim.
18. **Reopening a done recurring instance** via `Enter` then re-completing it is
    covered by the existing soft guard: no double mint while another open
    instance is dated on or after today.
19. **Parking a recurring row to `someday`** keeps it out of the leader set but
    leaves it an *open* instance, so the mint guard still sees it. Intended.

**Offline / sync (the ones that silently break)**

20. Every verb writes to Dexie with **zero** `fetch` calls.
21. Delegate then park the same row before a push: two ops, **one** coalesced
    outbox entry on `[kind+id]`, at the later HLC.
22. **Two devices delegate the same row to different people offline** → LWW by
    HLC; both converge to one `delegated_to`, one row, no duplicate.
23. **Delegate vs complete, same row, both offline** → one winner; both devices
    agree on the row *and* on the derived leader, because the leader is
    recomputed from the same row set on both.
24. **Lost tombstone** — device A deletes the row, device B delegates it. Higher
    HLC wins; if the tombstone wins the row is not resurrected, and either way
    both devices agree on `stalled`.
25. **Two devices complete the same recurring project task offline** — the
    existing two-valid-instances outcome, plus the M7 variant: A *delegates* the
    recurring leader while B *completes* it. Nothing is lost; the minted instance
    is a fresh UUIDv7 and can never collide; `duplicateSeriesIds` badges the
    series if two open instances result.
26. **Promote vs delegate on different rows** — both writes survive (disjoint
    ids); the result is one leader, agreed.
27. **`server_seq` cursoring is unchanged** — no new kind, no new column, no new
    page shape.
28. **Restore recovery is unchanged** — a post-snapshot delegate is re-enqueued
    at its existing HLC by the `reset` re-pull, never re-stamped.

**UI**

29. **Focus follows the row**, not the index, across a status change (§4.4) — the
    wrong-row-deletion hazard.
30. **One panel at a time** — opening a second row's `⋯` closes the first.
31. **Delegating the last next action focuses the add-action input**, because the
    stalled block's `AddAction` carries `autoFocus`. Designed, not incidental:
    the caret lands exactly where GTD says to look next.
32. **Move up/down are absent on non-`next_action` rows** — they would no-op.
33. **`w` typed into a focused input does nothing but type `w`** (`isTyping`).
34. **Complete-all skips someday rows** and names them in the dialog (§4.5).
35. A row whose panel is open and whose status then changes from another device
    (a pull) keeps the panel open against the updated row — the panel is keyed by
    id, and `useLiveQuery` re-renders it with fresh data.

---

## 8. Test-case list

The implementer writes these. Every name below is the test's name.

### 8.1 Go domain (`internal/domain`) — **empty, deliberately**

M7 adds no domain rule. `TestLeadingNextActionSkipsTombstonesAndOtherStatuses`,
`TestLeadingNextActionEmptyIsStalled`, `TestIsStalledOnlyAppliesToActiveProjects`
and `TestTransitionMatrixUnchanged` remain the contract and must keep passing
**unchanged**. **A new or edited file under `internal/domain/` in this milestone
is a signal the design drifted.** The five port pairs and their fixture tables
are untouched.

### 8.2 Go store (`internal/store`) — **empty, deliberately**

No migration, no query change. `TestApplyCopiesRowsVerbatim`-style coverage
already proves `Apply` performs no transition check.

### 8.3 Go API — multi-client convergence (`internal/api/sync_convergence_test.go`)

Harness addition the implementer needs (test-only):
`func (c *fakeClient) SetItemFields(id string, fields map[string]any)` —
mirrors `EditItemTitle`: patch the mirror row, stamp a fresh HLC into
`updated_at`, enqueue the outbox entry. Plus a test-local
`leaderOf(c *fakeClient, projectID string) string` that sorts the client's live
`next_action` rows for that project by `(sort_key, created_at, id)` and returns
the first id — the assertion target for "both devices agree on the leader".

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestConvergeDelegateVersusCompleteSameAction` | Project P with actions X (leader) and Y, both clients synced. Offline: A sets X `waiting_for`+`delegated_to='Alex'`; B sets X `done`. B's HLC is later. Both sync. | Both mirrors show X `status='done'`, `delegated_to='Alex'` **not** applied (whole row is LWW, so B's row wins verbatim); `leaderOf` returns Y on **both**; outboxes empty; zero repair writes to Y (`Y.server_seq` unchanged from before the divergence) |
| `TestConvergeDelegateVersusCompleteEarlierWriterLoses` | Same, but A's HLC is later | Both mirrors show X `status='waiting_for'`, `delegated_to='Alex'`; `leaderOf` returns Y on both |
| `TestConvergeTwoDevicesDelegateSameActionToDifferentPeople` | Offline: A sets X `waiting_for`/`Alex`; B sets X `waiting_for`/`Bo` | One row; both mirrors carry the **same** `delegated_to` (the higher HLC's); exactly one item row exists for X; both outboxes empty |
| `TestConvergeDelegateLeaderWhileOtherPromotesAnother` | Offline: A delegates leader X; B promotes Y (`sort_key` write on Y only) | Both writes survive on both mirrors — X `waiting_for`, Y's new `sort_key`; `leaderOf` returns Y on both; X's row is not rewritten by anyone |
| `TestNoLostTombstoneWhenTheOtherDeviceDelegates` | Offline: A deletes X (tombstone, later HLC); B delegates X | Both mirrors: X `deleted_at != null`, not resurrected, absent from live listings; `leaderOf` agrees on both. **Mandatory lost-tombstone case** |
| `TestConvergeDelegateBeatsAnEarlierTombstone` | Same, but the delegate has the later HLC | Both mirrors: X live, `waiting_for`; `leaderOf` agrees. Proves the tombstone is not privileged, only ordered |
| `TestConvergeStalledAgreesAcrossDevices` | Project P with exactly one action X. Offline: A delegates X; B edits P's title. Sync. | Both mirrors: X `waiting_for`, P's new title; `domain.IsStalled` computed over each mirror returns **true** on both |
| `TestConvergeRecurringProjectActionDelegatedWhileCompleted` | X recurring (`FREQ=WEEKLY…`) and the leader of P. Offline: A delegates X; B completes X and mints X′ (new UUIDv7, same `series_id`, `sort_key` carried verbatim). Sync. | Both mirrors hold **exactly two** rows in the series; X′ is present and identical on both; no third row; `leaderOf` returns X′ on both (its `sort_key` equals X's, and X is no longer `next_action` under either winner). **Mandatory two-devices-and-a-recurring-task case** |
| `TestSyncAcceptsWaitingForWithAProjectId` | Single client pushes an item `status='waiting_for'`, `project_id` set, `delegated_to='Alex'` | `applied`, not `invalid`; `GET /api/sync?since=0` returns it verbatim. Pins the "no server change needed" finding |
| `TestSyncAcceptsSomedayWithAProjectId` | Same with `someday` | `applied`; round-trips verbatim |
| `TestSyncAcceptsAnIllegalTransitionBecauseApplyDoesNotCheck` | Push `done → waiting_for` as a raw row | `applied` — documents that the **client** is the only transition gate, which is why `mutate.ts` must throw |

### 8.4 Frontend unit — the write path (`web/src/db/mutate.test.ts`)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `delegateItemWritesStatusAndWhoInOneTransaction` | Live `next_action` item in a project | Mirror row `status='waiting_for'`, `delegated_to='Alex'`, `completed_at=null`; **exactly one** outbox entry on `[item+id]`; **zero** fetches |
| `delegateItemAcceptsAnEmptyWho` | Same, `to=''` | `status='waiting_for'`, `delegated_to=''`; one outbox entry |
| `delegateItemRejectsAnOverlongWho` | `to` = 201 Unicode scalars | Throws; mirror row **byte-identical**; **zero** outbox entries; `meta.hlc` unmoved |
| `delegateItemRejectsAnIllegalTransition` | Item is `done` | Throws `illegal status transition: done -> waiting_for`; zero writes; zero outbox entries |
| `clarifyDelegateStillDelegates` | Regression: call `clarifyDelegate` | Byte-identical result to `delegateItem` (same row fields, one outbox entry) — proves the alias refactor changed nothing |
| `somedayFromAProjectKeepsProjectIdAndSortKey` | `next_action` in P with `sort_key = 3` → `setItemStatus(id,'someday')` | `status='someday'`, `project_id` unchanged, `sort_key === 3`, `completed_at=null`; one outbox entry |
| `delegateThenSomedayCoalescesToOneOutboxEntry` | Delegate then park the same row before any push | Exactly one outbox entry for `[item+id]`, its `updated_at` equal to the mirror row's (the later HLC); mirror `status='someday'`, `delegated_to='Alex'` retained |
| `promoteFromWaitingClearsNothingButStatus` | `waiting_for` row with `delegated_to='Alex'` → `promoteNextAction` | `status='next_action'`, `completed_at=null`, `sort_key` < every peer, **`delegated_to` still `'Alex'`** (provenance) |
| `promoteFromSomedayMakesItTheLeader` | Two `next_action` peers at `sort_key` 1,2 plus a `someday` row → promote the someday row | Its `sort_key === 0`; `leadingNextActionId` returns it; **peers not written** (their `updated_at` byte-identical) |
| `promoteReopensADoneAction` | `done` row with `completed_at` set → promote | `status='next_action'`, `completed_at === null`; one row written |
| `moveActionOnAWaitingRowWritesNothing` | `waiting_for` row in a project, `moveAction(id,'up')` | No throw; **zero** mirror writes; **zero** outbox entries |
| `delegatingTheLeaderWritesExactlyOneRow` | P with leader X and peer Y → delegate X | Only X's row changed; Y's `updated_at` and `server_seq` byte-identical; **one** outbox entry total |

### 8.5 Frontend unit — the read path (`web/src/db/queries.test.ts`)

`queries.ts` does not change, so these are **behaviour pins**, not new features.

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `projectActionsReturnsEveryOpenStatus` | P with one row of each: `next_action`, `waiting_for`, `someday`, `done`, plus a tombstoned one | Returns the first four in `actionLess` order; the tombstoned row absent |
| `leaderIgnoresWaitingAndSomedayRows` | P with `waiting_for` at `sort_key 0`, `someday` at `1`, `next_action` at `2` | `leadingNextActionId` returns the `next_action` row — the lowest `sort_key` does **not** win when it is not a next action |
| `projectOfOnlyWaitingRowsIsStalled` | Active P, two `waiting_for` rows, no `next_action` | `projectSummaries()` → `stalled === true`, `nextActionId === null`, `openCount === 2` |
| `projectOfOnlySomedayRowsIsStalled` | Active P, two `someday` rows | `stalled === true`, `openCount === 2` |
| `waitingProjectRowAppearsInEngageWaiting` | `waiting_for` row with a `project_id` | Present in `engageList({list:'waiting'}, today)`; **not** in `next` |
| `deferredWaitingRowIsInScheduledNotWaiting` | `waiting_for` row with `defer_date = today+3` | Absent from `waiting`; present in `scheduled`. The user's literal "scheduled waiting-for" |
| `somedayProjectRowKeepsShowingWhenDeferred` | `someday` row in P with `defer_date = today+3` | Present in `engageList({list:'someday'})` — the review list keeps deferred rows |
| `delegatingTheLeaderDoesNotChangeTheProjectRow` | Delegate P's only next action | `db.projects.get(P)` byte-identical (`updated_at`, `server_seq`); `projectSummaries()` flips `stalled` to true with no project write |

### 8.6 Frontend component — project detail (`web/src/ui/project/ProjectActionKinds.test.tsx`, new)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `rowMenuOpensFromTheEllipsisAndListsTheVerbs` | P with a `next_action` non-leader row; click `Actions for <title>` | A `group` labelled `Action menu for <title>` appears containing Move up, Move down, Make it the next action, Waiting for…, Someday, `Dates: defer, due, repeat…`, Delete |
| `rowMenuHidesMoveOnANonNextActionRow` | `waiting_for` row | Menu has no Move up / Move down; still has Make it the next action, Waiting for…, Someday, Dates, Delete |
| `rowMenuOnADoneRowOffersOnlyReopenAndDelete` | `done` row in the completed block | Menu has `Reopen as next action` and Delete; **no** Waiting for…, **no** Someday, **no** Dates, **no** Move |
| `waitingPanelWritesStatusAndWho` | Menu → Waiting for… → type `Alex` → Enter | Mirror row `waiting_for`/`Alex`; the row renders `waiting · Alex`; **one** outbox entry; **zero** fetches |
| `waitingPanelPrefillsTheExistingDelegate` | Row already `waiting_for`/`Alex`; open Waiting for… | Input value is `Alex` |
| `waitingPanelAcceptsAnEmptyWho` | Open, clear the field, Save | `delegated_to === ''`; badge reads `waiting` with no separator |
| `waitingPanelTrimsWhitespaceOnlyInput` | Type `'   '`, Save | `delegated_to === ''`; exactly one write |
| `waitingPanelShowsTheErrorAndStaysOpenOnAnOverlongWho` | 201 scalars, Save | Error text rendered; panel still open; **zero** mirror writes and **zero** outbox entries |
| `keyboardWOpensTheWaitingPanelForTheFocusedRow` | Focus row 2 with `j`, press `w` | The panel opens **on row 2** and its input has focus |
| `keyboardSParksTheFocusedRow` | Focus a `next_action` row, press `s` | Mirror `status='someday'`; the row moves into the collapsed Someday group; one row written |
| `keyboardVerbsDoNothingWhileTypingInTheWhoField` | Who panel open and focused, type `sw#` | Input value is `sw#`; **zero** mirror writes |
| `delegatingTheLeaderStallsTheProjectWithOneWrite` | Active P whose only action is leader X; delegate X | STALLED copy appears; `AddAction` is focused; **exactly one** item row written; the project row untouched |
| `delegatingTheLeaderRederivesTheSlotToTheNextAction` | P with X (leader) and Y; delegate X | The Next action section now shows Y; **Y's row was not written** (its `updated_at` equals the seeded value); no stalled badge |
| `stalledCopyNamesTheWaitingCount` | Active P with two `waiting_for` rows and no next action | Renders `STALLED — no next action` **and** `2 waiting on someone else` |
| `enterUnwaitsTheFocusedRowAndMakesItTheLeader` | P with leader X and `waiting_for` Y; focus Y, press Enter | Y is `next_action` with `sort_key` < X's; Y renders in the Next action slot; X not written; `delegated_to` on Y unchanged |
| `enterReopensADoneAction` | Focus a `done` row via the menu's Reopen entry | `status='next_action'`, `completed_at === null`, row leaves the completed block |
| `focusFollowsTheRowAcrossAStatusChange` | Rows A,B,C all `next_action`; focus B (`j`), press `s`, then press `#` | **B** is deleted — not C. Mirror: B tombstoned, A and C live and unwritten. The wrong-row-deletion guard |
| `focusFallsBackWhenTheFocusedRowLeavesTheList` | Focus the last row, press `Space` (complete) | No crash; focus lands on the new last row; exactly one row written |
| `onlyOnePanelIsOpenAtATime` | Open row 1's menu, then row 2's | Row 1's menu is gone; exactly one `Action menu for …` group in the document |
| `groupsRenderInOrderAndOmitEmptyOnes` | P with 1 leader, 1 other next action, 1 waiting, 1 someday, 1 done | Headers appear in DOM order: Next action, Other actions, Waiting for, Someday (collapsed `<details>`), `1 completed`. Seed with no waiting rows → the "Waiting for" header is **absent**, not empty |
| `deferredLeaderStaysInTheNextActionSlot` | Leader with `defer_date = today+3` | Rendered in the Next action section with the `Deferred until …` badge; **no** Scheduled group anywhere; not stalled. M5 regression pin |
| `datesEditorIsReachableFromTheRowMenu` | Menu → `Dates: defer, due, repeat…` → set Defer to tomorrow → Save | `defer_date` written; the row badges `Deferred until …`; returning closes back to the menu, not to nothing |
| `completeAllSkipsSomedayRows` | P with 1 `next_action`, 1 `waiting_for`, 1 `someday`; set project status `done`, confirm Complete all | The first two are `done` with `completed_at` set; the someday row is **byte-identical** (status, `updated_at`, `completed_at === null`); the dialog listed it under "Left as someday" |
| `projectViewIssuesZeroFetches` | Perform delegate, park, promote and delete in one mount | `fetch` call count is **0** for the whole test |
| `addActionStillCreatesANextAction` | Type a title, Enter | New row `status='next_action'`, `project_id` set, `sort_key = max+1`; the add form has **no** status control (asserted by absence) |

### 8.7 Frontend component — badges and Engage (`web/src/ui/StatusBadge.test.tsx`, + one Engage case)

| Name | Scenario | Expected |
| --- | --- | --- |
| `statusBadgeRendersWaitingWithWho` | `waiting_for`, `delegated_to='Alex'` | Text `waiting · Alex` |
| `statusBadgeRendersBareWaitingWithoutWho` | `waiting_for`, `delegated_to=''` | Text `waiting`, no separator |
| `statusBadgeRendersSomeday` | `someday` | Text `someday` |
| `statusBadgeRendersNothingForOtherStatuses` | Table over `inbox`, `next_action`, `reference`, `done`, `trash` | Renders `null` in every case |
| `engageWaitingRowShowsTheDelegate` | Engage → Waiting with a `waiting_for` row, `delegated_to='Alex'` | The row shows `waiting · Alex`. Closes the "`delegated_to` is invisible everywhere" gap |
| `engageEllipsisStillOpensOnlyTheDateEditor` | Engage `⋯` | The date editor appears; **no** Waiting for… / Someday / Move entries. Pins the deliberate scope line |

### 8.8 Frontend unit — the keymap (`web/src/ui/keys.test.ts`, `GlobalKeys.test.tsx`)

| Name | Expected |
| --- | --- |
| `projectKeymapIncludesWaitingAndSomeday` | `KEYMAP.screen.project` contains `w` and `s` entries with `action: 'classify'` |
| `noKeymapScopeBindsAKeyTwice` | **Existing test**, must still pass with `w` and `s` added |
| `chordPrefixDoesNotCollideWithAnyScreenKey` | **Existing test**, unchanged (`g` still appears in no screen scope) |
| `documentedScreenKeysAllHaveAnEffect` | **Existing test**, extended by data: firing `w` at a mounted project screen opens the who panel; firing `s` writes a status. Both must produce an observable effect |
| `helpOverlayShowsTheProjectVerbs` | The `?` overlay on `/projects/<id>` lists `a [ ] j k Enter Space # w s` |

### 8.9 Capture-path regressions (must keep passing, unchanged)

`screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`,
`tabBarNotInFirstCommit`, `globalKeysIsNotInTheFirstCommit`,
`globalKeysImportsNoDexie`, plus a new source-scan case:

| Name | Expected |
| --- | --- |
| `statusBadgeIsNotOnTheCapturePath` | Source scan: neither `App.tsx` nor `Capture.tsx` imports `ui/StatusBadge`; every importer sits inside an already-lazy screen |

### 8.10 Manual / not automated

- **M-14 (new, add to `docs/operations.md`):** on a physical Android device,
  offline (airplane mode): open a project, `⋯` → Waiting for… → type a name →
  Save. Confirm the `waiting · <name>` badge, the project moving into "Needs a
  next action", and the caret landing in the add-action field. Reconnect and
  confirm the row on the desktop client within one sync interval.
- **M-15 (new):** two browser profiles against `make run`. Both offline. Profile
  A delegates project action X; profile B completes X. Both go online. Confirm
  both settle on the **same** status and the **same** next action, with no
  duplicate row and an empty outbox on both.
- Capture latency (M-7) is unaffected — no change to the boot path — and is not
  re-run unless the implementer touches `App.tsx`, `Capture.tsx` or `main.tsx`,
  which this design does not.

---

## 9. Explicitly cut (not deferred by accident)

- **`reference` from the project view.** No screen lists reference items; a write
  side with no read side loses data. Revisit when a reference surface exists.
- **`inbox` from the project view.** It would strip the row out of the project
  view silently and create a second inbox path.
- **A status picker on `AddAction`.** §2.3.
- **A "Scheduled" group in the project view.** It would visually contradict the
  date-blind leader rule. §4.3.
- **Teaching `IsStalled` about `waiting_for`.** A domain change plus two fixture
  tables, to weaken the one signal the pinned section carries. §3.2.
- **A waiting count on the `ProjectList` row.** It needs a new `ProjectSummary`
  field and a `queries.ts` change; this milestone changes `queries.ts` by zero
  lines. If the pinned section becomes noisy in practice the shape is:
  `ProjectSummary.waitingCount: number` (computed from the `items` array
  `projectSummaries` already loads — no new index, no new query) rendered as a
  `N waiting` chip on the stalled row only.
- **The status verbs in Engage's `⋯`.** Same component would serve, but it
  widens the surface past the request and rewrites `Engage.test.tsx`. Recorded as
  the natural v2 unification, along with the two-`⋯`-meanings inconsistency
  (§5.7).
- **Undo for delegate / park.** The inverse is one keystroke (`Enter`) and the
  row shows its current state; a second undo stack outside Clarify is not worth
  it. Note that the inverse is not perfectly lossless — `delegated_to` survives
  as provenance, by design.
- **Bulk operations** (select several actions, delegate them all). No multi-select
  exists anywhere in the app.
- **Any notification, reminder or follow-up nag on a waiting item.** There is
  still no scheduler, no cron and no server job in this product, and a
  waiting-for item that needs chasing is chased by a deferred next action.
- **Any energy / time-available field.** Cut in M4, still cut.
