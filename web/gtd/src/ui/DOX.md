# web/gtd/src/ui

## Purpose
The React component layer: the capture field, the share-target ingest, the
header/banners, the five M4 screens — Inbox, Clarify, Engage, Projects and
More — and the global keyboard layer above them. This is where the GTD loop is
actually driven by a human, on a phone with a thumb or on a desktop with
single-key verbs.

## Ownership
Owns everything under `src/ui/`. Nine sub-folders, each a **grouping folder with
no doc of its own** — they add no contract this doc does not already state:

- `nav/` — the five-tab bar.
- `inbox/` — the inbox list and its "Process inbox" entry into clarify.
- `clarify/` — the one-item-at-a-time decision flow, the live title and note,
  the organize panel, the decompose sub-flow and its draft persistence.
- `engage/` — the four filtered lists: Scheduled, Next, Waiting, Someday, and
  M21's `TaskToProjectScreen.tsx` (an Engage task made a project, its own lazy
  screen at `/engage/project/<id>`).
- `project/` — the project list, the project detail with its derived next
  action and (M20) its Description, and M20's `NewProjectForm.tsx` (the one
  new-project form, also mounted by Clarify) with `NewProjectScreen.tsx` (its
  lazy full-screen host at `/projects/new`).
- `more/` — context management plus the settings surface, (M23) the entry
  to project templates, and (M26) the notes hand-off's "N references waiting
  to send" line, shown only while a device still holds live references (the
  server tombstones each one once its page is in the notes app). Clarify's
  Reference button carries the hint "Send to notes" as its description, not
  its name.
- `templates/` (M23) — `TemplateList.tsx` (`/templates`), `TemplateEditor.tsx`
  (`/templates/new` and `/templates/<id>`), both lazy, and the pure
  `applyTemplate.ts` (`templateTasks`, `mergeNote`) that the new-project
  form's picker uses.
- `dates/` — the defer date field, the four-mode When control
  (`WhenFields.tsx`: no date / a one-off / two repeat modes) and M38's
  `NumberField.tsx` (its four repeat-number inputs), the badge set,
  the inline editor those two are mounted in outside clarify, the
  TypeScript-only `describeRule` wording, the `useToday` render trigger, and
  M12's two pure modules: `deferChoice.ts` (the defer picker rule) and
  `dateLabel.ts` (the one date formatter, shared with the Inbox).
- `item/` (M11) — what Engage and the project view share about one action row:
  `rowLayout.ts` (the one-line row class strings, zero imports — a module, not
  a component, for the react-refresh reason `whenSeed.ts` records),
  `ContextChips.tsx` (the inert capped chip strip), `ContextPicker.tsx` (the
  context type-ahead and toggle chips, also used by Clarify's organize panel),
  `InlineItemEditor.tsx` (the row Edit panel), M12's `TaskHeading.tsx` (the
  sticky task-name heading) and `WhoChip.tsx` (the who of a waiting-for row),
  and M13's `WhoPanel.tsx` (the "waiting for who" form, extracted from the
  project row so both working lists open the same one), and M18's
  `ItemEditScreen.tsx` (the full-screen task editor, its own lazy screen in
  `../App.tsx`) with `DiscardDialog.tsx` (its "Discard your changes?" confirm),
  and `editable.ts` (`isEditable`, `leaveEditor`, `LISTS` — plain helpers
  shared by the editor and M21's make-it-a-project step, kept out of the
  component file for the react-refresh reason).
  Imported only from the lazy `clarify/`, `engage/`, `project/` and `dates/`
  modules and App's lazy screen table — never from the capture path
  (`itemEditorIsNotOnTheCapturePath`).

Loose files at this level: the pre-M4 components `Capture.tsx`, `ItemList.tsx`,
`Login.tsx`, `ShareTarget.tsx`, `SyncStatus.tsx` (with `clock.ts`, its
zero-import 24-hour `hhmm` — not in `dates/`, which stays off the entry
chunk); the M6 global keyboard
layer `keys.ts` (pure `KEYMAP` + `isTyping` + M11's `isControl` + chord
constants, zero imports),
`GlobalKeys.tsx` (the capture-phase listener), `ShortcutHelp.tsx` (the lazy `?`
overlay) and `PrimaryInputContext.tsx` (the `/`-target registry);
`StatusBadge.tsx`, the shared `someday` chip (since M12 the who of a
waiting-for row is `item/WhoChip.tsx`); and the M8
undo pair `UndoBar.tsx` (presentational, **zero imports** — JSX only) and
`useUndo.ts` (the shared one-entry state; imports React and `../db/mutate`
only). None of these is a new boundary — they add no contract this doc does not
state, and the undo pair in particular is two leaf modules shared by three
screens, not a subsystem: **do not give them a folder or a DOX.md.**
`StatusBadge.tsx` in particular is **purely presentational** (one prop, no
Dexie, no `mutate`, no `fetch`, no hooks) and has no contract beyond its
parents'; it sits at this level rather than in `dates/` because it is not a date
control, and it is shared by `project/ActionRow.tsx` and `engage/ActionList.tsx`
so it belongs to neither.

Not owned: the Dexie schema, the write path and the read path (`../db/`), the
sync loop and the HLC (`../sync/`), the route table and `pushState`
(`../routes.ts`, `../nav.ts`), the GTD rules themselves (`../domain/`, ported
from `internal/gtd/domain`). Everything above this folder is the sub-root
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
- **A `mutate.ts` call that can throw must be `await`ed inside a `try`/`catch`
  and its failure surfaced in a `role="alert"`. A `void`-ed throwing mutation is
  a bug, not a style choice.** `void save(x)` on a rejecting promise produces an
  unhandled rejection, no user-visible feedback, and a field the user believes
  was saved. The rule is now load-bearing because M9 made the **field-edit**
  entry points throw on blank or unstorable text — `updateItemText`,
  `updateProject`, `createContext`, `renameContext`, `setDelegatedTo`,
  `updateItemDetail`, `delegateItem`. Concretely, for every such call site:
  - `await` it, catch, and render the message inline near the control.
  - **Keep the editor open and keep the user's text.** Never clear an input
    before the promise settles — `ContextManager`'s `setName('')` moves *after*
    the await for exactly this reason.
  - The pattern is already established by `ActionRow`'s waiting-for panel and
    `InlineDateEditor`; copy it rather than inventing a second one.
  - **Capture entry points are the deliberate exception** and must stay
    `void`ed: they clear the field synchronously and truncate rather than
    throw, because awaiting is what the capture-latency budget forbids and a
    throw there would delete the user's text. See `../../DOX.md`, "Capture
    truncates. Field edits throw."
- Presentational state (the current clarify level, the session skip set, a
  half-typed form) lives in React state. The queue itself is **derived** from
  Dexie — the position is not state, which is why a reload legitimately
  re-shows skipped items.

### The row contract — read this before building or rebuilding a list row
**A row body is never a control. A destructive verb is a named control of at
least 44 CSS px.** Both halves are non-negotiable, and both were learned from a
real report: Engage's row title was a full-width `<button>` wired straight to
`setItemStatus(id,'done')`, so the most likely tap on the most-used screen
silently completed the task, removed it from every list the app has, and — on a
repeating row — advanced the series. "Whenever I click on a task body, it just
disappears."

Concretely, for every row component in this folder:

- The title is an inert `<span>`. No `onClick`, no `role`, no tab stop. The
  largest region of a row is allowed to do nothing; that is the price of it
  being safe.
  - **One exception, Engage (M18, the user's request):** the row's main column
    — title line and meta line — is one `<button aria-label="Edit <title>">`
    that opens the full-screen task editor. It **navigates and never writes**,
    so the contract's danger (a body tap that completes or removes the row)
    cannot return through it: the worst a mis-tap does is open a screen whose
    Back is free. The title `<span>` inside it is still a plain span. The
    project view's title stays inert.
- Completion is a **leading checkbox** in a `min-h-[2.75rem] min-w-[2.75rem]`
  wrapper, with an accessible name — `Complete <title>` on an open row,
  `Reopen <title>` on a `done` row (unchecking runs `promoteNextAction`). This
  is the one control on both Engage and the project view; a `text-xs underline`
  micro-link is not a thumb target and is not an acceptable substitute.
- **One deliberate exception: the Capture tab's recently-captured strip
  (`ItemList.tsx`).** Its single control is a compact `text-xs underline`
  `delete` link, not a 44px control, and it has **no** completion control at
  all. This is the user's explicit preference for that strip's look, and it is
  sound for a specific reason: the contract exists mainly because a mis-tap used
  to be unrecoverable, and delete there has been **undoable** since M8. The row
  body is still inert. Do not extend the exception to a working list — Engage
  and the project view are where the contract earns its keep. (History: PR #10
  brought this strip up to the contract; 1.4.1 reverted that at the user's
  request.)
- Every button carries an `aria-label` naming its verb **and its row**. An
  unlabelled icon button is a defect, not a style choice.
- **`min-w-0` belongs on text that may truncate, never on a field that must be
  typed into.** Every `min-w-0 flex-1` in this folder is on a truncating
  `<span>` — `ItemList`, `UndoBar`, `ROW_TITLE_BOX`, `WhoChip`,
  `DateBadges`'s head suffix — i.e. on something whose job is to give way. On
  an `<input>` it removes the one floor the browser provides (an input's
  intrinsic min-content width, measured at 218 px), so beside any fixed-width
  sibling — a native `input[type=date]`, a button whose label is a tab's name —
  the field collapses toward zero with no test failing: the Engage add form's
  title input rendered **30.72 px** wide at 412 px that way (M16). If a typed
  field must share a line with a fixed-width control, give the field its own
  line or let the fixed control be the one that shrinks. jsdom cannot see this;
  the measured check is M-40.
- A destructive action that cannot be undone gets an explicit two-step confirm
  instead (`deleteProject`, "Complete all", `deleteContext`). Undo where undo is
  feasible; confirm where it is not; never neither.
- Rejected in M11–M17, then **adopted on Engage in M18 at the user's
  request**: giving the big inert region a *safe* use. The old objections were
  that the same title does nothing in the project view, and that "tap the
  words, get a picker" is its own surprise. M18 answers the second by opening
  one predictable place — the whole task, every field — rather than a picker,
  and accepts the first: the project view keeps its inert title until a later
  milestone moves it to the same editor. Do not extend the button to any other
  list without the same decision.

### The one-line row — Engage and the project view (M11)
Both working lists render one fixed row, built from the class strings in
`item/rowLayout.ts`:

```
<li class="py-2 …focus/leader classes…">
  <div ROW_LINE>                flex min-h-[2.75rem] items-center gap-2
    [checkbox wrapper 44×44]
    <div ROW_MAIN>              flex min-w-0 flex-1 flex-col
      <div ROW_TITLE_LINE>      flex h-6 min-w-0 items-center gap-2 overflow-hidden   (24 px)
        <div ROW_TITLE_BOX>     min-w-0 flex-auto
          <span ROW_TITLE title=…>  block truncate text-base
        [WhoChip — waiting-for rows only]
      <div ROW_META>            relative flex h-4 flex-wrap items-center gap-x-1 overflow-hidden whitespace-nowrap text-xs (16 px)
        <span ROW_HEAD>         flex min-w-0 items-center gap-1 overflow-hidden
          [↻ marker, repeating rows] [primary date] [chip(s)] [+N]
        [ROW_STATUS > StatusBadge, someday only] [project chip, Engage only] [secondary date badges]
    [pending — Engage, only while a change waits]  …trailing controls, each shrink-0…
  …the open panel (dates / edit / menu / who), below the line…
```

- **60 px by construction.**
  - The 24 px title line plus the 16 px meta line is 40 px, inside the 44 px
    line the checkbox sets; add `py-2`.
  - So every closed row is 60 px (61 px with the `divide-y` border), whatever
    its title length, chip count or badges. That is the height `UndoBar` is
    sized to.
  - A Save that retitles or retags changes only text inside a clipped line,
    never a class, so it moves no row.
  - jsdom cannot measure this (1.4.1 shipped a shift with a green suite). It is
    M-25, measured in headless Chromium, and it passed on 1.5.0.
- **The literal strings are pinned** (`bothRowsUseTheSharedRowLayout`), not just
  the imports. Every row test compares against the imported constant, so a
  constant that lost `truncate` or `whitespace-nowrap` used to pass on both
  screens.
- **The meta line is a protected head and a droppable tail (R3).**
  - **The head.** `ROW_HEAD` is `ROW_META`'s first child. The first item on a
    flex line can never wrap, so the head always shows. It holds, in order:
    the ↻ marker (repeating rows only); the primary date badge (**since M14 the
    occurrence when the row has one, otherwise the deferral** — the head badge
    must explain the row's placement); the chip(s); `+N`.
  - **The tail** is `ROW_META`'s remaining children, in this order:
    - `ROW_STATUS` (`min-w-0 grow basis-[3rem] max-w-max truncate empty:hidden`),
      wrapping `StatusBadge`, which since M12 renders `someday` only — a
      waiting row's wrapper is empty and hidden;
    - on Engage only, the project chip
      (`max-w-[8rem] shrink-0 truncate rounded bg-blue-100 px-1 text-xs`);
    - `DateBadges`' secondary badges — the repeat rule and the duplicate count
      (`shrink-0`).
  - **How the tail drops.** Tail items are placed while they fit on line 1. The
    first one that doesn't — and every item after it — wraps onto line 2. A
    16 px (`h-4`), `overflow-hidden` `ROW_META` never shows line 2. So every
    tail item is whole or absent; the status shows at 48 px or more, or not at
    all. Line breaking happens before shrinking, so a dropped item claims no
    width.
  - **Rejected, and measured:**
    - letting tail items shrink left 8–13 px glyph fragments — the project chip
      showed one at every phone width;
    - wrapping only the date badges inside their own container left a blank
      ghost gap, because wrapped-away items still count toward that
      container's flex basis.
  - **`DateBadges({ …, part: 'head' | 'tail' | 'all' })`** renders bare spans,
    with no container element. The rows put `part="head"` inside `ROW_HEAD`, and
    `part="tail"` after the status and the project chip. `ROW_YIELD` is gone.
- **The title line carries the who (M12).** `ROW_MAIN`'s first child is
  `ROW_TITLE_LINE` (`flex h-6 min-w-0 items-center gap-2 overflow-hidden`) on
  every row, so a status change never changes a class. It holds
  `ROW_TITLE_BOX` (`min-w-0 flex-auto`) around the unchanged `ROW_TITLE` span
  and, on a waiting-for row, `WhoChip` after it.
  - **The chip:** `relative flex h-4 min-w-[3.5rem] max-w-[7rem]
    shrink-[100000] items-center gap-0.5 rounded bg-gray-200 px-1 text-xs` —
    a 12 px hourglass (Lucide `hourglass`, ISC, `aria-hidden`), an `sr-only`
    `Waiting for ` prefix as a direct child of the positioned chip, and the
    who in a `min-w-0 truncate` span; `waiting` when the who is blank. It is
    inert (no handler, `title`, role or tab stop), and the only place
    `delegated_to` is rendered.
  - **Give-way:** the who shrinks to its 56 px floor first, then the title
    truncates. On Engage the who is always ≥ 56 px and the title ≥ 58 px,
    even pending at 360 px.
  - **Why the title line, not the head:** pending at 360 px the meta line is
    122 px, and the ↻ marker, one chip floor, `+N` and the gaps already take
    94 px, so a readable who does not fit there in any order without clipping
    `+N`.
  - **The meta line is untouched.** `StatusBadge` renders `someday` only, so a
    waiting row's `ROW_STATUS` is empty and hidden.
  - **Measured by M-30** on `0fd5eed`: the chip last on the title line,
    ≥ 56 px and inside the row, in Waiting, Scheduled and the project view;
    `Sam` whole; a 200-character who cut to a 34 px text box at 360 px.
- **The muted title — the one new visual state (M14).** On **Engage's Next tab
  only**, a row that has not started yet renders its title span with
  `text-gray-500` appended to `ROW_TITLE`: `muted = filters.list === 'next' &&
  notYet(r, today)`, where `notYet` is `queries.ts`'s one predicate (the row's
  defer date if it has one, else its chore occurrence's day, strictly after
  today). One rule, so the two reasons to be grey cannot disagree.
  - **The title span and nothing else.** Greying the `<li>` would inherit into
    the context chips, whose `bg-gray-200` puts `#6b7280` at ≈3.9:1 — under the
    4.5:1 floor the root DOX enforces by source scan — and would make the live
    `⋯` button read as disabled. The title is the row's identity and the only
    element carrying no colour of its own.
  - **Zero geometry.** A colour utility changes no box, so M-25 / M-30 / M-33
    cannot move; M-36 re-measures only as a control.
    `engageRowTitleTruncatesAndMetaLineNeverWraps` uses `toContain(ROW_TITLE)`,
    so appending keeps it green, and `rowLayout.ts` is untouched — the project
    row never greys.
  - **Colour is never the only carrier.** A greyed row always also renders a
    date badge that explains it: `From <defer>` when a defer causes the grey,
    the bare occurrence chip when a chore's due day does. No `sr-only` node is
    added — inside `ROW_META`'s `overflow-hidden` that is the 468 px page bug
    M11 fixed.
  - **Next only.** In Waiting and Someday nothing is immediately actionable, so
    a grey would distinguish nothing. The rule is one sentence: *grey means it
    is in Next but has not started yet.*
- **Trailing controls.**
  - Engage (M13): `pending` (only while a change waits — see below), then one
    `⋯` action menu. The `edit` and `dates` words are **gone**: a third control
    does not fit (a `⋯` beside them leaves `ROW_MAIN` at 82 px pending at
    360 px, under the head's own 94 px minimum, which clips `+N`), and dropping
    the two words gave every row **61 px** more meta line — measured, not
    predicted (M-33).
  - Project row: `⋯`, unchanged.
  - **Both rows now carry the same control**: same class string, same `⋯`
    glyph, same `Actions for <title>` name
    (`theMenuButtonHasTheSameNameOnBothScreens`). `⋯` still has exactly **one**
    meaning app-wide — *this row's action menu* — but it now has it on both
    working lists rather than on one.
- **The give-way order on a narrow phone, first to last.** `+N` and the marker
  never shrink.
  1. Tail items drop whole, from the first that doesn't fit onward. The status
     first truncates down to 48 px.
  2. Each chip (`min-w-[2.75rem] shrink-[100000] truncate … text-center`)
     shrinks to its **44 px floor**, and never below it.
  3. The primary date badge (`min-w-0 shrink truncate`) truncates.

  Do not "simplify" this back to clipping at the right edge in DOM order. The
  date badges alone fill a narrow Engage line, and that model lost every chip
  and its `+N` on every dated row at every phone width (measured on the R1
  build).
- **The chip factor is `shrink-[100000]`, and the number is load-bearing
  (R4).**
  - **Why.** Flex shrink is proportional, and `text-overflow: ellipsis` fires on
    any overflow at all. At `shrink-[100]` the date gave up a fraction of a
    pixel whenever a chip absorbed a deficit. So at 390 px a one-off drew as
    "On Tue 15 Sep, 2p…" while its chip still had room.
  - **At 100000** the date's share of any deficit is under 0.0015 px, below a
    layout unit. A date now truncates only once every chip in its head is at
    the floor.
  - **Do not lower the factor.** And do not instead give the date a factor
    below 1: flex factors that sum below 1 distribute only part of the deficit,
    so the head overflows and clips `+N`.
  - **"In full" means in full to the sub-pixel:** the rendered width is at
    least the natural width minus 0.01 px. An integer
    `scrollWidth`/`clientWidth` check misses a 0.2 px ellipsis, so M-25 measures
    at sub-pixel precision.
  - **The unconstrained clone must carry the element's computed font.** A
    span whose small size comes from its parent (the who's name) was measured
    at body size and misread as cut (found while running M-30).
- **The chip count is fixed per screen, never by layout, so `+N` is always
  true.**
  - `ContextChips({ contexts, max })`: Engage passes `max={1}` (one chip plus
    `+(n−1)`), the project view `max={2}`.
  - **The arithmetic that keeps Engage at one.** At 360 px the Engage meta line
    is 174 px synced and 122 px pending. Two floored chips (88 px), `+N` (about
    22 px), the marker (20 px with its gap) and the gaps would leave a
    repeating row's date about 30 px, even when synced.
  - A layout-dependent count is rejected. A chip squeezed to zero width under a
    `+2` makes a four-context task read as having two.
  - There is no wrapper element: the chips and `+N` are direct children of
    `ROW_HEAD`.
  - Chips are sorted `(name, id)` and are inert `<span>`s — no role, no
    handler, no tab stop.
  - The `+N` is `relative shrink-0` and carries an `sr-only` list of the hidden
    names.
- **The repeat marker (R4, the user's decision).**
  - **Which rows.** Every row with an `rrule` — calendar and completion modes,
    deferred repeats, and completed repeats in a project.
  - **What it is.** The head's first child: a ↻ drawn as an inline SVG (Lucide
    `rotate-cw`, ISC licence), in
    `inline-flex h-4 w-4 shrink-0 items-center justify-center text-gray-600`.
  - **Its name.** It is `role="img"`, named `Repeats <describeRule text>`, so a
    screen reader still gets the rule the row no longer shows. It has no `title`
    (which would read the rule twice) and no `sr-only` text, and it is not a
    control.
  - **A duplicated series** (`duplicateCount > 1`) turns it `text-amber-700`,
    and its name gains `— N open, keep one`. On a phone this is the only
    duplicate signal left, because the duplicate badge always drops.
  - **No marker** on a one-off, or on a row whose rule was cleared.
  - **Size.** Exactly 16 px, so it meets the sliver rule, and the markers line
    up in a column. `DateBadges` renders it inside `head` and `all`, so neither
    row references it.
- **Engage shows `pending` only while a change waits (R3, the user's
  decision).**
  - **Markup:**
    `{pending.has(r.id) && <span className="shrink-0 text-xs text-amber-600">pending</span>}`,
    in `ROW_LINE` just before `edit`. A synced row has no status element at all:
    not hidden, not empty, not `sr-only`.
  - **What it bought.** About 46 px of Engage meta line: 174/204/226 px synced
    at 360/390/412 px, and 122/152/174 px while pending.
  - **Nothing moves.** Pending → synced moves no row, because the height is the
    checkbox's and `ROW_META` is `h-4`. It moves no button either: `ROW_MAIN`
    is `flex-1`, so `edit` and `dates` stay flush right. Measured.
  - **No per-row "synced" for screen readers either.** The header `SyncStatus`
    carries the aggregate.
  - **Scope.** The capture strip (`ItemList`) keeps both `pending` and `synced`
    on purpose, because it is the landing confirmation. Project rows never had a
    sync word.
- **`ROW_META` is `relative`, and must stay so.**
  - Tailwind's `sr-only` is `position: absolute`, and `overflow-hidden` clips
    only the descendants whose containing block it is.
  - On an unpositioned `ROW_META`, the `+N`'s `sr-only` text escaped to its
    static position and made the whole page 468 px wide at every phone width,
    so the document scrolled sideways. jsdom cannot see this either.
  - The `+N` span is `relative` too, so the component contains its own
    `sr-only` child wherever it is mounted.
  - Rule: any `sr-only` inside an `overflow-hidden` box needs a positioned
    ancestor inside that box.
- **The sliver rule.** No visible meta-line item, `+N` excluded, may be between
  0 and 16 px wide.
  - Visible width is the item's box, clipped by every `overflow-hidden`
    ancestor up to and including `ROW_META`.
  - An item wrapped onto the hidden second line counts as 0.
  - The head/tail structure guarantees the rule; M-25 measures it.
- **Accepted, as measured by M-25 on `b9b3069`:**
  - **At 360 px** a dated Engage row's chip gives way: weekly 54 px,
    completion-mode 52 px, a one-off or a timed repeat at the 44 px floor. A
    date with a time is truncated (`Mon 14 Sep, 2pm`, `On Wed 16 Sep, 2pm`).
  - **At 390 px** those dates are in full and their chips truncated.
  - **At 412 px** everything is in full.
  - **Pending rows** truncate their dates at 360 px.
  - **The secondary date badges** drop from Engage rows at every phone width.
    The marker says the row repeats, and the `dates` panel has the rule.
  - **A long who** truncates in its chip — at the 56 px floor, about five
    characters beside a long title (M-30).
  - **Cosmetic, and not new in M11:** on the keyboard-focused row, the gray date
    pill blends into the gray row highlight.

  Nothing on the row is ever false, and the detail is one tap away (`dates`,
  `edit`).
- `DateBadges` has only these two consumers. Its badge spans keep their M10
  class prefix (`rounded px-1 text-xs <colour>`) with the part suffix appended,
  so the M10 badge pins hold.

### The undo contract
- **The bar's height is a contract, not styling.** It appears in place of a row
  that has just left the list, so if its box is not exactly a row's, completing
  the first item shifts everything below it — which makes ticking several rows
  in a row genuinely hard on a phone. The arithmetic: a row is `py-2` (16px)
  around a 44px control = **60px**; every screen renders the bar in a
  `space-y-2` container directly above the list, so the 8px gap leaves the bar
  exactly **52px** = `h-[3.25rem]`, which is `py-1` around the same 44px
  control. Two consequences, both pinned by tests in `UndoBar.test.tsx`:
  - **No border on the container.** 1px top and bottom is +2px of height for
    decoration; the background and rounding carry the affordance instead.
  - **The label never wraps** (`truncate` + `min-w-0`, which a flex child needs
    for truncation to work at all). A long title would otherwise take a second
    line and change the bar's height *per task*, so the list would shift by a
    different amount on every completion.
  The buttons keep their >=44px minimum — the row contract above outranks the
  height arithmetic, and 44 + `py-1` = 52, so the two agree exactly rather than
  competing. **Use an arbitrary value, not a scale step:** `h-13` does not exist
  in Tailwind's default spacing scale (it jumps 12 -> 14) and would silently
  compile to nothing.
- **The shared bar is sized by arithmetic to a 60px row, so it only fits a
  list whose rows are 60px.** A list with shorter rows still shifts when an item
  leaves. There are two correct fixes, and which one applies is a design call:
  - **Bring the rows up to the contract** (a 44px control makes a row 60px, and
    the shared bar then fits automatically). Engage and the project view do
    this.
  - **Don't use the shared bar; render the undo as an `<li>` inside the list,
    built from the list's own row class string.** Then it matches **by
    construction** — same classes, same base-size label, identical height for
    any font or line-height — and because it sits inside the `<ul>` there is no
    `space-y` gap to add height. The capture strip does this: its compact rows
    are ~40px and are meant to stay that way.
  - **Same height is necessary but not sufficient — the undo row must also sit
    in the deleted row's own slot.** Pinned to the top of the list, it only
    avoided a shift when the *top* row was deleted: delete one further down and
    every row **above** it moved down by one. That shipped in the first version
    of 1.4.1 and was caught only by measuring rows in a real browser (+40px and
    +41px) — the jsdom suite was green, and the same-height tests could not see
    it, because the heights *were* equal. Place the undo row by the deleted
    row's **sort key**, not by its index: the capture strip positions it by the
    deleted item's `created_at`, the key the list is sorted by, so a capture
    made while the undo row is showing sorts in above it instead of pushing it
    into the wrong gap. The anchor is tied to the pending undo by item id, so a
    stale one can never place a different undo. Pinned by
    `theUndoRowTakesTheDeletedRowsSlot`, `theUndoRowTakesTheTopSlotAndTheBottomSlotToo`, `aNewCaptureWhileUndoIsShowingSortsAboveTheUndoRow` and
    `undoRestoresTheRowIntoTheSameSlot`. Pinning it back to the top fails the
    first three. Re-measured in headless Chromium afterwards: the undo row lands
    in the deleted row's slot, and every other row moves 0px, for a top and a
    middle delete alike.
  - **The slot's index must not be computed by trusting `items` to already
    have dropped the deleted row — it can still contain it.** `items` (Dexie's
    liveQuery) and `anchor`/`undo.pending` (plain React state, set
    synchronously by `deleteRow` the instant `deleteItem` resolves) are two
    INDEPENDENT async sources with no ordering guarantee between them. This
    shipped as a real bug in 1.4.1/1.4.2: under load (a full-suite run, not an
    isolated one) `items` could still contain the just-tombstoned row for a
    render or two after its undo row started showing, rendering **both** —
    the stale row and its undo placeholder, side by side. The jsdom suite was
    green throughout, because the isolated-file runs never hit the timing that
    exposes it. The fix is `placeUndoRow` (its own module,
    `src/ui/placeUndoRow.ts`, not inline in `ItemList.tsx`, for the same
    react-refresh-boundary reason as `whenSeed.ts`): it filters the anchor's
    id out of `visible` **unconditionally**, not only when found, so the
    rendered list is a pure function of `anchor`/`undo.pending` and can never
    disagree with the undo row about whether that row still exists — this
    holds regardless of which of the two async sources updates first. Pinned
    by a **deterministic unit test** (`placeUndoRow.test.ts`,
    `dropsTheAnchoredRowEvenWhenItemsHasNotCaughtUp`) that feeds the
    adversarial input directly — `items` still containing the anchored row —
    rather than trying to reproduce a timing race in an integration test.
    **Do not inline this logic back into `ItemList.tsx`** trusting `items`
    directly; that is exactly the regression this test exists to catch.
  Prefer the second wherever a list's rows are not 60px: arithmetic matching is
  what produced the `h-13` trap and depends on font metrics, while a shared
  class string cannot drift. Either way, **every title and the undo label must
  truncate to one line** — a wrapped title is a taller row, and deleting it
  would swap a two-line row for a one-line undo row. Pinned by
  `theUndoRowIsBuiltFromTheSameClassesAsAnItemRow` and
  `theUndoRowSitsInsideTheListNotAboveIt`; both were checked by mutation (a
  different class on the undo row, and moving it back above the list).
- **Undo is a new forward mutation, never a rollback.** Both inverses
  (`undoComplete`, `undoDelete`) go through `applyLocal` and stamp a **fresh,
  strictly greater** HLC. Nothing in this folder may rewind or re-stamp an
  `updated_at`; that would turn last-writer-wins into last-syncer-wins. See
  `../../DOX.md`.
- **Screen-local, single level, no timer.** `useUndo()` holds one entry in plain
  React state, owned by the screen that performed the mutation. It dies when the
  user undoes it, dismisses it, performs the next undoable mutation on that
  screen (`record()` replaces it), or navigates away (unmount). There is no
  redo and no stack.
- **A timed toast was rejected, with reasons — do not add a snackbar.** This app
  has no timer-driven state anywhere except `useToday`'s midnight `setTimeout`
  (which writes nothing), the sync loop's debounce, and Clarify's hand-off
  expiry (`clarify/useHandoffUndo.ts`, which writes nothing and is cleared on
  unmount); a timer that mutates
  React state is a fire-after-unmount hazard against a suite that fails on one
  `act()` warning. And a 5-second window loses exactly the user who needs it —
  the mis-tap is noticed when you look back and the row is not there, which is
  not reliably within five seconds. "Until the next mutation" is strictly more
  forgiving and strictly less machinery. Accepted cost: a stale bar can sit on
  screen; it names its item and has a Dismiss.
- **A filter change does not clear it.** The entry is id-based and stays valid,
  and `ActionList` is not remounted by a filter change, so switching Engage tabs
  keeps the bar. Deliberate.
- **Scope: completion, item deletion, and (M13) a status move from an Engage
  row menu — from row-level sites only.** Out, each with a reason: reopen
  (non-destructive, same control again), "Complete all" and `deleteProject`
  (dialog-guarded, and the cascade makes an inverse a different and larger
  transaction), `deleteContext` (same, and it loses tags, never items), an
  Edit or Dates save (`editAndDatesStillRaiseNoUndoBar`), and — since M15 — **an
  add**. The add's reason is the sharpest of them: `useUndo` holds exactly one
  entry and `record()` replaces it, so an add would evict the undo for a
  completion the user may have just mis-tapped, trading a *recoverable
  destructive* action for a *non-destructive* one. The add's confirmation is a
  timer-free `role="status"` notice instead, and the row arrives visibly, which
  is the opposite of the case undo exists for.
- **The status verbs are undoable on Engage and NOT in the project view, and
  the asymmetry is the point.** M8 excluded the project view's `w`/`s` because
  *the row stays on screen* — its inverse is one visible keystroke away. On
  Engage the row **leaves the list**: it moves to another tab, and an un-parked
  non-leader project action leaves Engage altogether. That is exactly the case
  undo exists for, so `Someday`, `Make it a next action` and a successful
  `Waiting for…` each record an entry. Do not "unify" the two screens by adding
  undo to `w`/`s` or removing it from the menu; the difference in what the user
  can see is the whole reason.
- **A status undo costs no new machinery.** `useUndo`'s third variant,
  `{ kind: 'status' }`, dispatches the existing `undoComplete` with an **empty
  `spawnedIds`**, which reduces to "write `priorStatus` back at a fresh HLC".
  Zero lines of `mutate.ts`, no new `UndoEntry` shape, and `useUndo`'s import
  set is unchanged, so `useUndoImportsOnlyMutate` still holds.
  M38 added one optional field to that shape, `wasPinned`, and one optional
  `repinId` to the delete variant, so an undo re-pins a row that was the Next
  pin; the import set is still React plus `../db/mutate`.
- `UndoBar` takes a string and two callbacks. Giving it any knowledge of Dexie,
  `mutate` or the item shape breaks the entry-chunk rule below.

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
- **`useUndo.ts` is in the entry chunk; `UndoBar.tsx` is not.** `ItemList` is
  a static import in `App.tsx` and uses `useUndo`, so that hook is on the
  capture path — which is free only because it imports React plus
  `../db/mutate`, which `ItemList` already pulls in. `ItemList` no longer
  renders `UndoBar`, so `UndoBar` now ships in its own lazy chunk, reached only
  from Engage and the project view. Measured: the entry chunk fell **753 B**
  (293,837 -> 293,084) when that edge was removed. Adding a Dexie or
  `queries.ts` import to `useUndo` still breaks the rule outright; importing
  `UndoBar` from anything static puts it back on the capture path.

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
- **Enter and Space yield to a focused control (M11).**
  - `isControl(el)` in `keys.ts` is pure and zero-import. It is true for a
    `button`, a `summary`, an `a[href]`, or an element whose `role` is `button`,
    `tab`, `checkbox`, `radio`, `switch`, `menuitem`, `option` or `link`.
  - Engage's `Enter` and the project view's `Enter` and `Space` return early
    when it holds for `document.activeElement`. So a focused button's own
    activation runs, and no screen verb does.
  - The bug it closed: before M11, Enter on *any* focused button — a `dates`
    expander, a filter tab — cancelled the button's own activation and
    completed the highlighted Engage row (or promoted, and with Space completed,
    the focused project row). `/` then Enter completed a task.
  - Letter verbs still fire with a button focused, exactly as they always did.
  - Text fields are `isTyping`'s job, not `isControl`'s.
  - `KEYMAP` is unchanged (`keymapIsUnchangedByM11`).
- **A completion key skips a row whose Edit panel is open** (project `Space`),
  for the same reason that row's checkbox is disabled — see "The row Edit
  panel" below. Engage's `Enter` no longer needs the skip: since M18 no Engage
  row holds an editor (editing is a separate screen).
- Deliberate: on `/` (Capture) the capture field holds focus from the first
  frame, so `g`-chords and `?` are unreachable there until `Esc` or a click
  away. The capture field must never lose a keystroke to a shortcut.

**Per-screen handlers** — one `useEffect` listener each, bound to `document`,
disabled while `isTyping()`:

| Screen | Key | Verb |
| --- | --- | --- |
| Clarify L1 | `a` | actionable -> level 2 |
| | `s` / `r` / `t` | someday / reference / trash |
| | `k` | skip (session-only; leaves it in the inbox) |
| | `u` / `Esc` | undo the last decision (`Esc` falls through the global layer when no overlay/field) |
| Clarify L2 | `d` | do it now -> `done` |
| | `n` | next action |
| | `p` | project |
| | `w` | delegate -> `waiting_for` + who |
| | `x` | decompose |
| | `Backspace` | back to level 1 |
| Organize | `c` / `j` | contexts / attach to project |
| | `d` / `r` | defer until / when (focuses the When control's first tab) |
| | `Enter` / `Esc` / `Backspace` | commit / skip organize (`Esc` still files the item) / back |
| Project detail | `a` `[` `]` `j` `k` | add / move up / move down / focus down / focus up |
| | `Enter` | make the focused row the next action — **also un-waits, un-parks and reopens** |
| | `w` / `s` | waiting for someone (opens the row's inline who panel) / park as someday |
| | `space` `#` | complete (skipped while that row's Edit panel is open) / delete the focused row |
| Engage | `a` `j` `k` `Enter` `1`–`9` (+ global `/`) | **add a task to this list (M15: focuses the add field)** / down / up / complete / toggle context 1–9; `/` focuses the filter bar's selected tab |
| Task editor (M18) | `Esc` | back to the list — asking first when there are unsaved changes. While a field has focus the global layer's `Esc` blurs it instead, so leaving takes a second `Esc` |

- **Clarify's `?` is deleted** — its `level === 'help'` state and inline "Key
  help" panel are gone; `?` is the global overlay everywhere.
- **Clarify's title and note are LIVE fields on every step that keeps the item
  (M19) — there is no `e`/"Edit" key or mode.** `clarify/ClarifyText.tsx` is
  mounted once by `Clarify.tsx`, at L1, L2, Who? and Organize, as a direct child
  of the section and outside every form (so Enter in the title submits nothing,
  and the sticky title travels the whole section). `Clarify.tsx` owns
  `editTitle`/`editNote`, seeded from the queue head on `curId` change (identity
  only — re-seeding on every `current` object change, which a background sync can
  produce, would clobber text the user is mid-typing).
  - **`flushEdit()` runs before every verb that moves forward** — L1's verbs,
    L2's verbs, Who?'s Continue, Organize's Commit, Skip and `Esc` — mouse or
    keyboard. A verb whose flush fails (blank/over-long title) does **not**
    proceed: the error surfaces inline (`role="alert"`) and the item stays put
    with the typed text still visible, same rule as every other field-edit in
    this app (§3.4).
  - **It compares against `textSeed`, never the live row,** and writes only the
    changed field. The row stores a trimmed title and a sync can change it; read
    as user edits, those would re-write at every step and overwrite the other
    device's change.
  - **Going Back never flushes and never writes.** The text stays in the fields
    and the next forward verb commits it. `u`/`Esc` (undo) does not flush either
    — it reverses a *prior* decision, and by the time it reaches `handleVerb` the
    fields are already unfocused (`isTyping` suppresses it otherwise).
  - **Project and Decompose are exempt:** both trash the source, so an edit would
    land on a discarded row. Project's fields seed from the typed fields (the
    closure's `current` predates the flush); Decompose shows a `TaskHeading`.
- **Clarify's Project step is `NewProjectForm` (M20).** `p` seeds a
  `ProjectDraft`: title **and outcome** from the typed title, the project's
  **description from the typed note**, and one **empty** action. The next
  action is never prefilled and never falls back to the item's title. Left
  blank, the project is created stalled. Focus lands on the Next action field.
  Create calls `createProject(d, { sourceItemId })`, and the undo entry is the
  write's `spawned` list (project, every action, links). Back returns to L2 and
  writes nothing. **Since M22 it asks first when the draft differs from its
  seed** (`dirtyFrom="initial"`, Clarify's own `useLeaveGuard` and
  `DiscardDialog` while `level === 'project'`), so a tab switch or g-chord asks
  too. An untouched step leaves at once.
  **Since M23 the step may start from a template** (the form's own picker,
  below). Clarify passes nothing new: the seed is unchanged, and undo still
  removes everything through `spawned`.
- **Every Clarify step past L2 has a Back (M19).** Who?, Project and Decompose
  return to L2. Organize returns to L2 on the `n` branch and to Who?, name intact,
  on the `w` branch. Organize's Back drops the panel's unsaved picks without
  asking: nothing was written and it means the decision is changing. `Enter` on
  the focused Back button is Back, not Organize's document-level commit.
- **L1's `Actionable` and `Trash` buttons are colour-highlighted** (light green
  / light red — `bg-green-100 border-green-400 text-green-900` and
  `bg-red-100 border-red-400 text-red-900`) so the two ends of the decision read
  at a glance; `Someday`/`Reference`/`Skip` stay neutral. `'a'`/`'t'` never
  appear in L2, so `verbClassName` applies unconditionally with no level check.
  Pinned by `actionableIsGreenAndTrashIsRedAndNothingElseIs`.
- **L2's order is Do it now, Next action, Project, Delegate, Decompose, Back**
  — the common path (complete it / give it a slot / make it a project) before
  the two verbs that open another screen first. `p`'s label is `Project`, not
  "Make a project" (the subsequent form's `aria-label` was renamed to match).
  Key bindings are unchanged; only the array order and the one label moved.
  Pinned by `l2OffersDoItNowNextActionProjectDelegateDecomposeBackInThatOrder`.
- **Engage's own `/` handler is gone** — `/` is global; Engage registers its
  filter bar's **selected** tab as the primary input. Since M12, Scheduled is
  the first tab, and since 1.6.1 it is also the default; the selected tab
  keeps `/` on the open list and follows the chosen one
  (`slashFocusesTheSelectedTab`). `1`–`9` stay screen-local.
- `d` / `r` are **panel-local** and collide with nothing: the organize panel
  owns its own handler, so clarify L2's `d` (do it now) is not mounted while it
  is open, and `c` / `j` / `Enter` / `Esc` keep their meanings. **The panel has
  no `u`** — it was the Due field's key and went with it (`organizePanelHasNoUKey`:
  pressing it does nothing). The panel's keys were never in `KEYMAP`, so M10
  touched no `KEYMAP` entry; only this hand-kept table changed.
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
- **There is no `u` verb outside Clarify, deliberately.** Undo is reached by
  tapping the bar's Undo button (a normal focusable button, so Tab reaches it).
  The bug undo exists for is a *thumb* bug; a keyboard verb does not address it.
  And `documentedScreenKeysAllHaveAnEffect` fires every documented key at a
  mounted screen and requires an observable effect — a documented `u` on Engage
  with nothing pending would fail, and the only way to satisfy it would be to
  give `u` an effect when there is nothing to undo. Clarify's `u` is documented
  because an undo entry is always reachable in that flow; the precedent does not
  transfer. `keymapIsUnchangedByM8`, `keymapIsUnchangedByM10` and
  `keymapIsUnchangedByM11` pin that no scope gained or lost a key.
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
  rollback. It has no timer, except for references (below). **A do-now undo entry takes `spawned` straight from `clarifyDoNow`**
  — never `mintedId` alone. Building it by hand from `mintedId` left the minted
  *context links* out of `spawnedIds`, so undoing a do-now on a recurring item
  with contexts left live `item_contexts` rows pointing at a tombstoned item.
  Any future caller of a completion entry point inherits the same rule.
- **Clarify's Undo and the hand-off.** gtdd hands a reference off to Strata
  (page written, item tombstoned) once its version has sat `SettleDelay`
  (15 s) on gtdd's clock, so an Undo of a filed reference expires before
  that. `UndoEntry.referenceIds` lists the items a decision files as
  `reference` — the source for `r`, the reference pieces of a decompose —
  and is `[]` for every other decision, whose Undo keeps no timer.
  `useHandoffUndo(entry)` feeds the pure `handoffUndoState`
  (`../db/handoff.ts`) from a liveQuery (`queries.referenceHandoffs`): the
  Undo has **expired** once any reference is no longer a live `reference`
  (the tombstone or another device's change arrived), or
  `HANDOFF_UNDO_WINDOW_MS` (10 s, `SettleDelay` minus a 5 s margin for the
  Undo's own push) has passed since the earlier of its first push attempt
  of the filed version (the outbox entry's `first_push_at`, which a new
  version or a push the server did not apply drops, or after the ack
  deleted the entry, `meta.reference_pushes` for the row's version) and its
  ack (when the hook first sees the entry gone). The hook keeps a stamp once seen, since
  the ack or a new version clears it, and forgets it only when it comes off
  while the entry stays at the version it was stamped on: a definite
  refusal. The window counts from the earlier of the saved and the current
  stamp, so once set it never moves later except through that refusal rule
  (a newer version's later stamp does not restart it). The attempt counts
  because a push the server applied can lose its response and keep the
  entry. A reference never pushed (offline) keeps the Undo open
  indefinitely. Expired: the `u` verb is hidden, `u`/`Esc` write nothing (`doUndo` re-checks at the press, so a
  press between the window's end and the timer's re-render writes nothing
  either), and a `role="status"` line reads "Undo expired — it may already
  be in Strata." until the next decision replaces the entry. The wording
  hedges on purpose: the window can lapse while a push hangs, and a refusal
  (any 4xx) then brings Undo back. `doUndo` reads `undoRef`, which every
  decision sets together with the state, so a `u` pressed before the
  re-render undoes that decision, not the one before it; an entry the hook
  has not rendered with yet counts as open. An Undo of a
  reference calls `syncSoon()` instead of waiting out `scheduleSync`'s
  debounce, which every mutation restarts: it syncs at once, or right after
  the in-flight cycle's push, cutting its pull short. Accepted: an Undo pressed in time but pushed after 15 s (the
  device drops offline) still races the hand-off; see
  `../../../../internal/gtd/notes/DOX.md`. Pinned by
  `clarify/useHandoffUndo.test.tsx`, `clarify/ClarifyUndoRace.test.tsx` and
  `../db/handoff.test.ts`.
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
  - **The row carries two always-visible controls, a leading completion checkbox
    and `⋯`**; every other verb is a full-width ≥48 px labelled row inside the
    `⋯` menu. The checkbox replaced the `text-xs underline` `done` micro-link —
    M7 removed six such micro-links for being unreachable with a thumb and then
    left `done` as one; the row contract above finished the job. On a `done` row
    the box renders **checked** and named `Reopen <title>`, and unchecking calls
    `promoteNextAction`: one control, both directions, at both ends of the item's
    life. The menu's `Reopen as next action` stays — redundant on purpose,
    because it *names* the effect (the row becomes the leader) where a checkbox
    cannot. **Move up / Move down are absent on a non-`next_action` row**:
    `orderActions` filters to `next_action`, so `moveAction` would find
    `idx === -1` and write nothing, and a control that provably does nothing is
    worse than no control.
  - **Project rows show context chips (M11)**: two plus `+N`, inert, through
    `item/ContextChips.tsx`. `ProjectDetail` runs one `contextsForItems` live
    query over every action, completed ones included, and passes each row its
    list. A `done` row shows its chips and offers no Edit.
  - **The `⋯` menu on an open row gains `Edit: title, note, contexts…`**, after
    `Dates: defer, when…` and before `Delete`. A `done` row's menu stays exactly
    *Reopen as next action* + *Delete* (the M7 pin). `openRow.panel` is
    `'menu' | 'dates' | 'waiting' | 'edit'`. The Edit panel renders only on a
    non-`done` row, so a row that goes `done` by a pull drops it. Save and Cancel
    return to the menu.
  - **`ActionRow` performs no completion and no deletion itself.** It takes
    `onComplete` / `onDelete` props; `ProjectDetail` owns `completeRow` /
    `deleteRow`, which are also what `Space` and `#` call, so there is exactly
    one completion path and one deletion path on the screen and the undo entry
    cannot be recorded at one of them and forgotten at the other. `moveAction`,
    `promoteNextAction`, `setItemStatus(id,'someday')` and the waiting panel stay
    in-row — none is in undo scope.
  - **"Delete project" is two-step.** It sets `confirmDeleteProject`, which
    renders a `role="dialog" aria-label="Delete project"` block — the same shape
    as the `confirmDone` block above it — and only the confirm calls
    `deleteProject` and navigates. It is correctly labelled, so it broke no
    audit rule, but it is a one-tap unrecoverable cascade (since M24 it
    tombstones every live child and its links; it used to detach them) on a
    screen the user is on constantly. The confirm says so: *"Delete this
    project and all of its actions? This can’t be undone."* Undoing it would
    mean restoring N rows in a different, much larger transaction;
    where undo is infeasible, confirmation is the honest substitute.
  - **"Complete all" records no undo entry** and must not grow one: it is
    already behind a dialog naming every affected row, and an inverse would need
    a per-row `priorStatus` and a per-row mint set — a different `UndoEntry`
    shape for one dialog-guarded button. `completeAllRaisesNoUndoBar` asserts
    the absence.
  - **The waiting-for panel is `item/WhoPanel.tsx` (M13), shared with Engage**,
    and is inline and row-local — no modal, no focus trap, no
    new `Escape` semantics. It works because its input takes focus, so
    `keys.ts::isTyping()` is true and **both** this screen's handler and the
    global layer go quiet on their own; no handler needs to know the panel
    exists. Do **not** add a `KEYMAP.screen.project` `Esc` entry: fired with no
    panel open it does nothing, and `documentedScreenKeysAllHaveAnEffect` would
    fail — that test is the design telling you not to. Cancel is a visible ≥48 px
    button. An empty "who" is legal (you wait for parts as well as for people)
    and writes `delegated_to: ''`; the input is trimmed at the call site (a
    redundant second trim — see the `delegated_to` bullet in `../../DOX.md`).
    **`onSaved` fires only after a successful write**, before `onClose`: Engage
    passes it to record its undo entry, the project row does not pass it at
    all, which is how one component serves both screens' undo scopes.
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
  **Since M20 the list's input creates nothing.** Submit navigates to
  `/projects/new?title=…` with `state: { fromList: true }`, and `/` still
  focuses the input.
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
  Dexie: three dimensions — list, contexts and (M13) `untagged`. The tabs read
  Scheduled · Next · Waiting · Someday (M12), Scheduled is the default since
  1.6.1, and each task is in at most one tab (`queries.engageTab`, see
  `../../DOX.md`). **What each tab means, since M14:**
  - **Scheduled** is the calendar — every next action with an
    `occurrence_date` that is not a chore, sorted by that date, so missed work
    is first. It is the tab Engage opens on, which is why that is where the
    overdue signal now lives.
  - **Next** is everything you can just do: undated next actions, plus
    **chores** (completion-anchored repeats), plus future-deferred rows, which
    are greyed and sorted last rather than hidden (see "The muted title").
  - **Waiting** holds every `waiting_for` row whatever its dates; **Someday**
    ignores dates entirely.
  - A row never moves between tabs because the clock advanced — only the grey
    and Next's order change at midnight, with no write.

  - **A permanent add field sits above the list on every tab (M15,
    `engage/AddTask.tsx`).** The binding invariant is that **an add lands in
    the list you are looking at, under the filter you are looking at** — a task
    that disappears the moment you create it is indistinguishable from one that
    was never created.
    - **Placement:** `Engage.tsx`'s child, between `FilterBar` and
      `ActionList`, so the undo bar stays `ActionList`'s first child and its
      52 px adjacency contract is untouched. `ActionList.tsx` changed by **zero
      lines**. It renders on the empty state too — that is exactly when you
      want to add something.
    - **`role="group"`, not a `<form>`**: the disclosure contains
      `ContextPicker`, whose filter input would submit a real form on Enter —
      the same reason `InlineItemEditor` is not a form. Enter saves from the
      title and who fields; Enter in the context filter does nothing.
    - **No `autoFocus`, ever.** Engage is a reading screen and a deep-link
      target; autofocus would raise the Android keyboard over the list on every
      visit. `a` is the deliberate, opt-in way in.
    - **Per-tab fields — only what the tab's membership rule requires, plus (on
      Next) what the user asked for.** `More…` holds contexts on every tab, the
      who on Waiting, the When control on Scheduled (`On a date` /
      `On a schedule`) and — since M17 — the When control on **Next** restricted
      to `No date` / `After I complete it`, together with a `Defer until` field.
      Waiting and Someday hold contexts and nothing else.
    - **Next offers the chore modes, and only those (M17, reversing M15's U6).**
      `modes={['none','completion']}`. `On a date` and `On a schedule` stay absent
      and that is **forced, not chosen**: either would make
      `occurrence_date !== null && !isChore(r)` true, sending the row to
      **Scheduled** and breaking the binding invariant. There is no guard and no
      rejection, because Next's rule requires nothing — `No date` (the default)
      creates an ordinary Next task exactly as before. M15 declined this on the
      grounds that a new chore would arrive greyed at the bottom of Next; that is
      no longer true, because a fresh completion-mode anchor now seeds to **today**
      and `notYet` is strict, so the row is live and in its ordinary
      `(created_at, id)` place (`addingAChoreOnNextLandsInNextUndatedGreyFree`).
    - **Next has a defer field; no other tab does (M17, reversing M15's cut).**
      `DateField` + `deferChoice` unchanged: chips `Tomorrow` · `Next Monday` ·
      `Clear`, `min` tomorrow, and `deferError(value, null, today)` run **before**
      `addTask` — a today-or-past value shows `Defer to tomorrow or later.` in the
      form's existing `role="alert"`, keeps the typed text and writes nothing.
      Not on Scheduled (a defer there is inert for placement, so it would be
      noise), not on Waiting or Someday (out of scope by the user's own
      statement).
      - **The consequence is named at the point of choice, not warned about
        afterwards.** When a defer is set, `More…` shows one muted line:
        `Starts <date> — it will sit at the bottom of Next until then.` No alert,
        no block. M15 cut "any 'this will land greyed at the bottom' warning"
        *because the form could not set a defer*; it can now, and this is the
        honest form of the invariant — the row **is** in the tab, and the form says
        where to look. It describes a deliberate choice; it does not flag a mistake.
      - Both new fields reset after a successful add and on a tab switch, like the
        who.
    - **No new control is in the collapsed row on any tab.** Everything M17 adds
      is behind `More…`, so the collapsed DOM is byte-unchanged and every M16
      geometry case passes unmodified (`theCollapsedFormIsByteUnchangedOnEveryTab`).
    - **The collapsed layout is declared, not emergent (M16).** Next, Waiting
      and Someday render **one** line, `[title] [Add to <Tab>]`; Scheduled
      renders **two** — the title alone at full width, then `[date] [Add to
      Scheduled]` — at every width from 320 to 768 px. `flex-wrap` is not used
      here: with the title at `min-w-0 flex-1` (single-row tabs) or `w-full`
      (Scheduled) and the date at `min-w-0 max-w-[14rem] flex-1`, nothing can
      overflow sideways, so a wrap valve would only reintroduce a layout nobody
      chose — M15's did, giving three different shapes across 360→412 px and a
      **30.72 px** title input at 412 px. Every control carries
      `min-h-[2.75rem]`; the title input keeps `text-base`, because Android
      zooms below 16 px. The DOM shape is **identical on every tab** (only two
      class strings and the date input's presence vary), so switching tabs
      reconciles rather than remounts and cannot drop an in-progress
      composition. Geometry is M-40's job, in headless Chromium — jsdom does no
      layout, so `EngageAddTask.test.tsx`'s Y1–Y9 assert element parentage and
      class strings and **never** a width, a height or a line count.
      Measurements, the rejected splits and the 320 px limit:
      `docs/m16-add-form-two-rows-design.md`.
    - **The `More…` disclosure is a 16 px text link**, the app-wide micro-link
      pattern (`WhenFields`' *add a time*, `ItemList`'s `delete`), and is
      deliberately outside M-40's 44 px floor. Raising all of them together is
      an accessibility milestone; raising only this one makes the form
      inconsistent with the app.
    - **Scheduled's date is seeded to *today*** and is what makes the row
      Scheduled. The single guard: if the date is cleared, the add is rejected
      inline with `Scheduled holds work that happens on a date — pick one.`,
      keeping the typed text and writing nothing. A past date is **allowed** and
      sorts to the top as missed work — Scheduled is the calendar, not the
      future.
    - **One value, two editors.** The collapsed date input and the `More…` When
      control edit one `WhenValue` in component state; `addTask` receives
      exactly one `when`, so M10's "one control owns the when fact" holds.
    - **One value, two editors** applies to the length too: the collapsed date
      input rewrites only the anchor's *date*, preserving the time **and** the
      length (`theCollapsedDateEditDoesNotLoseTheEnd`).
    - **Inheritance is never invisible** — a muted `New tasks get @home, @work`
      line names what will be attached, and `More…` shows the same set
      pre-selected. Several chips are all inherited; `None` plus a chip means
      the chip wins. The picker re-seeds from the filter on mount, on every
      filter change, and after every successful add, which deliberately
      discards a manual choice made in `More…`.
    - **The submit button is named `Add to <Tab>`, not bare `Add`**, so it
      cannot collide with another `Add` in an `<App>`-rendered tree.
    - **An add raises no undo bar** — see "The undo contract".

  The row follows the
  row contract above — with M18's one exception, the main column is the
  **Edit button that opens the task editor** — a leading completion checkbox, and one `completeRow` helper
  shared by the checkbox and the `Enter` key so the two can never diverge. A
  waiting-for Engage row shows its who in `WhoChip`, on the title line (M12),
  in Waiting and in Scheduled alike.
  - **One `⋯` action menu (M13), replacing M11's `edit` and `dates` words.**
    The width arithmetic that forced it is under "Trailing controls" above.
    - `expanded` is `{ id, panel: 'menu' | 'waiting' } | null` (M18 removed
      `'dates'` and `'edit'`), so one panel is open list-wide. It is cleared
      when its row leaves the list, so a returning row never reopens with a
      panel showing.
    - **The union is declared locally, not imported from
      `project/ActionRow.tsx`.** Its `RowPanel` still has four members, but
      a screen may not import another screen's module to reach a helper. Two
      local types is the intended cost.
    - **Entries by status**, in this order, and only these — Engage lists no
      other status, because `engageTab` admits none:

      | Entry | next_action | waiting_for | someday |
      | --- | --- | --- | --- |
      | `Make it a next action` | — | yes | yes |
      | `Waiting for…` | yes | yes | yes |
      | `Someday` | yes | yes | — |

      M18 removed `Dates: defer, when…` and `Edit: title, note, contexts…`:
      both moved to the task editor, opened from the row title. The menu keeps
      the one-tap status moves because they carry undo.

    - **`Make it a next action`, never `promoteNextAction`.** It is a plain
      `setItemStatus(id, 'next_action')`. Promoting writes a `sort_key` below
      every peer — reordering a project from a screen that is not showing it.
      The wording takes the indefinite article because Engage has no single
      slot; the project row's `Make it **the** next action` names one.
    - **No Delete, no Move up/down, no Reopen.** Deleting from Engage has never
      existed and would need a second undo kind on this screen; `orderActions`
      is project-scoped, so Move would write nothing; and no `done` row is ever
      in an Engage list.
    - **Every status verb closes the menu synchronously**, before the live
      query re-runs — no flash of an open menu on a row that is leaving, and
      the menu closes too when the row *stays* (a delegate that keeps a
      future-deferred row in Scheduled).
    - A successful **delegate** from `Waiting for…` closes the whole panel,
      because it is a status verb; Cancel returns to the menu.
  - **Editing is the task editor's job (M18)**, not the row's: see "The task
    editor" below. The project row keeps M13's Dates and Edit panels.
  - **The `pending` word reads `queries.pendingItemIds()`**, which counts a
    pending link change as its item. A context-only edit writes no `item` outbox
    entry, so the inline `item`-only query it replaced would have shown nothing
    while a retag sat unpushed. Since R3 a synced row shows no word at all (see
    "The one-line row"), so `pending` is the row's only sync signal.
  - **There is no overdue count** in either header, and nothing replaces it: a
    past-dated occurrence sorts to the top of **Scheduled** (`../db/queries.ts`,
    M14 — it was the top of Next from M10 to M13), which is the job the count
    was doing, and Engage opens on that tab. No past-date colour either — the
    chip stays gray, and a test pins that a past badge's class equals a future
    one's.
  - **A completed item with no project is still unreachable** — no screen lists
    `done` items. That is why completion is undoable rather than merely
    confirmed. A "recently completed" list is **cut, not deferred**: it belongs
    to the v2 weekly review. Its shape when it lands: `EngageList` gains
    `'done'`, `statusForList` maps it, and the sort is `(completed_at desc, id)`
    — the `[live+status]` key already serves it, so no new index.
- **The task editor (`item/ItemEditScreen.tsx`, M18) — Engage.** Tapping a
  row's title opens every field of the task on one scrollable screen at
  `/engage/item/<id>?list=…&ctx=…` (the list's filters ride along, so leaving
  lands on the same tab). A sticky header holds Back (top left) and Save, a
  check (top right). Each rule below is pinned (`ItemEditScreen.test.tsx`):
  - **Fields, in order:** Title, Note, Project (with its description), List
    (Next / Waiting / Someday — a radio group over `status`; Scheduled is not
    a choice because it follows from the When date, and a hint says so),
    Waiting for (shown only on Waiting, prefilled from `delegated_to`, which
    stays provenance), Contexts (the shared picker), Defer until, When.
  - **Project is read-only (M25); its description is not.** The block after
    Note shows the project's title as plain text (live, so a rename shows) or
    "No project". You move a task between projects with Clarify or *Make it a
    project…*, never here. A task in a live project also gets a **Project
    description** textarea (`projects.note`, shared by every task in the
    project). It is seeded at mount and staged like any field, and saved
    as `saveItem`'s `projectNote`. The wrapper loads the item and its live
    project in one `useLiveQuery`, so the Editor mounts, and seeds, only
    once both are known.
  - **Seeded once, at mount; dirty is a comparison.** Every field is compared
    with its seed, so an edit undone by hand makes the screen clean again —
    never a "touched" flag. Contexts use `InlineItemEditor`'s touched map, and
    count as changed only where the intent differs from the live link.
    `WhenFields` re-emits on mount, so When is compared with `sameWhen`.
  - **Save is disabled while nothing has changed.** It writes only the fields
    that differ from their seed, in **one** `mutate.saveItem` (one item op,
    the project-description op, then the link ops, one transaction), then returns to the list. So a pull
    that lands mid-edit survives in every field the user did not touch.
    `saveItem` reuses `whenSet` (setWhen's rules), `checkContextChange` +
    `contextOps` (editItem's) and attachToProject's append rather than
    restating them. **No undo** — the same reasoning as the Edit panel below.
  - **Leaving with changes asks first.** Back, `Esc`, Android's back gesture,
    a tab-bar tap and a `g`-chord all raise `DiscardDialog` ("Keep editing" is
    focused and is what `Esc` picks). This is `../nav.ts`'s `useLeaveGuard`:
    `navigate()` hands the guard a `proceed` instead of navigating, and a
    `popstate` is undone (the guarded URL pushed back) before any route
    listener re-parses. A dirty reload gets the browser's own
    `beforeunload` prompt. **Any future editor screen uses the same guard**;
    never a second interception path.
  - **Leaving pops, or replaces.** The list pushes the editor's entry with
    `state: { fromList: true }`, and leaving pops it, so Back never stacks a
    second list entry. A cold deep link has nothing to pop and replaces itself
    with the list instead.
  - **Errors stay on screen.** A blank or over-long title, a defer of today or
    earlier (`deferError`), or a failed write shows a `role="alert"` under the
    header and keeps every field.
  - **A task that is gone** — tombstoned, completed elsewhere, or an unknown id
    in the URL — shows "This task was changed elsewhere and can't be edited
    here." with Back only, and Back does not ask.
  - **No autofocus, no `<form>`, and Enter never saves.** Saving takes the
    check button; Enter in the note is a newline.
  - **Engage's list keys are not mounted** while it shows — it replaces the
    Engage screen — so `j`/`k`/`Enter`/`a`/`1`–`9` cannot act on a list the
    user cannot see.
- **Pin to top (M38) — Engage's Next list only.** The row menu's first entry
  on Next is **Pin to top** on an unpinned row and **Unpin** on the pinned
  one; no other tab offers either. Both are awaited in a `try`/`catch`; a
  failure (the row left Next under the open menu) shows a `role="alert"` in
  the menu, and success closes it. The pinned row is first (the read path
  puts it there) and shows a 📌 at the start of its title line, an `img`
  named "Pinned", inside the Edit button so the row's three-control line is
  unchanged. Which row is pinned comes from `pinnedNextId()`, never a row's
  own pin marker, so an outranked marker never shows. Leaving Next by a
  menu verb or the checkbox unpins the row, and the UndoBar's Undo re-pins
  it (`UndoEntry.wasPinned`, read from the same `pinnedId`); project
  detail's complete and delete do the same (`pinnedNextId()` before the
  write, `repinId` on a delete). A pinned deferred row
  keeps its grey title. Pinned by `engage/EngagePin.test.tsx`.
- **Make it a project (`engage/TaskToProjectScreen.tsx`, M21) — Engage.** The
  row menu's last entry, **Make it a project…**, on every tab and every row
  (a task already in a project too; projects don't nest, so the old project
  just loses the action). It pushes `/engage/project/<id>?list=…` with
  `state: { fromList: true }` and writes nothing. Pinned by
  `engage/EngageToProject.test.tsx`:
  - **The seed is Clarify's `p`, exactly.** Title → title and outcome, note →
    description, one **empty** action with the focus in it. The task's
    contexts, defer, When and who are **not** carried over (the user's choice).
    Seeded once, at mount.
  - **Create** is one `createProject(d, { sourceItemId })`: the source is
    trashed in the same transaction and every new row carries
    `source_item_id`. It then **replaces** the entry with `/projects/<id>`, so
    Back from the project lands on Engage. **No undo bar**: Engage's undo is
    screen-local and Create leaves the screen. A repeating source's series
    ends, as with Clarify's trash.
  - **Dirty is "differs from the seed"** (`NewProjectForm`'s
    `dirtyFrom="initial"`), not `/projects/new`'s "anything typed": the seed is
    the task as it already is, so an untouched Back discards nothing and does
    not ask. A change asks through the M18 leave guard and `DiscardDialog`;
    leaving pops or replaces by `editable.leaveEditor`.
  - **A task that stops being on an Engage list** shows the editor's `Gone`
    notice. A `creating` flag, set before the write and cleared if it throws,
    keeps our own Create from flashing it.
  - No screen keys (`KEYMAP.screen.engageToProject` is `[]`, as `newProject`).
- **The row Edit panel (`item/InlineItemEditor.tsx`, M11) — the project
  view** (Engage until M18, which replaced it there with the task editor).
  Title, note and contexts, one Save, one Cancel. Each rule below is pinned:
  - **Staged, and changed-only.**
    - Title and note are seeded **once, at mount**, and never re-seeded from the
      `item` prop, which a pull can change.
    - A field is sent only when it differs from its seed, and `editItem` then
      drops any field equal to the stored canonical value.
    - Contexts are a `touched` intent map. An untouched chip follows the
      **live** links, so a pull that lands mid-edit shows; Save sends only the
      touched adds and removes.
    - So a context-only Save writes link rows only; an untouched Save, or a
      toggle on then off, writes nothing at all; and a pulled title the user
      never touched survives the Save.
  - **One Save = one `editItem` = one transaction.**
    - No `db` import and no transaction of its own.
    - No `autoFocus`: it would raise the phone keyboard over the chips on every
      retag.
    - Not a `<form>`: Enter in the context filter would submit it.
  - **Enter by field.**
    - Enter in the title field saves, unless `nativeEvent.isComposing`.
    - Enter in the note is a newline.
    - Enter in the context filter does nothing.
  - **`Esc` only blurs** (the global layer) and keeps the text. **Cancel is the
    only close** — a documented `Esc` would fail
    `documentedScreenKeysAllHaveAnEffect`.
  - **A failed Save** renders its message in the panel's `role="alert"`, keeps
    every field and toggle, and keeps the panel open.
  - **While a row's Edit panel is open**, its completion checkbox is `disabled`
    and the screen's completion key skips that row. That is the one accidental
    path that turns unsaved text into a vanished row.
    - Deliberate navigation discards the staged edit, as Cancel does: another
      panel, `j`/`k`, `w`, `#`, or a pull taking the row away.
    - Dirty-aware navigation is cut for the panel: it would repeal "no handler
      needs to know the panel exists". (The M18 editor is a screen, not a
      panel, so it can hold the leave guard without touching any handler.)
  - **No undo.** An edit takes an explicit open, change and Save, loses no item,
    and its inverse is the same panel.
  - **Nothing moves while editing**, because nothing is written. On a filtered
    Engage list, a Save that removes the filtered context drops the row in the
    same commit that closes the panel — no sticky row, no notice. A title or
    note edit never changes any list's membership or order.
  - **The context picker is shared** (`item/ContextPicker.tsx`, also Clarify's
    organize panel).
    - A visible `Contexts` label, and 44 px toggle chips with `aria-pressed`.
    - `Create “…”` is offered only when no live context matches after the
      **canonical** `trimSpace`, not `.trim()`: `@home` + `U+0085` is not a new
      name, and a lone `U+0085` is blank.
    - Its only write is `createContext`. Cancel after a Create leaves the
      context in place, as Clarify's Skip does.
  - **Never on a `done` row** (Reopen first). `inbox`, `reference` and `trash`
    rows are not listed on these screens.
- **Date and When controls.** A defer `DateField` and `WhenFields` mount in
  exactly three edit places — the clarify organize panel, a project action row
  (`⋯` → `Dates: defer, when…`, via `dates/InlineDateEditor.tsx`) and (since
  M18) the task editor, which replaced the Engage row's identical Dates panel.
  They write through `mutate.ts` (`setItemDates` and `setWhen`, or the
  editor's `saveItem`) like every other screen and open no transaction of
  their own. **M15 added a fourth `WhenFields` mount, the Engage add form**,
  which writes through `addTask` instead — the only mount that is not an edit
  of an existing row.
  - **`modes?: Mode[]` (M15) restricts which tabs the control renders**, and
    nothing else. It defaults to all four, so every pre-M15 mount is
    byte-identical; the add form passes `['once', 'calendar']` on Scheduled and
    (since M17) `['none', 'completion']` on Next, so
    that no offered choice can move the new row off the tab it was added from.
    It must never change the emitted `WhenValue`, the mount-time re-emit or the
    seeding rules — `restrictingModesChangesNoEmittedValue` pins that, by
    driving the same interactions through a restricted and an unrestricted
    mount and comparing both payloads.
  - **One control owns the whole "when" fact**, so exactly one component writes
    `occurrence_date` **and `occurrence_minutes`**. `WhenFields` has four tabs —
    `No date` · `On a date` ·
    `On a schedule` · `After I complete it` — and reports a `WhenValue`
    (`../db/mutate.ts`): `none` clears rule, anchor **and length**, `once` is a one-off
    (anchor row labelled `On`, date defaulting to today, `add a time` as for a
    repeat anchor, `T00:00` when no time is chosen — never a bare date),
    the two repeat modes emit a rule **serialised through the port**, never by
    hand. Switching between repeat modes discards the other mode's qualifiers
    and keeps the anchor; switching to `On a date` keeps the anchor and drops
    the rule; switching from it keeps the anchor as the first occurrence. The
    tablist wraps (`flex-wrap`) so four ≥44 px tabs fit a phone. A separate
    "Happens on" field beside Defer was **rejected**: two components writing
    `occurrence_date` can disagree. Defer stays separate — it is orthogonal.
  - **An optional END TIME on a dated anchor (M17), and it lives here so both
    call sites get it once.** `AnchorRow` gains a second `type="time"` box behind
    an `add an end` micro-link (`remove end` to clear), a `to` separator, and a
    live line stating the result. Because `WhenFields` is one component with four
    mounts, the add form **and** every row's Dates panel gained the feature with
    no second implementation. Eight rules, each pinned:
    1. **An end requires a start time.** `add an end` renders only once
       `anchorTime !== null`; `remove time` clears the end too. So minutes are
       only ever written with a chosen start, and **`T00:00` with minutes is a
       real midnight start**: `initialState` seeds `00:00` and its end
       (`seededAnchorTime`; never on a chore, U7), and `formatOccurrence` renders
       its window (`12–1am`). `T00:00` with null minutes is a date with no time.
       A `00:00` start with **no** end therefore still saves as a date only, and
       `AnchorRow` says so under the time ("A 00:00 start with no end is saved as
       a date only.") rather than dropping it silently.
    2. **Seed: start + 60 minutes, wrapped** (`23:30` → `00:30`).
    3. **Editing `Starts` shifts `Ends` by the same delta**, preserving the
       duration — the calendar-app convention, and what removes the whole class of
       accidental 23-hour windows created by moving a start past a fixed end.
       Editing `Ends` sets the duration, wrapping if it is at or before the start.
    4. **The live line is the surface for the wrap and for the one error**:
       `1 hour` · `1 hour 30 minutes` · `45 minutes — ends 12:15am the next day` ·
       and, when the two times are equal,
       `An end must be after the start — no end will be saved.` in
       `text-red-700`, emitting `occurrenceMinutes: null`. It is **not** a
       `role="alert"`: nothing failed, this is a live validity note at the control,
       and `WhenFields` has no error surface by design (it degrades to a valid
       `WhenValue`, exactly as `buildRule` returns `null` for weekly-with-no-day).
       The words carry the meaning, not the colour.
    5. **`On a date` and `On a schedule` only — never a chore's anchor.**
       `AnchorRow` takes an `allowEnd` flag and `completion` mode passes `false`. A
       chore's date is a *due day*, not an appointment. Switching **into**
       `completion` drops the end; switching between `once` and `calendar` keeps it.
    6. **`< 24 h` is enforced by the input's shape, not by a check the user can
       trip.** Two times-of-day and
       `((end − start) + 1440) mod 1440` cannot express 24 hours or more, so the
       only rejectable case is equality. Multi-day spans are out of the model.
    7. **The stored value is a LENGTH in minutes, never an end datetime** — see
       `../../../../internal/gtd/domain/DOX.md` for why, and do not "improve" it.
    8. **Nothing enters any collapsed add row.** The control is behind `More…` on
       every tab, so M16's collapsed geometry is byte-unchanged and its cases pass
       unmodified.
  - **A fresh chore's anchor seeds to TODAY, not today + N (M17).**
    `seededCompletionDate` is **deleted**, in every host, with no flag: the
    "N after completion" arithmetic only ever runs at completion time, so a chore
    that has never been completed is due now. It must not vary by call site —
    the add form and the Dates panel mean the same thing by the same rule
    (`completionModeSeedsItsAnchorToTodayNotTodayPlusN`). `Next due` reading
    *today* is correct, and it is what lets a chore created from Next arrive
    **un-greyed** (`notYet` is strict).
  - **The four repeat numbers are one `NumberField` (M38)** — Interval
    (1–366), Day of month (1–31), Day of year (1–31) and After (1–366). It
    keeps a local draft string, so the user can clear the field and type a new
    number; it stays `type="number"` (spinner, numeric keyboard), blocks
    `e E + - . ,` at keydown and ignores any change that is not all digits (a
    paste). A whole number in range is reported **at once**, so Save works
    before the field loses focus. **On blur a blank, zero or out-of-range
    draft reverts to the value it had when it gained focus, and reports that
    value again (undoing any prefix committed while typing), with no message** — the user asked
    for no warning, so there is no `role="alert"` here. Nothing clamps any
    more: typing 400 into a 1..366 field reverts to the old value, not to the
    bound and not to the committed prefix 40. A
    new value from outside replaces the draft unless the draft is a half-typed
    form of the same number. Pinned by `dates/NumberField.test.tsx` and
    `whenFieldsIntervalAcceptsAReplacedNumber`.
  - **`WhenFields` re-reports its value on mount** (a `useEffect` over its
    derived result), so a caller must compare against the value it *seeded*,
    never treat "`onChange` fired" as "the user changed it". `InlineDateEditor`
    seeds `repeat` when the row has a rule and an anchor, `once` for an anchor
    alone, `none` otherwise, and calls `setWhen` **only when the value differs
    from that seed** — so opening the panel to change a defer date cannot clear
    an existing schedule or one-off (`anUntouchedPanelDoesNotClearAnExistingSchedule`,
    `anUntouchedPanelDoesNotClearAOneOff`,
    `seededOnceShowsOnADateSelectedAndEmitsOnceOnMount`).
  - **The badge tells a one-off from a repeat at a glance**: a one-off's single
    occurrence chip reads **`On Mon 9 Mar, 2pm`**; a repeat's reads bare
    `Mon 9 Mar, 2pm` beside `Repeats …`. `T00:00` with no length renders
    date-only (with one it is a midnight window, `12–1am`). So a chore
    in Next reads as ↻ + a **bare** due day — *this is when it is next due*,
    not *you have an appointment* — with no change to `DateBadges` beyond the
    ordering below.
  - **A row with a length reads as a range: `On Mon 9 Mar, 2–3pm` (M17).** Three
    rules, all in `dateLabel.ts::formatOccurrence`, whose second argument is
    optional so **a row with no length formats byte-identically to pre-M17** —
    that is what keeps every existing badge assertion in the suite green, and
    `formatOccurrenceIsUnchangedWithoutMinutes` makes it a guarantee.
    1. `:00` is dropped on both endpoints, as it already was on one.
    2. **The start's meridiem is elided only when the window does not cross
       midnight and both endpoints share it** (`2–3pm`, `9–10:30am`, but
       `11:30am–1pm`). Two characters saved in the common case, on the one element
       that is width-critical.
    3. **A window crossing midnight appends `+1` and never elides**
       (`11:30pm–12:15am+1`). Without it `11pm–10:59pm` reads as ending before it
       starts. **No `sr-only` expansion**: `ROW_META` is `overflow-hidden` and an
       `sr-only` node without a positioned ancestor inside it is the 468 px-page
       bug M11 fixed. The row is the glance; the editor's duration line says
       `the next day` in words.
    The separator is an en dash (`U+2013`) with no spaces — spaces would cost
    four characters here, and non-ASCII punctuation is already in the badge
    vocabulary (`Repeating: N open — keep one`).
  - **Accepted cost, measured by M-41: a range badge truncates earlier than a
    bare time at 360 px** (and possibly at 390 px for an overnight one). It
    degrades by **truncation** — the head badge is `min-w-0 shrink truncate`, so it
    never disappears, never clips `+N`, and never pushes a chip below its 44 px
    floor. **No class changes and no element moves**, which is why M-25 / M-30 /
    M-33 / M-36 hold unmodified and M-41 asserts nothing on the row moved by more
    than 0.5 px versus the same seed without an end.
  - **The occurrence is the primary (head) badge whenever the row has one
    (M14); the defer is primary only without one.** The head is the row's one
    protected element and must explain its placement. A `defer` + `occurrence`
    row therefore shows its occurrence in the head and `From …` in the
    droppable tail, which drops first on a narrow phone — correct, because on
    that row the defer is inert for placement. `DateBadges` stays **tab-blind**
    on purpose: one badge rule, two screens, four lists. Accepted cost: a chore
    carrying both dates shows its due day and not its defer at 360 px.
  - **`defer` + `occurrence` is legal, inert and kept.** The dates panel offers
    both unconditionally — hiding Defer once a date is set would add a second
    rule to the one panel M10 built to have exactly one, and clearing the date
    would then revive a defer the user can no longer see. No warning, no
    migration, no sweep.
  - **Defer dates read `From Sun 20 Sep` (M12)**, in the house date style with
    no year — on rows (`DateBadges`) and in the Inbox's Deferred group alike,
    through the one formatter `dates/dateLabel.ts::deferLabel`
    (`rowsAndInboxShareOneDateFormatter`). At 360 px the old
    `Deferred until 2026-09-20` cut to `Deferred until 20…`, losing the day.
  - Date and time inputs are native (`type="date"` / `type="time"`) at ≥16 px so
    Android does not zoom.
  - **The defer field starts tomorrow (M12).** Its chips are `Tomorrow` ·
    `Next Monday` · `Clear` (`dates/deferChoice.ts`; on a Sunday the two picks
    coincide, so only `Tomorrow`), and its `min` is tomorrow — a hint only,
    because a desktop user can still type. The guard is `deferError`, run by
    both hosts before any write: a **changed** value of today or earlier shows
    `Defer to tomorrow or later.` in a `role="alert"` and writes nothing, on
    either Clarify branch; an untouched legacy value is kept, and the alert
    clears when the field changes. Why it is device-side only: `../../DOX.md`.
- **The task-name heading (`item/TaskHeading.tsx`, M12).** The first child of
  every panel that does not already show the name: Decompose and
  `InlineDateEditor` (the project row's Dates panel; Engage's until M18).
  Clarify's Who? and Organize used it until M19, when `ClarifyText`'s sticky
  Title field took over the job. An `h2`,
  16 px semibold, clamped to two lines, `sticky top-0` on a white background,
  so the name stays at the top of the screen while a long panel scrolls; its
  class string is pinned by literal. It reads the live row's title and has no
  `title` attribute, handler or tab stop. **The Edit panel and the M18 task
  editor are exempt:** each one's Title field is already its first control
  (`editorKeepsItsTitleFieldFirst`, `editorShowsTheTaskNameFirst`).
- **Date-dependent screens take `today` from `useToday()` and pass it into
  `queries.ts`.** No screen calls `localToday()` itself, and no screen re-reads
  the clock inside a `useLiveQuery`.
- **ContextManager.** The duplicate-name check is **advisory** — creation is
  still permitted, because the server's lower-id-wins resolver is authoritative
  and a client-side block would diverge from it.

## Verification
- `npm --prefix web/gtd run test` — these screens are covered by
  `templates/Templates.test.tsx` (M23: the picker on all doors, the list, the
  editor, the template writes), `clarify/Clarify.test.tsx`, `engage/Engage.test.tsx`,
  `project/ProjectDetail.test.tsx`, `more/ContextManager.test.tsx`,
  `nav/TabBar.test.tsx`, `ShareTarget.test.tsx`, the M5 files
  `clarify/OrganizeDates.test.tsx`, `clarify/RecurrenceUndo.test.tsx`,
  `engage/EngageDates.test.tsx`, `project/ProjectDates.test.tsx`,
  `inbox/InboxDates.test.tsx`, `dates/useToday.test.ts`, the M7 files
  `project/ProjectActionKinds.test.tsx` and `StatusBadge.test.tsx`, the M8 files
  `engage/EngageSafeCompletion.test.tsx`, `project/ProjectSafeCompletion.test.tsx`
  and `ItemList.test.tsx` (that component had **no** test file at all from M0 to
  M8), the M10 files `dates/WhenFields.test.tsx` and `dates/DateBadges.test.tsx`,
  the M11 files `engage/EngageEdit.test.tsx`, `project/ProjectEdit.test.tsx`,
  `item/ContextPicker.test.tsx` and `item/ContextChips.test.tsx` (plus M11
  blocks in `dates/DateBadges.test.tsx`, `clarify/Clarify.test.tsx` and
  `keys.test.ts`), the M12 files `item/TaskHeading.test.tsx`,
  `item/WhoChip.test.tsx`, `dates/deferChoice.test.ts` and
  `dates/dateLabel.test.ts` (plus M12 blocks in the Engage, Clarify, project,
  Inbox and `DateBadges` tests), the M13 files
  `engage/EngageRowMenu.test.tsx` and `engage/EngageStatusMoves.test.tsx`
  (plus M13 blocks in `engage/Engage.test.tsx`, `engage/EngageEdit.test.tsx`
  and `keys.test.ts`), the M15 file `engage/EngageAddTask.test.tsx` (the add
  form: shape and placement, creating on each tab, the two rejections, filter
  inheritance through `<App>`, form state, the landing invariant and the `a`
  key — F1–F36, L1–L8, K1–K4, C1; plus M15 blocks in `dates/WhenFields.test.tsx`
  for the `modes` prop and in `keys.test.ts` for the four pins that gained
  `'a'`; and M16's declared-layout block in the same file — Y1–Y9, element
  parentage and class strings only, whose direct pin for the collapsed-title
  bug is
  `theTitleInputIsNeverAFlexSiblingOfTheDateInput`), the M14 file `engage/EngageMembership.test.tsx` (the
  calendar model on screen: the grey, the tab landings, the midnight
  no-op, a pull moving a row between tabs, and the chore split — C1–C21;
  plus M14 blocks in `dates/DateBadges.test.tsx` and
  `engage/EngageDates.test.tsx`), the M17 blocks in
  `dates/WhenFields.test.tsx` (the end control — N1–N15), `dates/DateBadges.test.tsx`
  (the range badge — N18–N24), `engage/EngageDates.test.tsx` (the Dates panel as
  the second call site — N25–N28) and `engage/EngageAddTask.test.tsx` (Next's
  chore and defer fields, Scheduled's end time — N30–N46), and the
  M4/M5/M7/M8/M10/M11/M12 blocks in
  `../App.test.tsx`.
- The M17 screen tests that must keep asserting, because each maps to a way an
  end time or a chore silently breaks:
  - **the control** — no `add an end` until a start time exists; the +60 seed and
    its midnight wrap; editing the end setting the duration, and **editing the
    start shifting the end** (the anti-23-hour rule); an equal end emitting
    `null` with the exact sentence and **no** `role="alert"`; `remove end` and
    `remove time` both clearing the length; the live duration line at three
    windows; **no end control in `completion` mode**; the end surviving an
    `once` ↔ `calendar` switch and **dropped** on a switch into `completion`; a
    seeded end shown on mount with the mount-time re-emit byte-identical to the
    seed — **including a midnight start** (`T00:00` + minutes seeding `00:00` and
    its end on `once` and `calendar`, never on a chore; `T00:00` with null
    minutes still seeding no time; the "saved as a date only" note for a `00:00`
    start with no end; and `ItemEditScreen.test.tsx`'s
    `aMidnightStartWithAnEndSurvivesReopenAndSave`, the v1.34.0 data-loss
    regression); and `completionModeSeedsItsAnchorToTodayNotTodayPlusN`, which asserts
    the anchor stays at today when `After` **and** `Unit` change;
  - **the badge** — a minutes-free row byte-identical in text **and class
    string**; the range on a one-off and bare on a repeat with the ↻ marker still
    first; the `+1` with **no `sr-only` node**; a past range's class equal to a
    future one's (still no overdue styling); an orphan length rendering nothing and
    not throwing; a midnight start with a length rendering its window and one
    without rendering date-only;
  - **the Dates panel** — setting an end on an existing row and seeing the range
    badge; **an untouched Save not clearing an existing end**; an **end-only**
    change being written; `remove end` leaving `occurrence_date` untouched;
  - **the add form** — the collapsed DOM byte-unchanged on all four tabs; Next's
    two chore modes **and** defer field; Waiting/Someday offering neither;
    Scheduled unchanged and defer-free; a chore added on Next landing in Next
    **un-greyed** with the ↻ marker, and its completion minting the next one
    **greyed**; a deferred add landing greyed with the muted line shown *before*
    submitting; a today-or-past defer rejected inline with zero writes and the
    title kept; `min` = tomorrow with both chips; both new fields resetting after
    an add and on a tab switch; an end time and a repeat-with-an-end created from
    the form; the collapsed date edit preserving the length; and **zero fetches**
    throughout.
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
- The M5 screen tests that must keep asserting: the organize panel still having
  no minutes/energy control; the repeat modes emitting a canonical string for
  **every** shape (weekly, ordinal weekday, last weekday, last day of month,
  yearly, completion — `repeatControlStillEmitsCanonicalStrings`) and seeding
  the completion-mode anchor; a chosen time landing in the anchor and **not**
  in the rule; the mode toggle discarding the other mode's qualifiers; `d`/`r`
  focusing their controls while a literal keystroke into a focused date input
  does nothing else; the clarify queue and the inbox count skipping deferred
  items while the collapsed "Deferred (N)" group still shows them — the Inbox's
  defer rule is unchanged, and since M14 it is deliberately **different** from
  Engage's (`../../DOX.md`); a **dated** row absent from `next` and present in
  `scheduled` (M14 — it was a *deferred* row until then); a `T00:00` occurrence
  rendering date-only and any other time rendering with it;
  `theGreyAndTheOrderClearAtMidnightWithNoWrite` crossing local midnight with
  **zero** writes, **zero** outbox entries and **zero** fetches (it replaced
  `engageDeferredRowAppearsAfterMidnight`); the duplicate-series badge
  appearing on **every** member and clearing when one is deleted; a deferred
  leader still filling the project slot with a badge and **no** stalled badge;
  and completing a recurring leader re-deriving the slot to the minted instance
  with exactly two rows written and **no** promote write.
- The M10 screen tests that must keep asserting, because each maps to a way the
  one-off or the removal silently breaks. `dates/WhenFields.test.tsx`:
  `whenControlHasFourModes` (in order, each ≥44 px), `onADateEmitsAnAnchorWithNoRule`,
  `onADateWithNoTimeEmitsT0000`, the two anchor-preserving switches
  (`switchingRepeatToOnceKeepsTheAnchorAndDropsTheRule`,
  `switchingOnceToRepeatKeepsTheAnchorAsTheFirstOccurrence`),
  `noDateEmitsTheClearValue` and `seededOnceShowsOnADateSelectedAndEmitsOnceOnMount`
  (the mount-time re-emit, pinned). `dates/DateBadges.test.tsx`:
  `oneOffBadgeReadsOnDate`, `recurringBadgeKeepsTheBareChipBesideRepeats`,
  `oneOffAtMidnightRendersDateOnly`, and `noOverdueOrDueBadgeAnywhere` (past,
  today and future rows — no `Overdue`/`Due today`/`Due ` text, and the past
  chip the **same gray class** as the future one). `engage/EngageDates.test.tsx`:
  `engageHeaderShowsNoOverdueCount` (mobile **and** desktop headers),
  `engageInlineEditorHasNoDueField`, `engageInlineEditorSetsAOneOff` /
  `…ClearsAOneOff` (one mirror write, one outbox entry, zero fetches; the
  cleared row still in `next`), and the untouched-panel pair above.
  `clarify/OrganizeDates.test.tsx`: `organizePanelHasFourControls`,
  `organizePanelRFocusesTheWhenControl`, `organizePanelHasNoUKey`.
  `clarifyCommitsAOneOffInOneTransaction`; `projectRowMenuSaysDatesDeferWhen`;
  `projectSlotIgnoresAOneOffsDate` (a past one-off still leads, the project not
  stalled — the leader stays date-blind); and `keymapIsUnchangedByM10`.
- The M9 error-surface tests that must keep asserting, because each maps to a
  field edit failing invisibly: `clarifyInlineEditBlankTitleShowsErrorAndBlocksTheDecision`
  (blank title → `role="alert"`, the verb that triggered the flush does **not**
  run — status and title both unchanged, the typed text still there, **zero**
  writes) and `clarifyInlineEditFlushesBeforeADecision` as its positive control
  (title AND status both land, in that order); `organizePanelCreateContextShowsAnError`;
  `contextManagerShowsAnErrorAndKeepsTheTypedName`,
  `contextManagerRenameShowsAnErrorAndDoesNotWrite` and
  `contextManagerCreatesAValidNameAndClearsTheField` (the field clears **only**
  on success, and only after the await);
  `projectDetailTitleBlurShowsAnErrorNotAnUnhandledRejection`. Each positive
  control is load-bearing — without it an always-erroring component would pass
  the negative case.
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
  `someday`, and `null` for every other status — `waiting_for` included since
  M12 (`statusBadgeRendersNothingForWaitingFor`) — and
  `statusBadgeIsNotOnTheCapturePath` pins that neither `App.tsx` nor
  `Capture.tsx` imports it.
- The M8 safe-completion tests that must keep asserting, because each maps to a
  way a row goes back to losing data silently: `engageTitleIsNotAButton` and
  `clickingTheEngageTitleWritesNothing` (**the reported bug, pinned** — the
  title resolves to a `SPAN` with no `button` role, and clicking it leaves the
  mirror row byte-identical with zero outbox entries, `meta.hlc` unmoved and
  zero fetches); `engageRowHasACompletionCheckbox` and
  `projectRowUsesACheckboxNotADoneLink` (one checkbox named `Complete <title>`,
  and **no** control named `done` anywhere in the project row);
  `engageEnterStillCompletesTheFocusedRow` and `spaceCompletesAndRaisesTheUndoBar`
  (the keyboard path goes through the same helper);
  `completedRowShowsACheckedReopenBox` / `uncheckingAReopensTheRowAsTheLeader`
  (checked, named `Reopen <title>`, and the previous leader **not written**);
  `itemListButtonsAreNamed`;
  `undoRestoresTheRowToTheList`; `undoFromTheWaitingTabRestoresWaitingFor`
  (`delegated_to` preserved, **one** outbox entry — the `next_action`
  intermediate never reaches the wire);
  `undoOfARecurringCompletionRemovesTheMintedInstance` (the minted item **and
  its minted link** tombstoned, the source's own link untouched);
  `undoOfAGuardSuppressedCompletionTombstonesNothing` (the pre-existing instance
  byte-identical); `undoRestoresADeletedActionAndItsLinks`;
  `deletingTheLeaderAndUndoingRestoresTheSlot` (the peer is **never written**);
  `undoLeavesNoOrphanOutboxEntries` / `undoOfADeleteLeavesOneOutboxEntryPerRow`
  (one entry per touched id, none for an id the undo did not write);
  `undoAfterAPushWinsOnHlc`; the lifetime set — `undoBarIsReplacedByTheNextCompletion`
  (the expiry rule: undoing restores only the second row), `undoBarIsClearedByDismiss`,
  `undoBarDoesNotSurviveLeavingTheScreen`, `undoBarSurvivesAFilterChange` (the
  deliberate one), `undoBarUsesNoTimer` and `undoBarIsALiveRegion`;
  `completeAllRaisesNoUndoBar` (asserted by absence); the confirm trio
  `deleteProjectAsksFirst` / `…CancelWritesNothing` / `…ConfirmDeletesAndNavigates`;
  `undoBarImportsOnlyReact` and `useUndoImportsOnlyMutate` (the entry-chunk
  condition); and `engageIssuesZeroFetches` / `projectViewIssuesZeroFetches`.
  - **Known gap, accepted:** `completeAllSkipsSomedayRows` asserts the dialog
    contains "Left as someday" and the parked row's title, but not that the title
    sits *under* that heading. The behavioural assertion (the row is untouched)
    is exact; the residual risk is cosmetic only.
- The M11 tests that must keep asserting, because each maps to a way a row edit
  silently loses data or a row silently breaks its layout. Each was proven by
  mutation at review; the seven mutations that first survived were closed in
  `6ea3585`.
  - **`engage/EngageEdit.test.tsx`** (M18 ported these from the row panel to
    the task editor; the assertions are M11's):
    - `engageContextOnlySaveWritesOnlyLinksInOneTransaction` — two
      `item_context` entries, **zero** `item`, the item row byte-identical;
    - `engageTitleNoteAndContextsSaveIsOneTransaction`;
    - `engageToggleOnThenOffLeavesSaveDisabled` and
      `engageUntouchedEditorCannotSave` — transaction spy 0;
    - `engagePullWhileOpenNeverOverwritesAnUntouchedField` — the pulled title
      survives, one outbox entry, the pulled rows byte-identical;
    - `engageBlankTitleShowsAnErrorAndWritesNothing` — a lone `U+0085`
      included, and **no link** written either;
    - `engageEnterInTheTitleFieldDoesNotSave` (composing or not);
    - `engageEditorDoesNotTakeFocus`;
    - the §2.7 trio: `enterOnAFocusedFilterTabCompletesNothing` (**the
      pre-existing bug, pinned**),
      `engageEnterOnAFocusedChipTogglesItAndCompletesNothing` and
      `engageEnterOnSaveSavesAndCompletesNothing`;
    - `engagePendingBadgeShowsForAnOfflineContextEdit`;
    - `engageRowTitleTruncatesAndMetaLineNeverWraps`;
    - `engageEditIssuesZeroFetches`.
    Retired with the Engage panel, not ported: one panel open at a time, the
    disabled checkbox while editing, and a panel not reopening on a returning
    row — the editor is a screen, so none of them can arise.
  - **`item/ItemEditScreen.test.tsx` (M18)** — the task editor, E1–E17:
    opening at its URL, every field, Save disabled until a real change and
    again after reverting one (`revertingAnEditDisablesSaveAgain` — text, a
    chip, When and the list), one write that returns to the list, changed
    fields only under a pull, Back/`Esc`/Android back/the tab bar asking
    first (`hardwareBackWithChangesAsksFirst` fails if `interceptPop` stops
    undoing the pop; `revertingAnEditDisablesSaveAgain` fails if contexts
    drop out of the dirty check — both checked by mutation), errors keeping
    the screen open, a gone task, and the cold deep link. M25's block covers
    the project and its description: `projectIsReadOnly`,
    `noProjectShowsNoDescriptionField`,
    `editingProjectDescriptionEnablesSaveAndRevertingDisablesIt`,
    `saveWritesProjectDescriptionAndReturnsToTheList` (the next task in the
    project shows it), `projectDescriptionPullDoesNotClobberTyping` and
    `projectDescriptionChangeAsksBeforeLeaving`. Plus
    `../nav.test.ts` (the guard, G1–G4), `../routes.test.ts` (R1–R2) and
    `../db/mutate.test.ts` (`saveItem`, S1–S5, plus M25's five
    `saveItem…ProjectNote…` cases). Engage tests that open the
    editor render through `../test/engageHarness.tsx`; wait on
    `editorClosed()` after a save — "the row left the list" is no signal
    while the editor hides the list entirely.
  - **`project/ProjectEdit.test.tsx`:**
    - `projectContextOnlyEditWritesNoItemRow`;
    - `projectEditSaveIsOneTransactionAndReturnsToTheMenu`;
    - `projectCompletionIsDisabledWhileTheRowsEditPanelIsOpen`;
    - `projectSpaceOnAFocusedChipTogglesItAndCompletesNothing` and
      `projectEnterOnAFocusedChipTogglesItAndPromotesNothing`;
    - `projectDoneRowMenuHasNoEditEntry`;
    - `projectAPanelOnARowThatBecomesDoneDisappears`;
    - `projectEditPanelIsOneOfOne` — the who form inside R's own row;
    - `projectRowTitleTruncatesAndMetaLineNeverWraps`;
    - `projectRowChipsFollowASaveWithTheRowLineUnchanged`;
    - `datesAndWaitingPanelErrorsAreAlerts`;
    - `projectViewEditIssuesZeroFetches`.
  - **Shared components and scans:**
    - `item/ContextChips.test.tsx`: `chipsHonourTheCapAndKeepAReadableFloor`
      (Engage `@a` + `+4`, project `@a @b` + `+3`; every chip floored and not
      `shrink-0`; `+N` is `relative shrink-0`; no wrapper),
      `chipsCapAtTwoWithAnAccessibleOverflow`, `chipsAreSortedByNameThenId`
      and `chipsAreInertSpans`;
    - `item/ContextPicker.test.tsx`: `pickerCreateOffersOnlyForANewCanonicalName`.
      It types `@home` + `U+0085` and a lone `U+0085`; **without them it passes
      against `.trim()`**;
    - `keys.test.ts`: `isControlRecognisesElementsThatOwnEnterAndSpace` and
      `keymapIsUnchangedByM11`;
    - `dates/DateBadges.test.tsx`: `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges`
      (R3 replaced `dateBadgesNeverWrap`);
    - `../App.test.tsx`: `bothRowsUseTheSharedRowLayout` (the literal strings)
      and `itemEditorIsNotOnTheCapturePath`;
    - `clarify/Clarify.test.tsx`: `organizePanelUsesTheSharedPicker`, which
      strips comments before it scans.
  - **Four test idioms the review found.** Each one let a mutation survive:
    - read a UI transaction count only **after** the panel closes — right after
      the Save click, the handler has not yet reached a second `applyLocal`;
    - blur explicitly, and assert `document.activeElement === document.body`,
      before pressing a screen key. `document.body.focus()` is a no-op and
      leaves `isTyping` true;
    - type the invisible character in a canonical-trim case — an empty string
      passes against `.trim()`;
    - pin a shared class constant by its literal value. A test that compares
      against the imported constant still passes when the constant itself
      regresses.

    Also: after an inline Create, wait for the new chip to read as pressed
    before Save. The mirror write and the re-render are independent async
    sources.
  - **jsdom pins only the row's structure and classes.** Whether `+N` is
    visible, whether the page is wider than the phone, and whether a Save moves
    a row are decided by M-25, in a real browser. All three bugs of this kind in
    this app — 1.4.1's undo shift, M11's 468 px page and M11's hidden `+N` —
    shipped, or nearly shipped, under a green suite.
- **The R3/R4 tests that must keep asserting.** The implementer's mutations,
  and 19 more from the architect's review, are all caught by them.
  - **The sync word and scope:**
    - `engageSyncedRowShowsNoStatusWord` — no `synced` and no `pending`; the row
      line is exactly [checkbox, main, `⋯`] since M13;
    - `engagePendingWordIsAnAmberSpanBeforeTheMenu` — M11's pin, renamed in M13
      when the word moved in front of the menu; it keeps the class, position
      and link-only-pending halves, and a **synced sibling showing neither
      word**;
    - `engagePendingToSyncedRemovesTheWordAndKeepsTheRowLine`;
    - `projectRowsHaveNoSyncWord`;
    - `captureStripStillShowsSyncedAndPending`.
  - **The head and tail:**
    - `engageMetaLineIsAProtectedHeadAndADroppableTail` and
      `projectMetaLineIsAProtectedHeadAndADroppableTail` — the exact child order
      of `ROW_META` and `ROW_HEAD`;
    - `engageStatusWrapperIsEmptyWithoutAStatus`;
    - `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges`;
    - the updated literal pins in `bothRowsUseTheSharedRowLayout`.
  - **The marker:**
    - `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` — both rule modes, deferred,
      and none on a one-off or a cleared rule;
    - `repeatMarkerIsANamedImageAndNotAControl`;
    - `repeatMarkerTurnsAmberAndNamesTheDuplicate`;
    - `engageRepeatingRowShowsTheMarkerBeforeTheDate`;
    - `projectRepeatingRowShowsTheMarkerBeforeTheDate`.
  - **The chip factor:** `chipShrinkFactorKeepsTheDateWholeUntilTheFloor`. It
    pins the literal only; M-25 proves the effect.
  - **A fifth test idiom, from R4:** judge "in full" at sub-pixel precision in
    the browser (the rendered width against an unconstrained clone's width,
    0.01 px tolerance). An integer width check passed a visible 0.2 px ellipsis
    on R3 as built.
- **The M12 screen tests that must keep asserting.** Each was proven by
  mutation at review — 25 of the architect's plus the implementer's seven; the
  two that first survived were closed in `659c60b`:
  - **one tab per task** (M14 rewrote this set with the rule; these are the
    current names): `engageTabsAreScheduledNextWaitingSomeday`,
    `engageWithNoListParamSelectsScheduled`, `slashFocusesTheSelectedTab`,
    `aScheduledDeepLinkSelectsTheTabAndListsDatedWork`,
    `aDatedRowDoesNotLeaveScheduledAtMidnight`,
    `theGreyAndTheOrderClearAtMidnightWithNoWrite`,
    `aWaitingRowWithAnyDatesStaysInWaiting`,
    `deferringAWaitingRowFromTheRowMenuKeepsItInWaiting`,
    `delegateRouteWithADeferStaysInWaiting` (the Delegate route end to end),
    `completingFromScheduledUndoesBackIntoScheduled` and
    `aRepeatCompletedInScheduledReappearsInScheduled`;
  - **the defer picker:** `deferFieldOffersTomorrowNextMondayAndClear`,
    `deferFieldOnSundayOffersTomorrowAndClear`,
    `aTypedTodayDeferIsRejectedAndWritesNothing`,
    `aTypedPastDeferInOrganizeCommitsNothing`,
    `organizeDelegateBranchHonoursTheDeferGuard`,
    `aLegacyPastDeferSurvivesAnUntouchedDatesPanel`,
    `anUntouchedDatesPanelSaveWritesNothing` and
    `aDeferPickedBeforeMidnightIsRejectedAfterIt`, plus the pure
    `dates/deferChoice.test.ts`;
  - **the task-name heading:** `organizePanelShowsTheTaskNameOnTop`,
    `delegateAndItsOrganizePanelShowTheTaskName`,
    `engageDatesPanelShowsTheTaskNameOnTop`,
    `projectDatesPanelShowsTheTaskNameOnTop`, `taskHeadingFollowsAPulledTitle`
    and `editPanelKeepsItsTitleFieldFirstAndHasNoHeading`;
  - **the who and the wording:** `waitingRowsCarryTheWhoOnTheTitleLine` (the
    literal strings), `whoChipIsInertWithOneMarkAndAContainedSrOnly`,
    `deferBadgeReadsFromAndTheHouseDate`,
    `inboxDeferredGroupReadsFromAndTheHouseDate` and
    `rowsAndInboxShareOneDateFormatter`;
  - `datesAndWaitingPanelErrorsAreAlerts` taps `Tomorrow` before its failing
    Save, because an untouched dates-panel Save opens no transaction.
  - **Two M12 test idioms.** Every date-dependent case pins its own day — a
    fake `Date` or a `today` argument — because the real date moves (the
    review ran on a Monday, the worst day for a "Next Monday" case). And a
    waiting row's who is found on the title line (its last element child),
    never through `ROW_STATUS` or `waiting · …`.
- **The M13 screen tests that must keep asserting.** Each was proven by
  mutation at review — ten of the architect's, all caught but one equivalent
  mutant (below):
  - **the None chip and its count** (`engage/Engage.test.tsx`):
    `noneChipSitsFirstInTheChipRowWithItsCount` (the count is in the chip's
    accessible name, so a wrong count fails the query itself),
    `noneChipIsAbsentWhenNothingIsUntagged`, `noneChipStaysWhileOnEvenAtZero`,
    `noneChipSurvivesDeletingEveryContext` (the escape hatch — without it the
    filter is stuck in the URL), `tappingNoneFiltersToUntaggedAndUpdatesTheUrl`,
    `noneAndAContextChipAreOr`, `theCountFollowsTheSelectedTab`,
    `theCountDoesNotChangeWhenAContextChipIsToggled`,
    `clearAllFiltersClearsNoneToo`, `noneSurvivesAReload`,
    `numberKeysStillToggleContextsAndNeverNone`,
    `removingTheLastContextFromARowMovesItIntoNone` and
    `theFilterBarIssuesZeroFetches`;
  - **the row menu** (`engage/EngageRowMenu.test.tsx`):
    `engageRowHasOneMenuControlAndNoEditOrDatesWords`, the three
    entries-by-status cases (Next's list leads with M38's *Pin to top*), `onlyOnePanelIsOpenListWideOnEngage`,
    `everyMenuEntryIsAFullWidthTouchTarget`,
    `datesAndEditOpenFromTheMenuAndReturnToIt`,
    `theMenuClosesWhenItsRowLeavesTheList`,
    `enterOnAFocusedMenuButtonActivatesItAndCompletesNothing` (the `isControl`
    pin on the new control) and `engageRowMenuIssuesZeroFetches`;
  - **make it a project** (`engage/EngageToProject.test.tsx`, M21): the entry
    on every tab, the Clarify seed and what it drops, Create (trash, provenance,
    replace, a first action on Engage, a stalled project, a project action
    becoming its own project, no `Gone` flash), and leaving (untouched Back
    without a dialog, Keep/Discard, the tab bar, a cold deep link, a task
    changed elsewhere). Rendered through `../test/engageHarness.tsx`, which
    routes this screen too;
  - **every transition and its landing tab** (`engage/EngageStatusMoves.test.tsx`,
    T1–T18): all three verbs from all four tabs, including the delegate that
    sends a future-*occurrence* row into Waiting rather than leaving it on the
    calendar (waiting always wins — M14's R1, which also retired the two M12
    cases where a verb kept the row in Scheduled; they now land in Next,
    greyed), and
    `unparkingANonLeaderProjectActionLeavesEngageEntirely` — the one move that
    takes a row out of Engage altogether, with undo as the way back.
    `aStatusMoveWritesOnlyStatusAndCompletedAt` compares the stored row against
    its seed **field by field**: that is what makes "a park keeps its dates"
    true rather than asserted.
  - **the shared who panel** (W1–W9) and **undo** (N1–N8), including
    `delegateRaisesTheUndoBarAndUndoRestoresTheStatusNotTheWho` (the documented
    lossy half), `undoOfAStatusMoveIsAForwardWriteAtAHigherHlc`,
    `undoOfAStatusMoveTombstonesNothing`, `bothScreensUseOneWhoPanel` (a source
    scan: neither row file declares a second `Waiting for` form or calls
    `delegateItem`) and `editAndDatesStillRaiseNoUndoBar`.
  - **Deleted, and not to be re-added:** `engageEllipsisIsNowLabelledDates` and
    `engageEllipsisStillOpensOnlyTheDateEditor` (the latter had a **second copy**
    in `StatusBadge.test.tsx`). Both pinned the M8/M11 scope line that Engage's
    expander is a word and offers no status verb — exactly what M13 reverses on
    purpose.
  - **One equivalent mutant, recorded so it is not mistaken for coverage:**
    deleting `who.trim()` from `WhoPanel` fails **nothing**, because
    `checkDelegatedTo` trims canonically afterwards and its return value is what
    is stored. See the `delegated_to` bullet in `../../DOX.md`.
- **The project-test flakes: diagnosed and closed in `241524e`
  (test-only).** They had been on a watch list since M11, failing under load —
  beside mutation runs, a browser run, and once on a **clean** M12 gate
  (`focusFollowsTheRowAcrossAStatusChange` on `659c60b`, passing on the
  rerun). A stress run then caught
  `keyboardWOpensTheWaitingPanelForTheFocusedRow` with row A rendered and no
  panel.
  - **The mechanism, confirmed by instrumentation**, not inferred: a
    diagnostic log in `ProjectDetail`'s keydown handler caught
    `KEY j ordered= [] dom-li= 3` — three rows already in the DOM while the
    listener's closure still held an **empty** `ordered` — and the same on
    `KEY s` in a single-row project.
    - `actions` and `leadingNextActionId` are two independent `useLiveQuery`s,
      and the keydown listener is installed by a dependency-free `useEffect`.
      So right after the commit that renders the rows there is a window in
      which the listener has not been reattached with a fresh `ordered`.
    - `findByText` / `findByLabelText` resolve on a DOM mutation, which can
      run **ahead of React's passive-effect flush** — so a test can key into
      that window.
    - **Test-only, with no app-reachable path:** a real keypress arrives at
      human reaction time, long after effects flush.
  - **The fix (test-only, no assertion weakened — only waits added):** wait for
    every seeded row before the first key; wait for `aria-current="true"` on
    the intended row after each `j`/`k`; and wait for the new group or panel
    after a key that re-groups the list. Applied to
    `ProjectActionKinds.test.tsx`, `ProjectEdit.test.tsx` and
    `ProjectSafeCompletion.test.tsx`.
  - **Two more of the same class**, where a query resolved on stale data
    because the thing waited on (a row's title) does not change across the
    transition: `waitingPanelWritesStatusAndWho`, and
    `projectViewIssuesZeroFetches` in both files — the latter had been on the
    watch list.
  - **Evidence:** 5 failures in 64 runs (8 rounds × 8 parallel) before; 2 in
    12 after the keyboard fix alone, which is what found the extra two; **0 in
    56** after the full fix, with the gate green on `241524e` (775 tests
    twice, typecheck, lint, Go and gofmt) and an independent re-verification
    in a fresh worktree.
  - **The idiom, and why it is not "add a wait until it passes":** in these
    tests synchronize on the **rendered rows** and on `aria-current`, never
    only on the leader slot or on a database write. Two independent
    liveQueries plus a dependency-free effect leave a window where the
    listener's closure is stale, and the DOM is not proof that the effect has
    run. It is `17b7068`'s lesson again — wait for the DOM, not just the
    mirror — one layer further in.
  - **Still unexplained, and still not to be retry-wrapped:**
    `undoBarDoesNotSurviveLeavingTheScreen`
    (`EngageSafeCompletion.test.tsx`), `engageCreateInlineThenSave` and
    `engageEditIssuesZeroFetches` (`EngageEdit.test.tsx`). None has recurred,
    none was reproduced under stress, and none is covered by `241524e`. If one
    fires, capture the output and look for this same shape first.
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
  as landing confirmation. Compact rows with one control, an undoable `delete`
  link (no completion — that belongs to Clarify), and an undo row rendered
  inside the list from the same row class **in the deleted row's own slot**, so
  a delete — top, middle or bottom — shifts no other row.
  A documented exception to the row contract. Start: `ItemList.tsx`. Files:
  `placeUndoRow.ts` (the slot-placement logic, pulled out pure and unit-tested
  so the row-vs-liveQuery race it guards against can be pinned deterministically).
- **Sync status and banners** — online state, pending count, last sync, "Sync
  now", the persistence and clock-drift warnings. Start: `SyncStatus.tsx`.
- **Field-edit error surfaces** — the screen-level half of validation parity:
  every throwing `mutate.ts` edit is awaited in a `try`/`catch`, its message
  rendered in an inline `role="alert"`, and the editor left open with the user's
  text intact; the blank guards use the canonical `isBlank`, not `.trim()`.
  Start: `more/ContextManager.tsx`. Files: `clarify/Clarify.tsx`,
  `clarify/OrganizePanel.tsx`, `project/ProjectDetail.tsx`,
  `project/ProjectList.tsx`, `project/AddAction.tsx`, `Capture.tsx`
  (the truncating exception). The rules themselves live in
  `../domain/validate.ts`; see `../../DOX.md`.
- **Login** — renders below capture, only once auth resolves falsy. Start:
  `Login.tsx`.
- **Tab navigation** — the five-tab bar, bottom on mobile / top on desktop.
  Start: `nav/TabBar.tsx`. Files: `../nav.ts`.
- **Inbox** — the live inbox list, the entry into clarify, and the collapsed
  "Deferred (N)" group, whose rows read `From <date>` through the shared
  formatter (M12). Start: `inbox/Inbox.tsx`. Files: `dates/dateLabel.ts`.
- **Clarify flow** — the GTD decision tree one item at a time, the organize
  panel, the decomposition sub-flow and its resumable draft, and single-level
  undo, which expires for a reference once it is handed off; the title and
  note stay editable through Organize, and every step past L2 has a Back
  (M19). Start: `clarify/Clarify.tsx`. Files: `clarify/ClarifyItem.tsx`,
  `clarify/ClarifyText.tsx`, `clarify/useHandoffUndo.ts`, `../db/handoff.ts`,
  `clarify/Decompose.tsx`, `clarify/OrganizePanel.tsx`,
  `clarify/useClarifyQueue.ts`, `clarify/draft.ts`, `item/ContextPicker.tsx`
  (the organize panel's contexts block), `item/TaskHeading.tsx` (the task's name
  on Decompose).
- **Engage lists** — Scheduled · Next · Waiting · Someday, filtered by context
  and, since M13, by a **`None (N)` chip** that selects the tab's untagged
  tasks and carries their count in its own label. Since M12 each task is in at
  most one tab (`queries.engageTab`); since 1.6.1 Engage opens on Scheduled,
  `/` focuses the selected tab, and the leader rule covers Next and Scheduled,
  with dated project actions escaping it. Each row has one `⋯` action menu
  (M13), and shows `pending` only while a change waits to sync
  (link changes included), with nothing once synced. **M14 settled what each
  tab means** — Scheduled is the calendar (a dated next action, missed work
  first), Next is undated work plus chores plus greyed not-yet rows, Waiting
  and Someday ignore dates — and made membership clock-free. Start:
  `engage/Engage.tsx`. Files: `engage/FilterBar.tsx`, `engage/ActionList.tsx`,
  `engage/useEngageFilters.ts`, `../db/queries.ts` (`pendingItemIds`,
  `engageTab`, `notYet`, `untaggedCount`), `../routes.ts` (`untagged`).
- **Add a task from Engage (M15, M16, M17)** — a permanent form above every list
  that creates that tab's status, seeds Scheduled's date to today, inherits the
  active context chips, and offers only the "when" modes that keep the row on
  the tab it was added from. Its collapsed layout is declared per tab (M16):
  one line on Next, Waiting and Someday, two on Scheduled. **M17 gives Next's
  `More…` the chore modes (`No date` / `After I complete it`) and a `Defer until`
  field** — the two reversals of M15's cuts — with nothing added to any collapsed
  row. `a` focuses it; an
  add raises no undo bar. Start: `engage/AddTask.tsx`. Files: `engage/Engage.tsx`,
  `item/ContextPicker.tsx`, `dates/WhenFields.tsx` (the `modes` prop),
  `dates/DateFields.tsx`, `dates/deferChoice.ts`,
  `keys.ts`, `../db/mutate.ts` (`addTask`).
- **One-line rows and context chips (M11)** — the one fixed 60 px row that
  Engage and the project view share.
  - A truncated title sits over a one-line meta line made of a **protected
    head** (the ↻ marker on repeating rows, the primary date, the chips, `+N`)
    and a **droppable tail** (status, the Engage project chip, the secondary
    date badges). Tail items render whole or not at all, so the line never
    shows a glyph fragment.
  - Inside the head, chips shrink to a 44 px floor before the date truncates.
    The chip factor is large enough that a date never loses a sub-pixel to an
    ellipsis while a chip can still give way.
  - The chip count is fixed per screen (Engage 1, project 2), and `ROW_META`
    is positioned, so an `sr-only` node cannot widen the page.
  - Since M12 the title line carries the who of a waiting-for row in
    `WhoChip`, at a 56 px floor the title gives way to.
  - Since M14 a Next row that has not started yet greys its **title span
    only** (`text-gray-500`) — the one new visual state, and the only one that
    changes no geometry.

  Start: `item/rowLayout.ts`. Files: `item/ContextChips.tsx`, `item/WhoChip.tsx`,
  `dates/DateBadges.tsx`, `engage/ActionList.tsx`, `project/ActionRow.tsx`,
  `project/ProjectDetail.tsx` (the chips query).
- **Task editor (M18)** — tap an Engage task to edit every field on one
  scrollable screen: title, note, the project's description (with the project
  shown read-only, M25), list, waiting-for, contexts, defer and When. Save (the header check) is enabled only by a real change and writes
  once through `saveItem`; leaving with unsaved changes — Back, `Esc`, Android
  back, the tab bar — asks first, through `nav.useLeaveGuard`. Start:
  `item/ItemEditScreen.tsx`. Files: `item/DiscardDialog.tsx`, `item/editable.ts`,
  `engage/ActionList.tsx` (the row's Edit button), `../App.tsx`,
  `../routes.ts` (`engageItem`, `engageItemPath`), `../nav.ts`
  (`useLeaveGuard`), `../db/mutate.ts` (`saveItem`), `../db/queries.ts`
  (`liveItem`, `liveProject`), `keys.ts`.
- **Pin a Next task (M38)** — *Pin to top* / *Unpin* in Next's row menu and
  the 📌 marker on the pinned row. Start: `engage/ActionList.tsx`. Files:
  `../db/mutate.ts` (`pinItem`, `unpinItem`), `../db/queries.ts`
  (`pinnedNextId`, `engageList`).
- **Editable repeat numbers (M38)** — the When control's four number inputs,
  clearable while typing and reverting silently on blur. Start:
  `dates/NumberField.tsx`. Files: `dates/WhenFields.tsx`.
- **Make a task a project (M21)** — the Engage row menu's *Make it a
  project…* opens Clarify's Project step for that task at
  `/engage/project/<id>`: the M20 form seeded from the title and note, Create
  trashing the task in the same `createProject` and landing on the new
  project, Back writing nothing and asking only when the draft differs from
  its seed. Start: `engage/TaskToProjectScreen.tsx`. Files:
  `engage/ActionList.tsx` (the menu entry), `project/NewProjectForm.tsx`
  (`dirtyFrom`), `item/editable.ts`, `item/ItemEditScreen.tsx` (`Gone`),
  `../App.tsx`, `../routes.ts` (`engageToProject`, `engageProjectPath`),
  `keys.ts`, `ShortcutHelp.tsx`, `nav/TabBar.tsx`, `../db/mutate.ts`
  (`createProject`, unchanged).
- **Row Edit panel (M11)** — edit an action's title, note and contexts from
  the project view, through the menu entry `⋯` → `Edit: title, note,
  contexts…` (Engage used the same entry from M13 until M18's task editor
  replaced it).
  It is staged, and Save sends only the changed fields in one `editItem`
  transaction, so a context-only Save writes link rows only. There is no
  autofocus, it is not a form, Enter in the title saves, and completion is
  disabled for that row while it is open. It creates contexts inline through
  the shared picker, and has no undo. Start: `item/InlineItemEditor.tsx`.
  Files: `item/ContextPicker.tsx`,
  `project/ActionRow.tsx`, `project/ProjectDetail.tsx`, `keys.ts`
  (`isControl`), `../db/mutate.ts` (`editItem`). Detail in ../../DOX.md.
- **Projects and the single next action** — the project list with its per-row
  stalled badge and the pinned "Needs a next action (N)" section, and the detail
  view with the derived next-action slot, reordering and completion. Start:
  `project/ProjectDetail.tsx`. Files: `project/ProjectList.tsx`
  (`byTitleThenId`), `project/ActionRow.tsx`, `project/AddAction.tsx`.
- **Project templates screens (M23)** — More's *Project templates* section
  (with its saved count) opens `/templates`. The list is by name, with the
  action count and a named 44 px *Edit <name>* control (the row body is never
  a control). The editor holds a name, an optional outcome and description,
  and an ordered `<ol>` of actions. Each action has a title (Enter moves to
  the add field), a Next/Waiting radiogroup with a *who* field for Waiting, a
  context line and a *Contexts* toggle that opens `ContextPicker` for that row
  only, and ↑ / ↓ / × at 44 px. *Add an action…* follows M22: Enter appends,
  and a multi-line paste splits by line. Text left in it at Save is kept.
  Save is `saveTemplate` (one row), then the screen leaves, popping the entry
  when the list pushed it (`fromList`). Leaving with changes asks through
  `useLeaveGuard` and `DiscardDialog`. Delete is a two-step `role="dialog"`
  confirm. A template deleted elsewhere renders "This template was deleted."
  Dead context ids are dropped when the editor opens, not on Save, so a
  context created in the form a moment earlier is never lost to a stale live
  query. The three route kinds are in `keys.ts` (no keys of their own) and
  `ShortcutHelp.tsx`, and `TabBar` keeps **More** highlighted on all three.
  Start: `templates/TemplateEditor.tsx`. Files: `templates/TemplateList.tsx`,
  `templates/applyTemplate.ts`, `more/More.tsx`, `../routes.ts`,
  `../App.tsx`, `nav/TabBar.tsx`, `keys.ts`, `ShortcutHelp.tsx`,
  `../db/mutate.ts` (`saveTemplate`, `deleteTemplate`), `../db/queries.ts`
  (`liveTemplates`, `liveTemplate`). Tests: `templates/Templates.test.tsx`.
- **The new-project form (M20)** — one `role="group"` form, not a `<form>`
  (Enter in ContextPicker's filter must not submit). It holds the title, the
  outcome (it follows the title until typed in; a draft whose outcome differs
  starts detached), the project description, and an optional first action:
  Next or Waiting with who, contexts, and under *Description and dates* a
  description, a When (all four modes) and a defer checked by `deferError`
  before the write. Enter in the project title, the outcome or the action title
  creates. Mounted by Clarify's Project step and by `/projects/new`, which
  guards leaving with M18's `useLeaveGuard` and `DiscardDialog`. A carried
  title counts as typed there (`dirtyFrom`'s default, `'empty'`); M21's
  make-it-a-project step passes `'initial'` instead. Create there replaces the entry with
  `/projects/<id>`. **Other actions (M22):** below the first action, *Add
  another action…* appends one title per Enter (a multi-line paste adds one
  per non-blank line), and Enter on it empty creates. Listed rows edit in
  place (Enter moves to the add field) and have a 44 px *Remove <title>*; their
  render keys are a counter, never the index. **Each row carries its own
  kind, who, contexts, When and defer (v1.33.0)**, so Clarify, which never
  lands on the project page, can set them before Create. The row stays one
  line: the title, a compact Next|Waiting radiogroup (*Kind of <title>*),
  *Contexts for <title>* and *Dates for <title>* toggles (`aria-expanded`)
  and Remove; they wrap under the title on a phone. Waiting adds a *Waiting
  for who on <title>* input. A summary line (`other-action-summary`) shows
  only what is set — context names, the When in `DateBadges`' wording, and
  `deferLabel` — so a plain row has none. **At most one row panel is open in
  the whole form** (`openPanel`): Contexts is a `ContextPicker`, Dates is
  `WhenFields` plus a *Defer until* `DateField`. Create checks every
  non-blank row's defer with `deferError` and a Waiting row's who with
  `checkDelegatedTo`; a failure shows `<title>: <error>` (a defer failure
  also opens that row's Dates panel). A blank-titled row that still holds
  details blocks Create ("Give it a title or remove it") and takes the
  focus; a blank plain row is skipped. Once opened, a row's Dates panel
  stays mounted (`hidden` while closed), because re-seeding `WhenFields`
  from a `WhenValue` loses in-progress editor state (a weekly rule with no
  day picked emits no date; a 00:00 start with no end reads back as no
  time). Each
  `WhenFields` names its radio group with `useId()`, since two can be
  mounted at once here. A context create that lands late (`onCreated`) does
  not clear the form's error. They become `actions[1…]`, followed by
  any pending add-field text as a plain next action. A blank first action
  therefore lets the first of them lead, and the project is not stalled.
  Dirty counts every row field (`sameRow` against the seed rows in
  `'initial'` mode, `rowTouched` in `'empty'` mode). **Start from template (M23):** when `liveTemplates` **and**
  `liveContexts` have loaded and at least one template exists, a 44 px
  `aria-pressed` row of *None* plus each template sits at the top of the form.
  Choosing one replaces the actions: its first action becomes the first
  action, and the rest become other actions that **carry their kind, who and
  contexts** (`OtherRow`'s optional `status` / `who` / `ctx`), all editable
  like any other row's. A typed row starts as a plain next action. A dead context id is dropped by `templateTasks` before the
  form holds it. A choice also fills the header fields: the title only when it
  is blank (with the template's name), the outcome when the template has one
  (which detaches it), and the note as the project's own note, a blank line,
  then the template's description (`mergeNote`). The `Filled` ref records
  exactly what a choice wrote, so the next choice, or *None*, undoes only the
  fields the user has not edited since. **Replacing edited actions asks
  first.** `actionsKey` fingerprints every field a choice replaces (each row's
  dates included), and
  `baseKey` holds its value after the last choice (or the seed). A mismatch
  opens *"Replace the actions you typed?"* with **Replace** and **Keep
  mine**. *None* restores the seed actions. The form never writes a
  template. Start: `project/NewProjectForm.tsx`.
  Files: `project/NewProjectScreen.tsx`, `clarify/Clarify.tsx`,
  `../db/mutate.ts` (`createProject`), `../routes.ts`, `keys.ts`
  (`newProject: []`), `ShortcutHelp.tsx`, `nav/TabBar.tsx`.
- **Action kinds, in a project and (M13) on Engage** — delegating (`w`, with an
  inline row-local "waiting for who" panel) and parking (`s`) an action without
  leaving the project view, `Enter` as the single un-wait / un-park / reopen
  inverse, the per-row `⋯` menu that replaced six micro-links, the four status
  groups, and id-based row focus so a status change cannot move the cursor onto
  a different row. **M13 gives Engage the same three verbs** — *Make it a next
  action*, *Waiting for…*, *Someday* (and since M21 a last entry, *Make it a
  project…*, see its own entry) — in its own `⋯` menu, each closing the
  menu, moving the row to the tab `engageTab` now puts it in, and raising the
  undo bar; the who panel is shared (`item/WhoPanel.tsx`). Client-only: no
  server endpoint, no schema change, and **zero lines of `mutate.ts`** in M13.
  Start: `project/ActionRow.tsx`. Files: `project/ProjectDetail.tsx`,
  `engage/ActionList.tsx`, `item/WhoPanel.tsx`,
  `StatusBadge.tsx`, `item/WhoChip.tsx`, `keys.ts`, `useUndo.ts`,
  `../db/mutate.ts` (`delegateItem`, `setItemStatus`).
- **Safe completion and undo** — the row contract made real: inert titles, a
  ≥44 px leading completion checkbox on Engage and project rows (checked =
  reopen), one `⋯` action menu on both working lists (M13), a two-step "Delete
  project" confirm, and a screen-local single-level undo (no timer) over
  completion, item deletion and — on Engage only, because there the row leaves
  the list — a status move. Engage and the project view use the shared
  `UndoBar`; the capture strip renders its own in-list undo row and offers
  delete only (see "Recent captures").
  Start: `UndoBar.tsx`. Files: `useUndo.ts`, `engage/ActionList.tsx`,
  `project/ActionRow.tsx`, `project/ProjectDetail.tsx`, `ItemList.tsx`,
  `clarify/Clarify.tsx`, `../db/mutate.ts` (`undoDelete`, the `restore` op flag,
  the `spawned` reports).
- **Status badge and who chip** — `StatusBadge`, the shared `someday` chip in a
  row's tail, and (M12) `item/WhoChip.tsx`, the who of a waiting-for row on its
  title line and the only place `delegated_to` is rendered. Start:
  `item/WhoChip.tsx`. Files: `StatusBadge.tsx`, `project/ActionRow.tsx`,
  `engage/ActionList.tsx`.
- **Global keyboard layer** — the capture-phase keydown listener, the `KEYMAP`
  source of truth, the lazy `?` overlay, the `/`-target registry, and (M11)
  `isControl`, which makes the screens' Enter/Space verbs yield to a focused
  button. Start: `GlobalKeys.tsx`. Files: `keys.ts`, `ShortcutHelp.tsx`,
  `PrimaryInputContext.tsx`, `engage/ActionList.tsx`,
  `project/ProjectDetail.tsx`.
- **Notes hand-off count (M26)** — More's "N references waiting to send"
  line, from `liveReferenceCount`, shown only while any wait; and Clarify's
  "Send to notes" hint on the Reference verb. The hand-off itself is the
  server's (`../../../../internal/gtd/notes`). Start: `more/More.tsx`. Files:
  `clarify/ClarifyItem.tsx`, `../db/queries.ts`.
- **Contexts and settings** — context CRUD with the cascading delete, the
  device/settings surface, and the touch-reachable "Keyboard shortcuts" entry
  that opens the lazy `ShortcutHelp`. Start: `more/More.tsx`. Files:
  `more/ContextManager.tsx`.
- **Date and When controls** — the defer field with its Tomorrow / Next Monday
  chips, its `min` and its Save-time guard (M12), the four-mode When control (no date / a one-off / calendar repeat / completion
  repeat; since M15 restrictable to a subset through `modes`)
  that reports a `WhenValue` and serialises any rule through the port,
  **M17's optional end time** (two time-of-day boxes behind `add an end`, a live
  duration line, a length stored in minutes under 24 hours, offered on the dated
  modes only — and the today seed for a fresh chore's anchor),
  the `From <date>` / `On <date>` / `2–3pm` range / repeats / duplicate-series
  badges (one
  formatter, `dateLabel.ts`, shared with the Inbox; since M14 the occurrence is
  the head badge whenever the row has one) and the ↻
  repeat marker (split by `part` into a row's head and tail), the human rule
  wording, and the inline editor that mounts the first two outside clarify and
  writes the When value only when it differs from the seed. Start:
  `dates/WhenFields.tsx`. Files: `dates/DateFields.tsx`, `dates/DateBadges.tsx`,
  `dates/InlineDateEditor.tsx`, `dates/describeRule.ts`, `dates/deferChoice.ts`,
  `dates/dateLabel.ts`, `clarify/OrganizePanel.tsx`, `../db/mutate.ts`
  (`setWhen`).
- **Task-name heading (M12)** — the sticky, two-line task name that opens
  Decompose and the dates panel, so the name stays on screen while a long panel
  scrolls; the Edit panel, the M18 task editor and Clarify's Who? and Organize
  (their Title field does the job) are exempt. Start:
  `item/TaskHeading.tsx`. Files: `clarify/Decompose.tsx`,
  `dates/InlineDateEditor.tsx`.
- **Local-today render trigger** — one `setTimeout` to the next local midnight
  plus a `visibilitychange` listener, so a defer date arrives with no job, no
  write and no fetch. Start: `dates/useToday.ts`.

## Child DOX Index
- (none)
