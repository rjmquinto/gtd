# M11 — Edit an action outside Clarify: title, note and contexts (design + test plan)

Status: **revision R4 — implemented in `b9b3069`; the test review passed and
M-25 passed** (R4.9).
- R1 was approved.
- R2 (below) records what the test review and a real-browser measurement
  changed after implementation.
- R3 records the user's decision to drop "synced" from Engage rows, and the
  sliver fix that decision needs. It is implemented in `f3260de`.
- R4 adds the user's repeat marker, and the chip shrink factor that keeps a date
  whole. That factor also fixes a sub-pixel truncation in R3 as built.
Branch `m11-edit-contexts`, off `main` at `753549d` (v1.4.4), implemented
through `6ea3585`; ships as `VERSION` **1.5.0** (new user-visible capability,
no breaking change). M-25 passed.

The user's requests, verbatim:

- *"We should have a way to update the context of a task, either under the
  Engage or the Projects tab."*
- (added at review) *"Let's also make a way to edit the task name and
  description. Both under Engage or Projects tab."*

## R1 — what changed since the first draft

The user reviewed the first draft and chose "revise first". Their rulings are
recorded here as **decided**, not open:

| # | Ruling | Where it lands |
| --- | --- | --- |
| 1 | **Project rows show context chips** (inert, as on Engage). | §2.9 (now a shared one-line row layout for both screens), §5, §6 E15–E19, §7 |
| 2 | **The Enter/Space keyboard fix ships inside M11**, as its own commit. | §2.7, §9 commit 1 |
| 3 | **The repeating-task sync limit is accepted** (one device retags an instance while another completes it offline → the next instance keeps the old contexts). | §2.11, §6 E32 |
| 4 | **New scope: edit the title and note from Engage and the project view.** | §2.1 (one Edit panel), §2.2, §2.6, §2.11, §2.12, §4, §7 |

Mechanical consequences of those rulings:

- The first draft's Engage `contexts` expander is **replaced** by a single
  `edit` expander. It opens one panel covering title, note and contexts.
- `updateItemContexts` is replaced by **`editItem`**, one entry point with one
  `applyLocal`.
- The files move from `ui/contexts/` to **`ui/item/`**.
- The manual checks are renumbered **M-22 to M-26**.

## R2 — what the test review and the browser changed (after implementation)

R2 reopens no user ruling. It records one design correction forced by
measurement, one correction to the test plan, and the test-review fixes.

### R2.1 The meta line's clip model is replaced

> **Partly superseded by R3.4.** The following are replaced by the protected
> head and droppable tail: the `ROW_META` string, `ROW_YIELD`, the
> `DateBadges` container, the tail order, and this section's observed WARNs.
> The chip cap, the 44 px floor and `+N` stand.

**Supersedes:**
- §2.9's "anything past the right edge is clipped, most important first";
- §4.4's `ROW_META`;
- §4.5's two-chip cap and chip class;
- §4.12's `DateBadges` container;
- the "two chips plus `+3`" wording of E16 and §7.7/§7.8.

**What the browser showed on the R1 build (`17b7068`).** Headless Chromium with
phone emulation:
- **The page was 468 px wide at 360, 390 and 412 px** on Engage → Next. The
  `+N`'s `sr-only` child (`position: absolute`) escaped `ROW_META`'s
  `overflow-hidden`, because `ROW_META` was not its containing block.
- **Dated rows lost every chip and the `+N` at every width.** The date badges
  alone fill the 130 px Engage meta line.
- The undated four-context row hid its `+2` at 360 px. The waiting row at
  360 px hid `+3`, the who badge and the project chip.
- Row heights held everywhere: 60 px, 61 with the divider.

**A first fix was rejected before commit.** It put a shrinking names group ahead
of the dates. By flex arithmetic that group collapses to zero width first,
leaving "+2" on a task with four contexts — a false statement.

**The ruling:**
- **At least one context name stays readable whenever `+N` shows, and `+N`
  never depends on layout.**
  - Every visible chip has a 44 px floor.
  - The chip count is fixed per screen: `ContextChips({ contexts, max })`, with
    Engage `max={1}` (one chip plus `+(n−1)`) and the project view `max={2}`.
  - Why one on Engage: at 360 px its meta line is 130 px. Two floored chips
    (88 px) plus `+N` (about 22 px) plus the gaps leave a date nothing.
- **Give-way order, first to last:**
  1. the status badge and the Engage project chip (`ROW_YIELD`);
  2. each chip, down to its floor;
  3. `DateBadges`' later badges;
  4. its first badge, which truncates.

  `+N` never shrinks.

**Classes, as shipped in `825149f`:**

| Element | Classes |
| --- | --- |
| `ROW_META` | `relative flex items-center gap-1 overflow-hidden whitespace-nowrap text-xs` |
| `ROW_YIELD` (new) | `min-w-0 shrink-[10000] truncate`: a span around `StatusBadge` on both rows, and on the Engage project chip (`max-w-[8rem] rounded bg-blue-100 px-1 text-xs` + `ROW_YIELD`) |
| `DateBadges` container | `flex min-w-0 shrink gap-1 overflow-hidden whitespace-nowrap` |
| first date badge | `rounded px-1 text-xs <colour> min-w-0 shrink truncate` |
| later date badges | `rounded px-1 text-xs <colour> min-w-0 shrink-[100] truncate` |
| context chip | `min-w-[2.75rem] shrink-[100] truncate rounded bg-gray-200 px-1 text-center text-xs` |
| `+N` | `relative shrink-0 rounded bg-gray-200 px-1 text-xs`, with its `sr-only` list |

There is no wrapper element: the chips and the `+N` are direct children of
`ROW_META`. jsdom pins the structure and the literal strings
(`chipsHonourTheCapAndKeepAReadableFloor`, `bothRowsUseTheSharedRowLayout`).
The give-way order itself is decided only by M-25.

**The tradeoff, as observed** (M-25 on `6ea3585`). It is worse than the ruling
predicted, and accepted as it stands:
- **On a dated Engage row, the single chip sits at its floor ("@co…") and the
  primary date badge is truncated at every phone width, not only at 360 px.** A
  one-off's "On Tue 15 Sep, 2pm" loses its time even at 412 px.
- "Repeats every week on…" is cut at all widths; "Sat 12 Sep" only at 360 px.
- The Engage Waiting row's project chip ("Kitchen") is truncated at all three
  widths.

Nothing on the row is false, and the full date and contexts are one tap away
(`dates`, `edit`). The real remedy is width on the Engage row line — for
example, replacing the `synced` word. That moves M4/M8 pins, so it is a user
decision after M11, not a layout tweak.

**M-25 result: PASS.**
- **Set-up:** `6ea3585`, a fresh database, headless Chromium with phone
  emulation, at 360, 390 and 412 px.
- **Rows:**
  - 4 contexts, undated;
  - 4 contexts with a one-off;
  - weekly, with 4 contexts;
  - `waiting_for` with a 200-character who, a project and 5 contexts.
- **Screens:** Engage Next (closed, and with an Edit panel open), Engage
  Waiting, and a project.
- **Results:**
  - no sideways overflow anywhere (layout width = content width = device width);
  - every `+N` fully inside its meta line;
  - every visible chip ≥ 44 px — dated rows exactly at the floor, undated rows
    66–67 px;
  - every closed row 60 px (61 with the divider);
  - a Save adding a context at 360 px moved no row;
  - no page errors.
- **WARNs:** the tradeoff above.
- **Not covered:** the duplicate-count row, which needs two devices completing
  offline.
- **The same script on `17b7068`:** the page 468 px wide at every width; dated
  rows lost every chip and the `+N`; the undated `+2` hidden at 360 px.

### R2.2 §7.3's "no rejection" becomes "no unresolved rejection: both outboxes empty"

A same-row race's loser legitimately receives a transient `stale`, so "no
rejection" could not hold for:
- the unlink/restore pair;
- retag-versus-delete;
- the title-versus-completion pair.

In the `fakeClient` rig:
- an `invalid` or `missing_parent` rejection keeps its outbox entry;
- `clock_drift` blocks pushes.

So an empty outbox after `reconcile` already rules out any rejection that does
not resolve. A review probe relabelled every LWW loser `invalid` server-side,
and all 13 cases stayed green: the pull supersedes a losing entry whatever its
label. The reason is therefore left to the server-contract tests that already
pin `stale` (`internal/store/sync_test.go`, `internal/api/sync_test.go`).

### R2.3 Test-review fixes

All landed in `6ea3585`, and each is proven by the mutation it now catches:
- the canonical-trim cases type `U+0085` again: `@home` + `U+0085`, and a lone
  `U+0085` for both the picker and the blank title;
- UI transaction counts are read after the panel closes, not straight after the
  Save click;
- the project Space-skip test blurs explicitly. `document.body.focus()` is a
  no-op, so focus stayed in the title field and `isTyping` hid the skip;
- the `rowLayout` literals are pinned;
- the recurrence convergence cases assert empty outboxes;
- the who-form placement is asserted within R's row;
- the project chip test waits for each created chip to read as pressed.

**Unexplained flakes, being watched.** Each of these failed once under load:
- `projectViewIssuesZeroFetches`;
- `undoBarDoesNotSurviveLeavingTheScreen`;
- a `ProjectActionKinds` case.

None reproduced in ten clean full runs across `753549d`, `17b7068` and
`6ea3585`. They are not called pre-existing.

## R3 — Engage rows drop "synced"; the meta line becomes a protected head and a droppable tail

> **Amended by R4:**
> - The chip factor is `shrink-[100000]`, not `shrink-[100]`.
> - "In full" is defined at sub-pixel precision.
> - `ROW_HEAD` leads with a repeat marker on repeating rows.
> - R3 as built (`f3260de`) fails its own one-off-at-390 line by 0.2 px. R4.4 is
>   the fix.

**Decided by the user**, after the M-25 screenshots of `6ea3585`:
- Engage rows show `pending` only while a change waits to sync, and nothing
  once it has synced.
- The goal is to give every Engage row line about 45 px more room.

R3 specifies that change. It also specifies the sliver fix, which the extra
width alone does not deliver. R3 stays inside M11 and 1.5.0.

**Why.** The R2 tradeoff was worse on screen than R2.1 predicted:
- At 360 px the dated rows show "On Tu…", which loses the date and not just the
  time.
- The weekly row shows "Sat…" followed by a lone glyph of the repeat badge.
- At 412 px, "On Tue 15 Sep,…" still loses the time.
- The Engage project chip is a 9–11 px fragment at every width.

**How it was measured.** A harness renders the real built stylesheet in
headless Chromium, with Roboto (Android's font) forced for phone metrics. It
reproduces the coordinator's `6ea3585` meta-line widths to within 2 px:
128/158/180 px against 130/160/182. A second run with the much wider DejaVu
Sans gives the pessimistic bound. All figures below are Roboto.

### R3.1 Scope

- **Engage rows (`engage/ActionList.tsx`):** the word `synced` goes; `pending`
  renders only for an id in `pendingItemIds()`.
- **Project rows (`project/ActionRow.tsx`):** they never had a sync word, so
  nothing changes there. They do take R3.4's meta-line structure, because
  `rowLayout.ts` is shared and their status badge and secondary date badges
  sliver in the same way.
- **The capture strip (`ItemList.tsx`) keeps `pending` and `synced`,
  deliberately.**
  - It is the landing confirmation, and "did my capture reach the server?" is
    exactly the question that strip answers.
  - It does not use the shared row layout, and its rows have room to spare.
  - `settle()` and `App.test.tsx` read its `pending`.
- **The header `SyncStatus` is unchanged.** It stays the aggregate signal:
  `N pending` and `synced <time>`.

### R3.2 The `pending` word, and why pending → synced moves nothing

**Markup:**
`{pending.has(r.id) && <span className="shrink-0 text-xs text-amber-600">pending</span>}`.
- It is a direct child of `ROW_LINE`, between `ROW_MAIN` and `edit`.
- A synced row has **no element at all** — not an empty span, not a hidden one,
  not `sr-only`.
- `text-green-600` leaves `ActionList`.

**Why nothing moves, by construction:**
- **Height.** `ROW_LINE` is `min-h-[2.75rem] items-center`, and its height is
  the 44 px checkbox wrapper. The word is a 16 px `text-xs` span, and
  `ROW_META` is now a declared `h-4` (R3.4). Adding or removing the word
  changes no height, so no other row moves.
- **The buttons.** `ROW_MAIN` is `flex-1`, so it absorbs all free space. `edit`
  and `dates` stay flush right, and the word takes its width from `ROW_MAIN`
  only. Measured: `edit`'s x is identical pending and synced — 250, 280 and
  302 px at 360, 390 and 412.
- **What does change** is `ROW_MAIN`'s width: 52 px less while the row is
  pending (the 44 px word plus its 8 px gap). The title truncates sooner and
  the meta line gives way further. Accepted: online, pending lasts seconds;
  offline, the rows showing it are exactly the ones the user touched.

**What pins it:**
- jsdom: `engagePendingToSyncedRemovesTheWordAndKeepsTheRowLine` (structure);
- M-25: the measured pending → synced step (R3.6).

### R3.3 Accessibility

- **No `sr-only` "synced", and no per-row sync text of any kind.**
  - Synced is the default state; the absence of `pending` is the signal.
  - A screen reader used to hear "synced" once per row, which was noise.
  - The aggregate state stays in `SyncStatus`. It is not a live region (only
    its warnings are `role="alert"`), and R3 does not change that.
- **`pending` is plain visible text**, read in row order. It gets no ARIA and
  no live region.
- **R3 adds no `sr-only` node to the row.** The row's only one remains the
  `+N`'s list, inside a `relative` `+N` (R2.1).
- **Standing rule for anyone adding row text later:** an `sr-only` box must sit
  inside a positioned, `overflow-hidden` ancestor within the row, or it can
  widen the page.

### R3.4 The sliver fix: a protected head and a droppable tail

**The evidence:**
- **Dropping `synced` alone** widens the Engage meta line to 174/204/226 px,
  but it leaves **8 slivers** across 360/390/412 px:
  - the repeat badge and the duplicate count at 13–14 px;
  - the Engage project chip at 8–12 px at every width.

  This matches the coordinator's 8/11 px and 9–11 px.
- **Wrapping only the date badges (an intermediate design) was rejected.** It
  removed the slivers but left a ghost. Wrapped-away badges still count toward
  their container's flex basis, so on the weekly row the container held about
  34 px of blank space and pinned the chip at its floor.
- **The structure below** has **zero slivers** in every measured row and state
  (synced, pending, and the project row), under both Roboto and DejaVu. It has
  no ghost, and every row stays 60 px with a 16 px meta line.

**The structure.** `ROW_META` becomes a wrapping flex line that is exactly one
line high:
- **`ROW_HEAD` is the first child.** It holds the primary date badge, the chips
  and `+N`. The first item on a flex line cannot wrap, so the head is always
  shown.
  - Inside the head, R2.1's order holds: chips shrink to their 44 px floor,
    then the primary date truncates, and `+N` never shrinks.
- **The tail items are the next children of `ROW_META`, in this order:** the
  status wrapper, the Engage project chip, then the secondary date badges (the
  repeat rule, then the duplicate count).
  - Line breaking places them in that order while they fit on line 1. The first
    that doesn't fit, **and every item after it**, wraps onto line 2 — which a
    16 px, `overflow-hidden` `ROW_META` never shows.
  - Line breaking happens before shrinking. So a dropped item claims no width
    (no ghost), and the head shrinks only when it alone overflows the line.
- **So every tail item renders whole or not at all.** The one exception is the
  status wrapper: it is placed at a 48 px basis and grows up to its content,
  truncating a long who. It renders at 48 px or more, or not at all.
- **The tail order changes on purpose.** R2.1 put the date badges first; R3
  puts status and project first. A repeat rule is the least useful item on an
  Engage row: by M10 the primary badge already distinguishes a one-off
  ("On Tue…") from a repeat (bare "Tue…"). The measurement used the old order,
  but freedom from slivers does not depend on the order, because every tail
  item is whole-or-zero by construction.

**The give-way order, first to last. `+N` never shrinks:**
1. tail items drop whole, from the first one that doesn't fit onward, with the
   status first truncating down to 48 px;
2. chips shrink to their 44 px floor;
3. the primary date truncates.

**Classes:**

| Element | Classes |
| --- | --- |
| `ROW_META` | `relative flex h-4 flex-wrap items-center gap-x-1 overflow-hidden whitespace-nowrap text-xs` |
| `ROW_HEAD` (new, `rowLayout.ts`) | `flex min-w-0 items-center gap-1 overflow-hidden` |
| primary date badge (`<DateBadges part="head">`) | `rounded px-1 text-xs <colour> min-w-0 shrink truncate` |
| context chip | unchanged: `min-w-[2.75rem] shrink-[100] truncate rounded bg-gray-200 px-1 text-center text-xs` |
| `+N` | unchanged: `relative shrink-0 rounded bg-gray-200 px-1 text-xs` |
| `ROW_STATUS` (new, `rowLayout.ts`; wraps `<StatusBadge>`) | `min-w-0 grow basis-[3rem] max-w-max truncate empty:hidden` |
| Engage project chip | `max-w-[8rem] shrink-0 truncate rounded bg-blue-100 px-1 text-xs` |
| secondary date badges (`<DateBadges part="tail">`) | `rounded px-1 text-xs <colour> shrink-0` |
| `ROW_YIELD` | **removed** |

**Notes on the classes:**
- **`empty:hidden`.** `StatusBadge` returns `null` for most statuses. An empty
  wrapper would otherwise take a gap and a line slot; `display: none` removes
  it from layout.
- **`max-w-max`.** It stops the status growing past its content, so a short
  `someday` leaves no blank.
- **`gap-x-1`, not `gap-1`.** There is no row gap.
- **`h-4`** is `1rem`, which is `text-xs`'s line height. The meta line is now
  16 px by declaration, not by content, which hardens the 60 px arithmetic.
- **`+N` inside `ROW_HEAD`.** `ROW_HEAD` is `overflow-hidden`, and `+N` stays
  `relative`, so its `sr-only` list stays contained. `ROW_META` stays
  `relative` (R2.1).

**The `DateBadges` API.** `DateBadges({ row, today, duplicateCount, part = 'all' })`,
with `part?: 'head' | 'tail' | 'all'`.
- No mode renders a container element: it returns bare badge spans as a
  fragment, or `null`.
- `'head'` is the first badge: the deferral if the row is deferred, otherwise
  the occurrence.
- `'tail'` is the rest. `'all'` is both, in order — head classes on the first,
  tail classes on the rest.
- `'all'` exists so the M10 tests, and any consumer that isn't a row, keep
  working unchanged.

**The rows:**
- **Engage:** `ROW_META` > [`ROW_HEAD` > (`DateBadges part="head"`,
  `ContextChips max={1}`)], `ROW_STATUS` > `StatusBadge`, the project chip (when
  the row has a project), `DateBadges part="tail"`.
- **Project:** the same, with `max={2}` and no project chip.

**The sliver criterion, which M-25 uses.**
- **Definition.** No visible meta-line item — `+N` excluded — has a visible
  width *w* with **0 < *w* < 16 px**.
- **How *w* is measured.** It is the item's border box, clipped by every
  `overflow: hidden` ancestor up to and including `ROW_META`. An item whose top
  is at or below a clipping ancestor's bottom (a wrapped, hidden line) has
  *w* = 0.
- **What counts as a meta-line item:** every date badge, every chip, the status
  wrapper and the project chip.
- **The threshold** matches the coordinator's 16 px.
- **By construction the product does better:**
  - tail items render at their natural width, the status at 48 px or more, and
    chips at 44 px or more;
  - the primary date is at least 48 px at every tested width. Its worst case is
    a pending one-off at 360 px.

### R3.5 Tests

The implementer writes these.

**Existing tests that change:**
1. **`engagePendingBadgeShowsForAnOfflineContextEdit`**
   (`engage/EngageEdit.test.tsx`) — the only test anywhere that pins
   `synced`.
   - Its first assertion, `await within(row).findByText('synced')`, becomes:
     once the row renders and after `settle()`,
     `within(row).queryByText('synced')` and `within(row).queryByText('pending')`
     are both `null`.
   - The rest is unchanged: Save, then `findByText('pending')`.
2. **`engageRowTitleTruncatesAndMetaLineNeverWraps`** (`EngageEdit.test.tsx`):
   - **`+N`'s parent** was `ROW_META`. It is now the `ROW_HEAD` span, which is
     `ROW_META`'s `firstElementChild`, with `className === ROW_HEAD`.
   - **The `span.whitespace-nowrap` container assertions are removed** — there
     is no container. Instead: the primary date badge is inside `ROW_HEAD` and
     has `min-w-0`, `shrink` and `truncate`.
   - **Status wrapper:** `min-w-0` / `shrink-[10000]` / `truncate` become
     `className === ROW_STATUS`.
   - **Project chip:** `min-w-0` / `shrink-[10000]` become: has
     `max-w-[8rem]`, `shrink-0` and `truncate` and not `min-w-0`; it is a direct
     child of `ROW_META`; and its `previousElementSibling` is the status wrapper.
   - `metaLine.className === ROW_META` stays, against the constant's new value.
   - **The name stays:** the visible line still never wraps. The second flex
     line is the drop mechanism, and is never visible.
3. **`projectRowTitleTruncatesAndMetaLineNeverWraps`** (`ProjectEdit.test.tsx`):
   the same two structural changes — `+N`'s parent is `ROW_HEAD`, and the
   container assertions become "the primary badge is inside `ROW_HEAD`".
4. **`dateBadgesNeverWrap`** (`dates/DateBadges.test.tsx`) is **deleted**. The
   no-wrap container it tests no longer exists. It is replaced by
   `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges` (below).
5. **`bothRowsUseTheSharedRowLayout`** (`App.test.tsx`):
   - literal pins: `ROW_META` takes its new string;
     `ROW_HEAD === 'flex min-w-0 items-center gap-1 overflow-hidden'`;
     `ROW_STATUS === 'min-w-0 grow basis-[3rem] max-w-max truncate empty:hidden'`;
   - the `ROW_YIELD` pin and its import go;
   - the names required inside both rows' import braces become `ROW_LINE`,
     `ROW_MAIN`, `ROW_TITLE`, `ROW_META`, `ROW_HEAD` and `ROW_STATUS`;
   - new: `rowLayoutSource` does not contain `ROW_YIELD`.

**Must pass unmodified:**
- the M10 `DateBadges` tests (`oneOffBadgeReadsOnDate`,
  `recurringBadgeKeepsTheBareChipBesideRepeats`, `oneOffAtMidnightRendersDateOnly`
  and `noOverdueOrDueBadgeAnywhere`), which render the default `part="all"`;
- `chipsHonourTheCapAndKeepAReadableFloor`,
  `chipsCapAtTwoWithAnAccessibleOverflow` and
  `projectRowChipsFollowASaveWithTheRowLineUnchanged`;
- every §7 case not listed above.

**New cases:**

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `engageSyncedRowShowsNoStatusWord` | `engage/EngageEdit.test.tsx` | X seeded with 3 contexts and no outbox entry; render, then `settle()` | X's listitem contains no `synced` and no `pending`. `ROW_LINE`'s element children are exactly [the checkbox wrapper, the `ROW_MAIN` div, `edit`, `dates`]. No element in the row has `text-green-600`. The row's only `.sr-only` is inside the `+2` span |
| `engagePendingRowShowsPendingBeforeTheExpanders` | same | X has an `item` outbox entry; Y has only an `item_context` entry for one of its links; Z has none | X and Y each show `pending`: a `SPAN` whose class is exactly `shrink-0 text-xs text-amber-600`, whose parent is `ROW_LINE`, and whose `nextElementSibling` is the `Edit <title>` button. Z shows no word |
| `engagePendingToSyncedRemovesTheWordAndKeepsTheRowLine` | same | X pending (an `item` entry). Record the `<li>`'s and `ROW_LINE`'s `className`, and `edit`'s and `dates`' `className`. Delete X's outbox entry, as a push's compare-and-clear does | `pending` disappears (`waitFor`), and no `synced` appears. The `<li>` and `ROW_LINE` `className`s are byte-identical. `ROW_LINE` has exactly 4 element children, and its last two are `edit` then `dates`, with unchanged `className`s |
| `engageMetaLineIsAProtectedHeadAndADroppableTail` | same | Engage → Waiting: X is `waiting_for` (who `Alex`), recurring weekly, with a second open instance seeded (duplicate count 2), in project `Kitchen`, with 3 contexts | `ROW_META`'s element children, in order: the `ROW_HEAD` span; the `ROW_STATUS` span containing `waiting · Alex`; the `Kitchen` chip; the `Repeats …` badge; the `Repeating: 2 open — keep one` badge. `ROW_HEAD`'s children, in order: the occurrence badge (no `On ` prefix, class ending `min-w-0 shrink truncate`), one chip, then `+2`. Each tail date badge has `shrink-0` and neither `truncate` nor `min-w-0` |
| `engageStatusWrapperIsEmptyWithoutAStatus` | same | a `next_action` row in project `Kitchen` | The `ROW_STATUS` span exists, has **zero** child nodes and carries `empty:hidden`, and its `nextElementSibling` is the project chip. jsdom has no CSS; M-25 verifies it takes no space |
| `projectMetaLineIsAProtectedHeadAndADroppableTail` | `project/ProjectEdit.test.tsx` | a project row: `waiting_for` (who `Alex`), recurring weekly, 4 contexts | `ROW_META`'s children, in order: `ROW_HEAD` (the occurrence badge, `@a`, `@b`, `+2`); `ROW_STATUS` (`waiting · Alex`); the repeat badge (`shrink-0`). There is no project chip on a project row |
| `projectRowsHaveNoSyncWord` | same | render the §7.9 fixture | No `synced` and no `pending` text anywhere in the project detail's rows (the scope pin) |
| `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges` | `dates/DateBadges.test.tsx` | a deferred, recurring row with `duplicateCount={2}` | `part="head"` renders exactly one element, the `Deferred until …` badge, with no wrapper (`container.firstElementChild` is the badge itself) and class `rounded px-1 text-xs bg-blue-100 text-blue-800 min-w-0 shrink truncate`. `part="tail"` renders the occurrence, repeat and duplicate badges in that order, each ending `shrink-0` and containing neither `truncate` nor `min-w-0`. The default `part` renders all four, in order. A row with exactly one badge renders `null` for `tail`. Every badge keeps the `^rounded px-1 text-xs ` prefix |
| `captureStripStillShowsSyncedAndPending` | `ItemList.test.tsx` | a captured item with an outbox entry; then the entry is deleted | It reads `pending` (class includes `text-amber-600`), then `synced` (`text-green-600`). This pins the R3.1 scope boundary |

jsdom pins structure only. The give-way order, the absence of slivers, and
pending → synced moving nothing are decided by M-25.

### R3.6 M-25 — the new lines

The implementer copies these into `docs/operations.md`'s M-25 row.

**Rows.** Keep the R2 set:
- 4 contexts, no dates;
- 4 contexts with the one-off `On Tue 15 Sep, 2pm`;
- weekly, with 4 contexts;
- `waiting_for` with a 200-character who, a project and 5 contexts.

Add:
- a next action in a project, with 4 contexts — the empty status wrapper beside
  a project chip;
- the one-off and weekly rows in a **pending** state: go offline, edit a
  context, measure; go online, let the row sync, measure again.

The duplicate-count row still needs two devices completing offline, so it stays
a hand check.

**FAIL on any of:**
- anything R2 fails on: sideways overflow; a `+N` not fully inside its meta
  line; a visible chip narrower than 44 px; a closed row that isn't 60 px (61
  with the divider); a Save that moves any row;
- any Engage row showing `synced`;
- a synced Engage row showing any status word;
- a pending row not showing `pending`;
- a **sliver**: any meta-line item, `+N` excluded, with 0 < visible width
  < 16 px (definition in R3.4);
- the pending → synced transition moving any row's top or height, or any `edit`
  or `dates` button's x, by more than 0.5 px;
- the project next-action row's status wrapper taking any width — proof that
  `empty:hidden` made it into the build;
- **expected fits missing on synced rows**, each with at least 15 px of margin
  in the arithmetic below:
  - the one-off's `On Tue 15 Sep, 2pm` not in full at 390 or 412 px;
  - `Sat 12 Sep` not in full on the weekly row at any width.

**WARN — expected, so record it but don't block:**
- the one-off's date truncated at 360 px synced, about 15 px short
  ("On Tue 15 Sep, 2…");
- the chip at its floor on the one-off row at 360 px, and short of full at
  390 px;
- any date truncated on a pending row — at 360 px pending, the date box is
  about 48 px ("On Tu…", "Sat 1…");
- the secondary date badges (repeat rule, duplicate count) absent from Engage
  rows at all three widths, and absent from project rows wherever they don't
  fit;
- the status truncated (still at least 48 px), or the project chip absent, on
  narrow waiting rows.

**The arithmetic.** Roboto natural widths (`text-xs`, `px-1`):

| Label | Width |
| --- | --- |
| `On Tue 15 Sep, 2pm` | 115 px |
| `Sat 12 Sep` | 66 px |
| `Repeats every week on Sat` | 150 px |
| `Repeating: 2 open — keep one` | 168 px |
| `@computer` | 71 px |
| `+3` | 22 px |
| `Kitchen` | 49 px |
| `synced` (bare) | 38 px |
| `pending` (bare) | 44 px |

Gaps inside `ROW_META` and `ROW_HEAD` are 4 px.

- **The Engage meta line:**
  - synced: 128/158/180 (`6ea3585`) + 46 (the word 38 + gap 8) =
    **174/204/226 px**;
  - pending: 174/204/226 − 52 (the word 44 + gap 8) = **122/152/174 px**.
- **One-off, one chip, `+3`.** The head needs 115 + 4 + 44 + 4 + 22 = **189 px**
  with the chip at its floor, and 115 + 4 + 71 + 4 + 22 = **216 px** with the
  chip in full.
  - 360 px: 174 < 189, so the date gets 174 − 74 = 100 px (truncated — WARN).
  - 390 px: 204 ≥ 189, so the date is in full; the chip gets 204 − 145 = 59 px
    (WARN).
  - 412 px: 226 ≥ 216, so the date and the chip are both in full.
  - **So yes:** with one chip plus `+3`, the one-off shows in full at 390 and
    412 px, and truncates at 360 px.
- **Weekly.** The head is 66 + 4 + 71 + 4 + 22 = 167 ≤ 174, so `Sat 12 Sep` and
  `@computer` are in full at all three widths. The repeat badge would need
  167 + 4 + 150 = 321 px, so it drops at all three.
- **Waiting** (5 contexts, a 200-character who, `Kitchen`). The head is
  71 + 4 + 22 = 97 px; the tail needs the status's 48 + 4 + 49 = 101 px.
  - 360 px: 174 − 97 − 4 = 73 px, so the status shows alone, truncated.
  - 390 px: 103 px, so the status gets 50 px and `Kitchen` 49 px.
  - 412 px: 125 px, so the status gets 72 px, plus `Kitchen`.
- The harness measured every figure above to within 1 px. The coordinator's
  font measured 2 px wider than the Roboto replica on `6ea3585`, which is why
  every FAIL-level fit carries at least 15 px of margin.

### R3.7 What R3 supersedes, and what it keeps

**Superseded:**
- R2.1's `ROW_META` string;
- `ROW_YIELD`;
- the `DateBadges` container and its per-badge shrink classes;
- the tail order (date badges before status and project);
- "every chip and `+N` are direct children of `ROW_META`" — they are now in
  `ROW_HEAD`;
- R2.1's observed WARN list for dated Engage rows.

**Kept:** the per-screen chip cap, the 44 px floor, `+N` as
`relative shrink-0`, `ROW_META` as `relative`, the 60 px arithmetic, and "jsdom
pins structure; M-25 decides".

**DOX follow-up after implementation.** The final DOX pass must correct:
- the closeout's "row-width question open for the user after M11" (root
  `DOX.md`);
- the accepted-WARN text in `web/src/ui/DOX.md`, `web/DOX.md` and R2.1;
- the one-line-row section, for the head/tail structure, the removed
  `ROW_YIELD`, and Engage's sync word.

## R4 — a repeat marker, and the chip shrink factor that keeps the date whole

**Decided by the user:** *"Add a ↻ marker: a small repeat icon beside the date
on repeating rows, always visible; the full rule stays in the dates panel."*

Under R3, the repeat badge needs about 321 px, so it drops cleanly from every
phone-width row. A repeating task then shows its date with no sign that it
repeats.

R4 adds the marker. Measuring it exposed a defect already present in R3 as built
(`f3260de`), and R4 fixes that as well. It stays inside M11 and 1.5.0.

**Method.** The same harness as R3: the real built stylesheet in headless
Chromium with Roboto. It now compares each date badge's rendered width with its
own unconstrained width to three decimals, and takes screenshots.

### R4.1 The marker: element and accessibility

**An inline SVG, not the U+21BB glyph.** Roboto's Latin subset has no U+21BB.
A fallback font would then decide the glyph's width and look, and on some
devices its emoji-style presentation. An SVG gives a deterministic
16 × 16 px box. The paths are Lucide's `rotate-cw` (ISC licence).

```tsx
<span role="img" aria-label={label} className={marker}>
  <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor"
       strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"
       aria-hidden="true" focusable="false">
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </svg>
</span>
```

**The class string (`marker`):**
- normal: `inline-flex h-4 w-4 shrink-0 items-center justify-center text-gray-600`;
- duplicated series (R4.2): the same, with `text-amber-700` instead of
  `text-gray-600`.

**Contrast.** Against white, gray-600 is about 7.6:1 and amber-700 about 5:1,
both above the 3:1 non-text floor; gray-600 holds on a focused `bg-gray-100`
row as well. `text-gray-400` stays banned.

**The accessible name carries the rule:** `label = 'Repeats ' + describeRule(rrule)`,
for example "Repeats every week on Monday". The visible row has lost the rule,
so a screen-reader user gets it without opening the panel.
- **No `title` attribute.** Beside an `aria-label`, `title` becomes the
  accessible description, and the rule would be read twice. A desktop user reads
  the rule in the `dates` panel; that is the accepted cost.
- **No `sr-only` text**, so there is no absolutely positioned box, and
  `ROW_HEAD` (which is not positioned) has nothing to leak.
- **Not a control:** no tab stop, no handler, no button role. It is display,
  like the chips. The row body is never a control.

**Where it lives.** Inside `DateBadges.tsx`, as internal JSX — nothing new is
exported, per the react-refresh rule.
- It renders as the **first** element of `part="head"`, and of `part="all"`,
  whenever `row.rrule !== null`.
- `part="tail"` never renders it.
- `DateBadges` already imports `describeRule`.
- Both rows already put `<DateBadges part="head">` inside `ROW_HEAD`, so
  **neither row changes**.

### R4.2 Which rows

- **Every row with `rrule !== null`**, in calendar (`FREQ=…`) and completion
  (`AFTER=…`) mode alike. That includes a deferred repeating row, where the
  marker precedes "Deferred until …", and a completed repeating row in a
  project's "completed" block.
- **No marker** on a one-off (`rrule === null`, "On …"). The same holds for a
  row that *was* recurring (`series_id` kept, `rrule` cleared), even when it has
  a duplicate count. That row keeps only the tail's duplicate badge: rare, and
  accepted.
- **The duplicate-count case.**
  - When `duplicateCount > 1` and the row has a rule, the marker turns amber —
    the duplicate badge's own colour.
  - Its name becomes `Repeats <rule> — N open, keep one`.
  - Why: the 168 px duplicate badge drops from every phone-width row under R3,
    and this is the only signal of it left on a phone.
  - Colour is not the only carrier. The name states it, and the tail badge still
    shows it wherever it fits.

### R4.3 Screens

**Engage and project rows** — the only consumers of `DateBadges`. Both get the
marker through `part="head"`, with no row edit.

### R4.4 Placement, sizing — and the sub-pixel defect it exposed

**Placement and size.**
- The marker is `ROW_HEAD`'s **first child**, immediately before the primary
  date. Markers therefore line up in a column at the start of every meta line,
  whatever the date's length.
- It is `shrink-0` with a declared 16 px box, so its visible width is exactly
  **16 px** in every measured row, width and state. It meets the 16 px sliver
  rule (which fails 0 < *w* < 16) and is **not** an exception to it.
- It cannot be clipped. It is the head's first item, and the head's minimum is
  16 + 4 + 0 + 4 + 44 + 4 + 22 = 94 px, below the narrowest line of 122 px (a
  pending row at 360 px).

**The defect.** Flex shrinking is proportional, and `text-overflow: ellipsis`
fires on **any** overflow. With the date at `shrink` (factor 1) and the chip at
`shrink-[100]`, the date gives up a fraction of a pixel whenever the chip
absorbs a deficit. So it truncates while the chip is still above its floor.
Measured on R3's classes:
- the weekly row at 360 px with the marker: 65.875 of 66 px, drawn "Sat 12 S…";
- **the one-off at 390 px, with no marker — R3 as built:** 114.797 of 115 px,
  drawn "On Tue 15 Sep, 2p…". This breaks R3.6's FAIL line "`On Tue 15 Sep, 2pm`
  in full at 390".

An integer `scrollWidth`/`clientWidth` comparison cannot see this. The ellipsis
is visible in the screenshots.

**The fix: the chip's shrink factor goes from `shrink-[100]` to
`shrink-[100000]`.** The chip class becomes
`min-w-[2.75rem] shrink-[100000] truncate rounded bg-gray-200 px-1 text-center text-xs`.
- The date's share of any deficit is then below (the date's width ÷ 100000).
  For any date up to 150 px, that is at most 0.0015 px, which is under a layout
  unit (1/64 px in Chromium and WebKit, 1/60 px in Gecko). It resolves to zero.
- Measured: every date is whole wherever a chip can still give. A date truncates
  only once every chip in its head is at the 44 px floor — the R2/R3 give-way
  contract, now exact.
- **Rejected: a date factor of `shrink-[0.001]`.** Per the flexbox spec, when
  the remaining flex factors sum to less than 1, only that fraction of the
  deficit is distributed. Once the chip is at its floor the date barely shrinks
  (96.969 of 97 px), and the head overflows and clips `+N`.

### R4.5 The head arithmetic

Roboto, measured with R4's classes. The meta line is 174/204/226 px synced and
122/152/174 px pending. The marker plus its gap is 20 px. The chip has 27 px of
slack (71 → 44).

| Row (date width) | Head at full width | 360 px | 390 px | 412 px |
| --- | --- | --- | --- | --- |
| Weekly `Sat 12 Sep` (66) | 16+4+66+4+71+4+22 = **187** | deficit 13 ≤ 27: chip 58, **date full** | full | full |
| Weekly, pending | — | chip 44, date 28 (`Sa…`) | chip 44, date 58 | chip 58, date full |
| Repeat with a time `Tue 15 Sep, 2pm` (97) | 218 (191 at the floor) | chip 44, date 80 | **date full**, chip 57 | all full |
| Completion mode `Mon 14 Sep` (72) | 193 | chip 52, date full | full | full |
| Long repeat `Fri 25 Dec, 11:30pm` (116) | 237 | date 80 | date 110 | date full, chip 60 |
| Deferred repeat `Deferred until 2026-10-01` (145) | 266 | date 80 | date 110 | date 132 |
| One-off `On Tue 15 Sep, 2pm` (115), no marker | 216 | date 100 | **date full** (R3 as built: 114.797) | full |

**So:**
- **"Sat 12 Sep" still fits in full at every width, synced, with the chip giving
  way to 58 px at 360.** That leaves 14 px of margin above the chip floor —
  R3's 34 px, less the marker's 20.
- **The one-off is in full at 390 and 412 px only with the R4.4 fix.**

### R4.6 Tests

**Existing tests that change:**
1. **`dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges`**
   (`dates/DateBadges.test.tsx`). Its row is recurring (deferred, weekly, and a
   duplicate count of 2), so:
   - `part="head"` now renders **two** elements: children[0] is the marker
     (`role="img"`, amber); children[1] is the `Deferred until …` badge, with
     its class literal unchanged;
   - the default `part` renders five children: the marker first, then the four
     badges (the text-content list compares `children.slice(1)`);
   - the one-badge `part="tail"` → `null` check is unchanged.
2. **`engageMetaLineIsAProtectedHeadAndADroppableTail`**
   (`engage/EngageEdit.test.tsx`). Its row is recurring with a duplicate count
   of 2.
   - `headChildren` becomes [marker, the occurrence badge, `@a`, `+2`], length 4
     (was 3), and every index shifts by one.
   - New: the marker has `role="img"`, contains `text-amber-700`, and its
     accessible name ends `— 2 open, keep one`.
3. **`projectMetaLineIsAProtectedHeadAndADroppableTail`**
   (`project/ProjectEdit.test.tsx`). The row is recurring, so the marker is
   `headChildren[0]` and the indices shift. New: the marker is gray, and its name
   is `Repeats ` + the rule's `describeRule` text.

**Must pass unmodified:**
- the M10 `DateBadges` tests. `noOverdueOrDueBadgeAnywhere` uses one-offs only,
  and `recurringBadgeKeepsTheBareChipBesideRepeats` queries by text; the marker
  has no text and no `.rounded` class;
- `chipsHonourTheCapAndKeepAReadableFloor` — no test pins `shrink-[100]`;
- `bothRowsUseTheSharedRowLayout`, because `rowLayout.ts` is untouched;
- every R3 case not listed above.

**New cases:**

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` | `dates/DateBadges.test.tsx` | (a) `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO` at `2026-03-09T14:00`; (b) `AFTER=14;UNIT=DAY`; (c) a deferred row with rule (a); (d) a one-off; (e) `rrule: null`, `series_id` set, `duplicateCount={2}` | (a)–(c): `part="head"` children are [the marker, the primary badge], and `getByRole('img', { name: 'Repeats ' + describeRule(rule) })` resolves. (c)'s primary badge is `Deferred until …`. (d) and (e): no `role="img"` in any `part`. `part="tail"` never contains the marker |
| `repeatMarkerIsANamedImageAndNotAControl` | same | rule (a), `part="head"` | The class is exactly `inline-flex h-4 w-4 shrink-0 items-center justify-center text-gray-600`. Empty text content. No `title`, no `tabindex`, and no role other than `img`. Exactly one `svg` child, with `aria-hidden="true"` and `focusable="false"`. No `.sr-only` descendant. A source scan of `DateBadges.tsx` finds no `on[A-Z]\w*=` |
| `repeatMarkerTurnsAmberAndNamesTheDuplicate` | same | rule (a) with `duplicateCount` 2, then 1, then undefined | With 2: the class has `text-amber-700` and not `text-gray-600`, and the name is `Repeats every week on Monday — 2 open, keep one`. With 1 and with undefined: gray, and the plain name |
| `engageRepeatingRowShowsTheMarkerBeforeTheDate` | `engage/EngageEdit.test.tsx` | Next: a weekly row W with 3 contexts, and a one-off row O | W's `ROW_HEAD` children are [`img` named `Repeats every week on …`, the occurrence badge, the chip, `+2`]. O's `ROW_HEAD` contains no `role="img"` |
| `projectRepeatingRowShowsTheMarkerBeforeTheDate` | `project/ProjectEdit.test.tsx` | an open weekly row, and a `done` weekly row in "completed" | Both heads start with the named `img`, and the done row's marker is inert (no control) |
| `chipShrinkFactorKeepsTheDateWholeUntilTheFloor` | `item/ContextChips.test.tsx` | 5 contexts, `max={2}` | Every chip's class contains `shrink-[100000]` and not `shrink-[100] `. jsdom cannot measure a sub-pixel ellipsis, so the literal is the pin and M-25 decides |

### R4.7 M-25 — the new lines

The implementer copies these into `docs/operations.md` M-25, with the R3 lines.

**Rows.** Add:
- a completion-mode repeating row with 4 contexts;
- a repeating row with a time (`Tue 15 Sep, 2pm`) and 4 contexts;
- a completed repeating row in a project.

**The definition of "in full", now normative.** A badge is in full when its
rendered width is at least its natural (unconstrained) width minus 0.01 px — no
ellipsis painted. Integer `scrollWidth`/`clientWidth` comparisons miss a 0.2 px
truncation and must not be used. Every R3 "in full" line uses this definition.

**FAIL on any of:**
- a repeating row (`rrule` set) without the marker at 360, 390 or 412 px,
  synced or pending, on Engage or a project;
- a marker whose visible width is not exactly 16 px (±0.5), or that is not
  `ROW_HEAD`'s first child;
- a marker on a non-repeating row;
- **a date badge truncated while any chip in the same head is above its 44 px
  floor.** This is the direct check for the R4.4 defect;
- the R3 fit lines, restated with the marker and the definition above:
  - `On Tue 15 Sep, 2pm` in full at 390 and 412 px;
  - `Sat 12 Sep` in full on the weekly row at every width, synced — 14 px of
    chip slack at 360;
- everything else R3.6 fails on: the sliver rule (the marker passes it),
  overflow, `+N`, the 44 px floor, 60/61 px rows, and pending → synced moving
  nothing.

**WARN — expected, so record it but don't block:**
- a repeating date with a time truncated at 360 px, and possibly at 390 px in a
  font wider than Roboto (it clears by under 1 px);
- the weekly chip at 58 px at 360;
- the completion-mode row's chip at 52 px at 360;
- a deferred repeating row's `Deferred until …` truncated at every phone width;
- pending repeating rows: the date about 28 px at 360 ("Sa…") and about 58 px
  at 390.

### R4.8 What R4 supersedes

- R2.1's and R3.4's chip class: `shrink-[100]` becomes `shrink-[100000]`.
- R3.4's give-way wording ("chips shrink to their floor, then the date
  truncates") is now exact; before, it held only to within a pixel.
- R3.5's three head assertions (above).
- R3.6's "in full" lines, which gain the sub-pixel definition.
- **R3 as built (`f3260de`) fails R3.6's one-off-at-390 line by 0.2 px.** R4.4
  is its fix.

**DOX follow-up after implementation, in addition to R3.7's:**
- record the marker (element, name, amber duplicate, which rows);
- record the chip factor, with the sub-pixel lesson: proportional shrink plus
  `text-overflow: ellipsis`, and why a flex factor below 1 is wrong;
- record the sub-pixel "in full" definition.

### R4.9 As built, reviewed and measured

**Built:**
- R3 in `f3260de` (701 web tests);
- R4 in `b9b3069` (707 web tests, gate green).

The source matches R3.4 and R4.1–R4.4 exactly.

**Test review: PASS.**
- Every R3 and R4 named case is present under its exact name.
- `dateBadgesNeverWrap` was deleted, as R3.5 specified.
- `bothRowsUseTheSharedRowLayout` changed only as R3.5 specified.
- Unmodified, as required: the M10 `DateBadges` tests,
  `chipsHonourTheCapAndKeepAReadableFloor`, and the capture-path tests.
- **Mutations — every one caught.** The implementer's own proofs, plus 19 of
  the architect's:
  - the pending word after the expanders;
  - `empty:hidden` dropped;
  - the project chip without `shrink-0`;
  - the marker's name without the rule;
  - the amber dropped;
  - the tail order reversed;
  - `h-4` dropped;
  - `ROW_HEAD` without `overflow-hidden`;
  - the project row's tail removed;
  - the head rendering every badge;
  - the marker in the tail;
  - the marker after the date, in `head` and in `all`;
  - a `title` on the marker;
  - `aria-hidden` dropped;
  - completion-mode rules excluded;
  - a duplicate threshold of >0;
  - the capture strip losing `synced`;
  - the head date made `shrink-0`.
- **Two notes, neither blocking:**
  - `projectRepeatingRowShowsTheMarkerBeforeTheDate` asserts the marker's role,
    not its name;
  - `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` asserts first position only
    in its deferred case.

  Both outcomes are pinned elsewhere: five tests catch the name-without-rule
  mutation, and six catch the marker-after-date mutation.

**M-25: PASS on `b9b3069`.**
- **Set-up:** headless Chromium with phone emulation, a fresh database, 360,
  390 and 412 px.
- **Rows:**
  - A: 4 contexts, no dates;
  - B: 4 contexts, one-off `On Wed 16 Sep, 2pm`;
  - C: weekly, 4 contexts, later 5;
  - D: `waiting_for` with a 200-character who, project `Kitchen`, 5 contexts;
  - E: a completion-mode repeat, 4 contexts;
  - F: weekly with a time, `Mon 14 Sep, 2pm`, 4 contexts;
  - G: weekly, 1 context, in `Kitchen`, completed in the project view — so the
    project holds both the completed repeat and the minted next instance.
- **Screens:** Engage Next (closed, with an Edit panel open, after a Save, and
  pending), Engage Waiting, and the `Kitchen` project with its completed section
  open.
- **Every FAIL line was clear:**
  - no sideways overflow (layout = content = device width);
  - every `+N` fully inside;
  - every chip at least 44 px;
  - every closed row 60/61 px;
  - no sliver under 16 px;
  - no `synced` on Engage;
  - the empty `ROW_STATUS` taking 0 px;
  - a Save that adds a context moved no row;
  - offline edit → `pending` → online → synced moved no row and no `edit`
    button (≤ 0.5 px);
  - the marker exactly 16 px and `ROW_HEAD`'s first child on every repeating
    row (C, E, F, and both G rows, the completed one included), and absent on A,
    B and D;
  - no date cut while a chip in its head is above the floor (sub-pixel: an
    unconstrained clone's width against the rendered width, 0.01 px tolerance);
  - B's date in full at 390 and 412 px, and C's date in full at every width,
    synced.
- **WARNs, as predicted:**
  - at 360 px, chips below full width — C at 54 px, E at 52 px, and F and B at
    the 44 px floor;
  - F's `Mon 14 Sep, 2pm` and B's `On Wed 16 Sep, 2pm` truncated at 360 px;
  - F's and B's chips truncated at 390 px, with F's date in full there despite
    under 1 px of predicted margin;
  - dates on pending rows at 360 px.
- **No page errors.**
- **The R3 build (`f3260de`) failed the same upgraded script** on exactly what
  R4 fixes: no marker on the weekly row at any width, and at 390 px B's date
  "not in full" and "cut while a chip is above its floor". The earlier integer
  width check had passed it.
- **The visual check:** the markers line up in a column; the completed repeat
  shows its struck-through title and its marker; every date is in full at
  412 px.
- **One cosmetic quirk, not new in M11:** on the keyboard-focused row, the gray
  date pill blends into the gray row highlight.
- **Not covered by the script:** the duplicate-count row, which needs two
  devices completing offline. It stays a hand check.

---

**The decision, up front.**

- **One row-local Edit panel** — title, note and contexts, with one Save —
  mounted from a new `edit` expander on every Engage row and from a new
  `Edit: title, note, contexts…` entry in the project row's `⋯` menu. Dates
  keep their own existing panel.
- **Every change is staged in the panel and written only on Save**, as **one
  `applyLocal`** through one new entry point, `editItem(itemId, { title?,
  note?, contexts? })`.
- **Save writes only what the user changed.**
  - A context-only edit writes **link rows only** and never touches the item
    row, so it cannot collide with another device's completion.
  - An untouched title and note write **no item row**.
- **Both screens get one fixed-height row:**
  - a one-line truncated title over a one-line, never-wrapping meta line;
  - context chips capped at two plus `+N`;
  - so a Save that changes the title or the chips cannot change any row's
    height.

**Scope facts, stated so they are not re-derived.** Client-only, like M4, M7 and
M8:
- No Go production file, no migration, no `internal/domain` rule.
- No wire change, no Dexie `db.version()` bump, no server endpoint.
- No `KEYMAP` change, no new port pair.
- One new `mutate.ts` export (`editItem`); `linkContext` and `unlinkContext`
  become one-line wrappers over it.
- One new `queries.ts` export (`pendingItemIds`).
- One new pure helper in `keys.ts` (`isControl`).
- One new grouping folder, `ui/item/`.
- The only Go change is test cases in `internal/api/`.

---

## 1. What is already true — verified at `753549d`

| Claim | Where | Verified |
| --- | --- | --- |
| Contexts are set only in Clarify | `ui/clarify/OrganizePanel.tsx`, `Clarify.tsx::commitOrganize` | Yes. The `n` branch uses **one** transaction; the delegate branch loops `linkContext`, **N** transactions. |
| Title/note are edited only in Clarify L1 | `Clarify.tsx:139-158` (`flushEdit` → `updateItemText`) | Yes. Live fields are flushed before any L1 verb; a failed flush blocks the verb and shows a `role="alert"`. |
| `updateItemText(id, { title?, note? })` is a field edit | `mutate.ts:546` → `validate.ts::checkItemText` | Yes. Only present fields are validated. The title is required and at most 500 scalars; it is stored canonical (Go-space trim + NUL strip) and a blank title throws. The note is at most 100 000 scalars, is **never trimmed**, and is stored verbatim. A note-only patch on a legacy over-long-title row succeeds. |
| `linkContext` never un-tombstones | `mutate.ts:1026` | Yes. A live link makes it a no-op; otherwise it writes a **new** row with a **new** UUIDv7. |
| `unlinkContext` has no UI caller | `mutate.ts:1045` | Yes. It tombstones only the **first** live link for a pair. |
| The mint copies what the source row holds **at completion time** | `mutate.ts:398-453` (`mintOps`) | Yes. It copies `title` (via `ellipsize`), `note`, `project_id`, `sort_key`, `delegated_to`, `rrule`, `series_id`, the advanced occurrence, and the defer offset. It also copies every **live** link, with new ids. The Go harness's `completeInstance` mirrors this. |
| **Engage and project titles do *not* truncate today** | `ActionList.tsx:130-149`, `ActionRow.tsx:63-86` | **Finding.** Both rows are `flex flex-wrap` with a `flex-1 text-base` title and no `truncate`, so a long title or a crowded badge set wraps and the row grows past 60 px. `web/src/ui/DOX.md` says every row title must truncate, and only `ItemList` does. Editable titles and project chips make this worse; §2.9 fixes it. |
| `DateBadges` wraps internally | `DateBadges.tsx:106` (`flex flex-wrap gap-1`) | Yes. Its only consumers are `ActionList` and `ActionRow`. |
| Engage's `pending` badge counts only `item` outbox entries | `ActionList.tsx:65-72` | Yes. |
| Project panel state is owned by `ProjectDetail` | `ProjectDetail.tsx:95` | Yes. `openRow: { id, panel }` allows one panel list-wide. |
| The M7 menu pins are presence-only | `ProjectActionKinds.test.tsx:29-102` | Yes. Adding a menu entry breaks none of them. |
| The key-verb pins press keys with **no button focused** | `EngageSafeCompletion.test.tsx:113`, `ProjectSafeCompletion.test.tsx:149`, `Engage.test.tsx:99`, `GlobalKeys.test.tsx:565-712` | Yes. The §2.7 guard cannot change their outcome. |
| Lost tombstones for title edits are already pinned | `TestConvergeDeleteBeatsEdit` / `TestConvergeEditBeatsDelete` | Yes, in both orders. They must keep passing. |

**Server side: nothing to change** — see §3.

---

## 2. Decisions

### 2.1 One Edit panel covering title, note and contexts; dates stay separate

**Decision: a single row-local panel, `ui/item/InlineItemEditor.tsx`.** It holds
a title field, a note field and the context picker, with one Save and one
Cancel. Where it opens:
- **Engage:** a new `edit` expander beside the existing `dates` one.
- **Project view:** a `⋯` menu entry, `Edit: title, note, contexts…`.

The context picker is extracted from the organize panel into
`ui/item/ContextPicker.tsx`, and Clarify uses it too.

Why one panel rather than an `edit` panel plus a `contexts` panel:
- **Phone width.** The Engage row already carries a checkbox, the title, the
  badges, `pending` and `dates`. With §2.9's one-line row, a third word-button
  would squeeze the title to a few characters on a 360 px screen. One `edit`
  button costs about what the draft's `contexts` button did.
- **One question, one Save.** Title, note and contexts together answer "what is
  this task and where does it apply". Dates answer "when" and already have
  their own panel, which M8 pins as holding only dates
  (`engageEllipsisStillOpensOnlyTheDateEditor`). Folding dates in would repeal
  that pin and the M10 "one control owns the when fact" layout.
- **Combining does not blur the sync semantics.** A single `editItem` call
  writes an item op **only** when the title or note actually changed, and link
  ops **only** for touched contexts. A context-only Save is therefore exactly
  the link-only write the first draft had (§2.2).

**Tradeoff:** a user who only wants to retag scrolls past two text fields. They
are short: a one-line title and a three-row note. Accepted, because the
alternative is a third button on every row.

`ui/item/` is a **grouping folder with no DOX.md**, on the same terms as
`ui/dates/`. It holds:
- `InlineItemEditor.tsx`
- `ContextPicker.tsx`
- `ContextChips.tsx`, the inert chip strip both rows render
- `rowLayout.ts`, the shared row class strings, with zero imports

The picker's toggle chips become `min-h-[2.75rem]` (44 px) thumb targets. That
change is also visible in Clarify's organize panel, deliberately.

### 2.2 Save model — staged, explicit Save, **one** transaction, changed-only

**Decision: everything is staged; Save writes once; Cancel writes nothing.**

- **Title and note** are seeded from the row **once, at mount**. The panel sends
  a field only when its value differs from that seed. `editItem` then drops
  any field whose canonical value equals the value **stored now**. So a
  trailing space added and removed, or a pull that already produced the same
  text, writes no item row.
- **Contexts** are a per-context intent map, `touched: Map<contextId,
  boolean>`.
  - A chip renders pressed as `touched.has(c) ? touched.get(c) :
    liveLinked.has(c)`, so an **untouched chip follows the live truth**,
    including a pull that lands while the panel is open.
  - Save sends `add` = the contexts touched on and `remove` = the contexts
    touched off.
  - `editItem` is idempotent per context: an add for a context that is already
    live, or a remove for one that is not, produces no op.
- **One `applyLocal`.** The item op (if any) and every link op of one Save go in
  one transaction: all-or-nothing, a fresh HLC per op, one outbox entry per
  row.
- **No ops, no transaction.** An untouched Save, a toggle on-then-off, or a
  title retyped to the same text opens no transaction, stamps no HLC and
  enqueues nothing.

**What each kind of Save writes, and why it matters for sync:**

| Save contains | Rows written | Consequence under per-entity LWW |
| --- | --- | --- |
| Contexts only | link rows only | Cannot collide with anything on the item row. A retag on A never undoes B's completion (`TestConvergeContextOnlyEditNeverReopensACompletion`). |
| Title and/or note only | the item row only | **Whole-row LWW** with any other item-row write on another device: a completion, a dates edit, a delegate. The higher HLC wins the whole row. That is the system's existing rule, already pinned for delegate-versus-complete. Pinned for title in both orders (§6 E44). |
| Both | the item row + link rows, one transaction | Each half behaves as above; the link rows are independent of the item row. |

**Why not Clarify's live-field-and-flush model.** Clarify flushes because one
item is on screen and every way out of it is a verb that can flush first. A
list row has no single exit: the checkbox, other rows, the other panel, `j`/`k`
and scrolling away all leave it. Live fields would either write on every blur
(N transactions per edit, and the lost-control problem in a filtered list) or
need a flush hook in every one of those paths. An explicit Save is the
row-local precedent (`InlineDateEditor`, `WaitingPanel`).

**Why changed-only rather than "write what the form holds".** Writing all fields
would:
- re-stamp the item row on a context-only edit, turning a link-only change into
  a whole-row LWW contender;
- overwrite a title another device changed while the panel was open;
- tombstone a context another device added.

That is the M10 rule — an untouched control writes nothing — applied to every
field.

**No undo** for any of it. Undo stays scoped to completion and item deletion.
An edit takes an explicit open, change and Save, loses no item, and its
inverse is the same panel. Those are the grounds M8 used to leave `w`/`s` out.

### 2.3 Inline context creation — yes, unchanged semantics

**Decision: the panel creates a context inline, exactly as the organize panel
does.** `Create “@x”` calls `createContext` immediately and marks the new id
touched-on; the link is written on Save.

Cancel after Create leaves the new context unused but in place. Clarify's Skip
already does the same.

The picker's "already exists?" check uses the canonical `trimSpace`, not
`String.prototype.trim`. This fixes a pre-existing path to a duplicate
`@home` + `U+0085`.

### 2.4 The Engage filter interaction

**Decision: nothing is written until Save, so an open panel never changes list
membership.** On Save the row leaves the list if it no longer matches the
context filter; the panel closes in the same handler. There is no undo bar, no
notice and no sticky row.

- **Mid-edit nothing moves.** `engageList` reads committed rows only.
- **At Save, one discrete change.** The panel collapses and the row goes if it
  no longer matches. Rows below move up in one commit — the same shift a Saved
  future defer date already produces on Engage → Next. No control is orphaned:
  the only one in play, Save, belonged to the row that left.
- **A title or note edit never changes membership or order.** No Engage list
  sorts or filters on either: `next` sorts on `(occurrence_date, created_at,
  id)`, `scheduled` on `(defer ?? occurrence day, occurrence_date, created_at,
  id)`, and `waiting`/`someday` on `(created_at, id)`. A project's actions sort
  on `sort_key`. A retitled row stays exactly where it was.
- **A row that leaves because of a pull** unmounts together with its panel;
  nothing is written. `expanded` is cleared when its id is no longer in
  `rows`, so a returning row does not reappear with a panel open.
- **Rejected: keeping a filtered-out row visible until the filter changes.**
  That would be a second read path beside `queries.ts`, and the list would
  disagree with its own filter.

### 2.5 Which rows get the panel, and done rows

**Decision:**
- **Engage:** every row in all four lists.
- **Project view:** every open row (`next_action`, `waiting_for`, `someday`).
- **Not on a `done` row.** Its `⋯` menu stays exactly *Reopen as next action*
  + *Delete* (the M7 rule, pinned), and that applies to title and note as well
  as contexts. Editing a completed task's wording is rare and reversible:
  *Reopen* first.
- **Chips do render on done rows.** They are inert display (§2.9).

`editItem` itself is status-agnostic but requires a **live** item.

### 2.6 Keyboard

**Decision: no new key and no `KEYMAP` change** (`keymapIsUnchangedByM11`).

- **Reaching the panel.** Engage: Tab to the row's `edit` button, then Enter or
  Space. Project view: `⋯` → the `Edit…` entry. Inside the panel, Tab order
  is title → note → context filter → chips → Create → Save → Cancel.
- **The panel does not take focus on open.** Autofocusing the title would raise
  the phone's soft keyboard over the chips on every retag. Tapping a field
  focuses it.
- **Enter in the title field saves** (a single-line field, like
  `WaitingPanel`'s). It is ignored while an IME composition is active
  (`e.nativeEvent.isComposing`), so confirming a composed character never
  saves.
- **Enter in the note field inserts a newline** (it is a `<textarea>`).
- **Enter in the context filter is inert**, as in Clarify today.
- The panel is **not** a `<form>`. A form would make Enter in the filter input
  submit.
- **While any panel field has focus**, `isTyping()` is true, so every Engage
  and project verb and every global key (`g`-chords, `/`, `?`) is suppressed.
  `Esc` only blurs the field and keeps the typed text; a second `Esc` reaches
  the screen, which binds nothing to it. **Cancel is the only close.** A
  documented `Esc` would do nothing with no panel open, and
  `documentedScreenKeysAllHaveAnEffect` would fail.
- **With focus on a panel button** (chip, Create, Save or Cancel), Enter and
  Space activate that button and never a screen verb: that is the §2.7 fix.
  Letter verbs still fire with a button focused, exactly as they do today with
  a `⋯`-menu button focused (§6 E25).

### 2.7 The Enter/Space fix — **decided: ships in M11, own commit**

**The bug, pre-existing:**
- **Engage** (`ActionList.tsx:80-97`) guards only `isTyping`. So Enter on
  *any* focused button calls `preventDefault()`, which cancels the button's
  own activation, and completes the highlighted row. `/` then Enter completes
  a task. Enter on a focused `dates` button or date-panel Save does the same.
- **Project view** (`ProjectDetail.tsx:195-201`): Enter on a focused button
  promotes the highlighted row, and Space completes it.

The new panel is mostly buttons, so without the fix Enter on a chip in Engage
would complete the task and discard the edit.

**The fix:**
- `keys.ts` gains `isControl(el)`, pure and zero-import. It is true for a
  `button`, a `summary`, an `a[href]`, or an element whose `role` is one of
  `button`, `tab`, `checkbox`, `radio`, `switch`, `menuitem`, `option` or
  `link`.
- `ActionList` returns early on Enter when `isControl(document.activeElement)`.
- `ProjectDetail` does the same for Enter and Space.
- Letter verbs are unchanged, and `KEYMAP` is unchanged.

**The user approved this for M11 as its own commit (§9, commit 1).**

### 2.8 The Engage `pending` badge must see a pending edit

A context-only edit writes only link rows, so the badge would read `synced`
while the change sits unpushed. **`queries.pendingItemIds()`** returns the item
ids with an `item` outbox entry, plus the `item_id` of every link row with an
`item_context` entry, pending tombstones included. `ActionList` uses it in
place of its inline `db.outbox` query, which also moves that read into the one
read module. A title or note edit already shows `pending`, because it writes
an `item` entry.

### 2.9 Context chips on project rows — **decided: yes** — and one row layout for both screens

> **Superseded in part by R2.1.** The one-line row, the 60 px arithmetic and the
> meta-line order below stand. What changed: the clip model ("anything past the
> right edge is clipped") became a give-way order in which `+N` never shrinks;
> the chip cap became one on Engage and two in a project; `ROW_META` gained
> `relative`; `ROW_YIELD` is new; and `DateBadges`' container shrinks.

**Chips.** Project rows render the same inert context chips as Engage rows,
through one presentational component, `ui/item/ContextChips.tsx`:
- It renders `<span>`s only: no role, no handler, no tab stop.
- Chips are **sorted by name, then id**. Link order is creation order, so
  sorting keeps a chip's position stable when another is added, and makes both
  screens and both devices agree.
- It shows **at most two** chips, then `+N` with the hidden names in a `sr-only`
  span ("and 3 more: @a, @b, @c").
- `ProjectDetail` gains one `useLiveQuery(() => contextsForItems(ids))` over
  every action, completed ones included, and passes each row its list.

**The layout.** Adding chips to the project row, and making titles editable up
to 500 scalars, would make row height depend on content under today's
`flex-wrap` row. Both screens therefore move to **one fixed row line**, whose
class strings are shared from `ui/item/rowLayout.ts` (zero imports):

```
<li class="py-2 …focus/leader classes…">
  <div class={ROW_LINE}>            flex min-h-[2.75rem] items-center gap-2
    [checkbox wrapper 44×44]
    <div class={ROW_MAIN}>          flex min-w-0 flex-1 flex-col
      <span class={ROW_TITLE}>      block truncate text-base   (line 1, 24 px)
      <div class={ROW_META}>        flex items-center gap-1 overflow-hidden whitespace-nowrap text-xs (line 2, 16 px)
    </div>
    …trailing controls, each shrink-0…
  </div>
  …panel (dates / edit / menu / who), below the line, only when open…
</li>
```

- **The height is constant by construction.** 24 px + 16 px = 40 px fits inside
  the 44 px line set by the checkbox. With `py-2`, every closed row is **60 px**
  whatever its title length or chip count. That is also the height the shared
  `UndoBar` is sized to. The rule the undo contract has always stated —
  "every title must truncate to one line" — becomes **true** for Engage and the
  project view.
- **The meta line never wraps.** Items keep their natural width and anything
  past the right edge is clipped, so the most important items go first:
  - **Engage:** `DateBadges`, `ContextChips`, `StatusBadge`, the project chip
    (itself `max-w-[8rem] truncate`);
  - **Project row:** `DateBadges`, `ContextChips`, `StatusBadge`.

  The two variable-length badges go last because they are the ones that can be
  long: a `waiting · <who>` up to 200 scalars, and a project title.
- **`DateBadges`' container changes** from `flex flex-wrap gap-1` to
  `flex shrink-0 gap-1 whitespace-nowrap`. Its only two consumers are these
  rows. The badge spans' own classes are unchanged, so the M10 badge pins hold.
- **The full title stays reachable.** The title span carries
  `title={item.title}` for a desktop hover, and the Edit panel shows it in
  full.
- **A Save that re-renders the row cannot move it.** A retitle changes only the
  truncated text. A retag changes only what is inside the clipped meta line.
  The row line's classes are identical before and after. jsdom cannot measure
  layout (1.4.1 shipped a shift with a green suite), so this is also a
  **measured** check in headless Chromium and on the phone (M-25).
- **Trailing controls:**
  - **Engage:** `pending`/`synced`, then `edit`, then `dates`. `edit` uses
    `dates`' class string exactly.
  - **Project:** `⋯`, unchanged.

**Tradeoff:** a crowded row shows fewer chips and badges at a glance than the
old wrapping row did, and never more than two chips. Accepted: a row that
changes height when you edit it is the bug class this app has already fixed
three times, and the full detail is one tap away in the panel.

### 2.10 Two error surfaces that do not follow the rule M11 copies

`InlineDateEditor`'s and `WaitingPanel`'s error `<p>` lack `role="alert"`,
which the M9 contract requires. Both gain it. M11's panel uses it from the
start.

### 2.11 Recurring items — what the edit carries forward

**What minting copies (verified, `mintOps`):** the source's `title` (via
`ellipsize`), `note`, and every **live** link, **as they are at the moment of
completion**.

**Decision: that is the right behaviour, and M11 keeps it unchanged.** For a
repeating task, the title, note and contexts describe the series ("Water the
plants", "@home"). A correction made on the current instance should carry into
the next, and it does, because the completion reads the corrected row.

- **No series-wide edit.** Editing an instance does not rewrite siblings that
  were already minted, or earlier done instances. That would be a multi-row
  write and would raise "which instances?" — cut (§11).
- **Editing the newly minted instance** changes only that instance.
- **Two devices, offline** (§6 E32–E34), deterministic and identical on both
  mirrors:
  - **A context-only edit on A while B completes the same instance.** The next
    instance keeps B's pre-edit contexts. **Accepted by the user at review.**
  - **A title or note edit on A while B completes the same instance.** This is
    whole-row LWW on the instance.
    - If A's edit is later, the instance comes back open with A's text, and B's
      minted successor also exists. That makes two open instances, which the
      existing duplicate-series badge flags; one tap on Delete resolves it.
    - If B's completion is later, A's text is lost and the successor has the old
      text.

    This is not new: a *dates* edit racing a completion behaves identically
    today, and delegate-versus-complete is already pinned. M11 pins the title
    case in both orders.

### 2.12 An open Edit panel protects its own row from completion

A completion unmounts the row (Engage) or collapses it into "N completed" (the
project view), taking any typed title or note with it.

**Decision: while a row's Edit panel is open:**
- its completion checkbox is `disabled`;
- that row is skipped by the screen's completion keys: Engage's Enter and the
  project view's Space;
- other rows are unaffected, and so is the `dates` panel.

This is the one accidental path that turns unsaved text into a vanished row.
Save or Cancel re-enables the checkbox.

The other ways to leave an open panel are deliberate navigation and discard
the staged edit, as Cancel does:
- opening the other panel or another row's panel;
- `j`/`k` in the project view;
- `w`, which replaces the panel with the who panel;
- deleting the row with `#`, which is undoable, although the undo restores the
  row and not the unsaved text.

Accepted and named (§6 E25). Making every verb dirty-aware would repeal M7's
"no handler needs to know the panel exists" for a case that needs a deliberate
keystroke.

---

## 3. Server side: nothing — verified

- **A title or note edit** is an ordinary item-row write, with whole-row LWW on
  `updated_at`. `validateChange` already bounds the title as stored and the
  note by length. M9 made the client never accept what the server rejects, and
  `editItem` goes through the same `checkItemText` and `assertStorable`.
- **A context edit** is ordinary `item_contexts` rows: a new row per add and a
  tombstone per remove. `applyItemContext` (`sync_apply.go:376`) applies:
  - per-row LWW;
  - the pair rule — two live links for one pair keep the lower id live
    (`:388-404`);
  - the `liveNameWinnerFor` redirect for a deleted-or-recreated context
    (`:382`, `:436`);
  - and `checkParents` accepts a tombstoned parent.
- **`Apply` never cascades**, and the cursor is unchanged: every written row
  gets its own `server_seq`. There is no new kind, column, endpoint or page
  shape. Restore recovery is unchanged.
- The REST item and link endpoints are untouched and unused by the client.

**A `.go` production or `.sql` edit in M11's name means the design drifted.**
The Go additions are test cases plus one test-only harness helper.

---

## 4. File by file — signatures, not code

### 4.1 `web/src/db/mutate.ts`

```ts
// NEW. The ONE entry point behind the row Edit panel. Every field is optional
// and present only when the user changed it; contexts carry only the ids the
// user touched — never a replacement set.
export interface ContextChange {
  add: string[]    // link these (a live link already there is left alone)
  remove: string[] // unlink these (EVERY live link for the pair is tombstoned)
}
export interface ItemEdit {
  title?: string
  note?: string
  contexts?: ContextChange
}
export async function editItem(itemId: string, edit: ItemEdit): Promise<void>

// CHANGED to one-line wrappers (one implementation of link/unlink — the M7
// clarifyDelegate → delegateItem precedent):
export async function linkContext(itemId: string, contextId: string): Promise<void>
//   = editItem(itemId, { contexts: { add: [contextId], remove: [] } })
export async function unlinkContext(itemId: string, contextId: string): Promise<void>
//   = editItem(itemId, { contexts: { add: [], remove: [contextId] } })
```

`editItem`, in order. Every validation and every read happens **before** the
transaction opens.

1. **Validate the text.** `checkItemText({ title, note })` on the present
   fields; it throws on a blank or over-long title or an over-long note. Also
   **throw** when an id appears in both `contexts.add` and `contexts.remove`.
   Either way: zero writes.
2. **Throw** if `db.items.get(itemId)` is missing or `live !== 1`. Zero writes.
3. **Item op.** Keep each present text field only if its canonical value (the
   title from `checkItemText`, the note verbatim) differs from the stored
   value. If any field remains, emit **one** op:
   `{ kind: 'item', id: itemId, set: { title?, note? } }`.
4. **Context ops.**
   - Read the item's live links once, via `[live+item_id]`.
   - **Removes** (deduped): tombstone **every** live link whose `context_id` is
     in `remove`.
   - **Adds** (deduped): skip an id that already has a live link; drop an id
     whose context is missing or tombstoned (`db.contexts.bulkGet`); for each
     remaining id, emit a new link op with a fresh `uuidv7()`.
5. **No ops → return.** No `ensureClock`, no transaction, no `scheduleSync`.
6. **Otherwise one `applyLocal`:** the item op first, then removes, then adds.
   A context-only edit emits **no item op**.

It adds no transaction site, no `clock.now()`, no `meta.hlc` write and no
`upsertOutboxEntry` call: `everyMutationGoesThroughWriteOp`'s counts stay
1 / 2 / 1 / 2.

**Wrapper consequences**, both strictly safer:
- `linkContext` on a dead item now throws instead of writing an orphan link.
- `unlinkContext` tombstones every live duplicate, not just the first.

`linkContextIsIdempotentAndNeverUnTombstones` must pass unmodified.

**Unchanged, explicitly:**
- `updateItemText` (Clarify's path, same validator);
- `clarifyToNextAction`'s inline link ops;
- `mintOps`;
- `deleteItem`, `deleteContext` and `undoDelete`;
- Clarify's delegate branch.

### 4.2 `web/src/db/queries.ts`

```ts
// NEW. Item ids with ANY unpushed change: an `item` outbox entry, or an
// `item_context` outbox entry whose mirror link row names the item (a pending
// tombstone included). An `item_context` entry whose link row is absent
// contributes nothing and does not throw.
export async function pendingItemIds(): Promise<Set<string>>
```

### 4.3 `web/src/ui/keys.ts`

```ts
// NEW, pure, zero imports. True when focus is on an element that handles its
// own Enter/Space; a screen verb bound to Enter or Space yields to it (§2.7).
// Text fields are isTyping's, not this.
export function isControl(el: Element | null): boolean
```

### 4.4 `web/src/ui/item/rowLayout.ts` — NEW, zero imports

> **Superseded in part by R2.1:** `ROW_META` gained `relative`, and `ROW_YIELD`
> (`min-w-0 shrink-[10000] truncate`) was added.

```ts
export const ROW_LINE = 'flex min-h-[2.75rem] items-center gap-2'
export const ROW_MAIN = 'flex min-w-0 flex-1 flex-col'
export const ROW_TITLE = 'block truncate text-base'
export const ROW_META = 'flex items-center gap-1 overflow-hidden whitespace-nowrap text-xs'
```

It is a module, not a component, for the same react-refresh reason as
`whenSeed.ts`.

### 4.5 `web/src/ui/item/ContextChips.tsx` — NEW, presentational

> **Superseded by R2.1:**
> - The signature is `ContextChips({ contexts, max }: { contexts: ContextRow[]; max: 1 | 2 })`,
>   with Engage `max={1}` and the project view `max={2}`.
> - Every chip is `min-w-[2.75rem] shrink-[100] truncate rounded bg-gray-200 px-1 text-center text-xs`.
> - `+N` is `relative shrink-0 rounded bg-gray-200 px-1 text-xs`.
> - There is no wrapper element.

```ts
export function ContextChips({ contexts }: { contexts: ContextRow[] }): JSX.Element | null
```

- Sorted by `(name.localeCompare, id)`; at most 2 chips, then a `+N` span
  holding a `sr-only` list of the hidden names.
- Every chip is `rounded bg-gray-200 px-1 text-xs shrink-0`.
- No hooks, no Dexie, no handlers.

### 4.6 `web/src/ui/item/ContextPicker.tsx` — NEW (extracted from `OrganizePanel`)

```ts
export interface ContextPickerProps {
  inputId: string
  inputRef?: React.Ref<HTMLInputElement>
  selected: ReadonlySet<string>
  onToggle: (contextId: string) => void
  onCreated: (contextId: string) => void
}
export function ContextPicker(props: ContextPickerProps): JSX.Element
```

- A visible label, `Contexts`, and an input at `text-base`.
- The chips are `liveContexts()`, filtered by a case-insensitive match on
  `trimSpace(query)`. Each is a `<button type="button" aria-pressed>` named by
  the context name, at `min-h-[2.75rem]`.
- `Create “<trimSpace(query)>”` appears only when `!isBlank(query)` and no
  context matches case-insensitively after `trimSpace`.
- A Create failure shows its message in a `role="alert"` and keeps the query.
- **Its only write is `createContext`.**

### 4.7 `web/src/ui/item/InlineItemEditor.tsx` — NEW

```ts
interface InlineItemEditorProps { item: ItemRow; onClose: () => void }
export function InlineItemEditor(props: InlineItemEditorProps): JSX.Element
```

- **Frame:** `<div role="group" aria-label={`Editing ${seedTitle}`}>`, with the
  same frame classes as `InlineDateEditor`.
- **Title:** `<label>Title</label>` with an `<input>` at `text-base`. Enter
  (not composing) saves.
- **Note:** `<label>Note</label>` with a `<textarea rows={3}>` at `text-base`.
- **Contexts:** a `<ContextPicker>`.
- **Save and Cancel**, and a save error in a `role="alert"`.

State:
- `seedTitle` and `seedNote` are captured once, via the `useState`
  initialiser.
- `title` and `note` hold the typed values.
- `touched: Map<string, boolean>` holds context intents.
- `liveLinked` comes from `useLiveQuery(() => contextsForItems([item.id]))`
  and is never seeded once.

Save:
- builds `ItemEdit` from `title !== seedTitle`, `note !== seedNote` and
  `touched`;
- runs `try { await editItem(...); onClose() }`;
- on `catch`: shows the alert, keeps every field and every toggle, and keeps
  the panel open.

**No `autoFocus`, no `<form>`, no `db` import, no transaction.**

### 4.8 `web/src/ui/clarify/OrganizePanel.tsx`

- The contexts block becomes `<ContextPicker inputId="organize-contexts"
  inputRef={ctxRef} selected={new Set(selCtx)} onToggle={toggle}
  onCreated={id => setSelCtx(s => [...s, id])} />`.
- The `liveContexts` and `createContext` imports go.
- The add-only selection semantics, the `c` key and everything else are
  unchanged.

### 4.9 `web/src/ui/engage/ActionList.tsx`

- **Row markup.** The `<li>` loses `flex flex-wrap`. Its content is the §2.9
  row line from `rowLayout.ts`:
  - main column: the title span (`title={r.title}`), with a meta line of
    `DateBadges`, `ContextChips`, `StatusBadge`, then the project chip at
    `max-w-[8rem] truncate`;
  - trailing controls: `pending`/`synced`, then `edit`, then `dates`.
- **The panel** renders below the row line.
- **`edit` button:** visible text `edit`, `aria-label={`Edit ${r.title}`}`,
  `dates`' class string.
- **`expanded`** becomes `{ id, panel: 'dates' | 'edit' } | null`, and is
  cleared when its id leaves `rows`.
- **Completion:** the checkbox is `disabled` while `expanded` is
  `{ id: r.id, panel: 'edit' }`. The Enter handler returns early when
  `isControl(activeElement)`, and skips a row whose Edit panel is open.
- **`pending`** comes from `pendingItemIds()`.

### 4.10 `web/src/ui/project/ActionRow.tsx`

- **New prop:** `contexts: ContextRow[]`.
- **Row markup:** the same §2.9 row line. The meta line is `DateBadges`,
  `ContextChips`, `StatusBadge`; the done row keeps `text-gray-500
  line-through` on the title.
- **`RowPanel`** becomes `'menu' | 'dates' | 'waiting' | 'edit'`.
- **Menu entry** `Edit: title, note, contexts…` on `!done` rows, after
  `Dates: defer, when…` and before `Delete`.
- **The panel** renders only when `panel === 'edit' && !done`, and its close
  returns to `'menu'`.
- **Completion:** the checkbox is `disabled` when `panel === 'edit'`.
- **Errors:** `WaitingPanel`'s error gets `role="alert"`.

### 4.11 `web/src/ui/project/ProjectDetail.tsx`

- A `contextsForItems(actions.map(id))` live query supplies each
  `<ActionRow contexts>`.
- Enter and Space return early on `isControl(activeElement)`.
- Space skips a `target` whose `openRow` is `{ id: target.id, panel: 'edit' }`.

### 4.12 `web/src/ui/dates/DateBadges.tsx` and `InlineDateEditor.tsx`

> **Superseded in part by R2.1:**
> - The container is `flex min-w-0 shrink gap-1 overflow-hidden whitespace-nowrap`.
> - The first badge gets ` min-w-0 shrink truncate`, and each later badge
>   ` min-w-0 shrink-[100] truncate`, both appended after the M10 classes.

- `DateBadges`' container becomes `flex shrink-0 gap-1 whitespace-nowrap`; the
  badge spans are unchanged.
- `InlineDateEditor`'s error gets `role="alert"`.

### 4.13 Capture-latency budget

- `App.tsx`, `Capture.tsx`, `main.tsx`, `ItemList.tsx`, `TabBar` and
  `GlobalKeys` are **untouched**.
- `ui/item/` is imported only from the lazy `clarify/`, `engage/` and
  `project/` screens.
- `keys.ts` is already static and zero-import, so `isControl` is the only
  entry-chunk addition.
- The first-commit pins pass unmodified, and M-7 is **not** re-run.

---

## 5. The UI, concretely

**Engage row** (closed, always 60 px):

```
[☐]  Email Alex about the quote for the kitchen reno…      synced  [edit] [dates]
     On Tue 10 Mar, 2pm  @errands @phone +1  waiting · Alex  [Kitchen re…]
```

**Project row** (closed, always 60 px):

```
[☐]  Order the tiles…                                                  [⋯]
     Deferred until Mon 16 Mar  @errands  someday
```

**The Edit panel** (below the row line; the same panel on both screens):

```
Title  [ Email Alex about the quote for the kitchen reno                 ]
Note   [ He asked for the three options by Friday.                        ]
       [                                                                  ]
Contexts
       [ Filter or create a context…                                      ]
       ( @errands ✓ ) ( @home ) ( @phone ✓ ) ( Create “@x” )   ← ≥44 px
       <role=alert> …if Create or Save failed </alert>
       [ Save ] [ Cancel ]
```

While it is open, that row's checkbox is disabled.

- **Engage:** Save and Cancel close the panel.
- **Project view:** Save and Cancel return to the `⋯` menu.

**Project `⋯` menu:**
- open rows: *Move up*/*Move down* (next action only), *Make it the next
  action*, *Waiting for…*, *Someday*, *Dates: defer, when…*, **Edit: title,
  note, contexts…**, *Delete*;
- done rows: *Reopen as next action*, *Delete*.

**Lifecycle:** no state-machine change. An edit never writes `status`,
`completed_at`, `sort_key`, `project_id`, `delegated_to` or any date, so the
leader, the stalled flag, the list membership (except §2.4's filter) and every
order are untouched.

---

## 6. Edge cases, named

**Staging and the write**

- **E1 — toggle on then off, then Save.** No op, no transaction.
- **E2 — Save with nothing changed.** Zero writes; the panel closes.
- **E3 — Cancel.** Zero writes, apart from any context the user explicitly
  created (§2.3).
- **E4 — re-adding a context the item once had.** A **new** row with a **new**
  id; the old tombstone is untouched.
- **E5 — a transient duplicate live pair.** A remove tombstones both; an add
  writes nothing.
- **E6 — adding a context a pull deleted.** Its chip vanishes and the add is
  dropped.
- **E7 — removing a link a pull already tombstoned.** No-op.
- **E8 — a pull changes an untouched context.** The chip follows the pull;
  Save does not write it.
- **E9 — a pull changes the title or note while the panel is open.**
  - The field keeps what the user saw (the seed).
  - If the user never touched it, Save does not send it and the pulled text
    survives.
  - If they did, their text is sent at a fresh HLC and wins, which is their
    intent.
- **E10 — the item vanishes while the panel is open.** The row and panel
  unmount and nothing is written. If Save races it, `editItem` throws
  not-found and the alert shows.
- **E11 — all-or-nothing.** A title validation failure writes **no link
  either**, and a throw on the k-th op aborts the whole Save.
- **E12 — a title re-typed to the same text, or padded with Go-space.**
  `editItem` elides it; no item row is written.
- **E13 — the note is verbatim.** Adding a trailing space is a real change and
  is written; the note is never trimmed.
- **E14 — a legacy row whose title is over 500 scalars** (pre-M9).
  - Untouched: a note-only or context-only Save succeeds.
  - Touched: the user must bring it within 500 or see the alert.

**Row layout**

- **E15 — a 500-scalar title** renders on one line with an ellipsis. The full
  text is in the panel and in the span's `title`.
- **E16 — five contexts** render two chips plus `+3`, sorted by name, with the
  names in `sr-only`.
- **E17 — a long `waiting · <who>` or project title** is clipped at the meta
  line's right edge. They are ordered last for that reason, and the project
  chip is capped at `max-w-[8rem] truncate`.
- **E18 — row height is constant (60 px closed)** whatever the title length,
  chip count or badges. A Save that changes them moves **no row** (measured,
  M-25).
- **E19 — an open panel makes its `<li>` taller.** That is user-initiated, as
  with `dates` today, and the row collapses on Save or Cancel.

**Engage filtering and order**

- **E20 — filtered by `@home`, the user removes `@home`.** The row stays while
  editing and leaves on Save, in the same commit that closes the panel.
- **E20a — filtered by `@home` OR `@errands`**, and the row keeps `@errands`:
  it stays.
- **E21 — unfiltered lists and the project view.** An edit never changes
  membership.
- **E22 — a title or note edit never reorders any list**, nor changes any
  project's leader or order.
- **E23 — a panel whose row left the list** is closed and does not reopen when
  the row returns.

**Completion versus an open panel**

- **E24 — while a row's Edit panel is open**, its checkbox is disabled and the
  screen's completion key skips it.
- **E25 — deliberate exits discard staged edits**, as Cancel does:
  - opening another panel or another row's panel;
  - project `j`/`k`;
  - project `w`, which replaces the panel with the who panel;
  - project `#`, which deletes the row (undoable, restoring the row but not the
    unsaved text);
  - a row going `done` via a pull — the project panel stops rendering on a
    `done` row.

  Accepted.

**Keyboard**

- **E26 — Enter by field.**
  - In the title field it saves, but never while composing.
  - In the note field it adds a newline.
  - In the context filter it does nothing.
- **E27 — while any panel field has focus**, screen verbs and global keys are
  silent. `Esc` blurs and keeps the text.
- **E28 — Enter or Space on a focused chip, Create, Save or Cancel** activates
  that control, never a screen verb (§2.7).
- **E29 — the pre-existing bug is fixed.** `/` then Enter on Engage completes
  nothing, and Enter on a focused `dates` button opens the date editor.

**Recurrence**

- **E30 — edit, then complete, on one device.** The minted instance carries the
  new title (elided), the new note and the new contexts.
- **E31 — siblings are not rewritten.** Already-minted open instances of the
  series keep their own text and contexts.
- **E32 — a context-only edit on A while B completes the instance.** The next
  instance has the old contexts; A's retag lands on the done instance.
  **Accepted by the user.**
- **E33 — a title or note edit on A while B completes the instance.**
  Whole-row LWW on the instance:
  - if A's edit is later: the instance is open with A's text, and B's successor
    exists too — two open instances, badged;
  - if B's completion is later: A's text is lost.

  Pinned in both orders (§2.11).
- **E34 — both devices complete the instance after A edited it.** The known
  two-instance race: A's successor carries A's edits and B's carries the old
  values. It is badged, and one Delete fixes it.

**Sync and convergence**

- **E35 — two devices retag one item offline.** A per-context merge: both adds
  survive, and the shared removal converges to tombstoned.
- **E36 — two devices add the same context.** The server keeps the lower id
  live; each mirror may show the context twice for one sync cycle.
- **E37 — unlink on A versus undo-delete restoring the same link on B.** One
  row, LWW. A tombstone is **ordered, not privileged**; pinned in both orders.
- **E38 — a retag on A versus B deleting the item.** A's new link stays live
  under a tombstoned item. That is invisible, harmless, and correct if the item
  is ever restored.
- **E39 — a link to a context another device deleted.** It stays live and
  renders nothing. If that context was recreated under the same name,
  `liveNameWinnerFor` repoints the link.
- **E40 — an inline create racing a same-name create.** The existing
  name-collision rule applies.
- **E41 — a new context and its link in different push batches.**
  `missing_parent`, then a retry; the outbox `seq` pushes the context first.
- **E42 — a pull between `editItem`'s reads and its write** can leave a
  duplicate live pair (as E36). The server's pair rule resolves it.
- **E43 — a title edit on one device and a retag on the other.** Both survive:
  they are different rows.
- **E44 — a title edit versus a completion on a non-recurring item.**
  Whole-row LWW, the later wins: either the item reopens with the new title,
  or the completion stands and the title edit is lost. It is the same
  mechanism as delegate-versus-complete, and is pinned in both orders.
- **E45 — a context-only edit never reopens a completion**, because it wrote no
  item row.
- **E46 — a title edit versus a delete.** The existing lost-tombstone pair
  (`TestConvergeDeleteBeatsEdit` / `…EditBeatsDelete`) covers it.

**Validation (M9 parity)**

- **E47 — a bad title or note.**
  - A blank title (by the canonical rule, including a lone `U+0085`) gives
    "title is required".
  - A 501-scalar title gives "title must be at most 500 characters".
  - A 100 001-scalar note gives "note must be at most 100000 characters".

  Each shows `role="alert"`. The typed text and staged toggles are kept, zero
  rows are written, and the panel stays open.
- **E48 — an inline context create that is over-long, blank, or matches an
  existing name after the canonical trim.** It throws, or no Create is offered.

**Surface**

- **E49 — `pending`** shows for a context-only edit too (§2.8).
- **E50 — a live link to a tombstoned context** is neither shown as a chip nor
  written by the panel.
- **E51 — one panel list-wide** on both screens.
- **E52 — the entry chunk** gains `isControl` only.
- **E53 — done rows** show chips and offer no Edit.

---

## 7. Test-case list

The implementer writes these. Every name below is the test's name.

"Zero writes" means:
- no mirror row changed;
- no outbox entry;
- `meta.hlc` unmoved;
- where stated, `vi.spyOn(db,'transaction')` called 0 times.

"One transaction" means that spy was called exactly once, armed just before
the action.

### 7.1 Go domain / 7.2 Go store — **empty, deliberately**

No rule, query, migration or `Apply` change. A new or edited file under
`internal/domain/` or `internal/store/` means the design drifted.

### 7.3 Go API — multi-client convergence (test-only)

**Harness addition** (`sync_convergence_test.go`):
`func (c *fakeClient) UnlinkContext(itemID, contextID string)`. It tombstones
**every** live link in the mirror for the pair, each at its own fresh HLC, and
enqueues each.

The existing helpers are used as they are:
- `CreateLink` for adds;
- `touch` for restores and context deletes;
- `EditItemTitle` and `SetItemFields` (note) for text;
- `setItemStatus` (`clarify_convergence_test.go`) for a plain completion;
- `createRecurringInstance` and `completeInstance`, which re-mints live links.

**Every case also asserts:** `assertMirrorsAgree` and **no unresolved
rejection: both outboxes empty.** (Corrected in R2.2 from "no rejection": a
same-row race's loser legitimately receives a transient `stale`.)

| Name | File | Scenario / starting state | Expected |
| --- | --- | --- | --- |
| `TestConvergeTwoDevicesRetagTheSameItemOffline` | `sync_convergence_test.go` | X with link `LH` (X, `@home`), synced on A and B. Offline: A `UnlinkContext(X,@home)` + `CreateLink(LA,X,@errands)`; B `UnlinkContext(X,@home)` + `CreateLink(LB,X,@phone)`. `reconcile(a,b)` | `LH` tombstoned; `LA` and `LB` live. X's live contexts on each mirror are exactly `{@errands, @phone}` (E35) |
| `TestConvergeTwoDevicesMakeTheSameRetagOffline` | same | Same start; both unlink `@home` and link `@errands` (`LA` on A, `LB` on B) | Exactly one live (X, `@errands`) link everywhere, with id `min(LA, LB)`. The other is tombstoned, and so is `LH` (E36) |
| `TestConvergeUnlinkBeatsAnEarlierRestoreOfTheSameLink` | same | X with `LH`, synced. Offline: B `DeleteItem(X)`, then `RestoreItem(X)` and `touch` `LH` back to live. A `advanceWall(time.Minute)`, then `UnlinkContext(X,@home)` | X live; `LH` **tombstoned** everywhere (E37) |
| `TestConvergeRestoreBeatsAnEarlierUnlinkOfTheSameLink` | same | Same, HLCs swapped | X live; `LH` **live** everywhere. **Mandatory lost-tombstone pair** (E37) |
| `TestConvergeRetagVersusDeleteItem` | same | X with `LH`, synced. Offline: A unlinks `@home` + `CreateLink(LP,X,@phone)`; B `DeleteItem(X)`. Two subtests: `reconcile(a,b)` and `reconcile(b,a)` | Both orders: X tombstoned; `LH` tombstoned; `LP` **live** with `item_id == X`. A's push is `applied` both times (E38) |
| `TestConvergeRetagOntoAContextDeletedElsewhere` | same | X and context `CP` (`@phone`) synced. Offline: A `CreateLink(LP,X,CP)`; B tombstones `CP`. Subtest 1: `reconcile(a,b)`. Subtest 2: B also creates `CP2` named `@phone`; `b.Sync()` **before** `reconcile(a,b)` | Subtest 1: `CP` tombstoned, `LP` live with `context_id == CP`. This is stronger than `TestLostTombstoneOnConcurrentContextDelete`, which asserts only that such a link exists. Subtest 2: `LP.context_id == CP2` everywhere (the `liveNameWinnerFor` path). The A-first recreate order rests on `repointContextLinks` and is not asserted here (E39) |
| `TestConvergeRetagAndTitleEditBothSurvive` | same | X with `LH`, synced. Offline: A unlinks `@home` + links `@phone`; B `EditItemTitle(X,"renamed")` | Title `renamed`. The server's `item\|X` `updated_at` equals B's HLC, because A pushed no item row. `LH` tombstoned; `@phone` live (E43) |
| `TestConvergeContextOnlyEditNeverReopensACompletion` | same | X `next_action` with `LH`, synced. Offline: B `setItemStatus(X,"done")`; then A `advanceWall(time.Minute)` and unlinks `@home` + links `@phone` (A's HLCs later) | X **`done`** everywhere with B's `completed_at` — A wrote no item row. `LH` tombstoned; `@phone` live (E45) |
| `TestConvergeTitleEditBeatsAnEarlierCompletion` | same | X `next_action`, synced. Offline: B completes X; A `advanceWall(time.Minute)` then `EditItemTitle(X,"new")` | X `next_action`, `completed_at` null, title `new` — the whole row, A's (E44) |
| `TestConvergeCompletionBeatsAnEarlierTitleEdit` | same | Same, HLCs swapped | X `done` with the original title; A's title edit is gone (E44) |
| `TestConvergeTitleEditVersusCompleteOfARecurringInstance` | `recurrence_convergence_test.go` | X from `createRecurringInstance(…,"FREQ=WEEKLY;INTERVAL=1;BYDAY=MO","2026-03-09T09:00",…)`, synced. Offline: A `EditItemTitle(X,"new")` + `SetItemFields(X,{note:"n"})`; B `completeInstance(X,"2026-03-09")` → X″. Two subtests: A's HLC later, then B's later | A later: X `next_action` with title `new` and note `n`; X″ live with the **old** title and note; `openInstancesOf(series)` has **2** on both mirrors. B later: X `done` with the old title; X″ has the old title; one open instance (E33) |
| `TestConvergeRetagVersusCompleteOfARecurringInstance` | same | X recurring with `LH`, synced. Offline: A unlinks `@home` + `CreateLink(LP,X,@phone)`; B `completeInstance(X,"2026-03-09")` → X″ | X `done` everywhere; `LH` tombstoned; `LP` live. X″ has **exactly one** live link, to `@home`, and none to `@phone`. The series holds X and X″ only (E32, **accepted by the user**) |
| `TestConvergeTwoDevicesCompleteARecurringTaskAfterOneEdited` | same | X recurring with `LH`, synced. Offline: A edits the title to `new`, the note to `n`, unlinks `@home`, links `@phone`, then `completeInstance(X)` → X′. B `completeInstance(X)` → X″. `reconcile(a,b)` | Exactly **three** items in the series: X `done`, X′ and X″ live `next_action`. X′: title `new`, note `n`, exactly one live link (`@phone`). X″: the old title and note, exactly one live link (`@home`). `openInstancesOf` has **2** on both mirrors. **Mandatory two-devices-complete-the-same-recurring-task case** (E34) |

**Existing cases that must pass unmodified:**
- `TestConvergeSameLinkPairOffline`
- `TestLostTombstoneOnConcurrentContextDelete`
- `TestConvergeDuplicateContextNameOffline`
- `TestConvergeUndoDeleteRestoresTheLinkSet`
- `TestSyncAcceptsARestoredLinkForATombstonedItem`
- `TestConvergeDeleteBeatsEdit` / `TestConvergeEditBeatsDelete` — the
  title-edit lost-tombstone pair
- `TestConvergeConcurrentEditsSameItem`
- `TestConvergeTwoDevicesEditTheSameTitleWithDifferentWhitespace`
- `TestConvergeDelegateVersusCompleteSameAction`
- `TestConvergeTwoDevicesCompleteARecurringTaskAndOneUndoes`
- `TestTwoDevicesCompleteSameRecurringInstance`
- `TestConvergeCursorNeverSkips`
- the M9 title-boundary block

### 7.4 Frontend unit — the write path (`web/src/db/mutate.test.ts`)

**Fixture:** a live `next_action` item `I` with title `Buy milk` and note `n0`;
contexts `A`, `B`, `C`, `D`; live links `LA` (I, A) and `LB` (I, B); `fetch`
stubbed.

| Name | Scenario | Expected |
| --- | --- | --- |
| `editItemWritesContextAddsAndRemovesInOneTransaction` | `editItem('I', { contexts: { add:['C','D'], remove:['A'] } })` | One transaction. `LA` tombstoned; `LB` byte-identical. New live (I, C) and (I, D) rows with fresh ids. Exactly three outbox entries, all `item_context`, and **zero** `item`. `meta.hlc` equals the greatest `updated_at` written. Zero fetches |
| `editItemWritesTitleNoteAndLinksInOneTransaction` | `{ title:'Buy oat milk', note:'n1', contexts:{ add:['C'], remove:[] } }` | One transaction. `I.title === 'Buy oat milk'`, `I.note === 'n1'`, `I.updated_at` fresh. A new (I, C) link. Exactly one `item` and one `item_context` outbox entry |
| `editItemWithNothingToDoOpensNoTransaction` | `{}`; `{contexts:{add:['B'],remove:[]}}` (already live); `{contexts:{add:[],remove:['C']}}`; `{title:'Buy milk'}`; `{note:'n0'}` | After each: transaction spy **0**, zero writes |
| `aContextOnlyEditDoesNotWriteTheItemRow` | `{ contexts:{ add:['C'], remove:['A'] } }` | `I` byte-identical (`updated_at`, `server_seq`, `title`, `note`, `status`, `sort_key`). No `[item+I]` outbox entry |
| `aTextOnlyEditWritesOnlyTheItemRow` | `{ title:'x' }` | Exactly one outbox entry, `[item+I]`. Every link row byte-identical |
| `editItemStoresTheCanonicalTitleAndTheVerbatimNote` | `{ title:'  Buy eggs', note:'  spaced  ' }` | `title === 'Buy eggs'`; `note === '  spaced  '` (E13) |
| `editItemElidesATextFieldEqualToTheStoredValue` | `{ title:'Buy milk ', contexts:{ add:['C'], remove:[] } }` | No item op: `I` byte-identical. Only the (I, C) link is written (E12) |
| `editItemBlankTitleThrowsWithZeroWrites` | `{ title:'', contexts:{ add:['C'], remove:['A'] } }` and `{ title:'' }` | Both reject with `/title is required/`. Zero writes, **no link written either**, transaction spy 0 (E11, E47) |
| `editItemOverlongTitleOrNoteThrowsWithZeroWrites` | `{ title:'x'.repeat(501) }`; `{ note:'x'.repeat(100001) }` | Reject with `/at most 500/` and `/at most 100000/` respectively. Zero writes (E47) |
| `aNoteOnlyEditOnALegacyOverlongTitleSucceeds` | `I` seeded with a 600-scalar title; `{ note:'fixed' }` | Resolves. `note === 'fixed'`; the title byte-identical (E14) |
| `editItemNeverUnTombstones` | `LA` seeded tombstoned; `{ contexts:{ add:['A'], remove:[] } }` | `LA` byte-identical. One new live (I, A) row with id `!== 'LA'` (E4) |
| `editItemRemovesEveryLiveDuplicateOfAPair` | Live `LA1` and `LA2` for (I, A): remove `A`. Then, on a fresh copy, add `A` | First: both tombstoned, one transaction, two outbox entries. Second: zero writes (E5) |
| `editItemDropsAnAddForATombstonedContext` | Context `Z` tombstoned: add `['Z','C']`; then add `['Z']`; then add `['no-such-id']` | First: only (I, C) written. Second and third: zero writes, no transaction (E6) |
| `editItemThrowsForAMissingOrTombstonedItem` | `editItem('nope', …)`; then a tombstoned `T` | Both reject. Zero writes; transaction spy 0 (E10) |
| `editItemThrowsWhenAnIdIsInBothLists` | `{ contexts:{ add:['C'], remove:['C'] } }` | Rejects. Zero writes |
| `editItemDedupesRepeatedIds` | `{ contexts:{ add:['C','C'], remove:['A','A'] } }` | One new (I, C) row. `LA` tombstoned once. Two outbox entries |
| `anEditIsAllOrNothing` | `vi.spyOn(db.item_contexts,'put')` throwing on its 2nd call; `{ title:'x', contexts:{ add:['C','D'], remove:['A'] } }` | Rejects. `I` byte-identical (title still `Buy milk`). `LA` live; no new links; outbox empty; `meta.hlc` unmoved (E11) |
| `linkAndUnlinkAreWrappersOverEditItem` | Source scan | The bodies of `linkContext` and `unlinkContext` each contain `editItem(` and neither `applyLocal(` nor `db.item_contexts` |
| `editThenCompleteCarriesTitleNoteAndContextsForward` | `I` recurring. `editItem('I', { title:'Water plants', note:'n1', contexts:{ add:['C'], remove:['A','B'] } })`, then `setItemStatus('I','done')` | The minted item's title is `Water plants` and note `n1`. **Exactly one** live link, to `C`. `spawned` = the minted item + that link (E30) |
| `linkContextIsIdempotentAndNeverUnTombstones`, `deleteContextCascadesToLinks`, `everyMutationGoesThroughWriteOp`, the M9 `updateItemText` / `assertStorable` cases | **Existing, unmodified** | Unchanged — the counts are still 1 / 2 / 1 / 2 |

### 7.5 Frontend unit — the read path (`web/src/db/queries.test.ts`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `pendingItemIdsCountsAPendingLinkAsItsItem` | `I` has no entry; link `L` (I, A) has an `item_context` entry | Exactly `{ 'I' }` |
| `pendingItemIdsCountsAPendingLinkTombstone` | `L` tombstoned, with an entry | Contains `'I'` |
| `pendingItemIdsStillCountsItemEntriesAndNothingElse` | `J` has an `item` entry; `C` has a `context` entry; `K` has none; plus an `item_context` entry whose link row is absent | Exactly `{ 'J' }`, with no throw |
| `engageFilterDropsARowOnceItsOnlyFilteredContextIsRemoved` | X tagged `@home` only; then `editItem('X', { contexts:{ add:['errands'], remove:['home'] } })` | The `home` filter no longer contains X; unfiltered `next` and the `errands` filter both do |
| `aTitleEditNeverReordersAnyList` | Three rows in each of `next`, `waiting`, `someday`, `scheduled` and one project. Retitle the middle row of each to `'AAA'` and to `'zzz'` | Every `engageList` and `projectActions` result has the same id order before and after (E22) |
| `engageContextFilterIsOr`, `engageContextFilterIgnoresTombstonedLinks`, `aRestoredLinkToATombstonedContextRendersNoChip`, `engageLeaderIsProjectWideNotFilterScoped`, `engageUndatedOrderIsUnchangedFromM4` | **Existing, unmodified** | Unchanged |

### 7.6 Frontend unit — keys (`web/src/ui/keys.test.ts`)

| Name | Expected |
| --- | --- |
| `isControlRecognisesElementsThatOwnEnterAndSpace` | `true` for `button`, `summary`, `a[href]`, and a `div` whose `role` is `button`/`tab`/`checkbox`/`radio`/`switch`/`menuitem`/`option`/`link`. `false` for an `a` with no `href`, `div`, `span`, `body`, `null`, `input`, `textarea` and `select` |
| `keymapIsUnchangedByM11` | `engage` keys are exactly `['/','1–9','Enter','j','k']`; `project` keys are exactly `['#','[',']','Enter','Space','a','j','k','s','w']`; neither contains `e`, `c` or `Esc` |
| `keysModuleImportsNothing`, `keymapIsUnchangedByM8`, `keymapIsUnchangedByM10`, `everyRouteKindHasAHelpEntry`, `noKeymapScopeBindsAKeyTwice` | **Existing, unmodified** |

### 7.7 Frontend unit — shared components (`web/src/ui/item/*.test.tsx`, `web/src/ui/dates/DateBadges.test.tsx`)

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `pickerShowsLiveContextsAlphabeticallyAsToggleButtons` | `item/ContextPicker.test.tsx` | Seed `@work`, `@home`, `@errands` and a tombstoned `@old`; `selected={home}` | Buttons in order `@errands`, `@home`, `@work`, and no `@old`. `aria-pressed` follows `selected`. Every chip has `min-h-[2.75rem]` |
| `pickerCreateOffersOnlyForANewCanonicalName` | same | With `@home` seeded, type `@home`, then `@HOME`, then ``, then `@phone` | No `Create` for the first three; `Create “@phone”` for the fourth (E48) |
| `pickerCreateSelectsTheNewContextAndClearsTheQuery` | same | `@phone` → Create | `onCreated(newId)` once. One live `@phone` row and one `context` outbox entry. The input is empty; no alert |
| `pickerCreateOverlongShowsAnErrorKeepsTheTextAndWritesNothing` | same | 101 characters → Create | `role="alert"` matching `/at most 100 characters/`. The text is kept, zero writes, `onCreated` not called |
| `pickerWritesNothingButACreate` | same | Click a chip | `onToggle(id)`. Zero Dexie writes |
| `chipsAreSortedByNameThenId` | `item/ContextChips.test.tsx` | Contexts `@b`, `@a`, and a second `@a` with a higher id | DOM order `@a` (lower id), `@a`, `@b` — capped, see next |
| `chipsCapAtTwoWithAnAccessibleOverflow` | same | Five contexts | Exactly two chip spans, then a span with visible text `+3` whose `sr-only` child lists the other three names, in sorted order. Zero chips → renders `null` |
| `chipsAreInertSpans` | same | Three contexts | No `button`, no `role`, no `tabindex`, no `onClick` (source scan: no `on[A-Z]` prop) |
| `dateBadgesNeverWrap` | `dates/DateBadges.test.tsx` | A row with a deferral, a one-off and a duplicate-series count | The container's class contains `whitespace-nowrap` and `shrink-0`, and not `flex-wrap`. The badge spans' classes are identical to before (the M10 badge pins pass unmodified) |

### 7.8 Frontend component — Engage (`web/src/ui/engage/EngageEdit.test.tsx`, new)

**Fixture:**
- `render(<Engage filters={…} />)`;
- contexts `home` (`@home`), `errands` (`@errands`) and `phone` (`@phone`);
- `fetch` stubbed;
- row X: `Email Alex`, note `n0`, tagged `@home`.

**Scope every chip query.** `<Engage>` also renders the `FilterBar`, whose
chips are buttons with the **same names** and their own `aria-pressed`. Every
panel query therefore goes through
`within(screen.getByRole('group', { name: 'Editing Email Alex' }))`, and every
row query through `within(<X's listitem>)`. An unscoped
`getByRole('button', { name: '@home' })` finds the filter chip.

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `engageRowHasAnEditControl` | Next, row X | A button named `Edit Email Alex`, visible text `edit`, with the **same `className`** as `Edit dates for Email Alex`, immediately before it in DOM order. **No** button whose visible text is `contexts` |
| `engageEditPanelShowsTitleNoteAndContexts` | Open it | Group `Editing Email Alex`. `Title` input value `Email Alex`; `Note` textarea value `n0`. `@home` pressed; `@errands` and `@phone` not pressed |
| `engageEditPanelDoesNotTakeFocus` | Click `edit` | `document.activeElement` is the `edit` button, not any panel field |
| `engageContextOnlySaveWritesOnlyLinksInOneTransaction` | Unpress `@home`, press `@errands`, Save | One transaction. Two `item_context` outbox entries and **zero** `item`. X's item row byte-identical. The panel is closed and X's row chips read `@errands` |
| `engageTitleSaveWritesOnlyTheItemRow` | Title → `Email Alex re: tiles`, Save | One transaction. Exactly one outbox entry, `[item+X]`. Every link byte-identical. The row shows the new title |
| `engageTitleNoteAndContextsSaveIsOneTransaction` | Change the title, the note and one chip; Save | One transaction. One `item` + one `item_context` outbox entry. All three changes are in the mirror |
| `engageToggleOnThenOffWritesNothing` | `@errands` twice, then Save | Zero writes, transaction spy 0. The panel closes (E1) |
| `engageUntouchedSaveWritesNothing` | Open, Save | Zero writes, transaction spy 0 (E2) |
| `engageCancelWritesNothing` | Change the title and note, toggle two chips, Cancel | Zero writes. The row title is unchanged and the panel closed (E3) |
| `engageCreateInlineThenSave` | Type `@gym`, `Create “@gym”`, Save | After Create: one live `@gym` context, pressed, no link yet. After Save: a live (X, `@gym`) link |
| `engageCreateOverlongShowsAnError` | 101 characters → Create | `role="alert"` in the panel. The text is kept, the panel open, and the contexts count and outbox unchanged |
| `engageBlankTitleShowsAnErrorAndWritesNothing` | Clear the title, press `@errands`, Save. Repeat with the title `` | `role="alert"` `/title is required/`. The title field is still empty (or ``), `@errands` still pressed, the panel open. Zero writes — **no link either** (E11, E47) |
| `engageOverlongTitleShowsAnErrorAndKeepsTheText` | A 501-character title, Save | `role="alert"` `/at most 500/`. All 501 characters kept; zero writes |
| `engageSaveFailureIsSurfacedAndThePanelStaysOpen` | Change the title. Just before Save, `vi.spyOn(db,'transaction').mockImplementationOnce(() => Promise.reject(new Error('QuotaExceededError')))`. Save | `role="alert"` containing `QuotaExceededError`. The panel open, the typed title kept, the row title unchanged, no unhandled rejection |
| `engageEnterInTheTitleFieldSaves` | Type a new title, press Enter in the field | Saved (mirror title changed), the panel closed, X still `next_action` |
| `engageEnterWhileComposingDoesNotSave` | In the title field, `keyDown` Enter with `isComposing: true` | Zero writes; the panel open (E26) |
| `engageEnterInTheNoteFieldInsertsANewline` | Type `a{Enter}b` in the note | The note value is `a\nb`. Zero writes; the panel open |
| `engageEnterInTheContextFilterIsInert` | Type `ho` in the filter, press Enter | Zero writes, the panel open, no context created |
| `engageVerbsAndGlobalKeysAreQuietWhileTypingInTheEditFields` | Render `<PrimaryInputProvider><GlobalKeys route={{kind:'engage',…}} /><Engage …/></PrimaryInputProvider>`. Rows X, Y; X highlighted. In X's title field type `jg p?/` | The field ends with those characters. `aria-current` still on X. The route is still `/engage`. No `dialog`. Focus still in the field. Zero writes (E27) |
| `engageEscapeInTheTitleFieldBlursAndKeepsTheText` | Type in the title, press Esc | `document.activeElement` is not the field. The panel still open, the typed text kept, zero writes |
| `engagePullWhileOpenNeverOverwritesAnUntouchedField` | Open; press `@errands`. As a pull would (mirror-only), set X's title to `Pulled title`, add a live (X, `@phone`) link and tombstone the `@home` link. Then Save | The title field still shows `Email Alex`, `@phone` is now pressed and `@home` unpressed. After Save: the mirror title is `Pulled title` (not overwritten), and exactly **one** outbox entry — the `@errands` link. The pulled rows are byte-identical (E8, E9) |
| `engageFilteredRowStaysWhileEditing` | `{ list:'next', contextIds:['home'] }`; X and Y `@home`. Open X, unpress `@home`, press `@errands`, change the title | X still listed, the panel open, the listitem count unchanged, zero writes (E20) |
| `engageFilteredRowLeavesOnSave` | Continue: Save | X gone; Y listed; no `Editing Email Alex` group; no `status` region; `aria-current` on a listed row (E20) |
| `engageFilteredRowKeepingAnotherFilteredContextStays` | `contextIds:['home','errands']`; X tagged with both; remove `@home`, Save | X still listed with chip `@errands` (E20a) |
| `engageUnfilteredEditNeverRemovesTheRow` | Unfiltered Next; remove every context and retitle, Save | X still listed, with no chips and the new title (E21) |
| `engageTitleEditKeepsTheRowInPlace` | Next: rows P, X, Q in `(created_at)` order; retitle X to `AAA`, Save | Row order still P, X, Q (E22) |
| `engageOnePanelOpenAtATime` | Rows X, Y. Open X `dates`, then X `edit`, then Y `edit` | Step 2: no `Defer until`, `Editing Email Alex` present. Step 3: only Y's `Editing …` group. Zero writes (E51) |
| `engageAPanelWhoseRowLeftDoesNotReopenWhenItReturns` | Open X's Edit; mirror-write X to `done` (X leaves), then back to `next_action` | X listed with no `Editing …` group and no date editor (E23) |
| `engageCompletionIsDisabledWhileTheRowsEditPanelIsOpen` | Rows X (highlighted) and Y. Open X's Edit and type a title. Click X's checkbox; blur to the body and press Enter; then click Y's checkbox | X's checkbox is `disabled`, and X is still `next_action` after the click and after Enter, with the typed title still in the field. Y **is** completed. After Cancel, X's checkbox is enabled (E24) |
| `engageEnterOnAFocusedChipTogglesItAndCompletesNothing` | Rows X and Y. Open X's Edit, `.focus()` `@errands`, press Enter | `@errands` pressed. X and Y both `next_action`. No UndoBar. Zero item writes (§2.7) |
| `engageEnterOnSaveSavesAndCompletesNothing` | Open X's Edit, press `@errands`, `.focus()` Save, press Enter | The (X, `@errands`) link live, the panel closed, X still `next_action`, no UndoBar |
| `enterOnAFocusedFilterTabCompletesNothing` | Rows X, Y; `.focus()` the `Next` tab (what `/` focuses), press Enter | X and Y both `next_action`; zero writes; no UndoBar. **The pre-existing bug, pinned** (E29) |
| `engagePendingBadgeShowsForAnOfflineContextEdit` | X seeded synced; a context-only Save | X's badge reads `pending` (E49) |
| `engageRowContextChipsAreStillInert` | X tagged `@home`, panel closed | Within X's listitem: `@home` is a `SPAN` with no role. `within(row).queryByRole('button', { name: '@home' })` is null. Clicking it writes nothing |
| `engageRowTitleTruncatesAndMetaLineNeverWraps` | Engage → **Waiting**: X is `waiting_for` with a 200-scalar `delegated_to`, a 500-scalar title, five contexts, a one-off and a project | The `<li>` class has no `flex-wrap`. Its first child's class equals `ROW_LINE`. The title span has `ROW_TITLE` classes, `title` = the full title, and sits inside a `min-w-0` parent. The meta line has `ROW_META` classes and holds exactly two context chips plus `+3`. The project chip has `max-w-[8rem]` and `truncate` (E15–E17) |
| `engageEditIssuesZeroFetches` | One mount: open, edit the title, create, toggle, Save; open, Cancel | `fetch` count **0** |
| `engageEllipsisStillOpensOnlyTheDateEditor`, `engageEllipsisIsNowLabelledDates`, `engageEnterStillCompletesTheFocusedRow`, `engageCompleteRemovesRow`, `engageFilterChipsUpdateUrlAndList`, `undoBarSurvivesAFilterChange`, `engageIssuesZeroFetches`, `engageInlineEditorSetsAOneOff`, `engageTitleIsNotAButton`, `clickingTheEngageTitleWritesNothing` | **Existing, unmodified** | Unchanged — the title is still an inert `SPAN` |

### 7.9 Frontend component — project view (`web/src/ui/project/ProjectEdit.test.tsx`, new)

**Fixture:** project `P` with:
- leader `L` (`lead`);
- other next `R` (`other`), tagged `@home` and `@errands`;
- `W` (`waiting_for`);
- `S` (`someday`), in the Someday `<details>`;
- `D` (`done`), in "1 completed", tagged `@home`.

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `projectRowShowsContextChips` | Render | R's row line shows inert chips `@errands` then `@home` (sorted). After expanding "1 completed", D's row shows `@home`. L shows none. No chip is a button |
| `projectRowChipsFollowASaveWithTheRowLineUnchanged` | Record R's row-line `className` and its title span. Retag R to five contexts via the Edit panel, then Cancel back out of the menu | The chips are now two plus `+3`. The row-line `className` is identical to before, and the title span still has `ROW_TITLE` (E18) |
| `projectRowTitleTruncatesAndMetaLineNeverWraps` | R with a 500-scalar title, five contexts and a deferral | The same class assertions as the Engage twin (E15, E16) |
| `projectRowMenuOffersEditOnEveryOpenStatus` | Open `⋯` on L, R, W and S in turn | Each menu has `Edit: title, note, contexts…`, immediately after `Dates: defer, when…` and immediately before `Delete` |
| `projectDoneRowMenuHasNoEditEntry` | `⋯` on D | No `Edit…` entry; `Reopen as next action` and `Delete` present (§2.5) |
| `projectEditSaveIsOneTransactionAndReturnsToTheMenu` | R: `⋯` → `Edit…` → retitle, add a note, unpress `@home`; Save | One transaction. One `item` + one `item_context` outbox entry. The `Editing other` group gone and `Action menu for …` shown |
| `projectTitleEditChangesNoGroupLeaderOrOrder` | Snapshot every item and project row. Retitle L and then S | `leadingNextActionId('P')` still `L`. L's and S's `status`, `sort_key` and `project_id` are unchanged. Every **other** item row and the project row byte-identical. The group headings are in the same order, and there is no stalled block (E22) |
| `projectContextOnlyEditWritesNoItemRow` | Retag W only | Every item row byte-identical; W still in "Waiting for" (E45) |
| `projectEditCancelReturnsToTheMenuAndWritesNothing` | Open R's Edit, change everything, Cancel | Menu shown; zero writes |
| `projectBlankTitleShowsAnErrorAndWritesNothing` | R's Edit: clear the title, Save | `role="alert"` `/title is required/`; the panel open; zero writes |
| `projectCreateOverlongShowsAnError` | R's Edit: 101 characters → Create | `role="alert"`; the text kept; zero writes |
| `projectEditPanelIsOneOfOne` | Open R's Edit, then click `⋯` on L. Then `j` to focus R, open R's Edit again and press `w` from a panel button | Step 1: R's group gone, L's menu open. Step 2: R shows the `Waiting for` form and no `Editing other`. Zero writes (E25, E51) |
| `projectCompletionIsDisabledWhileTheRowsEditPanelIsOpen` | `j` to focus R. Open R's Edit, type a title, blur to the body and press Space; click R's checkbox | R's checkbox `disabled`. R still `next_action`, the typed title kept, no UndoBar. With the panel closed, Space completes R (E24) |
| `projectSpaceOnAFocusedChipTogglesItAndCompletesNothing` | `j` to focus R. Open R's Edit, `.focus()` `@phone`, press Space | `@phone` pressed; R still `next_action`; no UndoBar (§2.7) |
| `projectEnterOnAFocusedChipTogglesItAndPromotesNothing` | Same, press Enter | `@phone` pressed; R's `sort_key` and `status` byte-identical; the leader still `L` (§2.7) |
| `projectEnterInTheTitleFieldSavesAndPromotesNothing` | `j` to focus R. R's Edit: type a title, press Enter in the field | Title saved, the menu back, R's `sort_key` unchanged, the leader still `L` |
| `projectAPanelOnARowThatBecomesDoneDisappears` | Open R's Edit; mirror-write R to `done` (as a pull) | No `Editing other` group anywhere, including inside "completed". Zero writes (E25) |
| `projectViewEditIssuesZeroFetches` | One mount: open, retitle, toggle, Save; open, Cancel | `fetch` count **0** |
| `datesAndWaitingPanelErrorsAreAlerts` | `⋯` → Waiting for… → 201 characters → Save. Separately, the date panel with a `db.transaction` rejection armed before its Save | Both messages are in `role="alert"` (§2.10) |
| `rowMenuOpensFromTheEllipsisAndListsTheVerbs`, `rowMenuHidesMoveOnANonNextActionRow`, `rowMenuOnADoneRowOffersOnlyReopenAndDelete`, `projectRowMenuStillOffersReopen`, `projectRowTitleIsStillInert`, `spaceCompletesAndRaisesTheUndoBar`, `hashDeletesAndRaisesTheUndoBar`, `focusFollowsTheRowAcrossAStatusChange`, `projectRowMenuSaysDatesDeferWhen` | **Existing, unmodified** | Unchanged |

**Removed from the first draft, deliberately:** `projectRowStillRendersNoContextChips`
(the user ruled the opposite), and `undoRestoresADeletedActionAndItsLinks`'s
old "no chips to render" caveat. The latter needs **no test edit**, because
that test asserts on mirror rows only. Its caveat in `web/src/ui/DOX.md`'s
Verification list is deleted at closeout.

### 7.10 Clarify, keyboard layer, source scans, capture path

| Name | File | Expected |
| --- | --- | --- |
| `organizePanelUsesTheSharedPicker` | `clarify/Clarify.test.tsx` (source scan) | `OrganizePanel.tsx` imports `ContextPicker` from `../item/ContextPicker`, and imports neither `createContext` nor `liveContexts` |
| `organizePanelCStillFocusesTheContextsInput` | same | With the organize panel open, `c` focuses the element labelled `Contexts` |
| `bothRowsUseTheSharedRowLayout` | `App.test.tsx` (source scan) | `ActionList.tsx` and `ActionRow.tsx` both import `ROW_LINE`, `ROW_MAIN`, `ROW_TITLE` and `ROW_META` from `../item/rowLayout`, and `ContextChips` from `../item/ContextChips`. `rowLayout.ts` has **zero** `import` lines |
| `itemEditorIsNotOnTheCapturePath` | same | `App.tsx`, `Capture.tsx` and `ItemList.tsx` contain no import of `ui/item/` or `./item/` |
| `clarifyOrganizePanelHasContextsAndProjectOnly`, `organizePanelCreateContextShowsAnError`, `clarifyCommitsAOneOffInOneTransaction`, `organizePanelHasFourControls`, `organizePanelRFocusesTheWhenControl`, `organizePanelHasNoUKey`, `clarifyInlineEditBlankTitleShowsErrorAndBlocksTheDecision`, `clarifyInlineEditFlushesBeforeADecision` | Clarify tests | **Existing, unmodified** |
| `documentedScreenKeysAllHaveAnEffect` | `GlobalKeys.test.tsx` | **Existing, unmodified** |
| `firstCommitIsCaptureAloneAtRoot`, `firstCommitIsEmptyForDeepLink`, `tabBarNotInFirstCommit`, `screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`, `captureFirstCommitIsUnchanged`, `statusBadgeIsNotOnTheCapturePath`, `bootShellIsGoneByTheFirstCommitOnAScreenRoute`, `globalKeysIsNotInTheFirstCommit`, `noDueDateAnywhereInTheClient` | `App.test.tsx` / `GlobalKeys.test.tsx` | **Existing, unmodified** |
| The UndoBar height pins (`UndoBar.test.tsx`) | — | **Existing, unmodified.** The 60 px row they assume is now guaranteed, not incidental |

**Count of new named cases:**

| Area | Cases |
| --- | --- |
| Go | 13 |
| `mutate.test.ts` | 19 |
| `queries.test.ts` | 5 |
| `keys.test.ts` | 2 |
| Shared components | 9 |
| Engage | 36 |
| Project view | 19 |
| Source scans / Clarify | 4 |
| **Total** | **107** |

---

## 8. Manual / not automated

These are the entries for the `docs/operations.md` checklist.

- **M-22 — Edit offline on the phone (M11).**
  - Physical Android, installed PWA, airplane mode.
  - Engage → Next, a task tagged `@home`. Tap `edit`: confirm the **soft
    keyboard does not open**.
  - Change the title, add a two-line note, untick `@home`, tick `@errands`,
    and create `@phone` inline. Save.
  - Confirm the row shows the new title (truncated if long) and the chips
    `@errands @phone`, and reads `pending`.
  - Reconnect. Confirm all of it on the desktop client within one sync
    interval, with the badge back to `synced`.
- **M-23 — Filtered edit on the phone (M11).**
  - Engage filtered to `@home`, three or more rows.
  - Open the middle row's `edit`, untick `@home`, tick `@errands`, retitle it.
    Confirm **nothing in the list moves** while you edit, and that the row's
    checkbox is disabled.
  - Save. The row leaves, the rows below close the gap, and no other row
    changes state.
  - Clear the filter: the row is there with its new title and `@errands`.
- **M-24 — Project view on the phone (M11).**
  - Open a project and confirm context chips on its rows (at most two plus
    `+N`).
  - On a *waiting for* row: `⋯` → `Edit: title, note, contexts…` → retitle
    and retag → Save.
  - Confirm the menu returns, the row stays in *Waiting for*, and the Next
    action slot and stalled state are unchanged.
  - On a completed row, `⋯` offers no Edit.
- **M-25 — Row height is fixed (M11).** Run it twice: in headless Chromium at
  360×800 against the built binary (the implementer, before the PR), and on the
  phone (by eye).
  - On Engage → Next and in a project, every closed row measures **60 px** with
    0, 1 and 5 contexts, and with a 500-character title.
  - Edit a middle row from 1 context to 5, and from a short title to a
    500-character one, then Save. That row's height and every other row's
    `top` move **0 px**.
  - Record the measurements here, as 1.4.1's were.
- **M-26 — Two devices, offline (M11).** Two browser profiles against
  `make run`.
  1. **Contexts merge.** A retags X `@home`→`@errands`; B retags X
     `@home`→`@phone`. Online: both show X with `@errands` and `@phone`, and
     both outboxes are empty.
  2. **Title versus completion.** A retitles Y and B completes Y, with A's edit
     last. Online: both show Y **open** with A's title — the documented
     whole-row rule.
  3. **Repeating task.** A retags recurring Z while B completes Z. Online: Z's
     next instance lacks A's tag on both. **Accepted by the user.**
- **Capture latency (M-7) is not re-run.** The boot path is untouched, and
  `isControl` is the only entry-chunk addition.

---

## 9. Build, commits, and the DOX closeout

**Build:**
- `make build-web` and `git add web/dist` (never `git add -u`) in **each**
  commit that touches `web/src`. The CI drift guard enforces it.
- `VERSION` → **1.5.0**.
- `make test` is the gate.

**Commit plan** (one logical unit each, GPG-signed):
1. `fix(ui): screen verbs yield Enter/Space to a focused control` — `isControl`,
   the two guards and their tests. **Decided by the user: in M11, its own
   commit.**
2. `fix(ui): the date and who panels report errors as alerts`.
3. `feat(db): editItem, link/unlink as wrappers, pendingItemIds` — with the
   `mutate` and `queries` tests.
4. `refactor(ui): extract ContextPicker from the organize panel`.
5. `feat(ui): one-line rows for Engage and the project view, with context chips`
   — `rowLayout.ts`, `ContextChips`, `DateBadges` nowrap, both rows, and the
   layout tests.
6. `feat(ui): edit an action's title, note and contexts from Engage and the
   project view` — `InlineItemEditor`, both mounts, the completion guard and
   the component tests.
7. `test(api): M11 convergence cases`.
8. `chore: VERSION 1.5.0`, plus M-22 to M-26 in `docs/operations.md`.

**DOX delta** (the architect's closeout):
- **root `DOX.md`**
  - The M11 status paragraph.
  - The GTD-loop Feature Map entry gains editing outside Clarify.
  - The cut list gains §11.
- **`web/DOX.md`**
  - The mutate entry-point list gains `editItem`: changed-only, one
    transaction, a context-only edit writes no item row. `link`/`unlink`
    become wrappers.
  - The `queries.ts` surface gains `pendingItemIds`.
  - The recurrence section notes that an edit carries forward through the mint
    and that siblings are not rewritten.
  - The M11 scope paragraph, and M-22 to M-26.
- **`web/src/ui/DOX.md`**
  - **Eight** grouping folders, including `item/`.
  - The row contract gains the **one-line row layout** (`rowLayout.ts`, 60 px
    by construction, the meta-line order and the chip cap).
  - **Delete** "A project action row renders no context chips — by design" and
    the matching Verification caveat.
  - A "Row Edit panel" rule block: changed-only, no autofocus, not a form,
    Enter-in-title saves, completion disabled while open, no undo.
  - The Engage expanders become `edit` + `dates`; the project menu gains
    `Edit…` on open rows only.
  - The `isControl` rule in the keyboard section.
  - Feature Map and Verification updates.
- **`internal/api/DOX.md`**: the M11 convergence block, and its
  must-never-be-weakened cases — the link lost-tombstone pair,
  context-only-never-reopens, and the recurring two-device case.
- **Left unchanged:** `internal/domain`, `internal/store`, `internal/auth`,
  `cmd/gtdd`, `.gitea` and `.claude/agents`.

---

## 10. What the implementer must not do

- **No write outside §4.1.**
  - Edit no `.go` production file, no `.sql` file and nothing under
    `internal/domain/`.
  - Open no Dexie transaction in a component.
  - Write the panel's changes through nothing but `editItem`.
- **Keep Save changed-only.**
  - Do not write the item row on a context-only edit, and do not "bump" it.
  - Do not send an unchanged title or note.
  - Do not make Save "replace the link set".
  - Do not write on toggle or on blur.
  - Do not un-tombstone a link to re-add it.
- **Keep the panel passive.**
  - Do not autofocus a panel field.
  - Do not make the panel a `<form>`.
  - Do not add an `Esc` handler or a `KEYMAP` entry.
  - Do not make the title tappable, and do not turn a row chip into a control.
- **Keep the row layout fixed.**
  - Do not put `flex-wrap` back on a row line.
  - Do not let the meta line wrap.
  - Do not exceed two chips.
  - Do not remove `truncate` from a title.
- **Offer Edit only where §2.5 says.** Not on a `done` row, and not inside the
  `dates` expander.
- **No undo.** Record no undo entry for an edit.
- **Leave the organize panel's semantics alone.** The extraction changes where
  the code lives and the chip size, nothing else.
- **Do not edit an existing pin to make a change pass.** If one fails because it
  pressed Enter/Space with a button focused, it relied on the §2.7 bug. Report
  it.
- **Keep the entry chunk clean.** Import nothing under `ui/item/` from
  `App.tsx`, `Capture.tsx`, `ItemList.tsx`, `TabBar` or `GlobalKeys`.

---

## 11. Explicitly cut — not deferred by accident

- **Separate panels for text and contexts**, or a third row button. §2.1.
- **Folding dates into the Edit panel.** §2.1; it breaks M8's pin.
- **Clarify-style live fields that flush on blur.** §2.2.
- **Undo for edits.** §2.2.
- **Tap-the-title-to-edit.** It is the M8 row-contract rejection, unchanged.
- **Editing on `done`, `inbox`, `reference` or `trash` rows.** §2.5.
- **Editing `delegated_to` in the Edit panel.** The who panel owns it.
- **A note preview or a "has a note" glyph on rows.** Rows stay one fixed line
  pair; the note is read in the panel.
- **A series-wide edit**, which would rewrite already-minted siblings. §2.11.
- **Carrying an edit into an instance another device already minted.**
  §2.11, E32–E33. That needs a job or a pull-time rewrite, and this product has
  neither. **Accepted by the user** for contexts; titles follow the existing
  whole-row rule.
- **A sticky row or notice when a filtered row leaves on Save.** §2.4.
- **Staging an inline context create until Save.** §2.3.
- **A keyboard verb for Edit, an `Esc` close, and Enter-to-create in the
  context filter.** §2.6.
- **Dirty-aware navigation**: blocking `j`/`k`, panel switches or `#` while the
  panel has unsaved text. §2.12 guards completion only.
- **Seeding the organize panel from existing links, or letting Clarify remove
  links**, and **folding Clarify's delegate branch into one transaction.**
  Unrelated to this request.
- **Bulk edit and multi-select.** Still cut.
- **Any server endpoint, schema change or wire change.** §3.

---

## 12. Summary for the approval gate

**What M11 does.**
- **Where you edit:** every Engage row gets an `edit` button next to `dates`,
  and every open task in a project gets `⋯` → *Edit: title, note, contexts…*.
- **The panel:** both open the same small panel, with the task's name, its note
  ("description") and its contexts as tap-to-toggle chips, plus Save and
  Cancel. You can also create a new context inline.
- **When it writes:** nothing is written until Save, Save writes everything in
  one go, and only what you actually changed is written.
- **Offline:** it works offline like everything else; the row says `pending`
  until it syncs.

**Decided at your review, and recorded as such:**
1. **Project rows show their contexts** as chips, as Engage rows do.
2. **The keyboard fix ships in M11**, as its own commit. In Engage, Enter on a
   focused button — even right after `/` — used to complete the highlighted
   task. It now presses the button, and the same fix applies to Enter and Space
   in the project view.
3. **The repeating-task limit is accepted.** If one device changes a repeating
   task's contexts while another completes that same instance offline, the next
   instance keeps the old contexts.

**What you will notice.**
1. **Rows on Engage and in projects now have a fixed shape.** The name sits on
   one line and is cut off with "…" if it is long; everything else sits on a
   second line. That line shows at most two contexts, then "+N". Rows no
   longer grow when a name is long or a task has many tags, so editing a task
   never makes the list jump.
2. **In a filtered Engage list, a task you move out of that context disappears
   when you tap Save**, not while you are still choosing — the same as giving a
   Next task a future defer date today.
3. **The panel does not pop the phone keyboard** when it opens. Tap a field to
   type. Enter in the name field saves; Enter in the note adds a new line.
4. **While a task's Edit panel is open, its tick box is disabled**, so you
   cannot lose what you typed by completing it by accident. Save or Cancel
   first.
5. **Editing a repeating task's name, note or contexts carries into its next
   instance** when you complete it. Editing a later instance changes only that
   one.
6. **Clarify's context chips get bigger** (44 px), because the chip picker is
   now shared.

**One thing to be aware of — not a new decision.** If you rename a task on one
device while another device completes it, both offline, whichever change
happened later wins the whole task. So a later rename can bring a completed
task back as open. That is how every task edit already works in this app (a
dates edit behaves the same today). Context changes are immune, because they
never touch the task itself.

**What it does not do.**
- No server, database or sync-format change.
- No new keyboard shortcut.
- No undo for edits — nothing is lost, and you can edit again.
- No note preview on rows.
- No editing of completed tasks (reopen first).

**Ships as `VERSION` 1.5.0** on branch `m11-edit-contexts` off `main` at
`753549d`.
