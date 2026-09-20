# M13 — A "None" context filter, and a row menu on Engage (design + test plan)

Status: **built, test review PASS, browser acceptance (M-33) PASS** (§12).
Approved by the user with U1–U5 all as recommended.
- **U1** — the untagged count rides on the `None (3)` chip; there is no
  separate "untagged: 3" line.
- **U2** — Engage rows trade `edit` and `dates` for a single `⋯`. The extra tap
  to reach dates or edit is **accepted by the user**, given §3.2's width
  arithmetic and the 62 px the swap returns to every row.
- **U3** — a status change on Engage **does** raise the undo bar, and the
  asymmetry with the project view's `w` / `s` is **accepted**, for the reason
  given: on Engage the row leaves the screen.
- **U4** — **no Delete** in the Engage row menu.
- **U5** — un-parking a project's non-leader, undated action makes it leave
  Engage entirely, with the undo bar as the mitigation.

Branch: `m13-untagged-and-row-menu`, off `main` at v1.6.1 (PR #18, "Engage
opens on Scheduled"). Ships as `VERSION` **1.7.0** — user-visible behaviour
changes, none breaking.

**The decisions, up front.**

1. **A `None (N)` chip, first in Engage's context chip row.** It is *both* the
   filter and the count: its label carries the number of tasks in the current
   tab that have no context, and tapping it filters to exactly those. It
   combines with the real context chips as **OR**, like every other chip. It is
   encoded as its own URL parameter, `untagged=1`, never as a sentinel inside
   `ctx`.
2. **Engage rows trade `edit` and `dates` for one `⋯` menu**, the same control
   the project row has had since M7. This is not a preference: a third trailing
   control does not fit (§3.2's arithmetic), and the swap *widens* the row's
   meta line by 62 px at every phone width. The menu carries the status verbs
   the user asked for — *Make it a next action*, *Waiting for…*, *Someday* —
   plus the existing *Dates…* and *Edit…*.
3. **Moving a task to Someday and back keeps everything, and needs no new
   code.** `statusOp` writes `status` and `completed_at` and nothing else, so
   `defer_date`, `occurrence_date`, `rrule` and `series_id` survive a park by
   construction (§2). Same for the who: `delegated_to` is provenance and is
   never cleared, and `WhoChip` renders it only on a `waiting_for` row, so
   un-delegating hides the name without losing it.
4. **Every status move from Engage raises the undo bar.** M8 excluded the
   project view's `w`/`s` because "the row stays on screen"; on Engage it does
   not — it moves to another tab, and in one named case it leaves Engage
   entirely. The inverse is the existing `undoComplete` with an empty
   `spawnedIds`, so this costs one variant in `useUndo` and **zero** lines of
   `mutate.ts`.

Scope facts, stated so they are not re-derived:

- **No server, database or sync-format change — confirmed, not assumed.** No Go
  production file, no migration, no `internal/domain` rule, no wire change, no
  Dexie `db.version()` bump, no new index, no endpoint, no port pair, no
  `KEYMAP` entry and **zero lines of `mutate.ts`**. Three test-only Go
  convergence cases are added (§6.1).
- `routes.ts` changes (one field, two lines), `queries.ts` changes (one filter
  branch, one new read), and the rest is `src/ui/`.
- **M-7 is not re-run.** §4.9.

---

## 1. What the user asked for

Verbatim:

1. *"Either pin tasks without context on top, or create a 'none' filter that
   includes tasks that have no context."*
2. *"I want to be able to move tasks to 'someday', i.e. to defer it
   indefinitely. And vice versa, move someday tasks to actionable. We could
   have this configurable under the 'dates' section, maybe an option to defer
   indefinitely."*
3. *"Similar to above, I need a way to change a task to delegated and vice
   versa."*

**The user's rulings, given after the trade-offs were presented:**

- **R1 — a "None" chip plus an untagged count.** Pinning untagged tasks on top
  was **rejected by the user**: it would change the sort M12 froze, and it
  would park untagged tasks above work that is due.
- **R2 — a `⋯` row menu on Engage rows**, mirroring the project view — not
  status verbs in the Edit panel, and not "defer indefinitely" in the dates
  panel. *Someday is a status, not a date.*
- **R3 — moving a task to Someday keeps its dates.** The defer date and the
  repeat stay, are ignored while it is Someday, and are in force again when it
  comes back.
- **R4 — un-delegating keeps the person's name.** It simply stops showing,
  because the badge follows the status.

---

## 2. What is already true — verified at `main` (v1.6.1), not re-derived

| Claim | Where | Verified |
| --- | --- | --- |
| The context filter can never match an untagged row | `db/queries.ts:231-238` | **Yes.** It intersects through `item_contexts.where('[live+context_id]').anyOf(...)`, so a row with no live link is matched by no id. "None" needs its own branch |
| `ctx` is a comma-separated id list in the URL | `routes.ts:47-67` | Yes, with a round-trip test (`engageSearchRoundTrips`, `…IncludingScheduled`) |
| The default list is `scheduled` | `routes.ts:50-52`, `engage/Engage.tsx:33` | Yes (1.6.1). Unknown/missing `list` → `scheduled`; `clearAll` resets to it |
| `FilterBar` renders the chip row only when contexts exist | `engage/FilterBar.tsx:52` | Yes: `{contexts.length > 0 && (…)}`. Chips are multi-select OR, `aria-pressed`, no 44 px floor (pre-existing) |
| Engage rows carry exactly three controls | `engage/ActionList.tsx:174-253` | Yes: the checkbox, `edit`, `dates`, plus `pending` when a change is unpushed |
| The project row already has the menu | `project/ActionRow.tsx:122-199` | Yes: `⋯` → Move up/down · Make it the next action / Reopen · Waiting for… · Someday · Dates… · Edit… · Delete, with the who panel at `ActionRow.tsx:226-284` |
| Any active status reaches any other | `domain/transitions.ts` | Yes. `next_action ↔ waiting_for ↔ someday` are all legal; `mutate.setItemStatus` calls `canTransitionTo` first |
| **A status write touches nothing but the status** | `db/mutate.ts:283-296` | **Yes — this is what makes R3 free.** `statusOp` sets `{status, completed_at: null}` (or `complete: true`). It never writes `defer_date`, `occurrence_date`, `rrule`, `series_id`, `sort_key` or `project_id` |
| `delegateItem(id, to)` exists and is the one delegate path | `db/mutate.ts:620-624` | Yes: `checkDelegatedTo` → `assertTransition` → one `applyLocal` |
| **`delegated_to` is never cleared by a later status change** | `web/DOX.md`, `db/mutate.ts` | **Yes — this is what makes R4 free.** `WhoChip` returns `null` unless `status === 'waiting_for'`, so the name is kept and simply stops rendering |
| `undoComplete` with an empty `spawnedIds` is exactly "put the status back" | `db/mutate.ts:526-538` | Yes. The `done`-specific branch is skipped for a non-`done` source, leaving one `statusOp(sourceId, priorStatus)` at a fresh HLC |
| Engage clears an open panel when its row leaves the list | `engage/ActionList.tsx:102-106` | Yes (`engageAPanelWhoseRowLeftDoesNotReopenWhenItReturns`) |
| Engage's row focus is **index**-based | `engage/ActionList.tsx:93-97` | Yes — unlike the project view's id-based focus. See E27 |
| The Engage meta line is 174/204/226 px synced, 122/152/174 px pending | `docs/operations.md:427-429` | Yes (M-25, measured in headless Chromium at 360/390/412 px) |
| The protected head's minimum is 94 px | `docs/operations.md:485` | Yes: marker 16 + chip floor 44 + `+N` 22 + three 4 px gaps |
| `⋯` is asserted **absent** from the Engage DOM | `engage/EngageSafeCompletion.test.tsx:121-131` | Yes — `engageEllipsisIsNowLabelledDates`. M13 reverses it deliberately (§6.5) |
| The Engage row line is pinned as `[SPAN, DIV, BUTTON, BUTTON]` | `engage/EngageEdit.test.tsx:176-205` | Yes, with the two buttons named `Edit X` and `Edit dates for X` |
| `bothRowsUseTheSharedRowLayout` pins no trailing control | `App.test.tsx:367-427` | Yes — it pins the `rowLayout` literals and the `ContextChips` / `WhoChip` imports only, so it **passes unmodified** |
| `item/` is off the capture path | `App.test.tsx:425-433` | Yes: `itemEditorIsNotOnTheCapturePath` scans `ui/item/`, so a new module there is free |

---

## 3. Decisions

### 3.1 R1 — the `None (N)` chip

#### The encoding: a separate parameter, not a sentinel in `ctx`

`EngageFilters` gains a third field:

```ts
export interface EngageFilters {
  list: EngageList
  contextIds: string[]
  untagged: boolean      // NEW — the "None" chip
}
```

serialised as `?list=next&ctx=a,b&untagged=1`.

- **Why not a sentinel id inside `ctx` (`ctx=none,a,b`)?** `contextIds` is
  handed straight to `db.item_contexts.where('[live+context_id]').anyOf(...)`,
  and it is also what `FilterBar` and Engage's `1`–`9` handler test with
  `.includes(...)`. A sentinel string compiles everywhere and would have to be
  stripped at four call sites by hand; a missed one silently queries for a
  context id that does not exist. A separate **boolean** makes the compiler
  list every construction site (`tsc -b` is part of `make test`), which is
  exactly the enforcement this repo already relies on for `EngageList`. That
  UUIDv7 ids can never be the literal `none` is a runtime coincidence, not a
  contract.
- **`untagged=1` is the only truthy form.** `untagged=0`, `untagged=true`,
  `untagged=yes` and a missing parameter all parse to `false` — the same
  never-throw, always-fall-back discipline `list` and `ctx` already have.
- **`engageSearch` omits the parameter when it is false**, so every URL the app
  produces today is byte-identical tomorrow. `'?list=next&ctx=home'` stays
  exactly that, and every existing URL assertion passes unmodified.

#### The combination: OR, like every other chip

`None` + `@home` means *tasks with no context, **or** tasks tagged `@home`*.

- The chip strip is already multi-select OR with `aria-pressed`. Making one
  chip exclusive would put two interaction rules on one control strip.
- It makes the count stable: because OR only ever *adds* rows, the number of
  untagged rows in a tab does not depend on which other chips are on. So
  "untagged: 3" never changes as the user toggles `@home`, and the chip's label
  is never stale. An exclusive or AND semantics would make the count flicker
  between "3" and "0", which is the worst possible label.

#### What the count counts

**The rows of the currently selected tab that have no context — ignoring the
chip row.** Formally, `untaggedCount(list, today) = (await engageList({ list,
contextIds: [], untagged: true }, today)).length`.

- **Per tab, not across tabs.** A count that named rows in a tab you are not
  looking at is a number you cannot tap through to. Switching tabs recomputes
  it.
- **It respects the list (and therefore the membership function, the leader
  rule and the date rules), and nothing else.** An untagged non-leader project
  action is in no tab, so it is in no count.
- **It is implemented by calling `engageList`**, not by a second predicate.
  There is one membership rule in this client and M12 made that structural; a
  hand-written count would be a second place the leader rule could drift. The
  only waste is a sort over an already-small array.

#### Where it sits, and the 360 px question

**The count lives on the chip.** The chip's visible text is `None (3)`; its
accessible name is `No context, 3 tasks`; it is the **first** child of the
existing chip row, before the context chips, with the same class string they
use.

- One control instead of two. The bar already wraps to two lines with five
  contexts, and a separate "untagged: 3" line above or below the chips would
  cost a third line of vertical space on every Engage view, on the screen where
  the list matters most.
- A separate count can also disagree with the chip (two live queries, two
  renders); one control physically cannot.
- **Tradeoff, stated:** the user described a chip *and* a count in the filter
  bar. This design merges them — the count is in the chip's label, and tapping
  the label is the tap-through. If the user wants the prose form as well, it is
  a two-line addition, but it costs a line of screen. **U1 — decided by the
  user as designed: the count rides on the chip.**

#### When the chip renders

```
showNone  = filters.untagged || untaggedCount > 0
chip row  = contexts.length > 0 || filters.untagged
```

- **Hidden when nothing is untagged**, because a control that provably returns
  an empty list is worse than no control (the same rule that hides *Move up* on
  a non-`next_action` project row).
- **Always rendered while it is on**, even at a count of zero and even when
  every context has been deleted — otherwise the filter is stuck in the URL
  with no way to turn it off but the empty state's "Clear all filters". This is
  the escape hatch, and it is why the row's own gate gains `|| filters.untagged`.
- **Not offered when no context exists at all.** With no contexts defined every
  row is untagged, so the filter is a no-op. The existing row gate already
  covers this.

#### Which tabs

**All four** — Scheduled, Next, Waiting, Someday. The filter dimension is
orthogonal to the list dimension, exactly as `ctx` already is; suppressing it
on some tabs would be a special case with no rule behind it. Waiting and
Someday rows are as likely to be untagged as any other.

#### The query, and what "untagged" means

**Untagged = the row has no live link to a live context.**

```ts
// inside engageList, in the existing filter step — after the leaders are
// computed, before engageTab is applied. Unchanged when both are empty.
if (f.contextIds.length > 0 || f.untagged) {
  const keep = new Set<string>()
  if (f.contextIds.length > 0) { /* the existing [live+context_id] anyOf */ }
  if (f.untagged && rows.length > 0) {
    const liveCtx = new Set(
      (await db.contexts.where('live').equals(1).toArray()).map((c) => c.id),
    )
    const links = await db.item_contexts
      .where('[live+item_id]')
      .anyOf(rows.map((r) => [1, r.id]))
      .toArray()
    const tagged = new Set(
      links.filter((l) => liveCtx.has(l.context_id)).map((l) => l.item_id),
    )
    for (const r of rows) if (!tagged.has(r.id)) keep.add(r.id)
  }
  rows = rows.filter((r) => keep.has(r.id))
}
```

- **The index already exists.** `[live+item_id]` is M4's, used by
  `contextsForItems`, `editItem`, the mint and the `deleteItem` cascade. No
  Dexie version bump, no new key.
- **Cost on the phone:** one `anyOf` over the rows already in hand (the same
  shape `ActionList` runs for its chips every render) plus one read of the
  contexts table, which has tens of rows. It runs **only** when the chip is on
  or the count is being computed, and Engage is a lazy chunk — the capture path
  pays nothing.
- **Why liveness of the *context* matters.** `contextsForItems` filters
  `c.live === 1`, so a row whose only link points at a deleted context renders
  **no chips**. Defining untagged structurally ("no live link") would put such a
  row outside the None filter while it looks untagged on screen. Checking the
  context's liveness costs one small read and removes the contradiction. (The
  state is rare — `deleteContext` tombstones the links too — but it is reachable
  through `undoDelete` restoring a link whose context was since deleted, which
  `web/DOX.md` documents as "renders nothing".)
- **Position in the pipeline is unchanged**, so the leader is still computed
  project-wide before any narrowing (`engageLeaderIsProjectWideNotFilterScoped`
  holds), and `engageTab` is still the only membership predicate
  (`engageListUsesOnlyTheMembershipFunction` holds — the new branch adds no date
  test).

#### Keyboard: nothing new

`1`–`9` keep toggling contexts by index and do **not** reach the None chip.
A `0` binding would need a `KEYMAP` entry, and
`documentedScreenKeysAllHaveAnEffect` fires every documented key at a mounted
screen and demands an observable effect — a `0` on a screen where the chip is
hidden (nothing untagged) would fail it. `keymapIsUnchangedByM13` pins the
absence.

---

### 3.2 R2 — the row menu on Engage, and the width arithmetic

#### A third control does not fit. Here is the arithmetic.

At 360 px, measured (M-25, `docs/operations.md:427-429`):

| | 360 | 390 | 412 |
| --- | --- | --- | --- |
| `ROW_MAIN` (= the meta line), synced | 174 | 204 | 226 |
| `ROW_MAIN`, pending | 122 | 152 | 174 |

Everything outside `ROW_MAIN` at 360 synced is 360 − 174 = 186 px: the page
padding (32), the checkbox (44), one gap (8), and the two expanders with their
gaps (102) — `edit` ≈ 38 px and `dates` ≈ 48 px plus an 8 px gap each.

- **Adding `⋯` beside them** (a `min-w-[2rem]` button, 32 px, plus an 8 px gap)
  takes 40 px out of `ROW_MAIN`: **134 synced / 82 pending at 360 px**.
  - The protected head's own minimum is **94 px** (marker 16 + chip floor 44 +
    `+N` 22 + 3 gaps). At 82 px the head overflows and clips `+N` — an outright
    M11 failure, and the exact defect M11's R2 round was fixed to prevent.
  - The title line loses 40 px too. M12's worst measured case (a long title,
    pending, 360 px) was a 58 px title box; it would become 18 px, which fails
    M-30's "an Engage waiting-for row whose title box is narrower than 56 px".
  - So a third control is not a preference to weigh. It is out.

- **Replacing both words with `⋯`** removes 102 px of controls and adds back
  40: **`ROW_MAIN` gains 62 px at every width.**

| | 360 | 390 | 412 |
| --- | --- | --- | --- |
| `ROW_MAIN`, synced — M13 | **236** | **266** | **288** |
| `ROW_MAIN`, pending — M13 | **184** | **214** | **236** |

  Every M-25 and M-30 margin improves monotonically, and several WARNs clear
  outright (a deferred repeat's `From …` had 80 px at 360 and gets ~142; the
  one-off's date was 100 px at 360 and gets ~162, above its 115 px natural
  width). **No FAIL line can regress**, because no row element loses width.
  M-33 re-measures anyway: jsdom cannot see layout, and all three layout bugs
  this app has shipped passed a green suite.

#### So: Engage rows get the project row's `⋯`, and lose `edit` and `dates`

```
<div ROW_LINE>
  [checkbox 44×44]
  <div ROW_MAIN> … title line, meta line … </div>
  [pending — only while a change waits]
  [⋯  aria-label="Actions for <title>"]
</div>
…the open panel (menu / dates / edit / waiting), below the line…
```

- The button is the project row's, character for character:
  `min-h-[2rem] min-w-[2rem] shrink-0 rounded border px-2 text-xs`, text `⋯`,
  `aria-label={`Actions for ${title}`}`.
- **`⋯` still has exactly one meaning app-wide** — *this row's action menu* —
  and now it has it on both working lists. M8 gave Engage the word `dates`
  precisely so `⋯` would not mean two things; that reason is satisfied by
  making the two screens the same, not by keeping them different.
- The root DOX lists "putting the status verbs (`w` / `s` / Move) into Engage's
  row controls" as v2 work. M13 brings it forward because request 2 and request
  3 are exactly that. Say so in the closeout rather than leaving the note to
  rot.
- **U2 — decided by the user as designed.** This is a visible change to the
  most-used screen and it reverses an M8/M11 decision; it is forced by the
  arithmetic above, and it makes the row strictly roomier. The user accepted
  the one extra tap that reaching dates or edit now costs.

#### The menu's entries, by status

Engage only ever lists `next_action`, `waiting_for` and `someday` rows
(`engageTab` admits nothing else), so there are exactly three menus. Order is
the project row's, common verbs first:

| Entry | next_action | waiting_for | someday |
| --- | --- | --- | --- |
| `Make it a next action` | — | **yes** | **yes** |
| `Waiting for…` (opens the who panel) | **yes** | **yes** | **yes** |
| `Someday` | **yes** | **yes** | — |
| `Dates: defer, when…` | **yes** | **yes** | **yes** |
| `Edit: title, note, contexts…` | **yes** | **yes** | **yes** |

- **`Make it a next action`, not "Make it *the* next action".** The project
  row's wording names the project's single slot; Engage has no slot. It calls
  `setItemStatus(id, 'next_action')` — a plain status change. It must **not**
  call `promoteNextAction`, which writes a `sort_key` below every peer, i.e.
  reorders a project from a screen that is not showing it.
- **No `Move up` / `Move down`.** `orderActions` is project-scoped; on Engage
  they would find `idx === -1` and write nothing.
- **No `Reopen`.** No `done` row is ever in an Engage list.
- **No `Delete`.** Deleting from Engage has never existed, it is in none of the
  three requests, and it would add a second undo kind to this screen. **Cut,
  not deferred** (§10), and **decided by the user as U4** — the project row
  keeps its Delete, Engage gets none.
- The labels for Dates and Edit are the project row's **exact strings**, so the
  two menus read identically.
- Every entry is a `MenuButton`-shaped full-width `min-h-[2.5rem]` labelled
  button inside `role="group" aria-label="Action menu for <title>"`, below the
  row line — the project row's markup.

#### Panel state

`ExpandedPanel` becomes `{ id: string; panel: 'menu' | 'dates' | 'edit' |
'waiting' } | null` — the same four values the project row's `RowPanel` has.

- **The two unions stay separate on purpose.** `ui/DOX.md` forbids a component
  importing a screen module to reach a helper, and `RowPanel` is exported from
  `project/ActionRow.tsx`. Engage keeps its own local type with the same
  members; neither screen imports the other.
- At most one panel is open list-wide (unchanged discipline).
- **Dates and Edit open from the menu and return to it** on Save and on Cancel,
  exactly as the project row does.
- **Every status verb closes the menu synchronously**, before the live query
  re-runs, so there is no flash of an open menu on a row that is about to leave
  the list — and the menu also closes when the row stays (a delegate that keeps
  the row in Scheduled).
- The existing "a row that leaves takes its panel with it" effect is unchanged
  and still covers a pull.

#### The who panel — one implementation, moved

`ActionRow`'s private `WaitingPanel` moves to **`ui/item/WhoPanel.tsx`**,
byte-identical markup: `aria-label="Waiting for"`, the label *Waiting for who?*,
the `autoFocus` input named `Waiting for who`, the `role="alert"` error, Save
and Cancel. `ActionRow` and `ActionList` both import it.

- One implementation, so the two screens cannot drift — the same rule behind
  `delegateItem`, `rowLayout.ts` and `ContextPicker`.
- Because the markup is unchanged, **every existing project who-panel test
  passes unmodified** (`waitingPanelWritesStatusAndWho`, `…PrefillsTheExistingDelegate`,
  `…AcceptsAnEmptyWho`, `…TrimsWhitespaceOnlyInput`,
  `…ShowsTheErrorAndStaysOpenOnAnOverlongWho`, `keyboardWOpensTheWaitingPanelForTheFocusedRow`,
  `keyboardVerbsDoNothingWhileTypingInTheWhoField`).
- **Validation parity** is inherited, not re-implemented: `delegateItem` runs
  `checkDelegatedTo` (200 scalars, canonical trim) and **throws before the
  transaction opens**; the panel awaits it inside `try`/`catch`, renders the
  message in its `role="alert"`, stays open and keeps the typed text — the
  `ui/DOX.md` §"A `mutate.ts` call that can throw" rule.
- **No `TaskHeading`.** M12 §3.1 fixed the list of panels that get one; the who
  panel is not on it, on either screen, and the row's title is directly above.
- **No handler needs to know it exists**: its input takes focus, so
  `keys.ts::isTyping` is true and both Engage's handler and the global layer go
  quiet by themselves.

#### Keyboard: nothing new, again

No `w`, no `s`, no `m` on Engage. `KEYMAP` is untouched
(`keymapIsUnchangedByM13`).

- The verbs are reachable by thumb, which is the point of R2; a desktop key
  would have to be documented, and every documented key must have an effect on
  a mounted screen.
- `Enter` on a focused menu button is already handled: M11's `isControl` makes
  Engage's `Enter` yield to it, so opening the menu and pressing Enter
  activates the entry and completes nothing.
- **`Enter` still completes the focused row while a *menu* is open**, and is
  still skipped only while that row's *Edit* panel is open. The rule protects
  unsaved text; a menu has none, and diverging from the project view's identical
  behaviour would be a second rule to remember. Named as E26, accepted.

---

### 3.3 R3 and R4 — what "keeps its dates" and "keeps the name" actually require

**Nothing. Both are already true, and M13's job is to pin them.**

- `statusOp` (`mutate.ts:283-296`) writes `status` and `completed_at` only. A
  park, an un-park and a delegate therefore leave `defer_date`,
  `occurrence_date`, `rrule`, `series_id`, `sort_key`, `project_id` and
  `delegated_to` byte-identical. T15 asserts exactly that, field by field.
- `delegateItem` additionally writes `delegated_to`. Nothing ever clears it, so
  after *Make it a next action* the name is still on the row and `WhoChip`
  simply stops rendering it — and re-delegating prefills it (W9).
- **The visible proof of R3 is a date badge on a Someday row.** A parked task
  with a future defer still renders `From Sat 20 Jun`, and a parked repeat still
  shows the ↻ marker, because `DateBadges` is status-blind. That is honest — the
  dates are still there — and it is how the user sees that nothing was lost.
  Named as E14.
- **This is why "defer indefinitely" does not belong in the dates panel** (the
  user's R2 ruling, restated as a rule): a Someday task is not a task with a
  date, it is a task with a status. Putting it under Dates would need `setWhen`
  or `setItemDates` to write `status`, which would give the "when" fact two
  owners — the exact thing M10 collapsed into one control.

---

### 3.4 The landing-tab matrix — every transition, both directions

`engageTab` (M12) decides where a row lands; M13 writes no new rule. `D` = a
defer strictly after today. `O` = an occurrence whose day is after today.
"leader" is the project's derived, date-blind next action.

| From (tab) | Verb | Row's dates | Lands in | What the user sees |
| --- | --- | --- | --- | --- |
| next_action (Next) | Someday | any | **Someday** | The row leaves Next; the undo bar takes its place |
| next_action (Scheduled) | Someday | D or O | **Someday** | Leaves Scheduled; its `From …` / date badge still shows in Someday |
| next_action (Next or Scheduled) | Waiting for… | none, or a past defer | **Waiting** | Leaves; gains the who chip |
| next_action (Scheduled) | Waiting for… | future **defer** | **Scheduled** | **Stays put**, now with a who chip |
| next_action (Scheduled) | Waiting for… | future **occurrence**, no defer | **Waiting** | Leaves Scheduled for Waiting *even though its date is ahead* — M12's U2: an occurrence alone never snoozes. E17 |
| waiting_for (Waiting) | Make it a next action | none, or past dates | **Next** | Leaves Waiting; the who chip disappears, the name is kept |
| waiting_for (Waiting) | Make it a next action | future **occurrence** | **Scheduled** | Leaves Waiting for Scheduled — its day is still ahead |
| waiting_for (Scheduled, snoozed) | Make it a next action | future **defer** | **Scheduled** | **Stays put**, loses the who chip |
| waiting_for (either) | Someday | any | **Someday** | Leaves |
| someday (Someday) | Make it a next action | none, or past dates | **Next** | Leaves Someday, at its M4 undated position or at the top if its occurrence is past |
| someday (Someday) | Make it a next action | future defer or occurrence | **Scheduled** | Leaves Someday for Scheduled — R3's "the dates are back in force" |
| someday (Someday) | Waiting for… | none / past | **Waiting** | Leaves |
| someday (Someday) | Waiting for… | future **defer** | **Scheduled** | Leaves, snoozed |
| any, **project non-leader, undated or defer-only** | Make it a next action | — | **no tab** | **The row leaves Engage entirely.** It is in the project view, in the Next action group or below it. The undo bar names it and brings it back. E18, T14, **U5, accepted by the user** |

Two properties worth stating because they are what make the matrix safe:

- **Every landing tab is reachable from the row that just left**, except the
  last line — and there the undo bar is the way back.
- **A verb never writes a date**, so no transition can change which tab a row
  would land in *later*. Park and un-park is a lossless round trip: T16 pins it
  for a repeat, T1/T4 for a defer.

---

## 4. File by file — signatures, not code

All paths under `web/src/` unless stated.

### 4.1 `routes.ts` — one field, two lines

```ts
export interface EngageFilters {
  list: EngageList
  contextIds: string[]
  untagged: boolean          // NEW
}
// parseEngageFilters: untagged: q.get('untagged') === '1'
// engageSearch:       if (f.untagged) q.set('untagged', '1')
```

Still pure, still never throws. The type change is deliberate friction: `tsc -b`
names every construction site.

### 4.2 `db/queries.ts` — one filter branch, one new read

```ts
export async function engageList(f: EngageFilters, today: string): Promise<ItemRow[]>
// unchanged signature; the context step gains the untagged branch of §3.1.

export async function untaggedCount(list: EngageList, today: string): Promise<number>
// = (await engageList({ list, contextIds: [], untagged: true }, today)).length
```

`engageTab`, `showFromDay`, `isUpcoming`, `sortNext`, `sortScheduled` and the
leader computation are **untouched**.

### 4.3 `ui/engage/Engage.tsx`

- One new live query: `untaggedCount(filters.list, today)`, deps
  `[filters.list, today]`, initial `0`. Engage owns it because it is the screen
  that holds `today` (`ui/DOX.md`: no component calls `localToday()` itself).
- It passes `untaggedCount` to `FilterBar`.
- `clearAll()` becomes `{ list: 'scheduled', contextIds: [], untagged: false }`.
- The `1`–`9` handler is unchanged (it spreads `filters`, so `untagged`
  survives).

### 4.4 `ui/engage/FilterBar.tsx`

- Props gain `untaggedCount: number`.
- The chip row's gate becomes `contexts.length > 0 || filters.untagged`.
- The None chip is the row's first child, rendered when
  `filters.untagged || untaggedCount > 0`; visible text `None (N)`,
  `aria-label` `No context, N tasks`, `aria-pressed={filters.untagged}`, the
  context chips' class string, toggling `untagged`.
- Nothing else changes: the tabs, their order, their labels and the context
  chips are untouched.

### 4.5 `ui/engage/ActionList.tsx` — the row menu

- `ExpandedPanel` gains `'menu'` and `'waiting'`.
- `edit` and `dates` are replaced by the single `⋯` button (§3.2).
- A `RowMenu` block renders for `panel === 'menu'`, with the §3.2 entries by
  status.
- Two new handlers, both closing the menu synchronously and both recording an
  undo entry:

```ts
async function moveRow(row: ItemRow, status: 'next_action' | 'someday'): Promise<void>
// setItemStatus(row.id, status)  →  undo.record({ kind: 'status', label, entry:
//   { sourceId: row.id, priorStatus: row.status, priorCompletedAt: row.completed_at ?? null, spawnedIds: [] } })
```

  and the who panel's `onSaved` callback, which records the same shape after
  `delegateItem` resolves.
- Labels: `Moved “X” to Someday`, `Made “X” a next action`, `Delegated “X”`.
- `completeRow`, the checkbox, the `Enter` handler, `pending`, the title line
  and the meta line are **unchanged**.
- New imports: `WhoPanel` from `../item/WhoPanel`. `setItemStatus` is already
  imported; `delegateItem` is imported by `WhoPanel`, not by `ActionList`.

### 4.6 `ui/item/WhoPanel.tsx` — NEW, moved verbatim

```tsx
export function WhoPanel({ item, onClose, onSaved }: {
  item: ItemRow
  onClose: () => void
  onSaved?: () => void     // NEW — lets Engage record its undo entry
}): JSX.Element
```

Markup identical to `ActionRow`'s current `WaitingPanel`. It keeps calling
`delegateItem(item.id, who.trim())` inside `try`/`catch`. `onSaved` is called
only after a successful write, before `onClose()`; the project row does not
pass it (M8's scope: the project view's `w` still records no undo, because
there the row stays on screen).

### 4.7 `ui/project/ActionRow.tsx`

- The local `WaitingPanel` is **deleted**; `panel === 'waiting'` renders
  `<WhoPanel item={item} onClose={() => onPanel('menu')} />`.
- Nothing else changes — same menu, same entries, same labels, same undo
  behaviour.

### 4.8 `ui/useUndo.ts`

```ts
export type PendingUndo =
  | { kind: 'complete'; label: string; entry: UndoEntry }
  | { kind: 'delete'; label: string; refs: SpawnedRef[] }
  | { kind: 'status'; label: string; entry: UndoEntry }   // NEW
```

`run()` dispatches `'status'` through the existing `undoComplete`. **No new
import** — `undoComplete` is already imported — so `useUndoImportsOnlyMutate`
passes unmodified and the entry chunk gains only a union member.

Why a third variant rather than reusing `'complete'`: the kind is what the next
reader sees; a completion label on a park would be a lie in the type. The
dispatch is one line.

### 4.9 Capture-latency budget — M-7 is not re-run

- `App.tsx`, `Capture.tsx`, `main.tsx`, `TabBar`, `GlobalKeys` and `ItemList`
  are untouched.
- `routes.ts` **is** on the capture path, and gains one `q.get()` **inside
  `parseEngageFilters`**, which runs only for `/engage`. At `/` it costs
  nothing.
- `useUndo.ts` is in the entry chunk and gains a union member and one dispatch
  branch, with no new import.
- `queries.ts`, `ui/engage/` and `ui/item/WhoPanel.tsx` are all behind lazy
  screens. `itemEditorIsNotOnTheCapturePath` (which scans `ui/item/`) and
  `screensAreLazyLoaded` must pass unmodified.

### 4.10 Untouched, and must stay so

`mutate.ts`, `schema.ts`, `applyRemote.ts`, `sync/*`, `domain/*`, `keys.ts`
(`KEYMAP`), `GlobalKeys.tsx`, `App.tsx`, `Capture.tsx`, `ItemList.tsx`,
`rowLayout.ts`, `ContextChips.tsx`, `WhoChip.tsx`, `StatusBadge.tsx`,
`InlineItemEditor.tsx`, `InlineDateEditor.tsx`, `DateBadges.tsx`,
`ProjectDetail.tsx`, and **every Go production file**.

---

## 5. Edge cases, named

### R1 — the None filter and its count

- **E1. No contexts exist at all.** The chip row stays hidden and the None chip
  is not offered: with nothing tagged, the filter is a no-op.
- **E2. Every context is deleted while None is on.** The row renders with the
  None chip alone, so the filter can be turned off. Without the `|| filters.untagged`
  gate the user would be stranded.
- **E3. The count is zero and the chip is off.** The chip is hidden.
- **E4. The count is zero and the chip is on.** The chip stays, reads
  `None (0)`, and the list shows "Nothing matches. Loosen a filter."
- **E5. None + `@home`.** OR: untagged rows and `@home` rows, together, in the
  list's own sort order.
- **E6. Toggling a context chip never changes the count** (§3.1). This is a
  property, and Q8/F8 pin it.
- **E7. Switching tabs recomputes the count**, and it can go to zero, hiding
  the chip while the filter stays on — so the chip reappears when it is on
  (E4 covers the render rule).
- **E8. A row whose only context was deleted** counts as untagged, matching
  the fact that it renders no chips (§3.1). `deleteContext` normally tombstones
  the links too; this arises through `undoDelete`.
- **E9. A row whose only link was tombstoned** (untagged by hand) counts as
  untagged. The link's `live` flag is what is read.
- **E10. A retag that empties a row while None is off and a context chip is on**
  drops the row from the list in the same commit that closes the Edit panel —
  M11's existing rule, no sticky row, no notice. The count increments.
- **E11. Untagged and the leader rule.** An untagged non-leader project action
  is in no tab, so it is in neither the filter nor the count. The leader is
  still computed before the filter.
- **E12. An old bookmark with no `untagged`** parses to `false`;
  `untagged=0`/`true`/`yes` likewise. `engageSearch` omits the parameter when
  false, so existing URLs are unchanged byte for byte.
- **E13. `Clear all filters`** resets list, contexts **and** `untagged`.

### R3/R4 — dates and the who across a status change

- **E14. A Someday row shows its date badges.** A parked task with a future
  defer reads `From …`; a parked repeat keeps the ↻ marker. The date does
  nothing until the task is actionable again — that is R3, made visible.
- **E15. Un-parking restores the date's effect, not the date.** Nothing is
  written to a date field on the way out or back; the row simply becomes
  eligible for `engageTab`'s date steps again.
- **E16. Completing a parked repeating task mints its next instance** as a
  `next_action`, because `mintOps` only requires `rrule` + `occurrence_date` +
  `series_id`. Pre-existing `setItemStatus` behaviour, unchanged, and now one
  tap closer. The successor lands in Scheduled or Next by its own date.
- **E17. Delegating a Scheduled row whose date is a future occurrence sends it
  to Waiting** — M12's U2: only a defer snoozes. The row appears to move
  "backwards" into Waiting while its date is still ahead. Correct, and named so
  it is not reported as a bug.
- **E18. Un-parking a project's non-leader, undated action from Engage** makes
  it a `next_action` that is in **no** Engage tab. It leaves the screen. The
  undo bar names it and brings it back; the project view shows it. **U5 —
  accepted by the user**, with the undo bar as the mitigation.
- **E19. Un-delegating keeps the name.** `delegated_to` survives; `WhoChip`
  stops rendering it. Re-delegating prefills it. The inverse is therefore not
  perfectly lossless, exactly as M7 documented for the project view.
- **E20. Undo of a delegate restores the status, not the previous who.** The
  new name stays on the row, invisible because the row is no longer
  `waiting_for`. Accepted, and the same asymmetry M7 accepted.
- **E21. A blank who** is legal (you wait for parts as well as people) and
  writes `delegated_to: ''`; the chip reads `waiting`.
- **E22. An over-long who** (>200 scalars) throws before the transaction opens:
  an inline alert, the panel open, the text kept, zero writes, zero outbox
  entries.
- **E23. The row leaves the list the moment a verb commits.** Its menu closes
  synchronously, and the existing "panel follows its row" effect covers a pull
  doing the same thing.
- **E24. Two verbs in a row.** The second undo entry replaces the first (M8's
  `record()` rule). Only the second is recoverable from the bar.
- **E25. The undo bar survives the tab change the move caused** — the entry is
  id-based and `ActionList` is not remounted by a filter change. So you can
  park a task, switch to Someday to look at it, and still undo. Deliberate
  (M8's `undoBarSurvivesAFilterChange`).
- **E26. `Enter` while a menu is open still completes the focused row** (the
  skip rule covers the Edit panel only, because only it holds unsaved text).
  Focus on a menu button is already handled by `isControl`. Accepted, and
  identical to the project view.
- **E27. Engage's focus is index-based**, so a status move shifts which row
  `Enter` would complete. This is pre-existing (completion does the same) and
  is not the M7 wrong-row hazard, which needs a keyboard verb Engage does not
  have (no `#`, no `w`, no `s`). **Cut, not overlooked** (§10).
- **E28. Offline.** Every verb is one `applyLocal` transaction, one outbox
  entry, zero fetches. Undo is a fresh forward write at a strictly greater HLC,
  never a rollback.
- **E29. Two devices, one task.** A park and a completion of the same row are
  ordinary whole-row LWW on the item; a park and a **retag** do not collide at
  all, because a context-only `editItem` writes no item row (M11). G2 pins the
  second.
- **E30. A park racing a completion of a *repeating* instance.** If the
  completion wins, its minted successor exists on both devices anyway (it is a
  separate row that never conflicts); if the park wins, the successor is still
  live and the series now has two open instances, which the amber ↻ marker
  already flags. G1 pins it.

---

## 6. Test-case list

The implementer writes these; the architect reviews them against this list.

**Four test idioms for M13.**
1. **Open a panel through the menu.** Every Engage test that used
   `Edit dates for X` or `Edit X` now clicks `Actions for X` first. Put one
   local helper per test file — `openMenu(title)` and
   `openPanel(title, entry)` — rather than repeating two clicks 40 times.
2. **Assert the tab a row landed in, not merely that it left.** A test that
   only checks the row is gone passes for a row that fell out of Engage
   entirely. Every transition case switches to the expected tab and finds the
   row there.
3. **Compare the whole row after a status move**, not just `status`. T15 uses a
   field-by-field comparison against the seeded row; a `toMatchObject` on
   `{status}` would pass while a date was wiped.
4. **Pin every date-dependent case to its own day** with
   `vi.useFakeTimers({ toFake: ['Date'] })` + `setSystemTime` (M12's idiom 1).

### 6.1 Go — three test-only convergence cases

M13 changes no Go production file, no wire field and no tombstone path.

**New, in `internal/api/sync_convergence_test.go`** — each is a shape the row
menu makes reachable in one tap:

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| G1 | `TestConvergeParkARepeatWhileTheOtherDeviceCompletesIt` | A sets a weekly instance to `someday`; B completes it and pushes its minted successor. Both offline, then both sync, in each order | Both devices agree on the source row by HLC (last writer wins), the **minted successor is live on both** and is never touched by A's write, and when A's park wins the series has two open instances — the duplicate state the ↻ marker already flags. No tombstone anywhere |
| G2 | `TestConvergeParkOnOneDeviceRetagOnTheOther` | A moves item X to `someday`; B adds a context to X (a context-only `editItem`, so no item row) | Both converge to: X is `someday` **and** carries B's new link. Neither write clobbers the other, because they are different entities |
| G3 | `TestConvergeUnparkAndDelegateTheSameTask` | A sets `next_action`; B sets `waiting_for` with `delegated_to: "Sam"`. Concurrent, offline | The higher HLC wins the whole row. When B wins, both show `waiting_for` + `Sam`; when A wins, both show `next_action` and `delegated_to` is A's row's value — the documented whole-row rule, pinned so nobody expects a field merge |

**Must pass unmodified** — and these cover the mandatory sync cases, which M13
does not change:

- the whole of `internal/api/sync_convergence_test.go`, including the **M8
  un-tombstoning / lost-tombstone block** (no tombstone path changes) and the
  M7 `waiting_for`/`someday`-with-a-project block;
- the whole of `internal/api/recurrence_convergence_test.go`, including
  **two devices completing the same recurring instance**;
- `go test ./...`.

### 6.2 Read path — `web/src/db/queries.test.ts`

Fixture: `TODAY = 2026-06-15` (Mon), `T = 2026-06-16`, `Y = 2026-06-14`.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| Q1 | `untaggedFilterReturnsOnlyRowsWithNoLiveLink` | Next: `a` tagged `@home`, `b` tagged `@home`+`@work`, `c` untagged, `d` untagged | `{list:'next', contextIds:[], untagged:true}` returns exactly `[c, d]` in `sortNext` order |
| Q2 | `untaggedComposesWithContextsAsOr` | The same fixture | `{contextIds:['home'], untagged:true}` returns `[a, b, c, d]`; `{contextIds:['work'], untagged:true}` returns `[b, c, d]`; `{contextIds:['work'], untagged:false}` returns `[b]` |
| Q3 | `untaggedOffIsByteIdenticalToToday` | The same fixture, `untagged:false` with and without `contextIds` | The returned id lists equal the pre-M13 results exactly — the branch is inert when off |
| Q4 | `untaggedAppliesOnEveryTab` | One untagged and one tagged row in each of: Next, Scheduled (defer T), Waiting, Someday | With `untagged:true` each of the four lists returns exactly its untagged row, and never the tagged one |
| Q5 | `untaggedStillObeysTheMembershipFunction` | An untagged next action deferred to T; an untagged non-leader project action (undated); an untagged leader | With `untagged:true`: the deferred row is in `scheduled` and not `next`; the non-leader is in **no** list; the leader is in `next` |
| Q6 | `aRowWhoseOnlyLinkIsTombstonedCountsAsUntagged` | `x` with one `item_contexts` row at `live = 0` | `x` is returned by `untagged:true`, and is **not** returned when filtering by that context id |
| Q7 | `aRowWhoseOnlyContextWasDeletedCountsAsUntagged` | `x` with a **live** link to a **tombstoned** context | `x` is returned by `untagged:true`. Control: `contextsForItems([x])` returns an empty chip list for it, so the filter and the row agree |
| Q8 | `untaggedCountIsPerListAndIgnoresContextChips` | 2 untagged in Next, 1 untagged in Waiting, 3 tagged elsewhere | `untaggedCount('next')` is 2, `('waiting')` is 1, `('someday')` is 0. The values are identical whether or not `ctx` chips are on, because the function takes no `contextIds` |
| Q9 | `untaggedCountEqualsTheFilteredListLength` | Over the whole fixture, all four lists | For each list, `untaggedCount(list, TODAY) === (await engageList({list, contextIds: [], untagged: true}, TODAY)).length` |
| Q10 | `untaggedKeepsEachListsSort` | Next: untagged rows with occurrences `Y`, `TODAY T09:00`, none (two, different `created_at`) | The filtered list is in exactly `sortNext` order — past one-off first, then today's, then the undated pair oldest first |
| Q11 | `theLeaderIsComputedBeforeTheUntaggedFilter` | Project P: leader `L` tagged `@home`, untagged non-leader `U` | `{untagged:true}` on `next` returns **neither** (`L` is tagged, `U` is not the leader). `leadingNextActionId('P') === 'L'` is unchanged |
| Q12 | `engageListStillUsesOnlyTheMembershipFunction` | Source scan of `queries.ts`, comments stripped | `engageList`'s body still contains `engageTab(` and contains neither `isDeferred(` nor `occurrence_date !== null`. The new branch adds no date test |

### 6.3 The URL — `web/src/routes.test.ts`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| R1 | `untaggedDefaultsToFalse` | `parseEngageFilters('')`, `'?list=next'`, `'?ctx=a,b'` | `untagged` is `false` in all three; `list` and `contextIds` are unchanged from today |
| R2 | `untaggedRoundTripsThroughTheUrl` | Every combination of the four lists × `[]`/`['a']`/`['a','b']` × `untagged` true/false | `parseEngageFilters(engageSearch(f))` deep-equals `f` for all 24 |
| R3 | `onlyTheCanonicalOneMeansUntagged` | `untagged=1`, `=0`, `=true`, `=yes`, `=`, `=1,1`, absent | `true` for `=1` only; `false` for every other, with no throw |
| R4 | `engageSearchOmitsUntaggedWhenOff` | `{list:'next', contextIds:['home'], untagged:false}` | The string is exactly `'?list=next&ctx=home'` — byte-identical to today, so no existing URL assertion changes |

### 6.4 The filter bar — `web/src/ui/engage/Engage.test.tsx`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F1 | `noneChipSitsFirstInTheChipRowWithItsCount` | Next: 3 untagged rows, 1 tagged `@home`. One live context | The chip row's **first** child is a button whose text is `None (3)` and whose accessible name is `No context, 3 tasks`, with `aria-pressed="false"`. `@home` follows it |
| F2 | `noneChipIsAbsentWhenNothingIsUntagged` | Next: every row tagged | No button named `No context, 0 tasks` and no text `None (` anywhere. The `@home` chip is still there |
| F3 | `noneChipStaysWhileOnEvenAtZero` | Tap `None` on a list with untagged rows, then complete all of them | The chip remains, reads `None (0)`, is still `aria-pressed="true"`, and the list shows `Nothing matches. Loosen a filter.` |
| F4 | `noneChipSurvivesDeletingEveryContext` | `untagged=1` in the URL, then delete the only context | The chip row still renders with the None chip alone; tapping it clears the filter and the rows return |
| F5 | `tappingNoneFiltersToUntaggedAndUpdatesTheUrl` | Next: `tagged` (`@home`) and `untagged`. Tap `None` | `window.location.search` becomes `?list=next&untagged=1`; the list shows `untagged` only; `aria-pressed` is `true`. Tapping again removes the parameter and both rows return |
| F6 | `noneAndAContextChipAreOr` | Rows: `h` (`@home`), `w` (`@work`), `u` (untagged). Tap `None`, then `@home` | The URL is `?list=next&ctx=home&untagged=1` (order-insensitive assertion on the parsed filters). The list shows `h` and `u`, never `w` |
| F7 | `theCountFollowsTheSelectedTab` | 2 untagged in Next, 1 untagged in Waiting | The chip reads `None (2)`; click `Waiting`; it reads `None (1)` |
| F8 | `theCountDoesNotChangeWhenAContextChipIsToggled` | The F6 fixture | The chip reads `None (1)` before and after tapping `@home`, on and off |
| F9 | `clearAllFiltersClearsNoneToo` | `/engage?list=waiting&ctx=home&untagged=1` with an empty result, then `Clear all filters` | `Scheduled` is selected and the search contains neither `ctx` nor `untagged` |
| F10 | `noneSurvivesAReload` | Render the app at `/engage?list=next&untagged=1` | The None chip is `aria-pressed="true"` and only untagged rows are listed |
| F11 | `numberKeysStillToggleContextsAndNeverNone` | Two contexts; press `1`, `2`, `0` | `1` and `2` toggle `ctx`; `0` changes nothing — the search has no `untagged` and the None chip stays unpressed |
| F12 | `removingTheLastContextFromARowMovesItIntoNone` | `@home` filter on, one row tagged `@home`. Open `⋯` → Edit, untick `@home`, Save | The row leaves the `@home` list (M11's existing rule) and the None chip's count goes from 0 to 1. Tap `None`: the row is there |
| F13 | `theFilterBarIssuesZeroFetches` | Render Engage with the fixture, toggle `None` and a context | `fetch` was called zero times |

### 6.5 The row menu — `web/src/ui/engage/EngageRowMenu.test.tsx` (new file)

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| M1 | `engageRowHasOneMenuControlAndNoEditOrDatesWords` | One Next row `X` | The row line's children are exactly `[SPAN, DIV, BUTTON]`; the button's accessible name is `Actions for X` and its text is `⋯`. No button named `Edit X` or `Edit dates for X` exists, and the row's text contains neither the word `edit` nor `dates` |
| M2 | `engageRowMenuListsTheVerbsForANextAction` | `⋯` on a `next_action` row | The menu is `role="group"` named `Action menu for X` and its buttons read, in order: `Waiting for…`, `Someday`, `Dates: defer, when…`, `Edit: title, note, contexts…`. No `Make it a next action`, no `Move up`/`Move down`, no `Reopen…`, no `Delete` |
| M3 | `engageRowMenuListsTheVerbsForAWaitingRow` | `⋯` on a `waiting_for` row in Waiting | In order: `Make it a next action`, `Waiting for…`, `Someday`, `Dates…`, `Edit…` |
| M4 | `engageRowMenuListsTheVerbsForASomedayRow` | `⋯` on a `someday` row | In order: `Make it a next action`, `Waiting for…`, `Dates…`, `Edit…`. **No** `Someday` entry |
| M5 | `onlyOnePanelIsOpenListWideOnEngage` | Open `⋯` on row A, then on row B | A's menu is gone; only B's is in the DOM. Then open A's Dates from A's menu and B's menu: A's dates panel is gone |
| M6 | `everyMenuEntryIsAFullWidthTouchTarget` | The `next_action` menu | Every menu button's class contains `min-h-[2.5rem]` and `w-full` — the project row's `MenuButton` shape |
| M7 | `datesAndEditOpenFromTheMenuAndReturnToIt` | `⋯` → `Dates…` → Cancel; `⋯` → `Edit…` → Cancel | Each panel opens (found by `Edit dates` / the `Editing …` group) and, on Cancel **and** on Save, the menu is showing again — not the bare row |
| M8 | `theMenuClosesWhenItsRowLeavesTheList` | Open `⋯` on a Next row, then complete it from another path (`Enter` on the focused row) | The menu is gone; undoing the completion brings the row back **without** a menu open |
| M9 | `enterOnAFocusedMenuButtonActivatesItAndCompletesNothing` | Focus `Someday` in the menu of row A while row B is the focused row; press Enter | A becomes `someday`; **B is byte-identical** and is not completed. (`isControl` pin on the new control) |
| M10 | `engageRowMenuIssuesZeroFetches` | Open every menu, run one of each verb | `fetch` called zero times throughout |

### 6.6 The transitions and their landing tabs — `web/src/ui/engage/EngageStatusMoves.test.tsx` (new file)

Every case fakes the clock at Mon 2026-06-15; `T = 2026-06-16`, `Y = 2026-06-14`.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| T1 | `somedayFromNextLandsInSomedayAndKeepsItsDates` | Next row with defer `Y` and occurrence `Y T09:00`. `⋯` → `Someday` | The row leaves Next. The Someday tab lists it, showing its date badge. `defer_date` and `occurrence_date` are unchanged in Dexie |
| T2 | `somedayFromScheduledKeepsItsFutureDefer` | Scheduled row, defer `T`. `⋯` → `Someday` | Leaves Scheduled; is in Someday with `From Tue 16 Jun`; `defer_date` is still `T` |
| T3 | `somedayFromWaitingLandsInSomeday` | Waiting row (who `Alex`). `⋯` → `Someday` | Leaves Waiting; is in Someday; the who chip is gone; `delegated_to` is still `Alex` in Dexie |
| T4 | `makeItANextActionFromSomedayLandsInNext` | Someday row, no dates | Leaves Someday; is in Next |
| T5 | `makeItANextActionFromSomedayWithAFutureDeferLandsInScheduled` | Someday row, defer `T` | Leaves Someday; is in **Scheduled**, not Next; reads `From Tue 16 Jun` |
| T6 | `makeItANextActionFromSomedayWithAPastOccurrenceLandsAtTheTopOfNext` | Someday row, occurrence `Y T09:00`, plus an undated Next row | Is in Next and is **first**, above the undated row |
| T7 | `makeItANextActionFromWaitingLandsInNext` | Waiting row (who `Alex`), no dates | Leaves Waiting; is in Next; no who chip |
| T8 | `makeItANextActionFromASnoozedWaitingRowStaysInScheduled` | Scheduled `waiting_for` row, defer `T` | The row is **still in Scheduled** after the move, and is not in Waiting or Next. Its who chip is gone |
| T9 | `makeItANextActionFromAWaitingRowWithAFutureOccurrenceLandsInScheduled` | Waiting row, occurrence `T T09:00`, no defer | Leaves Waiting; is in **Scheduled** |
| T10 | `delegateFromNextLandsInWaiting` | Next row, no dates. `⋯` → `Waiting for…` → `Sam` → Save | Leaves Next; is in Waiting with the who chip `Waiting for Sam`; `status` is `waiting_for` and `delegated_to` is `Sam` |
| T11 | `delegateFromScheduledWithAFutureOccurrenceLandsInWaiting` | Scheduled row, occurrence `T T09:00`, no defer. Delegate | Leaves Scheduled; is in **Waiting** — E17, the "backwards" move — with its `On Tue 16 Jun` badge and the who chip |
| T12 | `delegateFromScheduledWithAFutureDeferStaysInScheduled` | Scheduled row, defer `T`. Delegate | **Still in Scheduled**, now with a who chip and `From Tue 16 Jun` |
| T13 | `delegateFromSomedayLandsInWaiting` | Someday row. Delegate to `Sam` | Leaves Someday; is in Waiting |
| T14 | `unparkingANonLeaderProjectActionLeavesEngageEntirely` | Project P: leader `L` (`next_action`, undated), `U` (`someday`, undated, sort 2). `⋯` → `Make it a next action` on `U` in the Someday tab | `U` is `next_action` in Dexie, and is in **none** of the four tabs. The undo bar reads `Made “U” a next action`; Undo puts it back in Someday. `leadingNextActionId('P') === 'L'` throughout, and `L` is never written |
| T15 | `aStatusMoveWritesOnlyStatusAndCompletedAt` | A Next row with defer, occurrence, `rrule`, `series_id`, `sort_key`, `project_id`, `delegated_to` and a note. `⋯` → `Someday` | The stored row differs from the seed in **exactly** `status`, `completed_at` and `updated_at`. Every other field is compared individually and is identical. Exactly one outbox entry, one `db.transaction`, zero fetches |
| T16 | `parkAndUnparkIsALosslessRoundTripForARepeat` | Weekly row, occurrence `2026-06-22T09:00`, `series_id`. Park, then un-park | Back in Scheduled with the ↻ marker and `Mon 22 Jun, 9am`; `rrule`, `occurrence_date` and `series_id` are byte-identical to the seed |
| T17 | `completingAParkedRepeatStillMintsTheNextInstance` | Park a weekly row whose occurrence is today, then tick its checkbox in the Someday tab | The source is `done`; a minted `next_action` instance exists at `2026-06-22T09:00` and is in Scheduled. (Pre-existing `setItemStatus` behaviour, pinned because the park path is new) |
| T18 | `everyStatusMoveIsOneTransactionAndZeroFetches` | One of each of the three verbs, with a `db.transaction` spy | Exactly one transaction and one outbox entry per verb; zero fetches across all three |

### 6.7 The who panel — `web/src/ui/engage/EngageStatusMoves.test.tsx` and `project/ProjectActionKinds.test.tsx`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W1 | `theEngageWhoPanelOpensFromTheMenuAndPrefills` | A `waiting_for` row with `delegated_to: 'Alex'`. `⋯` → `Waiting for…` | The form `Waiting for` is open, its input named `Waiting for who` holds `Alex` and has focus |
| W2 | `theEngageWhoPanelWritesStatusAndWhoInOneTransaction` | A Next row. Type `Sam`, Save | One transaction, one outbox entry: `status` `waiting_for` **and** `delegated_to` `Sam`. Zero fetches |
| W3 | `theEngageWhoPanelAcceptsAnEmptyWho` | Save with the field cleared | `status` is `waiting_for`, `delegated_to` is `''`, and the row's chip reads `waiting` |
| W4 | `theEngageWhoPanelTrimsAWhitespaceOnlyWho` | Type `'   '`, Save | `delegated_to` is `''` |
| W5 | `theEngageWhoPanelShowsAnAlertAndWritesNothingOnAnOverlongWho` | Type 201 `x`, Save | A `role="alert"` renders, the panel stays open with the text intact, the item row is byte-identical, and there are **zero** outbox entries |
| W6 | `theEngageWhoPanelCancelWritesNothingAndReturnsToTheMenu` | Type `Sam`, Cancel | The menu is showing, the row is byte-identical, zero outbox entries |
| W7 | `engageKeyVerbsDoNothingWhileTypingInTheWhoField` | With the panel open, type `j`, `k`, `1`, and press Enter on the input | Focus stays, the text is `jk1`, no row is completed, no context is toggled. (Enter submits: assert the write is the delegate, not a completion) |
| W8 | `bothScreensUseOneWhoPanel` | Source scan of `engage/ActionList.tsx` and `project/ActionRow.tsx`, comments stripped | Both import `{ WhoPanel }` from `../item/WhoPanel`. Neither file contains a second `aria-label="Waiting for"` form or its own `delegateItem(` call |
| W9 | `reDelegatingPrefillsTheKeptName` | Delegate to `Alex`; `Make it a next action` (the chip disappears); `⋯` → `Waiting for…` again | The input is prefilled with `Alex` — R4, end to end |

### 6.8 Undo — `web/src/ui/engage/EngageStatusMoves.test.tsx`

These are the **`N`** ids. `U1`–`U5` are the user's decisions (§11), never
tests.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| N1 | `somedayRaisesTheUndoBarAndUndoRestoresTheRow` | Next row → `Someday` | The bar reads `Moved “X” to Someday`. Undo: the row is `next_action` again and back in Next. `completed_at` is null throughout |
| N2 | `makeItANextActionRaisesTheUndoBarAndUndoRestoresSomeday` | Someday row → `Make it a next action` | The bar reads `Made “X” a next action`. Undo returns it to `someday` and to the Someday tab |
| N3 | `delegateRaisesTheUndoBarAndUndoRestoresTheStatusNotTheWho` | Next row, delegate to `Sam`, Undo | Status is `next_action` and the row is in Next; `delegated_to` is **still `Sam`** (E20), and no who chip renders. The bar read `Delegated “X”` |
| N4 | `undoOfAStatusMoveIsAForwardWriteAtAHigherHlc` | Park, note the row's `updated_at`, Undo | The new `updated_at` is **strictly greater** than both the seed's and the park's. Exactly one outbox entry for that id, at the new value |
| N5 | `undoOfAStatusMoveTombstonesNothing` | Park a **repeating** row (which mints nothing, because nothing is completed), Undo | No row anywhere gains `deleted_at`; `db.items.count()` is unchanged; the series still has exactly one open instance |
| N6 | `theUndoBarSurvivesTheTabChangeTheMoveCaused` | Park from Next, click the Someday tab, Undo | The bar is still showing on the Someday tab, and Undo restores the row to Next |
| N7 | `aSecondStatusMoveReplacesTheUndoEntry` | Park row A, park row B, Undo | Only B is restored; A is still `someday` |
| N8 | `editAndDatesStillRaiseNoUndoBar` | `⋯` → Edit → Save, and `⋯` → Dates → `Tomorrow` → Save | No `Undo` button appears after either. (Asserted by absence — M11's "no undo for edits" and M5's "a date edit records no undo") |

### 6.9 Row layout — `web/src/ui/engage/EngageEdit.test.tsx` and `App.test.tsx`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| L1 | `engageSyncedRowLineIsCheckboxMainAndTheMenu` | A synced Next row with 3 contexts | The row line's children are exactly `[SPAN, DIV, BUTTON]`; the button's accessible name is `Actions for X`; no `synced` or `pending` text; exactly one `.sr-only`, inside `+2` (**replaces** the current four-child assertion) |
| L2 | `engagePendingRowShowsPendingBeforeTheMenu` | A row with an `item` outbox entry, and one with only an `item_context` entry | Each row line is `[SPAN, DIV, SPAN(pending), BUTTON]`, in that order; a synced sibling has no `pending` |
| L3 | `theMenuButtonHasTheSameNameOnBothScreens` | An Engage row and a project row, same title | Both expose exactly one button named `Actions for X`, with text `⋯` and the same class string |
| L4 | `theOpenMenuSitsBelowTheRowLineAndLeavesItUnchanged` | Open `⋯` | The menu group is the `li`'s **second** child; the row line's children and every class on it are identical before and after opening |
| L5 | `engageMetaLineIsUnchangedByTheMenu` | The existing head/tail fixture | `ROW_META`'s and `ROW_HEAD`'s child order and class strings are exactly M11/M12's. (The existing head/tail pin, re-run against the new row line) |
| L6 | `engageRowStillUsesTheSharedRowLayout` | `bothRowsUseTheSharedRowLayout` | Passes **unmodified**: it pins the `rowLayout` literals and the `ContextChips` / `WhoChip` imports, none of which change |

### 6.10 Existing tests that change

Each change is scoped exactly as stated. Anything else that fails is a defect
to report, not a test to edit.

| # | Test(s) | File | Change |
| --- | --- | --- | --- |
| X1 | `engageEllipsisIsNowLabelledDates` | `engage/EngageSafeCompletion.test.tsx` | **Deleted.** It asserts `⋯` is absent from the Engage DOM and that the expander's text is `dates` — both deliberately reversed. M1 replaces it |
| X2 | `engageEllipsisStillOpensOnlyTheDateEditor` | same | **Deleted.** It pins the scope line M13 moves (that the Engage expander offers no status verbs). M2–M4 replace it, and M8 keeps the *Delete* and *Move* exclusions it also asserted |
| X3 | `engageSyncedRowShowsNoStatusWord` | `engage/EngageEdit.test.tsx` | The `[SPAN, DIV, BUTTON, BUTTON]` assertion and the two accessible-name checks become L1's single `Actions for X` button. The `text-green-600` and `.sr-only` assertions are unchanged |
| X4 | `engagePendingRowShowsPendingBeforeTheExpanders` | same | Renamed to `…BeforeTheMenu` (L2) and its child list updated. Its link-only-pending case is unchanged |
| X5 | `engagePendingToSyncedRemovesTheWordAndKeepsTheRowLine` | same | The expected row line loses one `BUTTON` |
| X6 | `engageRowHasAnEditControl` | same | Becomes "the menu has the Edit entry": `⋯` → the button `Edit: title, note, contexts…` exists and opens the panel |
| X7 | The 18 `EngageEdit.test.tsx` cases that open the Edit panel — `engageEditPanelShowsTitleNoteAndContexts`, `editPanelKeepsItsTitleFieldFirstAndHasNoHeading`, `engageEditPanelDoesNotTakeFocus`, `engageContextOnlySaveWritesOnlyLinksInOneTransaction`, `engageTitleSaveWritesOnlyTheItemRow`, `engageTitleNoteAndContextsSaveIsOneTransaction`, `engageToggleOnThenOffWritesNothing`, `engageUntouchedSaveWritesNothing`, `engageCancelWritesNothing`, `engageCreateInlineThenSave`, `engagePullWhileOpenNeverOverwritesAnUntouchedField`, `engageBlankTitleShowsAnErrorAndWritesNothing`, `engageEnterWhileComposingDoesNotSave`, `engageCompletionIsDisabledWhileTheRowsEditPanelIsOpen`, `engageEnterOnSaveSavesAndCompletesNothing`, `engageEnterOnAFocusedChipTogglesItAndCompletesNothing`, `engageAPanelWhoseRowLeftDoesNotReopenWhenItReturns`, `engageEditIssuesZeroFetches` | same | **Mechanical only:** the single `Edit X` click becomes `Actions for X` then `Edit: title, note, contexts…`, through one local helper. Every assertion, count and spy is unchanged. Where a case asserts the panel closed after Save/Cancel, it now also finds the menu |
| X8 | The 16 `EngageDates.test.tsx` cases that open the dates panel — `engageInlineEditorHasNoDueField`, `engageInlineEditorSetsAOneOff`, `engageInlineEditorClearsAOneOff`, `anUntouchedPanelDoesNotClearAnExistingSchedule`, `anUntouchedPanelDoesNotClearAOneOff`, `engageDatesPanelShowsTheTaskNameOnTop`, `taskHeadingClampsALongTitle`, `taskHeadingFollowsAPulledTitle`, `nextMondayChipSavesNextMondayFromTheDatesPanel`, `aTypedTodayDeferIsRejectedAndWritesNothing`, `theDeferAlertClearsWhenTheFieldChanges`, `aLegacyPastDeferSurvivesAnUntouchedDatesPanel`, `clearingALegacyPastDeferStillWorks`, `anUntouchedDatesPanelSaveWritesNothing`, `aDeferPickedBeforeMidnightIsRejectedAfterIt`, `deferringAWaitingRowSnoozesItIntoScheduled` | `engage/EngageDates.test.tsx` | **Mechanical only:** the `Edit dates for X` click becomes `Actions for X` then `Dates: defer, when…`. Every assertion and spy count is unchanged. `anUntouchedDatesPanelSaveWritesNothing`'s "the panel closes" becomes "the panel closes and the menu is showing" |
| X9 | `engageRowTitleTruncatesAndMetaLineNeverWraps`, `engageMetaLineIsAProtectedHeadAndADroppableTail`, `engageStatusWrapperIsEmptyWithoutAStatus`, `engageRepeatingRowShowsTheMarkerBeforeTheDate` | `engage/EngageEdit.test.tsx` | **Unchanged**, unless a case reaches a row through its `edit`/`dates` button. They locate elements through the `@a` chip and `ROW_META`, so they should pass as they are — verify, do not pre-emptively edit |
| X10 | Every `EngageFilters` literal in every test | all web tests | `untagged: false` added. `tsc -b` lists them; there is no behaviour change |
| X11 | `parseEngageFiltersDefaults`, `parseEngageFiltersRejectsGarbage`, `parseEngageFiltersAcceptsScheduled`, `engageSearchRoundTrips`, `engageSearchRoundTripsIncludingScheduled` | `routes.test.ts` | Their expected objects gain `untagged: false`. The round-trip fixtures gain the `untagged: true` rows (R2 supersedes the older two round-trip cases only if the implementer folds them; otherwise leave them and add R2 beside them) |
| X12 | `engageDefaultView`, `engageFilterChipsUpdateUrlAndList`, `engageFiltersSurviveReload`, `engageTabsAreScheduledNextWaitingSomeday`, `engageWithNoListParamSelectsScheduled`, `clearAllFiltersReturnsToScheduled`, `engageCompleteRemovesRow` | `engage/Engage.test.tsx` | Only the `EngageFilters` literals (X10). The URL assertions are **unchanged** — `engageSearch` omits `untagged` when false (R4) |
| X13 | `waitingPanelWritesStatusAndWho`, `waitingPanelCancelReturnsToTheMenuWithNoWrite`, `waitingPanelPrefillsTheExistingDelegate`, `waitingPanelAcceptsAnEmptyWho`, `waitingPanelTrimsWhitespaceOnlyInput`, `waitingPanelShowsTheErrorAndStaysOpenOnAnOverlongWho`, `keyboardWOpensTheWaitingPanelForTheFocusedRow`, `keyboardVerbsDoNothingWhileTypingInTheWhoField` | `project/ProjectActionKinds.test.tsx` | **Unmodified.** The extracted `WhoPanel`'s markup is byte-identical. If any fails, the extraction changed the markup — a defect, not a test to edit |
| X14 | `keymapIsUnchangedByM11` | `keys.test.ts` | A sibling `keymapIsUnchangedByM13` is added (same shape). The existing case is unmodified |

### 6.11 Must pass unmodified

- **Go:** `go test ./...`, including both convergence suites in full.
- **`db/queries.test.ts`:** every M12 case (Q1–Q24 of the M12 list), the leader
  cases, the defer-boundary cases, the recurrence guard cases and
  `engageFilterDropsARowOnceItsOnlyFilteredContextIsRemoved`.
- **`db/mutate.test.ts`:** entire — `mutate.ts` changes by zero lines,
  including `everyDateMutationGoesThroughWriteOp`'s 1 / 2 / 1 source-scan
  counts.
- **`engage/EngageSafeCompletion.test.tsx`:** every case except X1 and X2 —
  the whole undo set, `engageTitleIsNotAButton`,
  `clickingTheEngageTitleWritesNothing`, `engageRowHasACompletionCheckbox`,
  `engageEnterStillCompletesTheFocusedRow`, `undoBarSurvivesAFilterChange`,
  `undoBarUsesNoTimer`, `undoBarImportsOnlyReact`, `useUndoImportsOnlyMutate`
  (the new variant adds no import), `engageIssuesZeroFetches`.
- **`project/`:** every case in `ProjectActionKinds.test.tsx`,
  `ProjectDates.test.tsx`, `ProjectEdit.test.tsx`,
  `ProjectSafeCompletion.test.tsx`, `ProjectDetail.test.tsx` and
  `ProjectList.test.tsx`.
- **`App.test.tsx`:** `bothRowsUseTheSharedRowLayout`,
  `itemEditorIsNotOnTheCapturePath`, `statusBadgeIsNotOnTheCapturePath`,
  `recurrenceNotOnTheCapturePath`, `screensAreLazyLoaded`,
  `captureFirstCommitIsUnchanged`, `firstCommitIsCaptureAloneAtRoot`.
- **`GlobalKeys.test.tsx`:** `documentedScreenKeysAllHaveAnEffect`,
  `slashFocusesTheSelectedTab`, `engageNumberKeysStillToggleContexts`,
  `overlayRestoresFocusOnClose`.
- **`item/`:** `ContextChips.test.tsx`, `ContextPicker.test.tsx`,
  `WhoChip.test.tsx`, `TaskHeading.test.tsx`.
- **`StatusBadge.test.tsx`**, `inbox/`, `clarify/`, `dates/` — entire.

**Count:**
- **83 cases listed:** G1–G3 (3), Q1–Q12 (12), R1–R4 (4), F1–F13 (13),
  M1–M10 (10), T1–T18 (18), W1–W9 (9), N1–N8 (8), L1–L6 (6). L6 is an existing
  test asserted unmodified, so **82 are new** — 3 Go, 79 web.
- **14 existing entries change (X1–X14)**, two of which (X7, X8) are
  mechanical edits across 34 cases, and three of which (X9, X12, X13) are
  "verify unmodified" entries.
- **4 new manual checks:** M-31 to M-34.

---

## 7. Manual / not automated

Entries for `docs/operations.md`, numbered from **M-31**.

- **M-31 — The None chip and its count (M13), phone, offline.**
  - Airplane mode, installed PWA, at least five contexts and a mix of tagged
    and untagged tasks.
  - Engage → each tab in turn. The chip row's first chip reads `None (N)`, and
    N equals the number of untagged rows you can count in that tab.
  - Tap it: only untagged rows remain, and the URL gains `untagged=1`.
  - Tap a context chip as well: both sets show (OR), and the None count does
    not change.
  - At 360 px the bar wraps without sideways overflow
    (`document.documentElement.scrollWidth` equals the viewport).
  - Tag the last untagged row in a tab: the chip disappears. Untag it again: it
    comes back.
  - `Clear all filters` from an empty list returns to Scheduled with no `ctx`
    and no `untagged`.
- **M-32 — The Engage row menu (M13), phone.**
  - Each Engage row has exactly one trailing control, `⋯` (plus `pending` while
    a change waits). No `edit`, no `dates`.
  - Open it on a next action, a waiting row and a someday row: the entries are
    §3.2's, every one a full-width row a thumb hits, and no Delete.
  - Run each verb and confirm the landing tab from §3.4's matrix, including
    the two that keep the row in Scheduled and the delegate-from-Scheduled case
    that sends a future-dated row to Waiting.
  - Each verb raises the undo bar; Undo puts the row back in its old tab. The
    bar survives switching tabs.
  - `⋯` → `Waiting for…`: the keyboard opens on the who field, Save moves the
    row, and a 201-character name shows an inline error and changes nothing.
- **M-33 — Row width after the swap (M13): headless Chromium, then the phone
  by eye.**
  - M-25's and M-30's harness, font, viewports (360/390/412 px) and
    definitions ("in full" to the sub-pixel; the sliver rule), on the same row
    set, synced **and** pending.
  - **Record** the Engage meta-line width at each viewport. Expected:
    **236/266/288 px synced** and **184/214/236 px pending** — 62 px more than
    M12's.
  - **FAIL** on any M-25 or M-30 FAIL line, on any row. None may regress: no
    element loses width in this change.
  - **Record** which M-25/M-30 WARNs now clear — expected at least the deferred
    repeat's `From …` at 360 px and the one-off's date at 360 px.
  - **FAIL** if the open menu changes the row line's height or the closed row's
    60 px, or if the `⋯` button's x moves between pending and synced by more
    than 0.5 px.
  - The project row is unchanged; re-measure it only as a control.
- **M-34 — Nothing is lost across a park (M13), phone, offline.**
  - Take a repeating task with a defer date and two contexts. `⋯` → `Someday`.
    In the Someday tab it still shows `From <date>` and ↻, and its chips.
  - `⋯` → `Make it a next action`: it returns to Scheduled (or Next, if its day
    has come) with the same date, rule and chips.
  - Delegate a task to a name, then `Make it a next action`: the who chip
    disappears. Delegate it again: the name is prefilled.
  - Reconnect. Everything above appears identically on the desktop client
    within one sync interval, with the pending count back to zero.
- **Capture latency (M-7) is not re-run** (§4.9).

---

## 8. Build, commits and the DOX closeout

**Build:**
- `make build-web`, then `git add web/dist` (never `git add -u`), in every
  commit that touches `web/src`.
- `VERSION` becomes **1.7.0**.
- `make test` is the gate.

**Commit plan** — one logical unit each, GPG-signed, each green on its own:

1. `feat(db): a "none" context filter and its per-tab count` — `routes.ts`,
   `queries.ts`, G-nothing; Q1–Q12, R1–R4, X10 (the literals), X11.
2. `feat(ui): a None chip with its count in Engage's filter bar` — `FilterBar`,
   `Engage`; F1–F13, X12.
3. `refactor(ui): one who panel for both working lists` — `item/WhoPanel.tsx`
   extracted, `ActionRow` rewired; W8 and the X13 verification. No behaviour
   change, so the project suite must pass untouched.
4. `feat(ui): an action menu on Engage rows` — `ActionList`'s `⋯`, the menu,
   the panel union; M1–M10, L1–L5, X1–X9.
5. `feat(ui): move a task to Someday, Next or Waiting from Engage, with undo` —
   the three verbs, `useUndo`'s `status` variant, the who panel's `onSaved`;
   T1–T18, W1–W7, W9, N1–N8.
6. `test(api): converge a park against a completion and a retag` — G1–G3.
7. `chore: VERSION 1.7.0`, plus M-31 to M-34 in `docs/operations.md` and
   `keymapIsUnchangedByM13`.

**DOX delta** — the architect's closeout, after `make test` is green:

- **root `DOX.md`:**
  - an M13 status paragraph: client-only on the M7/M8/M11/M12 terms, `queries.ts`
    and `routes.ts` change, `mutate.ts` does not, three test-only Go cases;
  - the **"The GTD loop (client)"** and **"Action kinds inside a project"**
    Feature Map entries: the status verbs now exist on Engage too, through the
    shared `item/WhoPanel.tsx`;
  - the **"Dates, one-offs & recurrence"** entry: parking keeps every date, and
    Someday still ignores them;
  - **"Manual verification"**: the M-31…M-34 range;
  - the trailing note that "putting the status verbs into Engage's row
    controls" is v2 work is **now stale — delete it**, and with it the claim
    that `⋯` has one meaning *because* Engage uses words. Replace with: `⋯` is
    the row action menu on both working lists;
  - the cut list gains §10.
- **`web/DOX.md`:**
  - "Screen reads": `untaggedCount` joins the surface; `engageList` composes
    list + contexts + untagged (OR within the context dimension), with the
    untagged definition ("no live link to a live context") and the index it
    uses;
  - "Routing and navigation": the third filter dimension, `untagged=1`, its
    omission when false, and why it is not a `ctx` sentinel;
  - "Current scope": M13's paragraph.
- **`web/src/ui/DOX.md`:**
  - **"The one-line row"**: Engage's trailing controls become `pending` then
    `⋯`; the 62 px the swap returns to the meta line; M-33.
  - **"Engage"**: delete "Two word expanders, `edit` then `dates` (M11), never
    `⋯`" and `engageEllipsisStillOpensOnlyTheDateEditor`'s scope line; replace
    with the menu, its entries per status, the panel union, and "every status
    verb closes the menu and raises the undo bar";
  - **"The undo contract"**, Scope: status moves are **in** scope on Engage
    (the row leaves the list) and remain **out** on the project view (it does
    not) — with that reason stated, since it overrides M8's blanket exclusion;
  - **"Project detail"**: the who panel now lives in `item/WhoPanel.tsx`;
  - `item/` gains `WhoPanel.tsx`;
  - the Feature Map: "Engage lists" gains the None filter and the row menu;
    "Action kinds inside a project" becomes "Action kinds", spanning both
    screens;
  - Verification: the new files and the changed pins (X1–X14).
- **Left unchanged, and why:** every Go-side DOX (`internal/*`, `cmd/gtdd`) —
  no production file under them changes, and the three new convergence cases
  pin behaviour those docs already state; `.gitea/` and `.claude/agents/` — no
  file under them changes.

---

## 9. What the implementer must not do

- **Do not add a third trailing control to the Engage row.** §3.2's arithmetic
  is the reason; a `⋯` beside `edit` and `dates` clips `+N` at 360 px.
- **Do not touch `mutate.ts`.** Not one line. The verbs are `setItemStatus` and
  `delegateItem`; the undo is `undoComplete` with an empty `spawnedIds`.
- **Do not write a date, a `sort_key` or a `project_id` in any status verb**,
  and do not call `promoteNextAction` from Engage.
- **Do not clear `delegated_to`** on any transition.
- **Do not put a sentinel in `ctx`**, and do not make `contextIds` hold anything
  but context ids.
- **Do not add a second membership predicate.** The untagged branch sits in the
  existing context-filter step, before `engageTab`, and reads no date.
- **Do not change `engageTab`, `showFromDay`, `isUpcoming`, `sortNext` or
  `sortScheduled`** — M12 froze them, and R1 was chosen partly to avoid
  touching the sort.
- **Do not pin untagged tasks to the top of any list.** The user rejected it.
- **Do not add a keyboard verb or a `KEYMAP` entry**, and do not extend the
  `Enter`-skip rule beyond the Edit panel.
- **Do not add Delete to the Engage menu**, or undo to the project view's `w` /
  `s`.
- **Do not give the who panel a `TaskHeading`**, and do not change its markup
  while extracting it — the project suite must pass untouched.
- **Do not edit an existing test beyond §6.10.** A failure outside that list is
  a defect to report.
- **Keep the entry chunk clean:** nothing under `ui/engage/` or `ui/item/` may
  be imported from `App.tsx`, `Capture.tsx`, `ItemList.tsx`, `TabBar` or
  `GlobalKeys`.

---

## 10. Explicitly cut — not deferred by accident

- **Pinning untagged tasks to the top of a list** (the user's rejected
  alternative in R1).
- **A separate "untagged: N" line in the filter bar.** The count is the chip's
  label (§3.1, U1).
- **An exclusive or AND meaning for the None chip.** OR, like every other chip.
- **A count on any other chip or tab.** A per-context count would need a live
  query per chip.
- **A `0` (or any) keyboard binding for the None chip**, and any other new key.
- **Counting untagged rows across all four tabs.**
- **Delete in the Engage row menu**, and Move up / Move down.
- **`reference` and `inbox` as settable statuses** — M7's rule stands: no
  screen lists them, so a write side with no read side loses the row.
- **Undo for the project view's `w` / `s`** (M8's reason still holds there: the
  row stays on screen).
- **Undo for an Edit or a Dates save** (M11 and M5's rules stand).
- **Id-based row focus on Engage** (E27). It needs a keyboard verb Engage does
  not have.
- **A "defer indefinitely" control in the dates panel.** The user ruled it out:
  Someday is a status.
- **A Someday section, group or count in the project view** (M7's reason
  stands), and any change to `isStalled`.
- **Hiding a parked task's date badges.** Showing them is the proof that R3
  kept them.
- **A confirm step on any status verb.** They are undoable, which is the
  stronger of the two (M8's rule).

---

## 11. Summary for the approval gate — approved

**What M13 does.**

1. **A "None" chip on Engage.** Beside your context chips there is now a chip
   that reads `None (3)` — the number of tasks in the tab you are looking at
   that have no context. Tap it and you see exactly those. Tap a context chip
   as well and you see both sets. It is in the URL, so it survives a reload,
   and it works on all four tabs. When nothing is untagged, the chip is not
   there.
2. **A `⋯` menu on every Engage row**, the same one the project view has had.
   It replaces the `edit` and `dates` words — three controls do not fit on a
   360 px phone, and this swap actually gives the row 62 px more room for its
   dates and tags. The menu holds: *Make it a next action*, *Waiting for…*,
   *Someday*, *Dates: defer, when…*, *Edit: title, note, contexts…*.
3. **Move a task to Someday and back, and delegate it and back, from Engage.**
   The row moves to the tab it now belongs to, and the undo bar names it so one
   tap puts it back.
4. **Nothing is lost.** Parking a task keeps its defer date and its repeat —
   they do nothing while it is parked, and they are back in force the moment it
   is actionable again. Un-delegating keeps the person's name; it just stops
   showing.

**Limits to know about:**

- Un-parking a task that belongs to a project, and is not that project's next
  action and has no date, makes it a next action that Engage does not list —
  it lives in the project view. The undo bar is the way back.
- Delegating a task whose date is in the future moves it to Waiting, not
  Scheduled: only a defer date snoozes a waiting task (M12's rule).
- Undoing a delegate puts the status back but keeps the new name (invisibly).

**What it does not do.**

- No server, database or sync-format change, and no change to `mutate.ts`.
- No new keyboard shortcut.
- No change to the Engage sort, the tabs, the membership rule, the project
  view, or which projects count as stalled.
- No Delete on Engage.

**Decided at your review, and recorded as such — all five as recommended:**

- **U1 — as recommended.** The count lives on the chip (`None (3)`), not as a
  separate "untagged: 3" line: one control, one number, and it saves a third
  line on the phone.
- **U2 — as recommended.** Engage rows lose the words `edit` and `dates` for
  `⋯`. It is forced by the width, it makes both working lists identical, and it
  widens the row. **You accepted the one extra tap** that reaching dates or
  edit now costs, given the 62 px it returns to every row.
- **U3 — as recommended.** Status moves from Engage **do** raise the undo bar,
  and the asymmetry with the project view's `w` / `s` (which still raise none)
  is **accepted**: on Engage the row leaves the screen, which is exactly the
  case M8 said undo is for.
- **U4 — as recommended.** No Delete in the Engage menu, though the project
  menu keeps one. Deleting from Engage has never existed and was not asked for;
  it is easy to add later.
- **U5 — as recommended.** Un-parking a project's non-leader, undated action
  from Engage makes it leave Engage (it is in the project view, and the undo
  bar brings it back). The alternatives were to reorder a project from a screen
  that is not showing it, or to hide a legal verb.

**Ships as `VERSION` 1.7.0** on branch `m13-untagged-and-row-menu`, off `main`
at v1.6.1.

---

## 12. As built, reviewed and measured

**Built** on branch `m13-untagged-and-row-menu`, in the §8 commit plan's order:
`ec18bac` (the none-filter and its count) · `c3d69b2` (the None chip) ·
`0b77e96` (the shared who panel) · `efdae3b` (the Engage row menu) ·
`c573699` (status moves with undo) · `7fac0fd` (a vacuous-test fix, below) ·
`da7cc34` (the Go convergence cases) · `a6dcbf4` (VERSION 1.7.0) ·
`35dccdb` (one name per test, from the review).

**Four deviations from §8, all ruled acceptable at review:**
1. **The verb wiring landed in commit 4, not 5**, because `ActionList.tsx`
   cannot compile without `useUndo`'s `status` variant and M9 performs a real
   Someday write. Commit 5 became test-only. The binding rule was that every
   commit is green on its own, and it still is.
2. **F12 moved from commit 2 to commit 4** — it opens the Edit panel through
   `⋯`, which does not exist until commit 4.
3. **Two files beyond §6.10's X7 needed the same mechanical rename**
   (`engageOnePanelOpenAtATime`, `engageFilteredRowKeepingAnotherFilteredContextStays`);
   `engageEditPanelDoesNotTakeFocus` became "focus is not on the Title field",
   because the clicked button is now unmounted with the menu, and the new form
   still fails if the panel ever autofocuses; and a **second copy** of the
   deleted scope-pin lived in `StatusBadge.test.tsx` and went for X2's reason.
   The X-list under-enumerated because it was built from names already read
   rather than from a grep.
4. **One of the new tests was vacuous and the implementer caught it.** F8
   rendered a bare `<Engage filters={…}/>`, whose prop is frozen at mount, so
   the count could not change either way. `7fac0fd` renders it through `<App>`
   so the URL change reaches the prop, and asserts the settled value with
   `getBy` after `settle()` — a `findBy` would also resolve against the stale
   pre-click render.

**Test review: PASS**, with two non-blocking findings, both acted on.
- Every named case is present under its exact name (Q1–Q12, R1–R4, F1–F13,
  M1–M10, T1–T18, W1–W9, N1–N8, L1–L6, G1–G3), and X1–X14 are applied.
- **A duplicate test name**, `engagePendingRowShowsPendingBeforeTheMenu`, in
  `EngageEdit.test.tsx` — **caused by this design**: X4 renamed the existing
  M11 test to the name §6.9 had already given L2. The bodies were divergent and
  both worth keeping, so `35dccdb` renamed the M11 one to
  `engagePendingWordIsAnAmberSpanBeforeTheMenu` **and** gave L2 the synced
  sibling §6.9 specified but its first implementation omitted — without which
  the case named L2 asserted half its stated outcome.
- **One equivalent mutant.** Deleting `who.trim()` from `WhoPanel` fails
  nothing, because `checkDelegatedTo` trims canonically afterwards and its
  return value is what is stored. The two trims differ only on M9's set (a
  BOM-only who stores `''` through the panel and the BOM through
  `setDelegatedTo`). Pre-existing since M7, carried verbatim by the extraction,
  and **deliberately not fixed here** — it changes stored bytes and was not in
  the approved test list. Recorded in `web/DOX.md`'s `delegated_to` bullet.

**Mutation testing at review: 11 mutations, 10 caught**, each by the named case
predicted for it — the count ignoring its tab (F7, Q8), untagged combining
exclusively instead of OR (F6, Q2), menu entries not varying by status (M2,
M4), undo restoring the wrong prior status (N2, T14), the who panel not
reporting its save (N3, W9), a status move also clearing `defer_date` (six
cases, incl. T15), the None chip rendering when nothing is untagged (F2, F12),
`engageSearch` always emitting the parameter (R4 + five URL cases),
`parseEngageFilters` accepting any non-zero value (R3), and — after the repair
— the count respecting the context chips, which failed **F8 alone**.

**Browser acceptance: M-33 PASS** (headless Chromium, real `gtdd` binary,
360/390/412 px, M-25/M-30's harness, font and definitions, every row measured
synced and pending, the project row as a control):

| Viewport | Engage synced | predicted | Engage pending | predicted | M12 synced | Project control |
| --- | --- | --- | --- | --- | --- | --- |
| 360 | **236 px** | 236 | **187 px** | 184 | 175 | 224/236 (= M12) |
| 390 | **266 px** | 266 | **217 px** | 214 | 205 | 254/266 (= M12) |
| 412 | **288 px** | 288 | **239 px** | 236 | 227 | 276/288 (= M12) |

- **+61 px at every viewport**, against the +62 px §3.2 predicted from the
  M-25 numbers — a one-pixel estimate error in the button widths, in the
  conservative direction.
- **Engage's meta line now equals the project row's.** The project row never
  carried the `edit`/`dates` buttons, so the two lists converging on the same
  width is independent evidence that the gain came from the `⋯` swap alone.
- **No M-25 or M-30 FAIL line on any row**: every closed row 60/61 px, every
  `+N` fully inside the meta line, no sliver, no `synced` word, no sideways
  overflow at any width.
- **Opening the menu changes no geometry** — the row line stays 44 px and the
  `⋯` button's x is unmoved (312/342/364) at all three widths — and
  pending → synced still moves no row and no button.
- **WARNs fell from 11 to 1.** The only survivor is `@computer` truncated on a
  *pending* row at 360 px. Both clearances §3.2 predicted happened: the
  deferred repeat's `From Thu 24 Sep` and the one-off's `On Wed 23 Sep, 2pm`
  now render in full at 360 px.
- Tab order, one-tab-per-task, row placements and the defer-earliest rule all
  passed, with no page errors.

**Two harness defects surfaced, and the product was correct in both:** the old
harness assumed `/engage` defaults to Next, so it measured Scheduled twice
(the default has been Scheduled since 1.6.1); and it expected two defer quick
picks on a Sunday, when Tomorrow *is* next Monday and they legitimately dedupe
to one chip. Both are now asserted in both directions.

**Known, and not M13's to fix:** the branch still fails
`engageEditIssuesZeroFetches`, the pre-existing flake that PR #19 fixes;
`main` fails it too, and the implementer confirmed it fails on the pristine
pre-M13 commit. A suite-wide sweep also found three test names duplicated
before M13 — `clarifyEveryBranchWritesCorrectEntityAndStatus`,
`projectDoneOffersCompleteAll` and `projectViewIssuesZeroFetches` — filed as a
separate change.
