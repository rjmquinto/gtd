# web/src/ui

## Purpose
The React component layer: the capture field, the share-target ingest, the
header/banners, and the five M4 screens — Inbox, Clarify, Engage, Projects and
More. This is where the GTD loop is actually driven by a human, on a phone with
a thumb or on a desktop with single-key verbs.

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

Loose files at this level are the pre-M4 components: `Capture.tsx`,
`ItemList.tsx`, `Login.tsx`, `ShareTarget.tsx`, `SyncStatus.tsx`.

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
- **`TabBar` is the one permitted static screen-adjacent import**, on the
  condition that it imports only `../../nav` and types. It **may never import
  Dexie, `queries.ts`, `mutate.ts` or `fetch`**. Breaking that condition means
  making it lazy.
- A component may not import a screen module statically to reach a helper — move
  the helper instead.

### Keyboard verbs (desktop)
One `useEffect` key handler per screen, bound to `document`, **disabled whenever
an `input` or `textarea` has focus** (a literal `t` typed into the edit field
must never trash the item — there is a test).

| Screen | Key | Verb |
| --- | --- | --- |
| Clarify L1 | `a` | actionable -> level 2 |
| | `s` / `r` / `t` | someday / reference / trash |
| | `e` | edit title + note in place |
| | `k` | skip (session-only; leaves it in the inbox) |
| | `u` / `Esc` | undo the last decision |
| Clarify L2 | `d` | do it now -> `done` |
| | `w` | delegate -> `waiting_for` + who |
| | `n` | next action |
| | `p` | make it a project |
| | `x` | decompose |
| | `Backspace` | back to level 1 |
| Organize | `c` / `j` | contexts / attach to project |
| | `d` / `u` / `r` | defer until / due / repeat |
| | `Enter` / `Esc` | commit / skip organize |
| Project detail | `a` `[` `]` `Enter` `space` `#` | add / move up / move down / promote / complete / delete |
| Engage | `/` `j` `k` `Enter` | focus filter / down / up / complete |

`d` / `u` / `r` are **panel-local** and collide with nothing: the organize panel
owns its own handler, so clarify L2's `d` (do it now) is not mounted while it is
open, and `c` / `j` / `Enter` / `Esc` keep their meanings. Deferring is a
**modifier on `n`**, not a new branch — the decision tree did not grow a level,
which supersedes M4's "the defer branch means only → `next_action` or
→ `someday`".

There is **no minutes and no energy control** anywhere — those fields were cut
from M4, not deferred. Do not add them back.

### Mobile
The same components. Every verb is a full-width ≥48 px row with an icon and a
label, stacked in the **bottom half** of the screen (thumb zone), with the item
title and note pinned at the top. Every input is ≥16 px so Android does not
zoom on focus. No key handling on touch.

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
  `sort_key`; the incumbent is not written and must not be. Completing the
  leader re-derives the slot with no extra write. An active project with no
  leader shows the stalled badge and a focused "add the next action" input —
  that passive indicator is the whole M4 stalled feature; the review workflow is
  v2.
- **Project -> done** never silently completes the open actions. It offers an
  explicit "complete all" that writes N ops in one transaction.
- **Engage.** Filter state lives in the URL, not in component state and not in
  Dexie. Two dimensions only: list and contexts — the list now has a fourth
  value, `scheduled` (the tickler). Tapping a row's **title** still completes it;
  the `⋯` expander opens the inline date/repeat editor and must never steal the
  primary tap.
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
  `inbox/InboxDates.test.tsx`, `dates/useToday.test.ts`, and the M4/M5 blocks in
  `../App.test.tsx`.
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
- Residual React `act(...)` warnings from this folder are catalogued in
  `../../DOX.md` — all from a late `useLiveQuery`. A warning from any other
  cause is a signal to investigate.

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
- **Projects and the single next action** — the project list with its stalled
  badge, and the detail view with the derived next-action slot, reordering and
  completion. Start: `project/ProjectDetail.tsx`. Files:
  `project/ProjectList.tsx`, `project/ActionRow.tsx`, `project/AddAction.tsx`.
- **Contexts and settings** — context CRUD with the cascading delete, plus the
  device/settings surface. Start: `more/More.tsx`. Files:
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
