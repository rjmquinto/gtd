# web/src/ui

## Purpose
The React component layer: the capture field, the share-target ingest, the
header/banners, the five M4 screens — Inbox, Clarify, Engage, Projects and
More — and the global keyboard layer above them. This is where the GTD loop is
actually driven by a human, on a phone with a thumb or on a desktop with
single-key verbs.

## Ownership
Owns everything under `src/ui/`. Six sub-folders, each a **grouping folder with
no doc of its own** — they add no contract this doc does not already state:

- `nav/` — the five-tab bar.
- `inbox/` — the inbox list and its "Process inbox" entry into clarify.
- `clarify/` — the one-item-at-a-time decision flow, the organize panel, the
  decompose sub-flow and its draft persistence.
- `engage/` — the filtered next-action / waiting / someday lists.
- `project/` — the project list and the project detail with its derived next
  action.
- `more/` — context management plus the settings surface.
- `dates/` — the defer/due date fields, the two-mode Repeat control, the badge
  set, the inline editor those two are mounted in outside clarify, the
  TypeScript-only `describeRule` wording, and the `useToday` render trigger.

Loose files at this level: the pre-M4 components `Capture.tsx`, `ItemList.tsx`,
`Login.tsx`, `ShareTarget.tsx`, `SyncStatus.tsx`; the M6 global keyboard
layer `keys.ts` (pure `KEYMAP` + `isTyping` + chord constants, zero imports),
`GlobalKeys.tsx` (the capture-phase listener), `ShortcutHelp.tsx` (the lazy `?`
overlay) and `PrimaryInputContext.tsx` (the `/`-target registry); and
`StatusBadge.tsx`, the shared `waiting · <who>` / `someday` chip. None of these
is a new boundary — they add no contract this doc does not state.
`StatusBadge.tsx` in particular is **purely presentational** (one prop, no
Dexie, no `mutate`, no `fetch`, no hooks) and has no contract beyond its
parents'; it sits at this level rather than in `dates/` because it is not a date
control, and it is shared by `project/ActionRow.tsx` and `engage/ActionList.tsx`
so it belongs to neither.

Not owned: the Dexie schema, the write path and the read path (`../db/`), the
sync loop and the HLC (`../sync/`), the route table and `pushState`
(`../routes.ts`, `../nav.ts`), the GTD rules themselves (`../domain/`, ported
from `internal/domain`). Everything above this folder is the sub-root
`../../DOX.md`; read it first.

## Local Contracts

### What a screen may touch
- **Writes go through `../db/mutate.ts` and nowhere else.** No component opens a
  Dexie transaction, stamps an HLC, writes `meta.hlc` or touches `outbox`. If a
  screen needs a new mutation, add an entry point there — never a second write
  path.
- **Reads go through `../db/queries.ts`, inside `useLiveQuery`.** No component
  builds its own Dexie query. `queries.ts` is where the indexed-`live` filtering
  and the compound-index null trap are handled once.
- **No `fetch`, ever.** The UI never awaits the network. The background loop
  reconciles; a component that fetches has misunderstood the product.
- **No status string is written raw.** Anything that changes an item's status
  goes through a `mutate.ts` entry point, which checks
  `../domain/transitions.ts` first and throws on an illegal move.
- Presentational state (the current clarify level, the session skip set, a
  half-typed form) lives in React state. The queue itself is **derived** from
  Dexie — the position is not state, which is why a reload legitimately
  re-shows skipped items.

### First commit and the capture budget
The 500 ms icon-tap-to-caret budget is the binding constraint of the whole
product, and this folder is where it gets broken. The rules from
`../../DOX.md`'s "capture path" section, restated where they bite:

- `App` renders `<Capture>` **alone** in the first commit at `/`, and an
  **empty** shell on a deep link. Nothing else may be added to that commit.
- **Every screen is `React.lazy`.** `Capture` is the only static screen import.
- **`TabBar` and `GlobalKeys` are the two permitted static screen-adjacent
  imports**, each on the condition that it imports **no Dexie, `queries.ts`,
  `mutate.ts` or `fetch`**. `TabBar` reaches only `../../nav` and types;
  `GlobalKeys` only `../nav`, `./keys`, `./PrimaryInputContext`, the `Route`
  type, React, and `./ShortcutHelp` via `lazy()`. `GlobalKeys` must stay static
  (a lazy key handler would not be listening) but installs its listener only on
  mount, inside the `full` gate — `globalKeysIsNotInTheFirstCommit` pins it.
  Breaking either condition means making that component lazy.
- `PrimaryInputContext` wraps the App tree above the `full` gate. It is
  React-only — no listener, no Dexie — so it is free on the boot path.
- A component may not import a screen module statically to reach a helper — move
  the helper instead.

### Keyboard verbs (desktop)

**The global layer** (`GlobalKeys.tsx`, capture-phase `document` listener,
mounted once in the `full` gate) sits above every screen handler:

| Key | Action |
| --- | --- |
| `g` then `c`/`i`/`e`/`p`/`m` | navigate to Capture / Inbox / Engage / Projects / More. 1200 ms window; `g` alone does nothing; an unmapped second key cancels silently and is **not** re-dispatched; the pending `g` clears on route change and window `blur`; `e.repeat` is ignored. |
| `/` | focus the current screen's **primary input** (registered via `PrimaryInputContext`), or nothing where none is registered. |
| `?` | open / close the `ShortcutHelp` overlay (rendered from `KEYMAP`; also reachable on touch via **More → Keyboard shortcuts**). |
| `Esc` | overlay open → close it and stop. Else a field focused → blur it and stop. Else fall through to the screen (clarify's undo). |

- **Ignored entirely:** any event with `ctrlKey` / `metaKey` / `altKey`, and any
  `isComposing` (IME) event. Browser/OS shortcuts are untouched (`preventDefault`
  is never called on them).
- When the global layer consumes a key it calls `stopPropagation()` in the
  capture phase, so the screen's bubble-phase handler never also fires. This is
  deterministic regardless of mount order.
- **Nothing fires while typing.** `isTyping(el)` — `input`, `textarea`, `select`
  or a `contenteditable` element focused — is now the **one shared predicate**
  in `keys.ts`; it replaced the four private copies in `Engage.tsx`,
  `ActionList.tsx`, `Clarify.tsx` and `ProjectDetail.tsx` and the inline check in
  `OrganizePanel.tsx`. `Esc` is the only key allowed through while typing, and
  it only blurs.
- Deliberate: on `/` (Capture) the capture field holds focus from the first
  frame, so `g`-chords and `?` are unreachable there until `Esc` or a click
  away. The capture field must never lose a keystroke to a shortcut.

**Per-screen handlers** — one `useEffect` listener each, bound to `document`,
disabled while `isTyping()`:

| Screen | Key | Verb |
| --- | --- | --- |
| Clarify L1 | `a` | actionable -> level 2 |
| | `s` / `r` / `t` | someday / reference / trash |
| | `e` | edit title + note in place |
| | `k` | skip (session-only; leaves it in the inbox) |
| | `u` / `Esc` | undo the last decision (`Esc` falls through the global layer when no overlay/field) |
| Clarify L2 | `d` | do it now -> `done` |
| | `w` | delegate -> `waiting_for` + who |
| | `n` | next action |
| | `p` | make it a project |
| | `x` | decompose |
| | `Backspace` | back to level 1 |
| Organize | `c` / `j` | contexts / attach to project |
| | `d` / `u` / `r` | defer until / due / repeat |
| | `Enter` / `Esc` | commit / skip organize |
| Project detail | `a` `[` `]` `j` `k` | add / move up / move down / focus down / focus up |
| | `Enter` | make the focused row the next action — **also un-waits, un-parks and reopens** |
| | `w` / `s` | waiting for someone (opens the row's inline who panel) / park as someday |
| | `space` `#` | complete / delete the focused row |
| Engage | `j` `k` `Enter` `1`–`9` (+ global `/`) | down / up / complete / toggle context 1–9; `/` focuses the filter bar |

- **Clarify's `?` is deleted** — its `level === 'help'` state and inline "Key
  help" panel are gone; `?` is the global overlay everywhere.
- **Engage's own `/` handler is gone** — `/` is global; Engage just registers
  its filter bar's first button as the primary input (the same element the old
  handler focused). `1`–`9` stay screen-local.
- `d` / `u` / `r` are **panel-local** and collide with nothing: the organize
  panel owns its own handler, so clarify L2's `d` (do it now) is not mounted
  while it is open, and `c` / `j` / `Enter` / `Esc` keep their meanings.
  Deferring is a **modifier on `n`**, not a new branch — the decision tree did
  not grow a level, which supersedes M4's "the defer branch means only →
  `next_action` or → `someday`".
- **`KEYMAP` in `keys.ts` drives the `?` overlay**, and
  `GlobalKeys.test.tsx::documentedScreenKeysAllHaveAnEffect` fires every key it
  lists at that screen (with `GlobalKeys` mounted) so a documented key that does
  nothing fails. `keys.test.ts::everyRouteKindHasAHelpEntry` is exhaustive over
  `Route['kind']` — but **compile-time only**, so the `make test` `tsc -b` step
  is what actually enforces it. This table above is hand-kept and reconciled by
  eye against `KEYMAP` and the screen handlers; it may carry a note `KEYMAP`
  omits (the clarify `Esc`-fallthrough is one — it works via the global layer,
  so it is not a `KEYMAP.screen.clarify` entry). There is deliberately **no
  `docs/keyboard.md`** — a third copy would rot.
- Known edge, recorded not fixed: pressing `?` while the overlay is already open
  *via the More button* (so `GlobalKeys`'s own `helpOpen` is false) also opens
  `GlobalKeys`'s copy — both are capture-phase `document` listeners. This can put
  **two `role="dialog"` elements** in the tree at once, which is an a11y issue
  and would break any `getByRole('dialog')` query. The v2 fix is for `More` not
  to own the overlay — call an `openHelp()` exposed through a context
  `GlobalKeys` owns.

There is **no minutes and no energy control** anywhere — those fields were cut
from M4, not deferred. Do not add them back.

### Mobile
The same components. Every verb is a full-width ≥48 px row with an icon and a
label, stacked in the **bottom half** of the screen (thumb zone), with the item
title and note pinned at the top. Every input is ≥16 px so Android does not
zoom on focus. No key handling on touch — `GlobalKeys` adds exactly one
`keydown` listener and zero pointer/touch listeners, so it is inert on a phone;
the `?` overlay is reached through **More → Keyboard shortcuts** (the same lazy
`ShortcutHelp`).

### Screen-specific rules
- **Clarify.** A decision producing exactly one entity re-statuses the source in
  place; one producing more than one spawns the entities and moves the source to
  `trash` (not `done` — it was never done, and `done` would stamp
  `completed_at`). The decompose draft is staged in React state, persisted to
  `meta.clarify_draft` on a 500 ms debounce, restored only if the source is
  still a live `inbox` item, and cleared inside the commit transaction. Undo is
  single-level and session-only, and is a **new forward mutation**, never a
  rollback.
- **Project detail.** The next action is **derived**, never a stored flag: it is
  whatever `queries.leadingNextActionId` returns. Promoting writes one row's
  `sort_key`; the incumbent is not written and must not be. Completing,
  delegating or parking the leader re-derives the slot with **no** extra write —
  that is the whole point of the derived design. An active project with no leader
  shows the stalled block and a focused "add the next action" input.
  - **Four groups, in DOM order, each omitted entirely when empty**: Next action
    (the leader, or the stalled block), Other actions, Waiting for, Someday (a
    collapsed `<details>` — parked means out of the way), then the existing
    "N completed" block. There is deliberately **no Scheduled group**: a deferred
    `next_action` still leads and still belongs in the Next action slot, and a
    separate group would visually repeal the date-blind leader rule.
  - **Three open statuses are settable from a row, and only three** —
    `next_action` (`Enter`), `waiting_for` (`w`) and `someday` (`s`) — plus `done`
    and delete. **`reference` and `inbox` are never offered.** No screen lists
    `reference` items anywhere in this app, so a write side with no read side
    would lose the row; `inbox` would silently strip the row out of the project
    view (`Inbox` reads `[live+status]`, project-blind) and create a second,
    competing inbox path. Do not add `reference` until a reference surface
    exists.
  - **`Enter` is the single inverse verb**: it un-waits, un-parks and reopens,
    always landing the row in the leader slot (`next_action`, `completed_at`
    cleared, `sort_key` below every peer). `delegated_to` is **provenance and is
    never cleared** by a later status change — which is why the who panel
    prefills, and why the inverse is not perfectly lossless.
  - **The row carries two always-visible controls, `done` and `⋯`**; every other
    verb is a full-width ≥48 px labelled row inside the `⋯` menu. The six
    `text-xs underline` micro-links this replaced were unreachable with a thumb
    and were the reason the existing `dates` verb went undiscovered. **Move up /
    Move down are absent on a non-`next_action` row**: `orderActions` filters to
    `next_action`, so `moveAction` would find `idx === -1` and write nothing, and
    a control that provably does nothing is worse than no control.
  - **The waiting-for panel is inline and row-local — no modal, no focus trap, no
    new `Escape` semantics.** It works because its input takes focus, so
    `keys.ts::isTyping()` is true and **both** this screen's handler and the
    global layer go quiet on their own; no handler needs to know the panel
    exists. Do **not** add a `KEYMAP.screen.project` `Esc` entry: fired with no
    panel open it does nothing, and `documentedScreenKeysAllHaveAnEffect` would
    fail — that test is the design telling you not to. Cancel is a visible ≥48 px
    button. An empty "who" is legal (you wait for parts as well as for people)
    and writes `delegated_to: ''`; the input is trimmed at the call site.
  - **Panel state is owned by `ProjectDetail`, not by `ActionRow`** (`openRow:
    { id, panel }`), so `w` can open a *specific* row's panel and at most one
    panel is open list-wide.
  - **Focus is by row id, never by index.** A status change reorders the list
    under the cursor, so with an index `s` followed by `#` deletes a *different*
    row than the highlighted one. `focusId: string | null`, index derived,
    nearest remaining index as the fallback when the focused row leaves the list.
    This is load-bearing, not a refactor.
  - **"Complete all" completes `next_action` and `waiting_for` rows only.**
    Someday rows are left alone and named in the dialog under "Left as someday"
    (the completed ones under "Will be completed"). `done` stamps `completed_at`,
    and stamping it on something that was never started is a false record that
    then sorts into the completed list.
- **Project list.** Stalled projects (active, no derived leader) are **moved**
  into a pinned "Needs a next action (N)" section at the top — never duplicated
  into their normal group — and the section is **absent** when N = 0. Every
  group (the stalled section and active/someday/done/dropped) sorts by
  `byTitleThenId` — `(title.localeCompare, id)` — so two devices agree on row
  order. This is **purely presentational**: `ProjectList.tsx` only, reading the
  `stalled` flag `projectSummaries()` already returns. No new query, no schema
  change, no domain change. `isStalled` stays date-blind and active-only (a
  deferred-leader project is not stalled).
  **A project whose remaining actions are all `waiting_for` — or all `someday` —
  IS stalled, and is pinned.** That is deliberate and correct GTD: a project
  blocked on someone else still needs a next action *from you*, usually "follow
  up with Alex" expressed as a deferred next action. Teaching `isStalled` about
  `waiting_for` would be a change to `../domain/actions.ts`, its Go original
  `actions.go` and **both** fixture tables, in order to weaken the one signal
  this pinned section carries — rejected, not overlooked. The softening is
  presentational and lives in `ProjectDetail` only (`STALLED — no next action`
  plus an `N waiting on someone else` line). `ProjectList` carries **no** waiting
  count: that needs a new `ProjectSummary` field and a `queries.ts` change, and
  the shape if the pin ever proves noisy is `waitingCount` computed from the
  `items` array `projectSummaries` already loads — no new index, no new query.
  The count renders in that header **only** — never on the `TabBar` (a count there forces a Dexie import into the
  first commit) and never in the Engage header. This pinned section plus the
  per-row badge is the whole stalled feature; the review workflow is v2.
- **Project -> done** never silently completes the open actions. It offers an
  explicit "complete all" that writes N ops in one transaction.
- **Engage.** Filter state lives in the URL, not in component state and not in
  Dexie. Two dimensions only: list and contexts — the list now has a fourth
  value, `scheduled` (the tickler). Tapping a row's **title** still completes it;
  the `⋯` expander opens the inline date/repeat editor and must never steal the
  primary tap. An Engage row renders `StatusBadge` beside its project chip, which
  is the only place `delegated_to` is visible outside the project view.
  **Known inconsistency, recorded not fixed:** `⋯` opens an *action menu* on a
  project row and a *date editor* on an Engage row. Unifying them means putting
  the status verbs into Engage too, which is a wider surface than M7 asked for;
  it is the natural v2 cleanup.
- **Dates and repeat controls.** The same three components mount in exactly
  three places — the clarify organize panel, a project action row, and the
  Engage `⋯` expander — via `dates/InlineDateEditor.tsx` outside clarify. They
  write through `mutate.ts` (`setItemDates`, `setRecurrence`) like every other
  screen and open no transaction of their own. The Repeat control **serialises
  through the port**, never by hand: pick a shape, get a canonical
  `FREQ=…`/`AFTER=…` string. Switching mode discards the other mode's
  qualifiers and keeps the anchor. Date and time inputs are native
  (`type="date"` / `type="time"`) at ≥16 px so Android does not zoom, with
  Today / Tomorrow / Next week / Clear chips for the common cases.
- **Date-dependent screens take `today` from `useToday()` and pass it into
  `queries.ts`.** No screen calls `localToday()` itself, and no screen re-reads
  the clock inside a `useLiveQuery`.
- **No overdue badge on the tab bar.** A count there would force `TabBar` to
  import `queries.ts`, which the first-commit rule forbids; the count lives in
  the Engage header instead.
- **ContextManager.** The duplicate-name check is **advisory** — creation is
  still permitted, because the server's lower-id-wins resolver is authoritative
  and a client-side block would diverge from it.

## Verification
- `npm --prefix web run test` — these screens are covered by
  `clarify/Clarify.test.tsx`, `engage/Engage.test.tsx`,
  `project/ProjectDetail.test.tsx`, `more/ContextManager.test.tsx`,
  `nav/TabBar.test.tsx`, `ShareTarget.test.tsx`, the M5 files
  `clarify/OrganizeDates.test.tsx`, `clarify/RecurrenceUndo.test.tsx`,
  `engage/EngageDates.test.tsx`, `project/ProjectDates.test.tsx`,
  `inbox/InboxDates.test.tsx`, `dates/useToday.test.ts`, the M7 files
  `project/ProjectActionKinds.test.tsx` and `StatusBadge.test.tsx`, and the
  M4/M5/M7 blocks in `../App.test.tsx`.
- Tests that must keep asserting, because each maps to a way a screen silently
  breaks the contracts above: every clarify branch writing exactly the entity and
  status in the table above; a skip writing **nothing**; the skip set not
  surviving a remount; the decompose flow reaching Dexie with **zero** fetches
  and every spawned row carrying `source_item_id`; the draft persisting,
  resuming, being discarded when its source is gone, and creating **no** outbox
  entry; undo restoring the source and tombstoning what it spawned; a keyboard
  verb typed into a focused input doing nothing; the derived next-action slot
  re-deriving after a promote and after a complete; the stalled badge appearing
  only for **active** projects; the engage filters round-tripping through the
  URL; the context delete cascading; and tab navigation never calling
  `location.reload`.
- The M5 screen tests that must keep asserting: the organize panel showing
  **five** controls and still no minutes/energy one; the Repeat control emitting
  a canonical string for **every** shape (weekly, ordinal weekday, last weekday,
  last day of month, yearly, completion) and seeding the completion-mode anchor;
  a chosen time landing in the anchor and **not** in the rule; the mode toggle
  discarding the other mode's qualifiers; `d`/`u`/`r` focusing their controls
  while a literal keystroke into a focused date input does nothing else; the
  clarify queue and the inbox count skipping deferred items while the collapsed
  "Deferred (N)" group still shows them; a deferred row absent from `next` and
  present in `scheduled`; the overdue/due-today badges and header count, with a
  `T00:00` occurrence rendering date-only and any other time rendering with it;
  `engageDeferredRowAppearsAfterMidnight` surfacing a row with **zero** writes,
  **zero** outbox entries and **zero** fetches; the duplicate-series badge
  appearing on **every** member and clearing when one is deleted; a deferred
  leader still filling the project slot with a badge and **no** stalled badge;
  and completing a recurring leader re-deriving the slot to the minted instance
  with exactly two rows written and **no** promote write.
- The M7 action-kind tests that must keep asserting, because each maps to a way
  the project view silently breaks: the `⋯` menu listing exactly the verbs legal
  for that row's status (no Move on a non-`next_action` row; **only** Reopen and
  Delete on a `done` row); the who panel writing status **and** who in one
  transaction, prefilling an existing delegate, accepting an empty who, trimming
  a whitespace-only one, and on an over-long one **rendering the error, staying
  open, and writing nothing at all** (zero mirror writes, zero outbox entries);
  `w` opening the panel on the **focused** row with its input focused; keyboard
  verbs typed into that field doing nothing but type; delegating the leader
  stalling the project with **exactly one row written and no project write**;
  delegating the leader with a peer re-deriving the slot with the peer's
  `updated_at` **unchanged**; `Enter` un-waiting into the leader slot without
  touching the incumbent; `focusFollowsTheRowAcrossAStatusChange` (the wrong-row
  deletion guard — `s` then `#` must delete the row that was highlighted); one
  panel open at a time; the four groups in DOM order with empty ones **absent**;
  a deferred leader still in the Next action slot with **no** Scheduled group;
  "complete all" leaving the someday row byte-identical; the whole screen issuing
  **zero** fetches; and `AddAction` still creating a `next_action` with **no**
  status control (asserted by absence). `StatusBadge.test.tsx` pins
  `waiting · <who>` / bare `waiting` / `someday` / `null` for every other status,
  and `statusBadgeIsNotOnTheCapturePath` pins that neither `App.tsx` nor
  `Capture.tsx` imports it.
  - **Known gap, accepted:** `completeAllSkipsSomedayRows` asserts the dialog
    contains "Left as someday" and the parked row's title, but not that the title
    sits *under* that heading. The behavioural assertion (the row is untouched)
    is exact; the residual risk is cosmetic only.
- **React `act(...)` warnings: the baseline is zero and the suite fails on one**
  (the `console.error` collector in `src/test/setup.ts`; mechanism in
  `../../DOX.md`). A new warning is a real defect, not noise to absorb.
- The keyboard layer is covered by `keys.test.ts` (§10.5 — `KEYMAP` shape,
  `isTyping`, zero imports) and `GlobalKeys.test.tsx` (§10.6 — every g-chord
  target and the window/blur/route-change/`repeat` rules, `?` toggle, `/` focus,
  `Esc` semantics, capture-phase `stopPropagation` for owned keys with
  passthrough for the rest, `isTyping` suppression, the overlay swallowing every
  screen verb and restoring focus, the More touch path, Clarify no longer
  handling `?`, Engage `1`–`9` still working, `GlobalKeys` not in the first
  commit / importing no Dexie / adding only a `keydown` listener, `ShortcutHelp`
  lazy, and `TabBar` unchanged).

## Feature Map
- **Instant capture UI** — the capture field that adopts the boot shell's typed
  value and caret. Start: `Capture.tsx`. Files: `../boot.ts`.
- **Share target** — ingests an Android share into the inbox, deduped three
  ways. Start: `ShareTarget.tsx`. Files: `../routes.ts`, `../db/mutate.ts`.
- **Recent captures** — the ten newest live inbox items under the capture field,
  as landing confirmation. Start: `ItemList.tsx`.
- **Sync status and banners** — online state, pending count, last sync, "Sync
  now", the persistence and clock-drift warnings. Start: `SyncStatus.tsx`.
- **Login** — renders below capture, only once auth resolves falsy. Start:
  `Login.tsx`.
- **Tab navigation** — the five-tab bar, bottom on mobile / top on desktop.
  Start: `nav/TabBar.tsx`. Files: `../nav.ts`.
- **Inbox** — the live inbox list and the entry into clarify. Start:
  `inbox/Inbox.tsx`.
- **Clarify flow** — the GTD decision tree one item at a time, the organize
  panel, the decomposition sub-flow and its resumable draft, and single-level
  undo. Start: `clarify/Clarify.tsx`. Files: `clarify/ClarifyItem.tsx`,
  `clarify/Decompose.tsx`, `clarify/OrganizePanel.tsx`,
  `clarify/useClarifyQueue.ts`, `clarify/draft.ts`.
- **Engage lists** — next-action / waiting / someday, filtered by context, with
  the leader rule applied to the next list. Start: `engage/Engage.tsx`. Files:
  `engage/FilterBar.tsx`, `engage/ActionList.tsx`, `engage/useEngageFilters.ts`.
- **Projects and the single next action** — the project list with its per-row
  stalled badge and the pinned "Needs a next action (N)" section, and the detail
  view with the derived next-action slot, reordering and completion. Start:
  `project/ProjectDetail.tsx`. Files: `project/ProjectList.tsx`
  (`byTitleThenId`), `project/ActionRow.tsx`, `project/AddAction.tsx`.
- **Action kinds inside a project** — delegating (`w`, with an inline row-local
  "waiting for who" panel) and parking (`s`) an action without leaving the
  project view, `Enter` as the single un-wait / un-park / reopen inverse, the
  per-row `⋯` menu that replaced six micro-links, the four status groups, and
  id-based row focus so a status change cannot move the cursor onto a different
  row. Client-only: no server endpoint, no query change, no schema change.
  Start: `project/ActionRow.tsx`. Files: `project/ProjectDetail.tsx`,
  `StatusBadge.tsx`, `keys.ts`, `../db/mutate.ts` (`delegateItem`).
- **Status badge** — the shared `waiting · <who>` / `someday` chip, and the only
  place `delegated_to` is ever rendered. Start: `StatusBadge.tsx`. Files:
  `project/ActionRow.tsx`, `engage/ActionList.tsx`.
- **Global keyboard layer** — the capture-phase keydown listener, the `KEYMAP`
  source of truth, the lazy `?` overlay, and the `/`-target registry. Start:
  `GlobalKeys.tsx`. Files: `keys.ts`, `ShortcutHelp.tsx`,
  `PrimaryInputContext.tsx`.
- **Contexts and settings** — context CRUD with the cascading delete, the
  device/settings surface, and the touch-reachable "Keyboard shortcuts" entry
  that opens the lazy `ShortcutHelp`. Start: `more/More.tsx`. Files:
  `more/ContextManager.tsx`.
- **Date and repeat controls** — the defer/due fields with their one-tap chips,
  the two-mode Repeat control that serialises a canonical rule string, the
  overdue / due-today / deferred / repeats / duplicate-series badges, the human
  rule wording, and the inline editor that mounts the first two outside clarify.
  Start: `dates/RepeatFields.tsx`. Files: `dates/DateFields.tsx`,
  `dates/DateBadges.tsx`, `dates/InlineDateEditor.tsx`, `dates/describeRule.ts`.
- **Local-today render trigger** — one `setTimeout` to the next local midnight
  plus a `visibilitychange` listener, so a defer date arrives with no job, no
  write and no fetch. Start: `dates/useToday.ts`.

## Child DOX Index
- (none)
