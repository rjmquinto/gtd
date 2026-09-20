# M12 — The task name on every date panel, defer from tomorrow, and one tab per task (design + test plan)

Status: **implemented; test review PASS; browser acceptance (M-25/M-30) PASS**
(§12).
- Approved by the user with U1, U3, U4 and U5 as recommended. U2 was amended
  ("Keep the snooze": only a future defer snoozes a waiting-for task into
  Scheduled). The who on the title line, and one `From <date>` wording with
  the Inbox included, were added at approval.
- Built in `8e74070`…`0fd5eed`; the review gaps were closed in `659c60b`.

Branch `m12-scheduled-and-defer`, off `main` at `94f6707`. That is v1.5.0, the
merge of PR #16, whose files are identical to `79aa9fd`, where every claim in
§2 was checked. Ships as `VERSION` **1.6.0** (a user-visible behaviour change,
not a breaking one).

**The decision, up front.** Engage gets **one membership function**,
`engageTab(row, today, leaderOf)`, and every list is "the rows whose tab is
this one". That function states the whole of request 3:
- a **next action** sits in **Scheduled** until its **show-from day** — its
  defer date if it has one, otherwise the day its occurrence falls on;
- it moves to **Next** on that day, at local midnight, with no write;
- a **waiting-for** task is in **Waiting** whatever its date, **unless it has
  a future defer**, which snoozes it into Scheduled until the defer day (U2,
  amended by the user);
- Someday ignores dates.

The date of a dated project action is calendar work, so it escapes the
one-per-project rule. The other requests are small and client-only:
- a sticky task-name heading on every panel that lacks one;
- a defer picker whose earliest choice is tomorrow, enforced in the UI only;
- the who of a waiting-for task moves onto the row's title line, and defer
  dates read `From Sun 20 Sep` — on the rows and in the Inbox's Deferred
  group alike — so both stay readable on a phone (§3.5).

Scope facts, stated so they are not re-derived:
- **Client-only on the M7/M8/M11 terms.** No Go production file, no migration,
  no `internal/domain` rule, no wire change, no Dexie `db.version()` bump, no
  endpoint, no index, no `KEYMAP` change and no port pair.
- **`queries.ts` changes** (the membership function), for the first time since
  M10.
- **`mutate.ts` changes by zero lines.**

Section 11 records what the user approved, decision by decision.

---

## 1. What the user asked for

Verbatim:

1. *"When setting the date and context of a task, the task name should be
   visible on top."*
2. *"It doesn't make sense to defer a task to today. The earliest should be
   tomorrow, then next week's Monday (start of workday)."*
3. *"Under engage, let's move the Scheduled tab as the first tab. Then let's
   not show scheduled tasks under Next. Each task should show up in at most one
   tab."*

---

## 2. What is already true — verified at `79aa9fd` (= `main` `94f6707`), not re-derived

| Claim in the brief | Where | Verified |
| --- | --- | --- |
| Clarify's organize level shows no title | `ui/clarify/Clarify.tsx:327-382` | **Yes.** `ClarifyItem` (the only thing rendering the title) mounts at `l1`/`l2` only. `level === 'organize'` renders `OrganizePanel` alone, and `OrganizePanel` has no title. **The `delegate` level ("Who?") also shows none**, and it is the first half of the `w` → organize path. |
| Engage `dates` panel | `ui/engage/ActionList.tsx:243-249` | Yes. `InlineDateEditor` sits under the row line, and the row's one-line truncated title is directly above it. The panel itself has no title. |
| Project row dates panel replaces the `⋯` menu | `ui/project/ActionRow.tsx:117-179` | Yes. `panel === 'dates'` renders instead of the menu, under the row line. Same shape as Engage. |
| The M11 Edit panel has a Title field | `ui/item/InlineItemEditor.tsx:85-98` | Yes. Its **first** control is the editable title, seeded with the task's name. |
| Defer is `<input type="date">` "Defer until" | `ui/dates/DateFields.tsx` | Yes. It has exactly **two** hosts: `OrganizePanel` and `InlineDateEditor`. Chips: `Today`, `Tomorrow`, `Next week` (+7), `Clear`. There is no `min`. |
| `isDeferred` is strict and date-based | `db/queries.ts:57` | Yes. `defer_date > today`, so a defer of today or earlier means "not deferred". |
| `LISTS` order | `ui/engage/FilterBar.tsx:5` | Yes: `['next','waiting','someday','scheduled']`. |
| Next is the default | `routes.ts:47-58` | Yes. A missing or unknown `list` becomes `'next'`. `Engage.clearAll` also sets `'next'`. |
| Next is date-blind on the occurrence, sorted to put past one-offs on top | `db/queries.ts:101-106, 182-198` | Yes. Next drops `isDeferred` rows only, and `sortNext` is `(occurrence_date ?? 9999…, created_at, id)`. **A future-dated one-off or repeat is in Next today**, sorted above undated rows. |
| Scheduled keeps future defers or any occurrence | `db/queries.ts:184-188` | Yes, over `next_action ∪ waiting_for`, and **with no leader rule**. So every dated row is in **both** Next and Scheduled, and a dated `waiting_for` row is in **both** Waiting and Scheduled. A deferred `waiting_for` row is in Scheduled only (`deferredWaitingRowIsInScheduledNotWaiting`). |
| Waiting / Someday rules | same | Waiting drops deferred rows. Someday keeps everything, **including** deferred rows. Neither has a leader rule. |
| Every recurring task has an `occurrence_date` | `internal/domain/validate.go` (`ValidateItemDates`) | Yes. A non-nil `rrule` requires `occurrence_date` and `series_id`. So under "don't show scheduled tasks under Next", **every repeating next action spends time in Scheduled**. That is why §3.3 fixes the moment a row lands. |
| `/` focuses the filter bar's first button | `ui/engage/Engage.tsx:22-24` | Yes: `querySelector('button')`. `slashFocusesTheScreensPrimaryInput` expects `Next`. Reordering alone would move `/` to Scheduled. |
| `useToday` re-renders at local midnight | `ui/dates/useToday.ts` | Yes, via one `setTimeout` plus `visibilitychange`. `ActionList`'s `useLiveQuery` has `today` in its deps, so a re-query needs no write. |
| The mint can write a today-or-past defer | `db/mutate.ts:413-433` | **Yes — not in the brief.** The mint writes `defer_date = nextDate − (occDate − defer)`. A lead time longer than the gap to the next occurrence yields a defer on or before today. That is decisive for §3.2's "no domain rule". |
| The server has no notion of "today" | `internal/` | Yes. The only `today` in Go is `NextOccurrence`'s parameter, which the client supplies. Civil dates carry no zone. |
| Nothing is fixed at the top of the viewport | `ui/nav/TabBar.tsx:25`, `App.tsx:98` | Yes. The TabBar is `fixed bottom-0` on phones and `sm:static` on desktop, and `<main>` scrolls with the document. A `sticky top-0` element has nothing to slide under. |
| Tailwind has `line-clamp-*` in core | `web/package.json` | Yes: `tailwindcss` **3.4.17**. |
| Existing tests type past defer dates | `EngageDates.test.tsx`, `OrganizeDates.test.tsx` | **Yes — not in the brief.** They type `2026-03-08`, `2026-04-01` and `2026-05-15`, which are already past on today's clock (2026-09-14). The R2 guard rejects those values, so these tests change (§6.5). |

---

## 3. Decisions

### 3.1 R1 — a sticky task-name heading on the three panels that lack one

**Which surfaces.** Every place a date or a context is set:

| Surface | Sets | Name on top today? | M12 |
| --- | --- | --- | --- |
| Clarify organize panel (`n` and `w` branches) | contexts, project, defer, When | **No** | **`TaskHeading` added** |
| Clarify delegate form ("Who?", the step before organize on `w`) | who | **No** | **`TaskHeading` added**: same flow, one line |
| Engage `dates` panel (`InlineDateEditor`) | defer, When | Only as the truncated row line above, which scrolls away | **`TaskHeading` added** |
| Project row `⋯` → Dates (`InlineDateEditor`) | defer, When | Same as Engage | **`TaskHeading` added** (same component) |
| Engage `edit` / project `⋯` → Edit (`InlineItemEditor`) | title, note, contexts | **Yes.** Its first control is the Title field | **Unchanged.** A heading above an editable title would show the name twice in a row, and it would lag the field as the user types. |
| Clarify project form, decompose | neither dates nor contexts on the source | — | Out of scope (§10). The project form pre-fills the title into two fields. |

**How.** One new presentational component, `ui/item/TaskHeading.tsx`, is the
**first child** of each panel above:

```tsx
<h2 className="sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold">
  {title}
</h2>
```

What each part of the class string does:
- **`text-base font-semibold`.** It is 16 px, the M11 row title's size, so the
  name reads as the same object the row showed.
- **`line-clamp-2`.** At most two lines, so at most 64 px including padding.
  A 500-character title cannot push the panel off a phone. The row title is one
  line and truncated; the heading gives it a second line, which is most of the
  names that the row cuts off.
- **`break-words`.** A single very long word wraps instead of overflowing.
- **`sticky top-0 z-10 bg-white`.** This is what "visible on top" means on a
  phone.
  - The organize panel is far taller than a phone viewport. It holds the
    context picker's chips, the project select, defer with chips, the four-tab
    When control and Commit. An `On a schedule` dates panel is about 600 px.
  - When the user scrolls down to Commit or Save, the row line or the item
    above has gone. The heading stays pinned to the viewport top, and only
    while its own panel is on screen, because its containing block is the
    panel.
  - Nothing is fixed at the top on either layout (§2), so there is no overlap.
  - `z-10` keeps chips and inputs from painting over it as they scroll under.
- **`-mx-3 -mt-3 rounded-t border-b`.** It spans the panel's `p-3` padding to
  its border, so content scrolling under the heading is hidden edge to edge.
- **No `title` attribute and no `truncate`.** The full name is one tap away
  (`edit`), and a `title` would create a second match for `getByTitle` beside
  the row's own title span.
- **Why `<h2>`.** It matches Clarify L2's title heading, which it replaces
  visually in that flow. The panels' `aria-label`s (`Organize`, `Edit dates`,
  `Delegate`) are unchanged, so no `getByLabelText` moves.

**What the heading reads.** Always the **live** row's title:
- `OrganizePanel` and the delegate form use `current.title`, the queue head
  from `useLiveQuery`, which already carries any L1 edit (`flushEdit` runs
  before `a`);
- `InlineDateEditor` uses its `item` prop, the live row.

A pull that retitles the row while the panel is open updates the heading and
touches nothing staged.

**The M11 row contract is untouched.** The heading lives inside an open panel,
below the row line. A closed row is still 60 px, and no row class changes.

### 3.2 R2 — defer picks start tomorrow: a picker rule, not a data rule

**The picks.** `DateField`'s chips become **`Tomorrow` · `Next Monday` ·
`Clear`**. `Today` goes, and `Next week` (+7) goes, replaced by `Next Monday`.

**"Next week's Monday" on each weekday.**
- It is the first Monday **strictly after today**, in the domain's Monday-first
  week (`weekday()`: Mon = 0 … Sun = 6):
  `nextMonday(today) = addDays(today, 7 − weekday(today))`.
- By weekday:

  | Today | Tomorrow | Next Monday |
  | --- | --- | --- |
  | Mon | +1 | +7 |
  | Tue | +1 | +6 |
  | Wed | +1 | +5 |
  | Thu | +1 | +4 |
  | Fri | +1 | +3 |
  | Sat | +1 | +2 |
  | Sun | +1 | +1, the same day as Tomorrow: **one chip, `Tomorrow`** |

- **Sunday dedupe (U5, decided).** Two chips that write the same value are
  noise, and "Tomorrow" is the label every other day uses for +1.
- The arithmetic is the civil-date port's (`addDays`, `weekday`). So month,
  year and leap crossings are the port's already-fixtured behaviour, and no
  `Date` is involved.

**`min` = tomorrow on the input.** The native Android and desktop pickers grey
out today and earlier. `min` does **not** stop a desktop user *typing* a
date, so it is a hint, not the guard.

**The guard.**
- `OrganizePanel.commit` and `InlineDateEditor.save` both call
  `deferError(value, seed, today)` before writing anything. It returns:
  - **null** when the value equals its seed — untouched, **even a legacy
    today-or-past value**;
  - **null** when the value is null (Clear);
  - **null** when the value is after today;
  - **otherwise** `'Defer to tomorrow or later.'`.
- On an error, the host renders the message in a `role="alert"` near the field,
  keeps the panel open, keeps every staged value and **writes nothing**. This
  is the existing field-edit error rule (`web/src/ui/DOX.md`).
- In organize, the check runs **before** `onCommit`, so nothing is written on
  either branch — not the status, the links, the project, the delegate nor the
  When value. The alert clears when the defer field changes.

**Rejected as a domain rule (Go↔TS parity plus a server gate). Decisive, not
a preference:**
1. **The server has no local "today".** Civil dates carry no zone, and a
   server check would use the server's zone, not the device's.
2. **It would wedge offline writes.** A defer of "tomorrow" written offline at
   23:59 and pushed after midnight is "today" at push time. The row would come
   back `invalid`, its outbox entry would never clear, and its tombstone would
   be rejected too, making it undeletable (M9's worst failure, `web/DOX.md`).
3. **It would wedge every existing today-or-past row** on its next edit of any
   field (a push carries the whole row). That demands a repair sweep over a
   synced table, which is off the table.
4. **The mint legitimately writes today-or-past defers** (§2, the offset
   carry).
5. **Such a value corrupts nothing.** `isDeferred` is strict, so it simply
   means "not deferred".

The client may be stricter than the server — the one-directional M9
invariant permits it. This is only a picker rule.

**Also not in `mutate.ts`.** `mutate.ts` is the storability gate. A
preference that reads the clock does not belong there, and putting it there
would make `setItemDates` and `clarifyToNextAction` throw on the mint's and
the REST path's legitimate values. `mutate.ts` changes by zero lines.

**Existing rows with a today-or-past defer: no migration, no sweep.**
- They render as they do now: not deferred, and the field shows the stored
  date.
- An untouched panel keeps them.
- Clear works.
- Changing the value requires tomorrow or later.

**`InlineDateEditor` becomes seed-gated for defer**, as `OrganizePanel`
already is. It captures `seedDefer` once, at mount, and calls `setItemDates`
only when the value differs.
- Today it writes `defer_date` on every Save, including an untouched one.
- After M12, an untouched Save writes nothing at all — the "untouched writes
  nothing" rule from `web/DOX.md`, now true on this panel too.
- The seed gating is also what lets the guard ignore a legacy value.

**Where else a defer can be set, and why each stays as it is:**
- **Inbox** has no defer control. It only lists the "Deferred (N)" group.
  An inbox row gets a defer only through `undoClarify`, which keeps it, or
  through REST. So the defer rule does not touch the Inbox; only its
  Deferred group's label changes (§3.5).
- **REST `PATCH /api/items/{id}`** is unchanged. It is a server surface with
  no "today" (reason 1).
- **The mint** is unchanged (reason 4).

**"(start of workday)" implies no time (U5, decided).**
- `defer_date` stays a civil day with no time. That contract is in
  `internal/domain/DOX.md`: a time would need a minute-resolution ticker to
  keep the filter honest.
- "Start of workday" is read as *Monday, the start of the work week*.
- A Monday defer lifts at local 00:00 Monday, before any workday starts, so the
  task is waiting when work begins.
- A time on defer is cut (§10). It is a schema, wire and ticker change.

### 3.3 R3 — one membership function; each task is in at most one tab

**The show-from day.** Every row has at most one day on which Engage starts
showing it as work:

```
showFromDay(r) = r.defer_date ?? dateOf(r.occurrence_date) ?? null
isUpcoming(r, today) = showFromDay(r) !== null && showFromDay(r) > today
```

- **Defer, when present, decides.** It is the user's explicit "show me from".
  Otherwise the day the task happens is the default.
  - A defer earlier than the occurrence is a **lead time**. For example,
    "dentist on the 25th, show it from the 20th": the task comes into Next on
    the 20th, sorted by its occurrence.
  - This is also the lead time the mint already carries forward on repeats.
  - A defer later than the occurrence holds the task past its day.
- **Granularity is the day, never the time.** A task at 14:00 today is in Next
  from local 00:00 today. This is the same strict boundary as `isDeferred`
  (`defer_date === today` has arrived), and it keeps "nothing reads the minute"
  true.
- **`showFromDay` is the old private `scheduledKey`**, promoted and renamed.
  The Scheduled sort key was already exactly this day, so `sortScheduled` is
  unchanged.

**The function.** Pure, in `queries.ts`, and the **only** membership
predicate. `engageList(f, today)` returns exactly the rows with
`engageTab(r, today, leaderOf) === f.list`, filtered by context and sorted.

```
engageTab(r, today, leaderOf):
  1. r.live !== 1                                    -> null
  2. r.status === 'someday'                          -> 'someday'   (dates ignored)
  3. r.status === 'waiting_for'                      -> isDeferred(r, today) ? 'scheduled' : 'waiting'
                                                                    (only a future defer snoozes — U2)
  4. r.status !== 'next_action'                      -> null        (inbox, reference, done, trash)
  5. r.project_id !== null
       && r.occurrence_date === null
       && leaderOf(r.project_id) !== r.id            -> null        (project view only — M4)
  6. isUpcoming(r, today)                            -> 'scheduled'
  7.                                                 -> 'next'
```

A single return value makes "at most one tab" true by construction, not by
filters that happen to be disjoint.

**Precedence, decided in the function's order:**

- **Someday beats every date (step 2).** Parked means out of the way, and
  Someday is the review list that already shows deferred rows. A date on a
  parked task is inert until it is un-parked. This is unchanged from today:
  Scheduled never admitted someday rows.
- **Only a future defer snoozes a waiting-for task (step 3).** This is U2,
  amended by the user ("Keep the snooze").
  - **A future defer.** A `waiting_for` row with a `defer_date` strictly after
    today is in **Scheduled** until its defer day, and then back in
    **Waiting**.
  - **A date or a repeat alone.** An `occurrence_date` or a repeat on its own
    keeps the row in **Waiting**, never in Scheduled. On a waiting row the date
    is when the awaited thing happens, and while you wait for it you still
    want it on the Waiting list.
  - **A defer of today or earlier** leaves the row in Waiting.
  - **A future defer and an occurrence together: the defer wins.** The row is
    in Scheduled until the defer day, and in Waiting from then on, even while
    its occurrence is still ahead.
  - **What this keeps and drops.**
    - It keeps M10's Waiting rule for defers (deferred waiting rows are not in
      Waiting) and the M7 pin that a deferred waiting row is in Scheduled.
    - It drops only the double listing: an occurrence-dated waiting row used
      to be in both Waiting and Scheduled.
  - **Deferring from the Waiting tab** moves the row into Scheduled (E44).
  - **How its dates render.** `DateBadges` is unchanged, on the M11 head:
    - the ↻ marker comes first on a repeat;
    - the primary badge is `From <date>` while the row is snoozed, and the
      occurrence otherwise;
    - the who is on the title line (§3.5), in both tabs.
  - **Order.**
    - Waiting stays `(created_at, id)`, M4's order.
    - In Scheduled, a snoozed row sorts by its defer day (`showFromDay`), among
      the next actions.
- **The calendar escape (step 5's `occurrence_date === null`) — U3, decided.**
  - A project action **with an occurrence** is calendar work. It is eligible
    for Engage whatever its place in the project: in Scheduled until its day,
    then in Next beside the project's leader.
  - A project action **without** one follows M4's rule. Only the leader is
    eligible — **including when it is deferred-only**, which today sits in
    Scheduled and then vanishes on its day.
  - Two reasons for the escape:
    - Without it, a repeating task that is not its project's leader would
      never reach Next. Today it is at least in Scheduled, date-blind, and
      under "Scheduled = future" it would vanish on its day.
    - "Moving day, 1 Oct" in a project whose leader is "book movers" would be
      invisible on moving day.
  - The escape reads only `occurrence_date`, and the leader is still derived
    date-blind. So `leadingNextActionId`, `isStalled`, the project view and its
    four groups are untouched, and two devices still agree on the leader.
- **Steps 1, 2, 4 and 5 never read `today`.** Steps 3 and 6 do, and each
  only ever chooses Scheduled over the row's own tab. So as the day advances:
  - a row's tab can only go from Scheduled to its own tab — Next for a next
    action, Waiting for a snoozed waiting-for task;
  - it never moves to or from "no tab";
  - a someday or ineligible row's tab never changes.

  Nothing that was upcoming disappears from Engage at midnight. This is the
  property `aRowsTabOnlyEverMovesFromScheduledToItsOwnTab` pins.

**When a scheduled task moves to Next: on its show-from day, at local
midnight (U1, decided).** Nothing is written. `useToday` re-renders, `ActionList`'s live
query re-runs with the new `today`, and the row changes lists (the M5
"arrives with no job" mechanism).
- **Repeats cannot vanish from Next forever.** Completing an instance mints the
  next one, which waits in Scheduled until its day and then lands in Next.
- **A missed instance stays in Next**, at the top, until it is done. Its day
  has arrived and stays arrived.
- **Completing a missed calendar-mode instance** mints the first lattice point
  on or after today. That can be **today**, which lands straight in Next —
  correct, because today's instance is due today.

**What supersedes M10's "a past one-off sorts to the top of Next".**
- **Nothing is removed.** `sortNext` is byte-unchanged:
  `(occurrence_date ?? '9999-12-31T00:00', created_at, id)`.
- **What changes is Next's population.** Its dated rows are now only rows
  whose day has arrived, plus lead-time rows. So the top of Next reads:
  1. missed calendar work, oldest first;
  2. today's, by time;
  3. lead-time rows, by their coming date;
  4. undated work, in M4's order.
- `engageUndatedOrderIsUnchangedFromM4` still holds.
- **Scheduled no longer shows a past one-off.** M10 made Scheduled date-blind so
  a past one-off stayed visible there. That job is now done by Next. Scheduled
  becomes strictly **the future**.
- **M10's date-blind leader rule is unchanged.** The escape above is an Engage
  membership rule, not a leader rule.

**Tab order and the default (U4, decided).**
- `FilterBar`'s `LISTS` becomes `['scheduled', 'next', 'waiting', 'someday']`.
- **Next stays the default.** A missing or unknown `?list=` still means Next,
  `Engage.clearAll` still resets to Next, and Clarify's "Go to Engage" still
  lands on Next. The user asked for Scheduled to be *first*, not *selected*.
  Next is where work is done, and every existing bookmark, deep link and test
  that means "Engage" means Next.
- `routes.ts` is untouched: the parse set is order-free.

**`/` focuses the selected tab.**
- `Engage` registers
  `barRef.current?.querySelector('[role="tab"][aria-selected="true"]')` in
  place of `querySelector('button')`. This is the tablist convention: focus
  lands on the selected tab.
- So `/` still focuses Next on a default Engage, and
  `slashFocusesTheScreensPrimaryInput` passes **unmodified**. On
  `?list=waiting` it focuses Waiting.
- `KEYMAP`'s "Focus the filter bar" stays true, and `KEYMAP` is untouched
  (`keymapIsUnchangedByM11` passes unmodified).
- Enter on the focused tab does nothing but re-select it (M11's `isControl`).

**The midnight rollover:**
- a row leaving Scheduled takes an open panel with it (`ActionList` clears
  `expanded` when its row leaves the list — existing);
- the undo bar survives (id-based — existing);
- the Scheduled sort key is always strictly after today, so the list never has
  a row whose key is in the past.

**The Inbox and projects:**
- **Inbox:** its membership is unchanged — `inboxQueue` and `inboxDeferred`
  keep `isDeferred`. Only the Deferred group's label changes (§3.5).
- **The project view:** unchanged. There is still **no Scheduled group** (M7),
  and `leadingNextActionId` and `isStalled` stay date-blind.
- **The consequences carried over from M5, stated so they are not
  re-discovered:**
  - a project whose leader is future-dated contributes nothing to Next;
  - that project is **not** stalled;
  - its second action does **not** step up.

  Today that is true for a deferred leader; M12 extends it to an
  occurrence-dated leader, because that leader now also leaves Next.

**Time zones.** Two devices on different local days near midnight can show the
same row in different tabs for up to the zone offset. This is the same as the
defer filter since M5, and accepted.

### 3.4 The membership table

`TODAY = 2026-06-15` (a Monday), `Y = 2026-06-14`, `T = 2026-06-16`,
`F = 2026-07-15`. Project `P` has an undated leader `PL` (sort 1). The table
is the fixture for `engageTabTable` and `engageListsPartitionTheMirror` (§6.2).

| # | id | status | project role | defer | occurrence | rrule | tab |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `n-plain` | next_action | standalone | — | — | — | **next** |
| 2 | `n-defer-t` | next_action | standalone | T | — | — | **scheduled** |
| 3 | `n-defer-today` | next_action | standalone | TODAY | — | — | **next** |
| 4 | `n-defer-y` | next_action | standalone | Y | — | — | **next** |
| 5 | `n-occ-t` | next_action | standalone | — | T 09:00 | — | **scheduled** |
| 6 | `n-occ-today-late` | next_action | standalone | — | TODAY 23:30 | — | **next** |
| 7 | `n-occ-y` | next_action | standalone | — | Y 00:00 | — | **next** |
| 8 | `n-lead-elapsed` | next_action | standalone | Y | F 10:00 | — | **next** |
| 9 | `n-lead-pending` | next_action | standalone | T | F 10:00 | — | **scheduled** |
| 10 | `n-defer-after-occ` | next_action | standalone | T | Y 00:00 | — | **scheduled** |
| 11 | `n-repeat-f` | next_action | standalone | — | F 00:00 | weekly MO | **scheduled** |
| 12 | `n-repeat-y` | next_action | standalone | — | Y 00:00 | weekly MO | **next** |
| 13 | `PL` | next_action | leader of P | — | — | — | **next** |
| 14 | `p-undated` | next_action | non-leader of P | — | — | — | **none** |
| 15 | `p-defer-t` | next_action | non-leader of P | T | — | — | **none** |
| 16 | `p-occ-y` | next_action | non-leader of P | — | Y 00:00 | — | **next** (escape) |
| 17 | `p-occ-t` | next_action | non-leader of P | — | T 00:00 | — | **scheduled** (escape) |
| 18 | `p-repeat-f` | next_action | non-leader of P | — | F 00:00 | weekly MO | **scheduled** (escape) |
| 19 | `QL` | next_action | leader of Q, **no peers but `q-undated`** | T | — | — | **scheduled** |
| 20 | `q-undated` | next_action | non-leader of Q | — | — | — | **none** (does not step up) |
| 21 | `w-plain` | waiting_for | standalone | — | — | — | **waiting** |
| 22 | `w-defer-t` | waiting_for | standalone | T | — | — | **scheduled** (snoozed) |
| 23 | `w-occ-t` | waiting_for | standalone | — | T 00:00 | — | **waiting** |
| 24 | `w-occ-y` | waiting_for | standalone | — | Y 00:00 | — | **waiting** |
| 25 | `w-in-p` | waiting_for | in P (sort 0, below PL's key) | — | — | — | **waiting** |
| 26 | `w-lead` | waiting_for | standalone | T | F 10:00 | — | **scheduled** (the defer wins) |
| 27 | `w-repeat-f` | waiting_for | in P | — | F 00:00 | weekly MO | **waiting** |
| 28 | `w-defer-today` | waiting_for | standalone | TODAY | — | — | **waiting** |
| 29 | `w-defer-y-occ-f` | waiting_for | standalone | Y | F 00:00 | — | **waiting** |
| 30 | `s-plain` | someday | standalone | — | — | — | **someday** |
| 31 | `s-defer-t` | someday | standalone | T | — | — | **someday** |
| 32 | `s-occ-t` | someday | in P | — | T 00:00 | — | **someday** |
| 33 | `i-plain` | inbox | — | — | — | — | **none** |
| 34 | `i-defer-t` | inbox | — | T | — | — | **none** (Inbox's Deferred group) |
| 35 | `r-ref` | reference | — | — | — | — | **none** |
| 36 | `d-done` | done | — | — | F 00:00 | weekly MO | **none** |
| 37 | `t-trash` | trash | — | — | — | — | **none** |
| 38 | `x-gone` | next_action (tombstoned) | standalone | — | — | — | **none** |

Every row with an `rrule` carries `series_id` equal to its own id.

Rows 21–29 pin U2 as amended:
- only a future defer (rows 22 and 26) puts a waiting-for row in Scheduled;
- an occurrence, a repeat, or a defer of today or earlier leaves it in
  Waiting;
- row 26 is the "both" case, where the defer wins;
- row 25 also pins that a `waiting_for` row never takes part in the leader
  computation, even with a lower `sort_key` than the leader.

Rows 13–20 together pin five things:
- the escape;
- that a deferred-only non-leader is in no tab;
- that a future-dated leader holds its project out of Next;
- that its peer does not step up;
- that `leadingNextActionId('P') === 'PL'` and `leadingNextActionId('Q') ===
  'QL'`, date-blind.

### 3.5 The who stays visible: on the title line, with a house-style defer label

**The requirement (the user's, added at approval).** On waiting-for rows, in
Waiting and in Scheduled, the who stays visible at 360, 390 and 412 px. The
project view uses the same row, so it gets the same fix.

**Why it disappears today.**
- `waiting · <who>` is `StatusBadge`, a **tail** item (`ROW_STATUS`, a 48 px
  basis). A tail item shows only when the head's natural width plus 52 px
  fits on the meta line.
- A deferred row with one context has a head of
  `Deferred until 2026-09-20` (145) + 4 + `@computer` (71) = 220 px.
- The Engage meta line is 174/204/226 px when synced, and 122/152/174 px when
  pending. So the who drops at every phone width.

**Rejected: the who in the protected head.**
- At 360 px while pending, the line is 122 px. M11's own floors take 94 of it:
  the ↻ marker (16), the chip floor (44), `+N` (22) and three gaps (12).
- That leaves 28 px for the date and the who together. A readable who needs
  56 px, and the date must stay at 16 px or more (the sliver rule).
- So a repeating waiting row with two or more contexts would overflow the head
  and clip `+N` — a hard M11 failure — whatever the order inside the head.

**Rejected: a shorter defer label on its own.** Even at the widest short label
(`From Wed 30 Sep`, about 101 px), the head is 101 + 4 + 71 + 4 + 22 = 202 px.
The who would need 254 px of line, more than any phone width, so it still
drops.

#### Part 1 — the title line carries the who

`ROW_MAIN`'s first child becomes a title line on **every** row, so a status
change never changes a class:

```tsx
<div className={ROW_TITLE_LINE}>                 // 'flex h-6 min-w-0 items-center gap-2 overflow-hidden'
  <div className={ROW_TITLE_BOX}>                // 'min-w-0 flex-auto'
    <span className={ROW_TITLE} title={title}>…</span>   // ROW_TITLE unchanged
  </div>
  <WhoChip item={row} />                         // renders null unless status === 'waiting_for'
</div>
```

- **The who chip** (§4.11) is inert and grey like `StatusBadge`. It carries a
  12 px hourglass mark, so the mark, not colour, tells it from a context
  chip; and no context chip ever sits on the title line.
- **Its width.** It shows the who's name at a **56 px floor**: 8 px padding,
  12 px icon, 2 px gap and 34 px of text. That keeps `Alex` whole, or about
  five characters of a longer name. Its cap is 112 px, about 15 characters.
- **The give-way order on the title line.** The who shrinks to its floor first
  (`shrink-[100000]`, the chip factor), and only then does the title truncate.
  Per R4's sub-pixel lesson, the title loses under 0.001 px while the who
  shrinks.
- **Height.** `h-6` is 24 px, the title's own line height, and the 16 px chip
  is centred in it. The row stays 60 px.
- **The meta line is untouched.** `ROW_META`, `ROW_HEAD`, the chip floor,
  `+N`, the sliver rule and the ↻ marker as the first head child are all
  exactly M11's, so M-25's measured arithmetic holds.
  - `StatusBadge` loses its waiting branch, so a waiting row's `ROW_STATUS` is
    empty and hidden.
  - That also frees the tail for the Engage project chip.

**The arithmetic.** On Engage, `ROW_MAIN`'s width equals the meta line's
width. The title box is that width minus the 8 px gap and the who:

| Engage `ROW_MAIN` | 360 | 390 | 412 |
| --- | --- | --- | --- |
| synced | 174 | 204 | 226 |
| pending | 122 | 152 | 174 |
| long title — who at floor 56, title = width − 64: synced | 110 | 140 | 162 |
| long title, pending | **58** | 88 | 110 |
| long who, short title `Call Bob` (≈ 64 px) — who = min(112, width − 72): synced | 102 | 112 | 112 |
| same, pending | 56 (the title truncates by 6) | 80 | 102 |

- The who is visible at **56 px or more** in every row, width and state.
- The title never drops below **58 px** on Engage.
- Project rows are wider.
- Nothing can overflow: the title box is `min-w-0`, and `ROW_MAIN` is never
  under 122 px.

#### Part 2 — the defer label in the house date style

- **The change.** `Deferred until 2026-09-20` (about 145 px) becomes
  `From Sun 20 Sep` (about 97 px; the widest, `From Wed 30 Sep`, is about
  101). It uses the occurrence badge's own formatter: weekday, day and month.
- **Why, at 360 px synced, on a deferred row with a chip and `+N`:**
  - the old label's head is 145 + 4 + 71 + 4 + 22 = 246 px. The chip floors at
    44, and the date gets 100 px, which reads `Deferred until 20…` — **no
    day at all**;
  - with the new label the head is 101 + 4 + 44 + 4 + 22 = 175 px. That is
    whole for `From Sun 20 Sep` (171) and 1 px short for the widest label,
    `From Wed 30 Se…`, where the day survives;
  - at 390 and 412 px it is whole, with 29 and 51 px of margin;
  - a deferred repeat (the marker adds 20 px) gets about 80 px at 360, and is
    whole at 390 (9 px margin) and at 412 (31 px).
- **Why now.** Snoozed waiting rows and deferred next actions fill Scheduled,
  and there the day is the fact that must survive.
- **The class is unchanged:** `bg-blue-100 text-blue-800` plus the head
  suffix.
- **The year is dropped, as on occurrence badges.** A date more than a year
  out reads without its year. Accepted (§10).
- **The Inbox's Deferred group uses the same label** — the user's choice at
  final approval, "One wording everywhere".
  - Each row in the collapsed "Deferred (N)" group reads `From Sat 20 Jun`,
    not `Deferred until 2026-06-20`.
  - It goes through the same `deferLabel` helper as the rows (§4.14), so the
    two wordings cannot drift.
  - The group's header, `Deferred (N)`, is unchanged.
  - A defer more than a year out reads without its year there too, as on the
    rows.

**Accessibility.**
- The chip reads "Waiting for Alex". Its `sr-only` prefix sits inside the
  `relative` chip — M11's rule for an `sr-only` inside a clipped box.
- It has no `title`, no role and no tab stop. The row body is still never a
  control.

---

## 4. File by file — signatures, not code

All paths are under `web/src/`. No other folder changes, except `docs/`,
`VERSION` and the DOX files at closeout.

### 4.1 `db/queries.ts` — the membership function

```ts
// Promoted from the private scheduledKey; the Scheduled sort key.
export function showFromDay(r: ItemRow): string | null      // defer_date ?? dateOf(occurrence_date) ?? null
export function isUpcoming(r: ItemRow, today: string): boolean
export function engageTab(
  r: ItemRow,
  today: string,
  leaderOf: (projectId: string) => string | null,
): EngageList | null                                         // §3.3, steps 1–7, exactly
export async function engageList(f: EngageFilters, today: string): Promise<ItemRow[]>  // signature unchanged
```

`engageList`, in order:
1. **Load by `[live+status]`:**
   - `scheduled` → `next_action` ∪ `waiting_for` (a snoozed waiting-for row is in Scheduled — U2);
   - `next` → `next_action`;
   - `waiting` → `waiting_for`;
   - `someday` → `someday`.
2. **Leaders**, for `next` **and** `scheduled`, over the **full** live
   `next_action` set, before any narrowing. That is M4's rule, now also
   applied to `scheduled`, because step 5 of `engageTab` needs it there.
   `waiting` and `someday` pass a `leaderOf` that is never consulted.
3. **Context OR-intersect**, unchanged.
4. **Keep `engageTab(r, today, leaderOf) === f.list`.** This replaces the
   per-list date filter block and the separate leader filter. `isDeferred`
   is no longer called inside `engageList` itself; `engageTab` uses it for
   waiting-for rows (step 3).
5. **Sort:**
   - `next` → `sortNext`, byte-unchanged;
   - `scheduled` → `sortScheduled`, unchanged, keyed on `showFromDay(r) ?? NEXT`;
   - otherwise `byCreatedThenId`.

Also:
- The header comment's step list is rewritten to match.
- `isDeferred`, `inboxQueue`, `inboxDeferred` and every project query are
  untouched.

### 4.2 `ui/engage/FilterBar.tsx`

- `LISTS` becomes `['scheduled', 'next', 'waiting', 'someday']`.
- Nothing else changes: labels, classes and the tablist are as they are.

### 4.3 `ui/engage/Engage.tsx`

- The primary-input registration becomes
  `barRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null`.
- The comment is updated.
- `clearAll` is unchanged (it still resets to `next`).

### 4.4 `ui/dates/deferChoice.ts` — NEW, pure

It imports only `../../domain/dates`. It has no React, no Dexie and no `Date`,
and it is a module rather than a component, for the react-refresh reason
recorded for `whenSeed.ts`.

```ts
export const DEFER_TOO_EARLY = 'Defer to tomorrow or later.'
export function earliestDefer(today: CivilDate): CivilDate            // addDays(today, 1)
export function nextMonday(today: CivilDate): CivilDate               // addDays(today, 7 - weekday(today))
export interface DeferPick { label: 'Tomorrow' | 'Next Monday'; date: CivilDate }
export function deferPicks(today: CivilDate): DeferPick[]             // [Tomorrow, Next Monday], or [Tomorrow] when they coincide
export function deferError(
  value: CivilDate | null,
  seed: CivilDate | null,
  today: CivilDate,
): string | null                                                      // §3.2
```

### 4.5 `ui/dates/DateFields.tsx`

- Chips are `[...deferPicks(today), { label: 'Clear', date: null }]`.
- The input gets `min={earliestDefer(today)}`.
- The props are unchanged.
- The header comment loses "or Due" and states the tomorrow rule.
- It renders no error of its own. Its hosts do, because they own Save and
  Commit.

### 4.6 `ui/dates/InlineDateEditor.tsx`

- It renders `<TaskHeading title={item.title} />` as its first child.
- It captures `const [seedDefer] = useState(item.defer_date)` at mount.
- `save()` runs, in order:
  1. `const err = deferError(deferDate, seedDefer, today)`. If it is
     non-null, `setError(err)` and return. **Nothing is written.**
  2. `if (deferDate !== seedDefer) await setItemDates(item.id, { deferDate })`.
  3. The existing `sameWhen`-gated `setWhen`.
  4. `onClose()`.
- The defer `onChange` also clears `error`.
- The existing `role="alert"` is reused.

### 4.7 `ui/clarify/OrganizePanel.tsx`

- It renders `<TaskHeading title={item.title} />` as its first child, above
  the "Organize" label.
- `commit()` reads `deferDate`, the seed and `today` through `selRef`, exactly
  as it already reads `when`. It computes `deferError`. On an error it sets a
  local `deferErr` and returns **without calling `onCommit`**.
- The error renders as
  `<p role="alert" className="text-xs text-red-700">` directly under the
  `DateField`, and it is cleared when the defer field changes.
- It serves both the `n` and the `w` branches, so the guard covers both.

### 4.8 `ui/clarify/Clarify.tsx`

- The `level === 'delegate'` form renders `<TaskHeading title={current.title} />`
  as its first child.
- Nothing else changes.

### 4.9 `ui/item/TaskHeading.tsx` — NEW, presentational

```tsx
export function TaskHeading({ title }: { title: string }): JSX.Element
// <h2 className="sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold">{title}</h2>
```

- **Zero imports beyond React's JSX.** No Dexie, `queries`, `mutate` or handler.
- **Not exported anywhere else.** The class string is not a shared constant;
  the test pins the literal from the rendered `className` (M11's fourth
  idiom).
- **It lives in `ui/item/`** because it is "what the working screens share about
  one task". That folder is imported only from lazy screens, and
  `itemEditorIsNotOnTheCapturePath` already guards it.

### 4.10 `ui/item/rowLayout.ts` — two new constants

```ts
export const ROW_TITLE_LINE = 'flex h-6 min-w-0 items-center gap-2 overflow-hidden'
export const ROW_TITLE_BOX = 'min-w-0 flex-auto'
```

Every existing constant stays byte-unchanged. The file keeps zero imports.

### 4.11 `ui/item/WhoChip.tsx` — NEW, presentational

```tsx
export function WhoChip({ item }: { item: ItemRow }): JSX.Element | null   // null unless item.status === 'waiting_for'
// who = item.delegated_to.trim()   (StatusBadge's rule)
// <span className="relative flex h-4 min-w-[3.5rem] max-w-[7rem] shrink-[100000] items-center gap-0.5 rounded bg-gray-200 px-1 text-xs">
//   <svg viewBox="0 0 24 24" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5}
//        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{/* Lucide "hourglass", ISC */}</svg>
//   {who && <span className="sr-only">Waiting for </span>}
//   <span className="min-w-0 truncate">{who || 'waiting'}</span>
// </span>
```

- **Imports:** the `ItemRow` type only.
- **No handler, `title`, `tabIndex` or `role`.**
- **The icon** is drawn like the ↻ marker, with its licence comment.

### 4.12 `ui/StatusBadge.tsx`

- The `waiting_for` branch is **deleted**. It now renders `someday`, and null
  for everything else. The header comment says the who moved to `WhoChip`.
- `StatusBadge` stays in `ROW_STATUS` on both rows, unchanged, so a waiting
  row's wrapper is empty and hidden.

### 4.13 `ui/engage/ActionList.tsx` and `ui/project/ActionRow.tsx`

- Both rows render the §3.5 title line.
- Both add `ROW_TITLE_LINE`, `ROW_TITLE_BOX` and `WhoChip` to their imports.
- Nothing else in either row changes.

### 4.14 `ui/dates/dateLabel.ts` (NEW), `ui/dates/DateBadges.tsx` and `ui/inbox/Inbox.tsx` — one date formatter

- **`dateLabel.ts` is new.** It is a pure module, not a component, for the
  react-refresh reason `whenSeed.ts` records. Exporting the function from
  `DateBadges.tsx` instead would also drag that component into the Inbox's
  chunk.
  - `formatOccurrence`, `MONTHS`, `WEEKDAYS`, `ymd` and `weekdayIndex` move
    into it from `DateBadges.tsx` **verbatim**.
  - It adds one function:

    ```ts
    export function formatOccurrence(occ: CivilDateTime): string   // moved, unchanged: 'Mon 9 Mar' / 'Mon 9 Mar, 2pm'
    export function deferLabel(d: CivilDate): string               // 'From ' + formatOccurrence(`${d}T00:00`) -> 'From Sun 20 Sep'
    ```

  - It has type-only imports, from `../../domain/dates`.
- **`DateBadges.tsx`** imports both functions.
  - The occurrence badge is byte-unchanged.
  - The deferred badge's text becomes `deferLabel(row.defer_date)`.
  - The key, the class and the head/tail placement are unchanged, and the
    header comment follows.
- **`Inbox.tsx`, the collapsed "Deferred (N)" group.**
  - Each row's badge text, `Deferred until {it.defer_date}`, becomes
    `{deferLabel(it.defer_date)}`.
  - The badge's class, the row layout and the `Deferred ({n})` summary are
    unchanged.
  - `inboxDeferred` returns only rows with a future defer, so `defer_date` is
    never null there.
- **One formatter, so the two wordings cannot drift.** Neither
  `DateBadges.tsx` nor `Inbox.tsx` formats a date itself any more (C39).

### 4.15 Untouched, and must stay so

- `mutate.ts`, `schema.ts`, `applyRemote.ts`, `sync/*` and `domain/*`;
- `routes.ts`, `keys.ts` (`KEYMAP`), `GlobalKeys.tsx`, `App.tsx` and
  `Capture.tsx`;
- `InlineItemEditor.tsx`, `ContextChips.tsx` and every existing `rowLayout.ts`
  constant;
- `ProjectDetail.tsx` and every Go file.

### 4.16 Capture-latency budget

**M-7 is not re-run.** `App.tsx`, `Capture.tsx`, `main.tsx`, `TabBar` and
`GlobalKeys` are untouched. The four new modules (`deferChoice.ts`, `dateLabel.ts`,
`TaskHeading.tsx` and `WhoChip.tsx`) sit under `ui/dates/` and `ui/item/`, which are reachable only from lazy screens.
`recurrenceNotOnTheCapturePath` (which scans `ui/dates/`) and
`itemEditorIsNotOnTheCapturePath` (which scans `ui/item/`) must pass
unmodified.

---

## 5. Edge cases, named

### R1 — the heading
- **E1. The organize panel is taller than a phone.** The heading is sticky, so
  the name stays at the viewport top while the user scrolls to When and
  Commit. It un-sticks when the panel scrolls away.
- **E2. A 500-character title.** It is clamped to two lines, 64 px at most.
  The full name is in the Edit panel. The heading has no `title` attribute, so
  `getByTitle(title)` still finds only the row's span.
- **E3. The title is edited at L1, then `a` → `n`.** `flushEdit` lands before
  L2, so the heading reads the new title from the live queue head.
- **E4. A pull retitles the row while its dates panel is open.** The heading
  follows the live `item`. The staged defer and When are untouched: both are
  seeded once.
- **E5. The row leaves the list while its dates panel is open** — a pull, or
  its own Save deferring it. The panel closes with it (existing). The heading
  adds nothing to handle.
- **E6. The Edit panel.** It gets no heading: its first control is the title.
  `projectTitleEditChangesNoGroupLeaderOrOrder` counts headings around Edit
  only, so it is unaffected.
- **E7. Desktop.** The TabBar is static and nothing is fixed at the top. On a
  phone the TabBar is at the bottom, so the sticky heading overlaps nothing.
- **E8. Assistive tech.** One `h2` per open panel. The panel `aria-label`s are
  unchanged.

### R2 — the defer picker
- **E9. Sunday.** Next Monday is tomorrow, so one chip, `Tomorrow`, is shown.
- **E10. Month, year and leap crossings.** They go through the port's `addDays`
  and `weekday`: Thu 2026-12-31 → 2027-01-01 / 2027-01-04; Mon 2028-02-28 →
  2028-02-29 / 2028-03-06.
- **E11. A typed today or past date on desktop.** `min` does not stop typing,
  so the guard catches it: an alert, the panel stays open, nothing is written.
- **E12. A legacy row with a defer of today or earlier.** The field shows the
  date. An untouched panel writes nothing and raises no alert. Clear works. A
  change must be to tomorrow or later.
- **E13. A panel open across midnight.** A staged "tomorrow" becomes today and
  is rejected at Save. The chips and `min` recompute from the new `today`.
- **E14. The mint writes a today-or-past defer through the offset carry.** It
  is not a user choice, so it is unguarded. The row is simply not deferred,
  and under the show-from rule it lands in Next (row 8's shape).
- **E15. REST `PATCH` accepts any valid date.** Unchanged: the server has no
  local today.
- **E16. "Tomorrow" written offline at 23:59 and pushed after midnight.** Nothing
  re-checks it anywhere. It syncs and shows in Next from the day it names.
- **E17. `undoClarify` keeps the defer, and re-clarifying leaves it
  untouched.** The value equals its seed, so there is no guard and no write
  (the M10 pins hold).
- **E18. A guard failure on the delegate branch.** Nothing is written — not
  the delegate, links, project nor When — because the check runs before
  `onCommit`.
- **E19. An untouched dates-panel Save.** It now writes nothing. It used to
  write one no-op defer.
- **E20. "Start of workday".** There is no time. The defer lifts at local
  00:00.

### R3 — the tabs
- **E21. An occurrence today at a later time.** The row is in Next from 00:00.
  The time only sorts.
- **E22. A lead-time defer before the occurrence.** The row is in Next from the
  defer day, sorted by its occurrence, after missed and today's dated work and
  above undated work.
- **E23. A defer after the occurrence.** The row is held in Scheduled until the
  defer day.
- **E24. A legacy past defer with a future occurrence.** The row is in Next,
  because the defer decides. This is the one shape where a future-dated row
  is in Next: the user asked for it with a lead time.
- **E25. A dated `waiting_for` row (U2, amended).** An occurrence or a repeat
  on its own keeps it in Waiting. Only a future defer moves it to Scheduled.
- **E26. A dated `someday` row.** It stays in Someday and never enters
  Scheduled.
- **E27. A future-dated leader.** Its project is absent from Next and **not**
  stalled; the peer does not step up. This is M5's deferred-leader rule,
  extended to occurrences.
- **E28. A dated non-leader.** It is in Scheduled, then in Next beside the
  leader (the escape).
- **E29. A deferred-only non-leader.** It is in **no tab** — it was in
  Scheduled — and is visible in the project view with its badge.
- **E30. An undated non-leader.** It is in no tab. Unchanged since M4.
- **E31. A repeat.**
  - Completing an instance mints the next one, which waits in Scheduled until
    its day.
  - A missed instance stays at the top of Next.
  - Completing a missed calendar instance can mint today's lattice point
    straight into Next.
- **E32. Two devices complete the same instance offline.** There are two
  instances, both in the same tab, each with the amber ↻ marker. Deleting one
  fixes it: the M5 behaviour, with the tab now consistent across the pair.
- **E33. Midnight.** The row moves from Scheduled to Next with zero writes,
  zero outbox entries and zero fetches. An open panel on it closes, and the
  undo bar survives.
- **E34. Time zones.** Devices in different zones disagree near midnight by up
  to the offset. The same holds for defer since M5; accepted.
- **E35. A context filter on Scheduled.** It composes **after** the leader, as
  on Next (`scheduledLeaderIsProjectWideNotFilterScoped`).
- **E36. Old `?list=scheduled` bookmarks** still work, and an unknown list is
  still Next.
- **E37. `/` then Enter on Engage.** It focuses the selected tab, and Enter
  completes nothing (`isControl`).
- **E38. Completing from Scheduled.** Undo restores the row into Scheduled,
  because undo is id-based.
- **E39. An empty Scheduled tab** shows the existing "Nothing matches. Loosen a
  filter." copy. That copy is pre-existing, and cut from M12 (§10).
- **E40. Inbox, reference, done, trash and tombstoned rows** are in no tab.
- **E41. A future defer snoozes a waiting-for row.** It sits in Scheduled,
  sorted by its defer day among the next actions, showing `From <date>` and
  its who. At local midnight on the defer day it returns to Waiting, with
  zero writes (C30).
- **E42. A future defer and an occurrence together.** The defer decides: the
  row is in Scheduled until the defer day, then in Waiting, even while the
  occurrence is still ahead (Q10, row c).
- **E43. A waiting row whose defer is today or earlier** is in Waiting (a
  legacy value).
- **E44. Deferring from the Waiting tab.**
  - Save moves the row into Scheduled in the same commit.
  - It leaves the Waiting list and takes its panel with it (the existing "row
    left" rule). A date edit records no undo.
  - Clearing the defer from Scheduled moves it back to Waiting the same way
    (C29).
- **E45. Order.** Waiting stays `(created_at, id)`. A snoozed row in Scheduled
  sorts by `showFromDay`, its defer day.
- **E46. A repeating waiting row** mints a `next_action` instance on
  completion (M5), which goes to Scheduled and then to Next, not to Waiting.
  This is pre-existing and unchanged.
- **E47. The who on a narrow phone.**
  - With a long title and a long who, the who sits at its 56 px floor (about
    five characters) and the title gets the rest: at least 58 px on Engage,
    pending at 360.
  - With a short title, the title stays whole and the who grows toward
    112 px.
- **E48. A blank who** (`delegated_to` empty, or only spaces) shows `waiting`,
  with no screen-reader prefix.
- **E49. A pull that changes the who** changes only the text inside the chip.
  No class changes, so no row moves.
- **E50. A status change** (the project view's `w` or `Enter`) adds or removes
  the who chip. The title-line wrapper and its classes are on every row, so
  the height is unchanged.
- **E51. A waiting row's meta line** is exactly M11's, with an empty, hidden
  `ROW_STATUS`. The tail now fits the Engage project chip sooner.
- **E52. A defer more than a year out** reads without its year
  (`From Mon 20 Sep`), as occurrence badges already do. Accepted (§10).
- **E53. The Inbox's Deferred group** shows each row's `deferLabel`
  (`From Sat 20 Jun`) under an unchanged `Deferred (N)` header. A far-future
  defer reads without its year, as on the rows (C38).

---

## 6. Test-case list

The implementer writes these, and the architect reviews them against this
list.

**Five test idioms for M12.** Each one closes a way a date test passes by
accident.
1. **Fake `Date` only**, as `EngageDates.test.tsx` does:
   `vi.useFakeTimers({ toFake: ['Date'] })` plus `setSystemTime`. Use it in
   every UI test whose outcome depends on which tab a dated row is in, or on
   which chips appear.
   - **Every "Tomorrow" and "Next Monday" case pins its own day.**
   - The pure cases (D1–D6) take `today`, or the date, as an argument.
   - Every component case sets the clock: Mon 2026-06-15, Wed 2026-06-17 or
     Sun 2026-06-21.
   - Why it matters: today's real date, 2026-09-14, is itself a Monday. A case
     written against the real clock would pass on some days of the week and
     fail on others.
2. **Where a test types a defer value and does not care about the day**, use a
   `2099-…` date, never a 2026 one.
3. **Never derive an expected date from the real clock.** Use the fixed
   `TODAY` / `Y` / `T` / `F` constants, or the faked clock.
4. **Cross midnight** with `setSystemTime` plus
   `document.dispatchEvent(new Event('visibilitychange'))`
   (`engageDeferredRowAppearsAfterMidnight`'s pattern). Then assert zero
   outbox entries, an unmoved `updated_at` and zero fetches.
5. **Find a waiting row's who on its title line** — `ROW_TITLE_LINE`'s last
   element child — never through `ROW_STATUS` or the text `waiting · …`,
   which no row renders any more.

### 6.1 Go — empty, deliberately

M12 touches no Go file, and a Go test would pin nothing that M12 changes.
- **Convergence.** Tab membership is a pure function of the converged rows, the
  project's derived leader and the local day. The existing suites already
  prove the rows converge:
  - `internal/api/sync_convergence_test.go`;
  - `internal/api/recurrence_convergence_test.go`, including the
    two-devices-complete-the-same-instance case.
- **Lost tombstone.** No tombstone path changes, so no lost-tombstone case is
  relevant.
- **Must pass unmodified:** both files.
- **The client half of the two-device recurring case** is Q20.

### 6.2 Read path — `web/src/db/queries.test.ts`

Constants: `TODAY = 2026-06-15` (Mon), `Y`, `T`, `F` as in §3.4.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| Q1 | `engageTabTable` | Call the pure `engageTab` over all 38 rows of §3.4. `leaderOf` returns `PL` for `P` and `QL` for `Q` | Each row returns exactly the table's tab (`null` for "none"). The assertion is the full `id → tab` map, not a count |
| Q2 | `engageListsPartitionTheMirror` | Seed the same 38 rows into Dexie. Call `engageList` for all four lists with `TODAY` | Each id appears in **exactly** its table list and in no other. Every "none" id is in no list. The union of the four lists equals the non-null set, with no id twice. `leadingNextActionId('P') === 'PL'` and `('Q') === 'QL'` |
| Q3 | `showFromDayIsDeferElseOccurrenceDay` | (null, null); defer only; occurrence only (`…T14:00`); both with defer < occurrence; both with defer > occurrence | `null`; the defer; `dateOf(occ)` (no time); the defer; the defer |
| Q4 | `isUpcomingBoundaryIsStrict` | show-from Y / TODAY / T; occurrence `TODAY T23:59` | false / false / **true** / false |
| Q5 | `aFutureOneOffIsInScheduledNotNext` | One-off at `T 09:00` | In `scheduled`; not in `next` |
| Q6 | `aPastOneOffIsInNextNotScheduled` | One-off at `Y 00:00` | In `next`, first; not in `scheduled`. **Replaces** `aPastOneOffIsStillInScheduled` |
| Q7 | `aOneOffTodayIsInNextWhateverItsTime` | One-offs at `TODAY T00:00` and `TODAY T23:59` | Both in `next`, in that order; neither in `scheduled` |
| Q8 | `aLeadTimeDeferBringsADatedRowIntoNextBeforeItsDay` | `lead`: defer Y, occurrence F 10:00. `past`: one-off Y. `u`: undated | `next` is `[past, lead, u]`; `scheduled` is empty |
| Q9 | `aDeferLaterThanTheOccurrenceHoldsTheRow` | Defer T, occurrence Y | In `scheduled`, not in `next`; at `today = T` in `next` |
| Q10 | `aWaitingRowIsSnoozedOnlyByAFutureDefer` | `waiting_for` rows: `a` defer T; `b` occurrence T; `c` defer T with occurrence F; `d` weekly repeat at F; `e` occurrence Y; `f` defer TODAY; `g` defer Y with occurrence F | At TODAY: `a` and `c` are in `scheduled`, and `b`, `d`, `e`, `f` and `g` are in `waiting`. At T and at `2026-07-14` (the day before F), all seven are in `waiting`. None is ever in `next` |
| Q11 | `somedayIgnoresDates` | `someday` rows with defer T, with occurrence T, and with both | All three in `someday`; none in `scheduled`, `next` or `waiting` |
| Q12 | `aDatedProjectActionEscapesTheLeaderRule` | P: `L` undated (sort 1). `M` one-off Y (sort 2). `N` one-off T (sort 3) | `next` contains `L` **and** `M`, with `M` first (dated before undated). `scheduled` contains `N`. `leadingNextActionId('P') === 'L'`, and the project is not stalled |
| Q13 | `anUndatedOrDeferredNonLeaderIsInNoTab` | P: `L` undated (sort 1). `U` undated (sort 2). `D` deferred T with no occurrence (sort 3) | `U` and `D` are in none of the four lists; `L` is in `next`. At `today = T`, `D` is still in no list |
| Q14 | `aFutureDatedLeaderHoldsItsProjectOutOfNext` | P: `L` occurrence F (sort 1). `M` undated (sort 2) | `L` in `scheduled`. `M` in no list. `next` contains neither. `leadingNextActionId('P') === 'L'`, and `stalled === false` |
| Q15 | `scheduledLeaderIsProjectWideNotFilterScoped` | P: `L` undated, `@home` (leader). `D` deferred T, `@errands` (non-leader). `E` one-off T, `@errands` (non-leader) | `scheduled` with `ctx=[errands]` is `[E]`. `scheduled` with `ctx=[home]` is `[]`. `next` with `ctx=[errands]` is `[]` (L leads, and is `@home`) |
| Q16 | `nextSortPutsMissedThenTodaysDatedWorkAboveUndated` | `a` one-off `2026-06-12`. `b` `TODAY T16:00`. `c` `TODAY T09:00`. `lead` (defer Y, occurrence F). `u1` undated at ts1. `u2` undated at ts2 | `next` is exactly `[a, c, b, lead, u1, u2]` |
| Q17 | `scheduledSortsByShowFromDay` | `late` one-off `T T16:00`. `early` one-off `T T09:00`. `held` defer `2026-06-17` with occurrence F. `far` defer F | `scheduled` is exactly `[early, late, held, far]`. **Replaces** `scheduledKeyFallsBackToTheOccurrenceDay` |
| Q18 | `aRowsTabOnlyEverMovesFromScheduledToItsOwnTab` | For each §3.4 row, sweep `today` over every day from `2026-06-10` to `2026-07-20` and record `engageTab` | Each sequence is a (possibly empty) run of `scheduled` followed by one constant value, and never `scheduled` again. After a non-empty run, that value is `next` for a next action and `waiting` for a waiting-for row. A row that is "none" at TODAY is "none" on every day. Rows 23, 24, 25 and 27 (no defer) are `waiting` on every day, and every `someday` row is `someday` on every day. Rows 2, 5, 9, 10, 11, 17, 18, 19, 22 and 26 each start with at least one `scheduled` |
| Q19 | `aRecurringInstanceWaitsInScheduledAndLandsInNextOnItsDay` | Fake `Date` at Mon 2026-06-15 10:00. Weekly `BYDAY=MO` row, occurrence `2026-06-15T09:00`, `series_id` set. `setItemStatus(id, 'done')` | The minted occurrence is `2026-06-22T09:00`. At TODAY: in `scheduled`, not in `next`. At `2026-06-22`: in `next`, not in `scheduled`. At `2026-06-29`: still in `next`, and first |
| Q20 | `twoInstancesOfOneSeriesShareOneTab` | Series `S`: two open instances with occurrences `2026-06-22T00:00` and `2026-06-23T00:00`, as two devices' offline mints leave them | At TODAY: both in `scheduled`, neither in `next`, and `duplicateSeriesIds()` has `S`. At `2026-06-23`: both in `next`, in occurrence order |
| Q21 | `aMintedPastLeadTimeDeferIsNotAnErrorAndLandsInNext` | Fake `Date` at Mon 2026-06-15. Weekly `MO` row: occurrence `2026-06-15T00:00`, defer `2026-06-05` (a 10-day lead). Complete it | No throw. The minted row has occurrence `2026-06-22T00:00` and defer `2026-06-12`, which is on or before today. It is in `next`, not in `scheduled`, and `isDeferred` is false |
| Q22 | `engageListUsesOnlyTheMembershipFunction` | Source scan of `queries.ts`, comments stripped | `engageList`'s body contains `engageTab(` and contains neither `isDeferred(` nor `occurrence_date !== null` |
| Q23 | `waitingKeepsItsCreatedOrderWhateverItsDates` | `waiting_for`: `w1` (ts1, occurrence F), `w2` (ts2, undated), `w3` (ts3, defer Y), `w4` (ts4, occurrence Y) | `waiting` is exactly `[w1, w2, w3, w4]`, at TODAY and at T |
| Q24 | `scheduledHoldsNextActionsAndSnoozedWaitingRows` | `n` next_action, one-off `T 00:00`. `w` waiting_for, one-off T. `wd` waiting_for, defer T. `s` someday, defer T | `scheduled` is exactly `[n, wd]` (the same show-from day; `n`'s occurrence sorts before `wd`'s none). Over the §3.4 fixture, every `waiting_for` row that `scheduled` returns has `defer_date > TODAY` |

### 6.3 Pure date helpers — `web/src/ui/dates/deferChoice.test.ts` and `dateLabel.test.ts` (both new)

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| D1 | `nextMondayForEveryWeekday` | Mon 06-15 through Sun 06-21, 2026 | Every row returns `2026-06-22` |
| D2 | `deferPicksTable` | Mon to Sat of that week; Sun 06-21; Thu 2026-12-31; Mon 2028-02-28 | Mon to Sat: `[{Tomorrow, d+1}, {Next Monday, 2026-06-22}]`. Sun: exactly `[{Tomorrow, 2026-06-22}]`. Thu: `2027-01-01` / `2027-01-04`. Mon 2028-02-28: `2028-02-29` / `2028-03-06` |
| D3 | `earliestDeferIsTomorrow` | `2026-06-15`; `2026-12-31`; `2028-02-28` | `2026-06-16`; `2027-01-01`; `2028-02-29` |
| D4 | `deferErrorTable` | `(value, seed, today = 2026-06-15)` rows: (`06-01`, `06-01`); (`06-15`, `06-15`); (null, `06-01`); (null, null); (`06-16`, null); (`06-15`, null); (`06-14`, `06-20`); (`06-10`, `06-01`); (`2099-01-01`, `06-01`) | null; null; null; null; null; **error**; **error**; **error**; null. The error is exactly `'Defer to tomorrow or later.'` |
| D5 | `deferChoiceIsPureAndDateFree` | Source scan of `deferChoice.ts` | Its only import is `../../domain/dates`. No `new Date`, `Date.now`, `dexie`, `react` or `db/` |
| D6 | `deferLabelIsFromPlusTheHouseDate` | In `dates/dateLabel.test.ts`. Dates passed as arguments, with no clock: `2026-06-20`, `2026-09-30`, `2027-09-20` (a year out), `2028-02-29` | `From Sat 20 Jun`, `From Wed 30 Sep`, `From Mon 20 Sep` (no year) and `From Tue 29 Feb`. Each one equals `'From ' + formatOccurrence(d + 'T00:00')` |

### 6.4 Components — `web/src/ui/`

**The defer field** — `clarify/OrganizeDates.test.tsx` (organize) and
`engage/EngageDates.test.tsx` (the dates panel). The clock is faked in every
case.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C1 | `deferFieldOffersTomorrowNextMondayAndClear` | Organize; Mon 2026-06-15 | The chip buttons under the field are exactly `Tomorrow`, `Next Monday`, `Clear`, in that order. There is no button named `Today` or `Next week`. The input's `min` is `2026-06-16` |
| C2 | `deferFieldOnSundayOffersTomorrowAndClear` | Organize; Sun 2026-06-21 | Exactly `Tomorrow`, `Clear`; `min` is `2026-06-22` |
| C3 | `tomorrowChipCommitsTomorrowFromOrganize` | Organize; Mon 06-15. Tap `Tomorrow`, then Commit | The item has `defer_date` `2026-06-16` and status `next_action`, with one outbox entry for it |
| C4 | `nextMondayChipSavesNextMondayFromTheDatesPanel` | Engage Next; Wed 2026-06-17. Open `dates`, tap `Next Monday`, Save | `defer_date` is `2026-06-22`, and the row leaves Next |
| C5 | `aTypedTodayDeferIsRejectedAndWritesNothing` | Engage `dates`; Mon 06-15. Type `2026-06-15`, Save. Then type `2026-06-14`, Save | Each Save shows a `role="alert"` reading `Defer to tomorrow or later.` The panel stays open, and the typed value stays. The `db.transaction` spy count is **0**, the outbox is empty and the row is byte-identical |
| C6 | `aTypedPastDeferInOrganizeCommitsNothing` | Organize on the `n` branch; Mon 06-15. Tick `@home`, type `2026-06-14`, Commit (click), then Enter | Both attempts show the alert. The item is still `inbox` and byte-identical, has no live link and no outbox entry. The organize panel is still showing |
| C7 | `organizeDelegateBranchHonoursTheDeferGuard` | `w`, who `Alex`, Continue. Type today, Commit | Alert. The item is still `inbox`, `delegated_to` is unchanged, and there are zero outbox entries |
| C8 | `theDeferAlertClearsWhenTheFieldChanges` | After C5's alert, tap `Tomorrow` | The alert is gone. Save writes `2026-06-16`, and the panel closes |
| C9 | `aLegacyPastDeferSurvivesAnUntouchedDatesPanel` | Seed a row with defer `2026-06-01`; Mon 06-15. Open `dates`; the field shows `2026-06-01`. Pick `On a date` → `2026-06-20`, Save | No alert. `defer_date` is still `2026-06-01`, and `occurrence_date` is `2026-06-20T00:00` |
| C10 | `clearingALegacyPastDeferStillWorks` | The same seed. `Clear`, Save | `defer_date` is null, with no alert |
| C11 | `anUntouchedDatesPanelSaveWritesNothing` | Open `dates` on a row with a defer and a one-off. Save | The transaction spy count is **0**, the outbox is empty, the row is byte-identical, and the panel closes |
| C12 | `aDeferPickedBeforeMidnightIsRejectedAfterIt` | Engage `dates`; Sun 06-21 23:59. Tap `Tomorrow` (06-22) and do not Save. Cross midnight + `visibilitychange`, then Save | The chips are now `Tomorrow` (06-23) and `Next Monday` (06-29), and `min` is `2026-06-23`. Save shows the alert and writes nothing |
| C40 | `delegateRouteSnoozesIntoScheduled` | Added at review (§12). Fake Mon 06-15. Actionable → Delegate → Who `Sam` → Continue → tick `@home` → type `2026-06-18` → Commit | The row is `waiting_for`, `delegated_to` `Sam`, `defer_date` `2026-06-18`, with one live link. It is absent from Waiting, and in Scheduled with `From Thu 18 Jun` and `Waiting for Sam` |

**The task heading** — `clarify/Clarify.test.tsx`,
`engage/EngageDates.test.tsx`, `project/ProjectDates.test.tsx` and
`item/TaskHeading.test.tsx` (new).

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C13 | `organizePanelShowsTheTaskNameOnTop` | Clarify `branch` → `a` → `n` | The `Organize` panel's `firstElementChild` is an `H2` with text `branch` whose `className` is **exactly** the §4.9 literal |
| C14 | `delegateAndItsOrganizePanelShowTheTaskName` | `a` → `w` | The `Delegate` form's first child is the heading `branch`. After Continue, the `Organize` panel's first child is the heading `branch` |
| C15 | `organizeHeadingShowsTheFlushedTitle` | At L1, change the Title field to `renamed`, then `a` → `n` | The heading reads `renamed` |
| C16 | `engageDatesPanelShowsTheTaskNameOnTop` | Engage Next; open `dates` on `Email Alex` | The `Edit dates` panel's first child is the `H2` `Email Alex`, with the exact literal class |
| C17 | `projectDatesPanelShowsTheTaskNameOnTop` | Project row `⋯` → `Dates: defer, when…` | The same, inside that row's `li` |
| C18 | `taskHeadingClampsALongTitle` | A title of 500 × `x` | The heading's text is the full 500 characters. Its class contains `line-clamp-2` and `break-words`, and not `truncate`. It has no `title` attribute, so `getAllByTitle(title)` has length 1 (the row span) |
| C19 | `taskHeadingFollowsAPulledTitle` | `dates` open. Type a defer `2099-01-01` and do not Save. Then `db.items.update(id, { title: 'pulled' })` | The heading reads `pulled`, and the defer input still shows `2099-01-01` |
| C20 | `editPanelKeepsItsTitleFieldFirstAndHasNoHeading` | Engage `edit` | The `Editing …` group contains no `h2`, and its first labelled control is the `Title` input with the task's title. It also pins §3.1's "Edit panel unchanged" |
| C21 | `taskHeadingIsPresentational` | Source scan of `item/TaskHeading.tsx` | No import other than a React type, if any. No `on[A-Z]\w*=`, no `tabIndex` and no `role=` |

**The Engage tabs** — `engage/Engage.test.tsx`,
`engage/EngageDates.test.tsx` and `GlobalKeys.test.tsx`.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C22 | `engageTabsAreScheduledNextWaitingSomeday` | Render Engage | The `List` tablist's tabs, in DOM order, read `Scheduled`, `Next`, `Waiting`, `Someday` |
| C23 | `engageWithNoListParamSelectsNext` | App at `/engage`, and at `/engage?list=zzz` | `Next` is `aria-selected="true"` and is the **second** tab. `Scheduled` is `aria-selected="false"` |
| C24 | `slashFocusesTheSelectedTab` | App at `/engage?list=waiting`, press `/`; then at `/engage?list=scheduled`, press `/` | `Waiting` has focus; then `Scheduled` has focus |
| C25 | `aDatedRowMovesFromScheduledToNextAtMidnight` | Fake Sun 2026-06-21 23:55. A one-off at `2026-06-22T09:00` plus an undated row `u`. App at `/engage` | In Next, only `u`. Click `Scheduled`: the one-off is there. Cross midnight + `visibilitychange`: Scheduled shows `Nothing matches`. Click `Next`: the one-off is **first**, above `u`. Zero outbox entries, the row's `updated_at` unmoved, zero fetches |
| C26 | `aDatedWaitingRowStaysInWaitingASnoozedOneIsInScheduled` | Fake Mon 06-15. `waiting_for` rows: `A` (who `Alex`), one-off `2026-06-16T00:00`; `C`, a weekly `MO` repeat at `2026-06-22T00:00`; `B` (who `Bea`), deferred to `2026-06-20`. App at `/engage?list=waiting` | Waiting lists `A` and `C`, not `B`. A's head badge is `On Tue 16 Jun`; C's head starts with the ↻ `img`. Click `Scheduled`: it lists `B` only. B's head badge is `From Sat 20 Jun`, and its title line ends with the who chip `Waiting for Bea` |
| C27 | `completingFromScheduledUndoesBackIntoScheduled` | Fake Mon 06-15. A one-off T in Scheduled: tick its checkbox, then `Undo` | The undo bar appears. After Undo the row is `next_action` again and back in the Scheduled list |
| C28 | `aRepeatCompletedInNextReappearsOnlyInScheduled` | Fake Mon 06-15 10:00. A weekly `MO` row at `2026-06-15T09:00` in Next; complete it | Its title is gone from Next, with no second row of that title there. The Scheduled tab lists the minted instance, dated `Mon 22 Jun, 9am` with the ↻ marker |
| C29 | `deferringAWaitingRowSnoozesItIntoScheduled` | Fake Mon 06-15. Engage Waiting, an undated `waiting_for` row (who `Alex`). Open its `dates`, tap `Tomorrow`, Save | `defer_date` is `2026-06-16`. The row leaves Waiting, and its panel goes with it. Click `Scheduled`: the row is there, with `From Tue 16 Jun` and the who chip `Waiting for Alex` |
| C30 | `aSnoozedWaitingRowReturnsToWaitingOnItsDeferDay` | Fake Mon 06-15 23:55. `waiting_for` (who `Alex`), defer `2026-06-16`, occurrence `2026-06-30T00:00`. App at `/engage?list=scheduled` | The row is listed. Cross midnight + `visibilitychange`: Scheduled shows `Nothing matches`. Click `Waiting`: the row is listed, with `On Tue 30 Jun`. Zero outbox entries, `updated_at` unmoved, zero fetches |

**The who and the defer label** — `engage/EngageEdit.test.tsx`,
`project/ProjectEdit.test.tsx`, `item/WhoChip.test.tsx` (new),
`dates/DateBadges.test.tsx`, `dates/dateLabel.test.ts` (new),
`inbox/InboxDates.test.tsx` and `StatusBadge.test.tsx`.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C31 | `waitingRowsCarryTheWhoOnTheTitleLine` | Engage Waiting: `X`, `waiting_for`, who `Alex`, 3 contexts, one-off Y | `ROW_MAIN`'s first child has `className` exactly `flex h-6 min-w-0 items-center gap-2 overflow-hidden`. Its children are exactly [the `min-w-0 flex-auto` div containing the `ROW_TITLE` span, the who chip]. The who chip's `className` is exactly the §4.11 literal, its `textContent` is `Waiting for Alex`, and `getByText('Alex')` resolves to its text span. X's `ROW_STATUS` has zero child nodes, and no element in the row has text starting `waiting ·` |
| C32 | `theWhoFollowsTheRowIntoScheduledAndTheProjectView` | Fake Mon 06-15. A `waiting_for` row deferred to T (who `Bea`) on Engage Scheduled; a `waiting_for` row (who `Alex`) in project P | Both title lines end with a who chip, `Waiting for Bea` and `Waiting for Alex`. The Scheduled row's head badge reads `From Tue 16 Jun` |
| C33 | `aBlankWhoShowsWaiting` | `waiting_for` with `delegated_to` `''`, and with `'   '` | The chip's visible text is `waiting`. It has no `.sr-only` child, and its `textContent` is `waiting` |
| C34 | `whoChipIsInertWithOneMarkAndAContainedSrOnly` | Render `WhoChip` for who `Alex`; source scan of `item/WhoChip.tsx` | Exactly one `svg`: `aria-hidden="true"`, `focusable="false"`, class `h-3 w-3 shrink-0`. The `.sr-only` is a direct child of the chip, and the chip's class contains `relative`. No `title`, `tabindex` or `role`. The scan finds no `on[A-Z]\w*=` and no import but a type |
| C35 | `nonWaitingRowsKeepATitleOnlyTitleLine` | An Engage Next row, and an Engage Someday row | Each title line has exactly one child (the `min-w-0 flex-auto` div). The someday row's `ROW_STATUS` still holds `someday` |
| C36 | `deferBadgeReadsFromAndTheHouseDate` | `DateBadges` with today `2026-06-15`: defer `2026-06-20`; defer `2026-09-30`; a deferred weekly repeat. Then a source scan of `DateBadges.tsx` | The head badge reads `From Sat 20 Jun`, then `From Wed 30 Sep`. The repeat's head is [marker, `From …`]. The badge class is unchanged: `rounded px-1 text-xs bg-blue-100 text-blue-800 min-w-0 shrink truncate`. The scan finds no `Deferred until` |
| C37 | `statusBadgeRendersNothingForWaitingFor` | `StatusBadge` for `waiting_for` with who `Alex`, and with `''` | Both render nothing (the container is empty). **Replaces** X23 and X24 |
| C38 | `inboxDeferredGroupReadsFromAndTheHouseDate` | In `inbox/InboxDates.test.tsx`. Fake Mon 2026-06-15. Inbox items `a` (deferred to `2026-06-20`) and `b` (deferred to `2027-09-20`), plus one undeferred item. Open the group | The summary reads exactly `Deferred (2)`. `a`'s badge reads `From Sat 20 Jun`, and `b`'s reads `From Mon 20 Sep`, with no year. No text inside the group matches `/\d{4}-\d{2}-\d{2}/` or contains `Deferred until`. The badge class is unchanged: `rounded bg-blue-100 px-1 text-xs text-blue-800` |
| C39 | `rowsAndInboxShareOneDateFormatter` | Source scans of `dates/dateLabel.ts`, `dates/DateBadges.tsx` and `inbox/Inbox.tsx`, comments stripped | `DateBadges.tsx` imports `formatOccurrence` and `deferLabel` from `./dateLabel`, and `Inbox.tsx` imports `deferLabel` from `../dates/dateLabel`. Neither file contains `Deferred until`, a month-name literal (`'Jan'`) or `getDay(`. `dateLabel.ts` has only type imports |

### 6.5 Existing tests that change

Each change is scoped exactly as stated. Anything else that fails is a
defect to report, not a test to edit.

| # | Test | File | Change |
| --- | --- | --- | --- |
| X1 | `aPastOneOffIsStillInScheduled` | `db/queries.test.ts` | **Deleted.** M10's date-blind Scheduled is superseded (§3.3); Q6 replaces it |
| X2 | `scheduledKeyFallsBackToTheOccurrenceDay` | same | **Deleted.** Its `TODAY` occurrences have now arrived and are in Next; Q17 replaces it with future dates. The sort function itself is unchanged |
| X3 | `engagePastOccurrenceSortsFirstAndRendersOccurrenceTime` | `engage/EngageDates.test.tsx` | `occ0` and `occ14` move from `2026-06-20` (now in Scheduled) to `2026-06-15T00:00` / `T14:00`, which is today on its fake clock. The order assertion becomes `rows[0..4]` = `late one`, `late two`, `occ midnight`, `occ afternoon`, `no date`. The text matchers become `/15 Jun$/` and `/15 Jun, 2pm$/` |
| X4 | `anUntouchedPanelDoesNotClearAnExistingSchedule` | same | The typed defer changes from `2026-03-08` to `2099-03-08`, and its `toBe` follows. Nothing else changes |
| X5 | `anUntouchedPanelDoesNotClearAOneOff` | same | The same |
| X6 | `clarifyDeferBranchWritesDeferDate` | `clarify/OrganizeDates.test.tsx` | `2026-04-01` changes to `2099-04-01` (typed and expected) |
| X7 | `changingTheDeferFieldInOrganizeStillWrites` | same | The typed value changes to `2099-05-15`. The **seed stays `2026-04-01`**, so the test now also proves that a changed legacy value writes |
| X8 | `theClarifyUndoClarifyRoundTripKeepsTheDeferDateEndToEnd` | same | Rework under a fake `Date`: <ol><li>Start at `2026-03-30 10:00`.</li><li>Type `2026-04-01`, Commit, undo. `x` is now `inbox` and deferred, so the head is `other item`.</li><li>Set `2026-04-01 09:00` and dispatch `visibilitychange`. `x` is back at the head.</li><li>`a` → `n`, touch only `@home`, Commit.</li></ol>The final `defer_date` is `2026-04-01`. The intent is unchanged. The old shape relied on a past defer, which the picker no longer accepts |
| X9 | `engageInlineEditorSetsAOneOff` | `engage/EngageDates.test.tsx` | **Comment only.** "one coalesced outbox entry for the two writes" becomes "one write (`setWhen`); the untouched defer is no longer written". The assertion is unchanged |
| X10 | `engageWaitingRowShowsTheDelegate` | `StatusBadge.test.tsx` | `getByText('waiting · Alex')` becomes: the row's title line ends with the who chip, `getByText('Alex')` resolves to its text span, and the chip's `textContent` is `Waiting for Alex`. Also assert that no `waiting · Alex` is in the row |
| X11 | `engageRowTitleTruncatesAndMetaLineNeverWraps` | `engage/EngageEdit.test.tsx` | The meta line is found as the `@a` chip's `ROW_META` ancestor, not through `waiting · <who>`. `titleSpan.parentElement` is now the `ROW_TITLE_BOX` div, and the `min-w-0` match still holds. The status-span block becomes: `ROW_STATUS` has zero child nodes, and the 200-character who is in the title line's who chip, whose text span has `min-w-0 truncate`. The project-chip assertions stay, and its `previousElementSibling` is still the (empty) status wrapper |
| X12 | `engageMetaLineIsAProtectedHeadAndADroppableTail` | same | The meta line is found through the `@a` chip. `ROW_META`'s children keep their order, but `ROW_STATUS` is **empty**: `status.textContent === 'waiting · Alex'` becomes `status.childNodes.length === 0`. New: the title line ends with the who chip `Waiting for Alex` |
| X13 | `projectMetaLineIsAProtectedHeadAndADroppableTail` | `project/ProjectEdit.test.tsx` | The same change as X12, on the project row |
| X14 | `waitingPanelWritesStatusAndWho` | `project/ProjectActionKinds.test.tsx` | `findByText('waiting · Alex')` becomes finding that row's who chip: `getByText('Alex')` within its title line, whose chip `textContent` is `Waiting for Alex`. The Dexie assertions are unchanged |
| X15 | `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges` | `dates/DateBadges.test.tsx` | `Deferred until 2099-01-01` becomes `From Thu 1 Jan`, both times. The class literal is unchanged |
| X16 | `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` | same | Case (c)'s `Deferred until 2099-01-01` becomes `From Thu 1 Jan` |
| X17 | `engageDeferredItemAbsentFromNextPresentInScheduled` | `engage/EngageDates.test.tsx` | `Deferred until 2099-01-01` becomes `From Thu 1 Jan` |
| X18 | `deferredLeaderStaysInTheNextActionSlot` | `project/ProjectActionKinds.test.tsx` | `Deferred until 2099-04-01` becomes `From Wed 1 Apr` |
| X19 | `datesEditorIsReachableFromTheRowMenu` | same | `Deferred until 2099-05-01` becomes `From Fri 1 May` |
| X20 | `projectDetailBadgesDeferredLeaderAndIsNotStalled` | `project/ProjectDates.test.tsx` | `Deferred until 2099-04-01` becomes `From Wed 1 Apr` |
| X21 | `projectRowTitleTruncatesAndMetaLineNeverWraps` | `project/ProjectEdit.test.tsx` | `Deferred until 2099-01-01` becomes `From Thu 1 Jan`. `titleSpan.parentElement` is now `ROW_TITLE_BOX`, and the `min-w-0` match holds |
| X22 | `bothRowsUseTheSharedRowLayout` | `App.test.tsx` | New literal pins: `ROW_TITLE_LINE === 'flex h-6 min-w-0 items-center gap-2 overflow-hidden'` and `ROW_TITLE_BOX === 'min-w-0 flex-auto'`. Both names join the required-import list for both rows, and both rows must import `{ WhoChip }` from `../item/WhoChip`. The existing pins are unchanged |
| X23 | `statusBadgeRendersWaitingWithWho` | `StatusBadge.test.tsx` | **Deleted.** `StatusBadge` no longer renders a waiting-for row, because the who moved to `WhoChip`. C37 replaces it |
| X24 | `statusBadgeRendersBareWaitingWithoutWho` | same | **Deleted**, and folded into C37 |
| X25 | `datesAndWaitingPanelErrorsAreAlerts` | `project/ProjectEdit.test.tsx` | **Found at implementation; §6.6 wrongly listed it as unmodified.** E19 made an untouched Dates-panel Save open no transaction, so the mocked rejection never fired. The test now taps `Tomorrow` before Save, and still proves a Dates-panel transaction failure surfaces as a `role="alert"` (mutation M25 is caught) |

### 6.6 Must pass unmodified

- **`db/queries.test.ts`:**
  - `deferredBoundaryIsUnchanged`, `inboxQueueExcludesDeferredButShowsThemInTheGroup`;
  - `engageNextExcludesDeferredIncludesAPastOccurrence`,
    `sortNextKeysOnOccurrenceThenCreated`, `aPastOneOffSortsToTheTopOfNext`,
    `engageUndatedOrderIsUnchangedFromM4`;
  - `engageWaitingExcludesDeferredSomedayShowsIt` and
    `deferredWaitingRowIsInScheduledNotWaiting`. Under the amended U2 a
    deferred waiting row is again out of Waiting and in Scheduled, exactly as
    they assert;
  - `engageScheduledListsDeferredAndScheduled`,
    `scheduledNoLongerAdmitsARowOnADueDateAlone`;
  - `engageLeaderRulesUnchangedAndFilterComposes`,
    `deferredLeaderStillLeadsButIsFilteredFromEngage`,
    `engageLeaderIsProjectWideNotFilterScoped`,
    `engageIncludesStandaloneAndLeadingActions`;
  - `somedayProjectRowKeepsShowingWhenDeferred`,
    `waitingProjectRowAppearsInEngageWaiting`;
  - `openInstancesAndDuplicateFlagUseDifferentPredicates`;
  - `restoredItemReappearsInEveryList`, `undoneCompletionReappearsInNext`;
  - `aTitleEditNeverReordersAnyList` — its dates are in the past, so they are
    in Next both before and after;
  - `engageFilterDropsARowOnceItsOnlyFilteredContextIsRemoved`.
- **`engage/`:**
  - `EngageDates.test.tsx`: `engageScheduledTabListsTickler`,
    `engageDeferredRowAppearsAfterMidnight`, `engageInlineEditorClearsAOneOff`,
    `engageInlineEditorHasNoDueField`, `engageHeaderShowsNoOverdueCount`;
  - `Engage.test.tsx`: all four cases;
  - `EngageSafeCompletion.test.tsx`: every case;
  - `EngageEdit.test.tsx`: every case except X11 and X12. All its dates are in
    March 2026, and no waiting row there has a future defer;
  - `StatusBadge.test.tsx`: `statusBadgeRendersSomeday`,
    `statusBadgeRendersNothingForOtherStatuses`,
    `engageEllipsisStillOpensOnlyTheDateEditor`.
- **`GlobalKeys.test.tsx`:** `slashFocusesTheScreensPrimaryInput` (Next is
  selected by default), `overlayRestoresFocusOnClose`,
  `documentedScreenKeysAllHaveAnEffect` and
  `engageNumberKeysStillToggleContexts`.
- **`keys.test.ts`:** `keymapIsUnchangedByM11`.
- **`inbox/InboxDates.test.tsx`:** `inboxAndClarifySkipDeferredItems`. It pins
  the `Deferred (3)` header and the titles, never the label. No existing test
  pins the Inbox's old `Deferred until` text.
- **`routes.test.ts`:** all four `parseEngageFilters` / `engageSearch` cases.
- **`clarify/OrganizeDates.test.tsx`:**
  - the untouched-panel set: `anUntouchedOrganizePanelKeepsAnExistingDeferDate`
    (its `2026-04-01` seed is a legacy past value and is kept),
    `…ExistingSchedule` and `…ExistingOneOff`;
  - `clearingTheDeferFieldInOrganizeStillClearsIt`;
  - every repeat-mode case.
- **`dates/`:**
  - `DateBadges.test.tsx`: `oneOffBadgeReadsOnDate`,
    `recurringBadgeKeepsTheBareChipBesideRepeats`,
    `oneOffAtMidnightRendersDateOnly`, `noOverdueOrDueBadgeAnywhere`,
    `repeatMarkerIsANamedImageAndNotAControl` and
    `repeatMarkerTurnsAmberAndNamesTheDuplicate`;
  - `item/ContextChips.test.tsx`: every case.
- **`project/`:**
  - `ProjectActionKinds.test.tsx`: every case except X14, X18 and X19;
  - `ProjectDates.test.tsx`: every case except X20;
  - `ProjectEdit.test.tsx`: every case except X13, X21 and X25 (§12),
    including `projectTitleEditChangesNoGroupLeaderOrOrder`.
- **`App.test.tsx`:** `recurrenceNotOnTheCapturePath`,
  `itemEditorIsNotOnTheCapturePath` (now also covering `WhoChip` and
  `TaskHeading`), `statusBadgeIsNotOnTheCapturePath`, `screensAreLazyLoaded`
  and `captureFirstCommitIsUnchanged`.
- **`db/mutate.test.ts`:** entire (zero lines of `mutate.ts` change),
  including `mintCarriesTheDeferOffsetAndNoDueDate` and
  `everyDateMutationGoesThroughWriteOp`.
- **Go:** both convergence suites, and all of `go test ./...`.

**Count:**
- **70 new automated cases:** Q1–Q24 (24), D1–D6 (6) and C1–C40 (C40 added
  at review, §12);
- **25 existing tests change:** X1–X25. Four are deleted and replaced (X1,
  X2, X23, X24), 20 are edited (X25 found at implementation, §12), and one is
  comment-only (X9);
- **4 new manual checks:** M-27 to M-30.

---

## 7. Manual / not automated

Entries for `docs/operations.md`, numbered from **M-27**.

- **M-27 — The task name stays on top (M12), phone and desktop.**
  - Physical Android, installed PWA, and a desktop browser.
  - With a task whose title is about 120 characters, open each of these in turn:
    1. Clarify → Actionable → Next action (organize);
    2. Clarify → Actionable → Delegate → Continue;
    3. Engage → `dates`;
    4. a project row → `⋯` → Dates.
  - Each panel opens with the task's name at its top, in at most two lines.
  - Scroll down to Commit or Save. The name stays pinned to the top of the
    screen, with nothing painting over it and no gap beside it, and it scrolls
    away with the panel once the panel leaves the screen.
  - Engage → `edit` shows no separate heading: its Title field is on top.
  - Closed rows are still 60 px; open and close a panel and nothing else moves.
- **M-28 — Defer picks start tomorrow (M12), phone.**
  - Open the defer field on a weekday. The chips are `Tomorrow`,
    `Next Monday` and `Clear`.
  - The native picker greys out today and every earlier day.
  - Tap `Next Monday`: the field shows the coming Monday. Save.
  - On a Sunday, or with the device date set to one, only `Tomorrow` and
    `Clear` show.
  - On desktop, type today's date and Save: an inline alert reads "Defer to
    tomorrow or later.", and nothing changes on the row.
  - Inbox → open "Deferred (N)". Each row reads `From <Day> <D> <Mon>`, never
    an ISO date, and the header still reads `Deferred (N)`.
- **M-29 — One tab per task, across a day, offline (M12), phone.**
  - Airplane mode. Engage's tabs read Scheduled · Next · Waiting · Someday,
    with Next selected.
  - Create a one-off for tomorrow at 09:00. It is in Scheduled and not in Next.
  - Complete a weekly repeating task in Next. Its next instance is in
    Scheduled only.
  - Leave the app open across local midnight, or background it and reopen it
    after midnight. The one-off is now at the top of Next and gone from
    Scheduled, with no reload and no pending count.
  - From Engage → Waiting → `dates`, give a waiting-for task a defer of
    Tomorrow. It leaves Waiting and is in Scheduled, showing `From <date>` and
    its who. After midnight it is back in Waiting, with no reload.
  - A waiting-for task with a date or a repeat, and no future defer, stays in
    Waiting with its date badge (and ↻).
- **M-30 — The who and the defer date stay readable (M12): headless Chromium,
  then the phone by eye.**
  - **Set-up.** M-25's harness, font and definitions ("in full" to the
    sub-pixel; the sliver rule). Viewports 360, 390 and 412 px, with every row
    measured synced **and** pending.
  - **Rows**, on Engage → Waiting, on Engage → Scheduled, and in one project:
    1. waiting-for, who `Alex`, 1 context, deferred to a Wednesday 30th
       (`From Wed 30 Sep`, the widest label), with a 200-character title — in
       Scheduled;
    2. the same with 5 contexts and a weekly repeat;
    3. waiting-for, a 200-character who, 5 contexts, a project and a one-off
       with a time — in Waiting;
    4. waiting-for with a blank who — in Waiting;
    5. waiting-for, who `Alex`, the short title `Call Bob`, no dates — in
       Waiting;
    6. a next action deferred to that Wednesday, once with 1 context and no
       `+N`, and once with 5 contexts; plus a deferred weekly repeat with 5
       contexts.
  - **FAIL on any of:**
    - **the who line:** a waiting-for row whose who chip is missing, is not the
      title line's last element child, is narrower than 56 px (±0.5), or ends
      past `ROW_MAIN`'s right edge;
    - a who chip whose text box is narrower than 30 px;
    - an Engage waiting-for row whose title box is narrower than 56 px;
    - any `waiting ·` text in any row;
    - a title line that is not 24 px tall, or a closed row that is not 60 px
      (61 with the divider);
    - a date label, on a row or in the Inbox's Deferred group, that reads `Deferred until` or shows an ISO date;
    - `From Wed 30 Sep` not in full:
      - on a synced non-repeating deferred row at 390 and 412 px (29 px of
        margin or more);
      - at 360 px with one context and no `+N` (25 px of margin);
      - on a synced deferred repeat at 412 px (31 px of margin);
    - every M-25 FAIL line, on every row above. The meta line is M11's.
  - **WARN — record it, but don't block:**
    - the who at its 56 px floor, showing about five characters, beside a long
      title;
    - an Engage waiting row's title at about 58 px, pending at 360;
    - `From …` short by up to 1 px on a non-repeating deferred row with a chip
      and `+N` at 360;
    - `From …` truncated on a deferred repeat at 360 (about 80 px), and
      possibly at 390 (9 px of margin).
  - **The numbers.** The arithmetic is in §3.5. Its widths are Roboto
    estimates scaled from the R3/R4 measurements, so the harness decides.
- **Capture latency (M-7) is not re-run** (§4.16).

---

## 8. Build, commits and the DOX closeout

**Build:**
- `make build-web`, then `git add web/dist` (never `git add -u`), in each
  commit that touches `web/src`.
- `VERSION` becomes **1.6.0**.
- `make test` is the gate.

**Commit plan** — one logical unit each, GPG-signed. The order keeps every
commit green: each test lands in or after the commit whose behaviour it
asserts.
1. `feat(db): one Engage membership function — each task in at most one tab`.
   It carries `queries.ts`, Q1–Q24 and X1–X3. X3 belongs here because it
   breaks the moment a future-dated row leaves Next.
2. `feat(ui): one wording for defer dates — "From <date>" on rows and in the
   Inbox`. It carries:
   - `dateLabel.ts` (the formatter, moved, plus `deferLabel`), `DateBadges`
     and `Inbox.tsx`;
   - D6, C36, C38, C39 and X15–X21.
3. `feat(ui): the who rides the title line`. It carries:
   - `rowLayout.ts` (two new constants), `WhoChip`, `StatusBadge`,
     `ActionList` and `ActionRow`;
   - C31–C35, C37, X10–X14 and X22–X24.
4. `feat(ui): Scheduled is the first tab; / focuses the selected tab`. It
   carries `FilterBar`, `Engage` and C22–C30. C26, C29 and C30 assert the
   label and the who chip, so they come after commits 2 and 3.
5. `feat(ui): defer picks start tomorrow`. It carries:
   - `deferChoice.ts` and `DateFields`;
   - the `InlineDateEditor` guard and seed gating, and the `OrganizePanel`
     guard;
   - D1–D5, C1–C12 and X4–X9.
6. `feat(ui): the task's name on top of every date and organize panel`. It
   carries `TaskHeading`, its three mounts, and C13–C21.
7. `chore: VERSION 1.6.0`, plus M-27 to M-30 in `docs/operations.md`.

**DOX delta** — the architect's closeout:
- **root `DOX.md`:**
  - an M12 status paragraph;
  - the "Dates, one-offs & recurrence" Feature Map entry:
    - Scheduled is future-shown next actions plus snoozed waiting-for rows;
    - each task is in at most one Engage tab;
    - defer dates read `From <date>`;
  - the M7 paragraph and the "Action kinds" Feature Map entry: the
    `waiting · <who>` chip becomes the who chip on the title line;
  - the M-27 to M-30 range in "Manual verification";
  - the cut list gains §10.
- **`web/DOX.md`, "Screen reads":**
  - `engageTab`, `showFromDay` and `isUpcoming` join the surface;
  - **rewrite** "Deferred rows are dropped from next and waiting … scheduled
    admits … date-blind":
    - Scheduled is next actions whose show-from day is ahead, plus waiting-for
      rows with a future defer;
    - Waiting is every other waiting-for row, whatever its occurrence or rule;
    - Someday ignores dates;
  - **rewrite** "The sort is the surfacing": the sort is unchanged, but its
    population is arrived and lead-time work;
  - the leader bullet gains the calendar escape, and "leaders are computed for
    `scheduled` too";
  - "Routing": the tab-order note.
- **`web/DOX.md`, "An untouched organize panel writes nothing":** now also
  true of `InlineDateEditor`'s defer, plus the picker-only rule and its five
  reasons.
- **`web/src/ui/DOX.md`:**
  - **The one-line row:**
    - the title line (`ROW_TITLE_LINE`, `ROW_TITLE_BOX`) with the who chip,
      its floor and cap, its give-way order and the §3.5 arithmetic;
    - `ROW_STATUS` now holds `someday` only;
    - M-30's accepted WARNs;
  - **`StatusBadge`:** loose-file notes and Feature Map entry — `someday`
    only; the who is `item/WhoChip.tsx`, now the only place `delegated_to` is
    rendered;
  - **"Date and When controls":**
    - the chips, `min` and the guard — **delete** "Today / Tomorrow / Next
      week / Clear chips";
    - the `From <date>` defer label, from `dates/dateLabel.ts`, the one formatter it shares with the Inbox's Deferred group;
  - **the Engage section:** the tab order, the default, `/` focusing the
    selected tab, and the keyboard table's Engage row;
  - `item/` gains `TaskHeading.tsx` and `WhoChip.tsx`, and `dates/` gains
    `deferChoice.ts` and `dateLabel.ts`;
  - the Inbox Feature Map entry: deferred rows read `From <date>`;
  - Feature Map and Verification (the changed pins, X1–X24).
- **Left unchanged:** every Go-side DOX (`internal/*`, `cmd/gtdd`), `.gitea`
  and `.claude/agents`, because no file under them changes.

---

## 9. What the implementer must not do

- **Keep the rule in the picker.** Touch no `.go`, `.sql` or `internal/domain`
  file, and no line of `mutate.ts`. Do not reject a today-or-past defer in
  `setItemDates`, `clarifyToNextAction`, the mint, `validate.ts`,
  `validate.go` or the server.
- **Never write to fix existing data.** No sweep, no migration and no Dexie
  upgrade for today-or-past defers.
- **One membership predicate.** Do not re-add a per-list date filter beside
  `engageTab`. Do not make `leadingNextActionId` or `isStalled` read `today`
  or `occurrence_date`. Do not add a Scheduled group to the project view.
- **Only a future defer snoozes a waiting-for row (U2).** Do not let an
  occurrence or a repeat move a waiting-for row to Scheduled, and do not sort
  Waiting by date.
- **Keep the who on the title line.**
  - Do not put the who back into `ROW_STATUS`, and do not put it into
    `ROW_HEAD`.
  - Do not change `ROW_META`, `ROW_HEAD`, `ROW_TITLE`, the chip floor or the
    ↻ marker.
  - The title line's only additions are `ROW_TITLE_LINE`, `ROW_TITLE_BOX` and
    `WhoChip`.
- **One date formatter.** `DateBadges.tsx` and `Inbox.tsx` format no date
  themselves; both go through `dateLabel.ts`.
- **Do not change the default list** or `parseEngageFilters`, and add no
  `KEYMAP` entry. **Superseded in 1.6.1:** the user asked for Engage to open on
  Scheduled, so `parseEngageFilters` now falls back to `'scheduled'`.
- **Do not change `sortNext` or `sortScheduled`'s comparators.** Only
  `scheduledKey` is renamed to `showFromDay`.
- **Keep the heading passive.** No `title` attribute, no handler, no tab stop.
  Do not add it to `InlineItemEditor`. Do not change any panel's `aria-label`.
- **Keep the entry chunk clean.** Import nothing under `ui/dates/` or
  `ui/item/` from `App.tsx`, `Capture.tsx`, `ItemList.tsx`, `TabBar` or
  `GlobalKeys`.
- **Do not edit an existing pin beyond §6.5.**

---

## 10. Explicitly cut — not deferred by accident

- **A time of day on defer** ("start of workday" at 09:00). It needs a schema
  and wire change plus a minute ticker — rejected since M5.
- **A domain or server rule** against today-or-past defers (§3.2).
- **A repair sweep** of existing today-or-past defers.
- **Making Scheduled the default tab** (§3.3), and a count badge on any tab.
- **A Scheduled group in the project view** (M7's reason stands).
- **Minute-resolution landing.** A 14:00 task does not wait until 14:00 to
  reach Next.
- **Honouring the leader rule for dated project actions.** They escape it
  (§3.3).
- **Moving a waiting-for task to Scheduled because of its occurrence or its
  repeat.** Under the amended U2, only a future defer snoozes it.
- **The who in the protected head.** It is infeasible at 360 px pending
  (§3.5).
- **A year on date labels.** A date more than a year out reads without its
  year, as occurrence badges already do.
- **A heading on the Edit panel**, the Clarify project form or decompose.
- **A sticky Commit or Save bar.**
- **New empty-state copy for Scheduled** (E39).
- **Chip date hints**, such as "Next Monday · 22 Jun".

---

## 11. Summary for the approval gate — approved

**What M12 does.**
1. **The task's name is on top.** When you set dates or contexts in Clarify, or
   dates from an Engage row or a project row, the panel now starts with the
   task's name. On a phone it stays pinned at the top of the screen while you
   scroll down to Save. The Edit panel already starts with the name, as its
   Title field, and is unchanged.
2. **Defer starts tomorrow.** The defer quick picks are **Tomorrow** and **Next
   Monday**, plus Clear. On a Sunday those two are the same day, so you see
   only Tomorrow. The date picker greys out today and earlier. If you type
   today anyway, it tells you "Defer to tomorrow or later." and saves nothing.
   Tasks that already have a past defer date are left alone.
3. **Scheduled comes first, and each task is in one tab at most.**
   - The tabs read Scheduled · Next · Waiting · Someday, and Engage still opens
     on Next.
   - A next action with a future date is in Scheduled only. It moves to Next
     by itself on its day, at midnight, even offline.
   - A waiting-for task stays in Waiting unless you defer it. A future defer
     snoozes it into Scheduled until that day, and then it comes back to
     Waiting.
4. **Who you're waiting on is always visible.**
   - On every waiting-for row, the name sits at the end of the task's first
     line, with an hourglass mark. Dates and contexts can no longer push it off
     a phone screen.
   - The task's name gets a little shorter to make room.
   - Defer dates now read "From Sun 20 Sep" instead of "Deferred until
     2026-09-20", on task rows and in the Inbox's "Deferred (N)" group alike.
     The group's header is unchanged.

**Decided at your review, and recorded as such:**
- **U1 — as recommended.**
  - A scheduled task moves to Next on its *show-from day*, at local midnight:
    its defer date if it has one, otherwise the day it happens.
  - A defer set before the date acts as a lead time.
  - Repeats wait in Scheduled after each completion and come back on their
    day. A missed one stays at the top of Next.
  - Past-dated one-offs leave Scheduled.
- **U2 — amended by you: "Keep the snooze".**
  - A future defer puts a waiting-for task in Scheduled until that day, and
    then it returns to Waiting.
  - A date or a repeat on its own keeps it in Waiting.
  - If a task has both, the defer decides.
- **U3 — as recommended.** A dated project task that isn't the project's next
  action shows in Scheduled, then in Next on its day. Undated and defer-only
  tasks further down a project stay out of Engage.
- **U4 — as recommended, then amended.** Scheduled is first in the tab order.
  M12 shipped with Engage still opening on Next; **in 1.6.1 the user changed
  the default to Scheduled**. `/` focuses the selected tab.
- **U5 — as recommended.** On Sundays only Tomorrow shows, and defer stays a
  date with no time.
- **Who visibility — added by you.** Fixed in M12, by moving the who onto the
  task's first line and shortening the defer label (§3.5).
- **One wording everywhere — added by you.** The Inbox's Deferred group uses
  the same `From <date>` label, from the same helper as the rows.

**Limits to know about:**
- When both the task's title and the person's name are long, the row shows
  about the first five letters of the name.
- A date more than a year away shows no year, as occurrence dates already do.

**What it does not do.**
- No server, database or sync-format change.
- No new keyboard shortcut.
- No change to how projects choose their next action, or to which projects
  count as stalled.
- No time of day on defer dates.
- No clean-up of existing past defer dates.
- No year on date labels.

**Ships as `VERSION` 1.6.0** on branch `m12-scheduled-and-defer` off `main` at
`94f6707`.

---

## 12. As built, reviewed and measured

**Built** on branch `m12-scheduled-and-defer`, in the §8 commit plan's order:
- `8e74070` — the membership function;
- `681eaf5` — `From <date>`;
- `b736b5f` — the who on the title line;
- `f27e4df` — Scheduled first, and `/`;
- `b08a9f0` — defer from tomorrow;
- `5cd7ba1` — the task name on top;
- `0fd5eed` — `VERSION` 1.6.0, and M-27 to M-30.

Web tests went from 707 to 774. The Go suite is unchanged.

**Test review: PASS**, after one round of gaps, closed in `659c60b` (775
tests).
- Every named case is present exactly once, under its exact name. The four
  deleted names are gone, and nothing is skipped or focused. Every
  date-dependent case pins a fake clock or passes `today`.
- **Gaps found, and closed in `659c60b`:**
  1. **Nothing drove the snooze end to end through Clarify's Delegate route.**
     C40, `delegateRouteSnoozesIntoScheduled`, was added; it fails when the
     Delegate branch's `setItemDates` is removed. This was an omission in §6,
     not the implementer's.
  2. Q18 let a someday row carry a leading `scheduled` run.
  3. C34's `chip.contains(srOnly)` could not fail. It is now
     `srOnly.parentElement === chip`.
  4. C34 checked that the type import existed, not that it was the only one.
  5. C27 never showed the row leaving the list before Undo.
- **Declared deviations, both accepted:**
  - **C18 is split.** The named `taskHeadingClampsALongTitle`, with the row on
    screen, carries every §6.4 assertion; an isolated unit case is extra.
  - **X25.** §6.6 was wrong to list `datesAndWaitingPanelErrorsAreAlerts` as
    unmodified. E19 made an untouched Dates-panel Save open no transaction, so
    the mocked rejection never fired. The test now taps `Tomorrow` first, and
    still proves that a Dates-panel failure surfaces as an alert.
- **Mutations.** The implementer's seven, and 25 of the architect's in an
  isolated worktree, are all caught after `659c60b`. The two that first
  survived — M23 (the who chip's `sr-only` nested) and M24 (a runtime import
  in the who chip) — were closed by gaps 3 and 4.

**Browser acceptance, M-25 with M-30: PASS** on `0fd5eed`. No production code
has changed since, so it covers `659c60b`. The run used headless Chromium with
phone emulation, a fresh database, 360, 390 and 412 px, and rows A–H.
- **Tabs.** The order is Scheduled · Next · Waiting · Someday at every width,
  and no task is in two tabs:
  - A (undated) is in Next;
  - B (a one-off at today + 3) is in Scheduled;
  - C (weekly from today) is in Next;
  - D (waiting, no defer) is in Waiting;
  - F (weekly from tomorrow) is in Scheduled;
  - H (waiting for Sam, defer today + 4) is in **Scheduled**.
- **The task name on top** of all eight organize panels, the Who? step and the
  Engage dates panel.
- **The defer input's `min`** is tomorrow (2026-09-15), with the Tomorrow and
  Next Monday picks.
- **The who chip** is the title line's last element, ≥ 56 px and inside the
  row, on D (Waiting and the project view) and H (Scheduled). `Sam` is whole
  at 23.73 px of text, and the 200-character who is cut to a 34 px text box
  at 360, above the 30 px floor.
- **No old wording:** no `waiting ·`, `Deferred until` or ISO date on any row.
- **Every M11/R4 rule still holds:** no overflow, `+N` inside, chips ≥ 44 px,
  60/61 px rows, no sliver under 16 px, the marker 16 px and first, no
  `synced` on Engage, and a Save and pending → synced moving nothing. There
  were no page errors.
- **WARNs, as in M11:** dated rows' dates and chips are truncated at 360, and
  their chips at 390 — for example `On Thu 17 Sep, 2pm` and
  `Tue 15 Sep, 2pm`.
- **Not covered by the browser:** the Inbox's Deferred group (C38 covers it in
  jsdom), and a repeat with a duplicate count, which needs two devices.
- **One unexplained harness one-off.** In the first full run, the snoozed
  chase lost its defer (Waiting, no label). It did not reproduce in four probe
  variants or in a fresh full rerun, where the field held `2026-09-18` before
  Commit. A jsdom run of the same Delegate route writes the defer (C40).
  Recorded, not attributed.
- **The harness lesson.** The sub-pixel "cut" check measures an off-screen
  clone, and the clone must carry the element's computed font. A span whose
  small size is inherited from its parent (the who's name) was otherwise
  measured at body size and misread as cut. It is recorded in
  `web/src/ui/DOX.md`.

**Flake watch — not an M12 defect, and now closed.**
`focusFollowsTheRowAcrossAStatusChange` failed once on the clean gate on
`659c60b` and passed on the rerun. Instrumentation confirmed a **test-only**
cause: `ProjectDetail`'s keydown listener is installed by a dependency-free
effect over two independent `useLiveQuery`s, so a test that keys as soon as a
row appears can hit a window where the listener's closure still holds an empty
focus ring (`KEY j ordered= [] dom-li= 3`). A real keypress arrives long after
effects flush. The test-only fix landed in `241524e` — waits on the rendered
rows, on `aria-current` and on the new group or panel, across the three project
test files, which also closed `waitingPanelWritesStatusAndWho` and
`projectViewIssuesZeroFetches`. Stress: 5 failures in 64 runs before, **0 in
56** after. The mechanism and the idiom are in `web/src/ui/DOX.md`.
