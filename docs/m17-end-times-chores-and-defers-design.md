# M17 — An end time on dated tasks, and chores and defers from Next (design + test plan)

Status: **APPROVED, cleared for implementation.** All eight decisions (U1–U8)
approved as designed; none taken differently. §11 is the record of what was
approved.

**One correction made before this review, recorded here.** §4.4 and two other
spots originally claimed SQLite refuses `ALTER TABLE … DROP COLUMN` on a
CHECK-constrained column. Tested directly against this project's actual
driver, `modernc.org/sqlite`, before this went to the user — it does not; the
column and its constraint drop cleanly. The claim is removed from all three
locations; the no-CHECK decision (U1) stands unchanged on its other stated
grounds (the raw-SQL-error failure mode, and the four existing scheduling
columns' own precedent).

Branch: `m17-end-times-chores-and-defers`, off `main` at **v1.9.1**
(`58aae8d`, the M16 merge). Ships as `VERSION` **1.10.0** — a new stored field,
a new column, a wire-format change, and user-visible behaviour.

**This is the first milestone since M10 that touches the Go domain layer, the
schema, and the wire format**, and only the second ever to add a column. Read
§2 before §3: every claim the design rests on was re-verified against
`origin/main`, and two of them reverse decisions M15 recorded.

---

**The decisions, up front.**

1. **A dated task may carry a length, stored as `occurrence_minutes INTEGER`
   — a duration in whole minutes, `0 < n < 1440`. Not an end datetime.** This
   is the load-bearing choice of the milestone: a duration is a *single-field*
   invariant, so no partial write of `occurrence_date` can ever produce a row
   the server rejects, and the recurrence mint carries it **verbatim** with no
   offset arithmetic at all (§3.1, §3.5). **U1.**
2. **The `< 24 h` cap is enforced by the shape of the input, not by a check the
   user can trip.** The control is two times-of-day; the duration is
   `((end − start) + 1440) mod 1440`, so a value of 24 h or more is
   unrepresentable. The only rejectable case is `end == start` (§3.2). **U1.**
3. **The end-time control is two native `type="time"` inputs inside
   `WhenFields`' existing `AnchorRow`, revealed by an `add an end` micro-link**
   — the same affordance `add a time` already is — with a live line stating the
   resulting duration and naming the overnight case in words. Not a duration-chip
   picker (§3.3). **U2.**
4. **It lives behind `More…` only**, in the one `WhenFields` both the add form
   and the row's Dates panel already mount, so it is designed once for both call
   sites. **No control enters `AddTask`'s collapsed row on any tab** — M16's
   geometry is untouched (§3.3).
5. **The badge reads `On Mon 9 Mar, 2–3pm`** — the shared meridiem elided, `:00`
   dropped as today, and a `+1` suffix when the window crosses midnight. **A row
   with no end renders byte-identically to today** (§3.4). **U3.**
6. **Next's add form gains chore creation, reversing M15's U6** — `More…` offers
   the When control restricted to `No date` / `After I complete it`. U6's
   objection is resolved, not worked around: **a freshly created chore is seeded
   to today**, so it arrives live and un-greyed at its ordinary place in Next
   (§3.6). **U6-reopened.**
7. **`seededCompletionDate`'s `today + N` seed is deleted outright, in every
   host, with no flag.** "Every 14 days after I do it" means *due now, and the
   interval starts at the first completion* — a property of the domain, not of
   one surface (§3.6). **U4.**
8. **Next's add form gains a defer field**, behind `More…`, on **Next only**,
   reusing `DateField` + `deferError` unchanged, and naming the consequence at
   the point of choice (§3.7). **U5.**
9. **`queries.ts`, `routes.ts` and `ActionList.tsx` change by zero lines.**
   Membership, both sorts, the grey and the row markup are untouched: the new
   field is presentation plus storage (§3.8).

Scope facts, stated so they are not re-derived:

- **The Go↔TS port surface is one integer bound.** All end-time *arithmetic*
  (the wrap, the display) is client-only, in `dateLabel.ts`, which is
  deliberately not a port (`describeRule.ts`'s precedent). Go never renders and
  never computes an end. **Six port pairs before, six after**, with one new
  shared fixture table in the existing `dates` pair (§4.1, §4.2).
- **No index, no CHECK, no data migration.** `00006` is one `ADD COLUMN`. A
  CHECK is deliberately not used, matching the four existing scheduling
  columns: a bad value would then surface as a raw SQLite constraint error
  inside `Apply`'s single transaction — a 500 and a whole-batch rollback —
  instead of the clean, per-row rejection `validateChange` already exists to
  produce (§4.4).
- **`M-7` (capture latency) is not re-run.** `App.tsx`, `Capture.tsx`,
  `main.tsx`, `TabBar` and `GlobalKeys` are untouched; every changed client
  module is already inside a lazy chunk or under `ui/dates/`.
- **No scheduler, cron, server job, reminder or notification.** An end time is a
  stored string of the row; nothing reads a clock because of it.

---

## 1. What the user asked for

Three requests, bundled into one milestone by the user's own choice.

**A.** *A defer date field on Next's add form.* M15 cut a defer from the whole
add form ("a defer is an edit, never a create"); the user now wants it on Next
specifically.

**B.** *Recurring-task ("chore") creation on Next's add form* — which reopens
M15's **U6**, where chore creation from Next was declined.

**C.** *An optional end time on Scheduled's dated tasks, for both `On a date`
and `On a schedule`*, with the user's two explicit scope decisions: **same-day
only, "or at least, less than 24 hours"** (a deliberate allowance for a window
that crosses local midnight), and **it applies to repeats too** — "every Monday
2–3pm" must keep its end across mints.

---

## 2. What is already true — re-verified at `origin/main` (v1.9.1, `58aae8d`)

| Claim | Where | Verified |
| --- | --- | --- |
| **No duration or end-time concept exists anywhere.** `occurrence_date` is a single point | `migrations/00004_dates.sql`, `00005`; `domain/item.go`; `sync/types.ts` | **Yes.** `items` carries exactly four scheduling columns; `Item` exactly four `*string` fields; `WireItem` exactly four keys. `00004` added five (one since dropped), `00005` dropped `due_date`. There are **five** migrations, so M17's is `00006` — the first since M10 |
| **`items` is a `STRICT` table** | `migrations/00002_domain.sql` | **Yes.** So an INTEGER column accepts only INTEGER or NULL; a float would be a storage error, which is why the Go type must be `*int` and the decode hazard is named in §5 |
| **The four scheduling columns carry no CHECK, deliberately** | `internal/store/DOX.md`; `dates_test.go::TestDateColumnsHaveNoCheckConstraints` | **Yes** — the established precedent this milestone's column follows, for the reason in §4.4 |
| **`applyItem`, `ItemStore.Create`/`Update` and `scanItem` hand-write their column lists** | `sync_apply.go:152-179`, `items.go:55,82,203,296` | **Yes** — the recorded hazard class. Any column change edits `itemCols`, two INSERT arg lists, two UPDATE SET lists and `scanItem` in one change, or a merge silently drops the field (add) or 500s the whole batch (remove) |
| **`ValidateItemDates` takes four pointers** and its rule ⇒ anchor implication is one-directional | `domain/validate.go:57` | **Yes.** M10 took it from five to four *by deleting a slot*; `internal/domain/DOX.md` forbids restoring that slot as an ignored `_`. Adding a fifth parameter with a **new meaning** is a different change, and the compiler breaks all three call sites |
| Both DTO sets carry the four date fields as **explicit keys, `null` when unset**; sync and REST are separate sets | `api/sync.go:18-36`, `api/render.go:26`; `api/DOX.md` | **Yes.** A fifth field follows the same rule |
| `PATCH` decodes into `map[string]json.RawMessage`, and the date fields are validated against the **post-patch combination** via `datePatchTouched` + `effectivePtr` | `api/items.go:271-312,341-348` | **Yes.** `bindStringField` exists; there is **no** `bindIntField` |
| **`occurrence_date`'s only writers are four, and a test brace-bounds them** | `db/mutate.ts` (`mintOps`, `clarifyToNextAction`, `setWhen`, `addTask`); `mutateExportsNoSetRecurrence` | **Yes.** This is what makes a required field on `WhenValue` safe: `tsc -b` plus that test enumerate every site |
| **`mintOps` carries the defer date as an *offset*** — `deferOffset = diffDays(occDate, cur.defer_date)`, reapplied as `addDays(nextDate, -deferOffset)` | `db/mutate.ts:412-433` | **Yes** — the precedent the user pointed at. §3.5 records why M17 does **not** need it |
| **`nextOccurrence`'s completion branch runs only inside `mintOps`, on a completion** | `db/mutate.ts:398-408`; `domain/recurrence.ts` | **Yes.** `mintOps` is called from exactly one place, `setItemStatus(id,'done')`. Nothing computes "completion + N" at creation time |
| **`seededCompletionDate(today, after, unit)` is `today + after·unit` and exists only in `WhenFields.tsx`** | `ui/dates/WhenFields.tsx:219-228,239-241` | **Yes.** It is referenced once, to compute `effAnchorDate` when `mode === 'completion' && !anchorTouched`. It is a **UI seeding convention with no domain counterpart** — which is what makes §3.6 possible |
| `initialState` sets `anchorTouched: true` for **every** seeded value | `WhenFields.tsx:123,142,152` | **Yes.** So the `today + N` seed is reachable only when the row has no occurrence yet — i.e. when *creating* a chore, from either host. That is why §3.6 needs no flag |
| **A chore stays in Next**: `engageTab` step 6 is `occurrence_date !== null && !isChore(r)` → `'scheduled'`, else `'next'` | `db/queries.ts:168-185,109-111` | **Yes.** A completion-anchored repeat with an occurrence lands in **Next**, whatever the date. This is the fact that makes a chore added from Next actually stay in Next |
| **A future `defer_date` on a Next row is pure presentation** — `nextStartDay`/`notYet` grey the title span and rank the row last; membership never calls them | `db/queries.ts:113-139`; `ui/DOX.md` "The muted title" | **Yes.** So request A adds no domain behaviour: it is the presentation of a field the read layer already handles |
| **`notYet` is strict**: a start day *equal to* today has arrived | `queries.ts:125-128` | **Yes** — which is exactly why a chore seeded to **today** is not greyed (§3.6) |
| `WhenFields` is mounted in **four** places and the two outside clarify share `InlineDateEditor`; `AddTask` is the fourth | `ui/dates/InlineDateEditor.tsx`, `clarify/OrganizePanel.tsx`, `engage/AddTask.tsx`; `ui/DOX.md` | **Yes.** One component, so the end-time control is designed once and appears in the add form *and* the row's Dates panel |
| `WhenFields` re-emits its value from a mount-time effect; `sameWhen`/`seededWhen` in `whenSeed.ts` are the only reliable "did the user touch it" signal | `WhenFields.tsx:267-276`, `whenSeed.ts` | **Yes.** Both must learn the new field or an end-only edit writes nothing and an untouched Save clears an existing end (§5 E18/E19) |
| `AnchorRow` renders the time behind an `add a time` micro-link, `remove time` to clear, native inputs at `text-base` | `WhenFields.tsx:578-620` | **Yes** — the exact affordance §3.3 extends |
| `DateBadges` has **only two consumers** (the Engage row and the project row), takes `row: ItemRow`, and `formatOccurrence` is the one formatter | `ui/dates/DateBadges.tsx`, `dateLabel.ts`; `ui/DOX.md` | **Yes.** The minutes travel on the row, so **no consumer's props change** and `ActionList.tsx` changes by zero lines |
| The Engage meta line is 174/204/226 px synced, 122/152/174 px pending at 360/390/412 px, and a dated row's date **already truncates at 360 px** | `ui/DOX.md` (M-25/M-33 measurements) | **Yes.** This is the binding constraint on the badge format (§3.4) and why M-41 must re-measure |
| The primary (head) badge is `min-w-0 shrink truncate` — it truncates, it never disappears | `DateBadges.tsx:68` | **Yes.** A longer badge degrades by truncation, changes no class, and moves no element |
| `addTask` has **no** `deferDate` field, pinned by `addTaskNeverWritesADeferDate` | `db/mutate.ts:522-528`; `mutate.test.ts` | **Yes.** Request A reverses this pin (§6.9 X3) |
| `EngageAddTask.test.tsx`'s `noDeferFieldExistsAnywhereInTheAddForm` asserts no `Defer until`, no `Tomorrow`/`Next Monday` chip and no `#add-defer` on **all four tabs** | `EngageAddTask.test.tsx:254-267` | **Yes.** Request A reverses it for Next (§6.9 X4) |
| `moreOnScheduledOffersOnlyTheTwoDatedWhenModes` asserts **no `When mode` tablist** on Next, Waiting and Someday when expanded | `EngageAddTask.test.tsx:232-252` | **Yes.** Request B reverses it for Next (§6.9 X5) |
| `addTask` is already mode-blind and can store a chore | `mutate.test.ts::addTaskCanCreateAChoreEvenThoughTheFormDoesNot` | **Yes** — so B needs **no** `mutate.ts` change for the chore itself. That test's *name* becomes false and must be retargeted (§6.9 X6) |
| `WhenFields`' `modes` prop is a pure display filter, defaulting to all four | `WhenFields.tsx:40-45,232`; `restrictingModesChangesNoEmittedValue` | **Yes.** B is one prop value on an existing prop |
| `assertStorable` is `writeOp`'s first statement and checks only the fields *present* in `op.set` | `db/mutate.ts`; `web/DOX.md` | **Yes** — the right home for the new field's last-line-of-defence check (§4.7) |
| Dexie is at `db.version(4)`; `meta` needs no bump for a new key but a new **column** does | `db/schema.ts:143-161`; `web/DOX.md` | **Yes.** M17 is `db.version(5)`, `.stores()` byte-identical to v4 |
| Restore recovery re-enqueues a strictly-newer local row **at its existing HLC** | `db/applyRemote.ts` (`ApplyOpts`), `sync/loop.ts` | **Yes** — and it is field-blind, so it needs nothing (§5 E26) |

**The two conclusions that decide the milestone.**

1. **`seededCompletionDate` is a UI convention, not a domain rule.** The
   "N after completion" arithmetic lives only in `nextOccurrence`'s completion
   branch, which only ever runs inside `mintOps`, on a completion tap. A chore
   that has never been completed therefore has **no** derived due date, and
   seeding its first occurrence to **today** is not a workaround — it is the
   correct reading of "every 14 days *after I do it*". U6's stated objection
   ("it would arrive greyed at the bottom of Next") is thereby removed, because
   `notYet` is strict and today has arrived.
2. **A duration needs no cross-field agreement.** Everything hard about C — the
   `< 24 h` cap, the mint carry, the overnight wrap, the month-end clamp —
   either disappears or becomes a single integer bound once the stored fact is
   a length rather than a second datetime.

---

## 3. Decisions

### 3.1 The stored fact is a length, not an end — `occurrence_minutes` (**U1**)

`items` gains one nullable column:

```
occurrence_minutes INTEGER   -- whole minutes, 1..1439; NULL = no end
```

`domain.Item` gains `OccurrenceMinutes *int`. The wire key on **both** DTO sets
is `occurrence_minutes`, an explicit key, `null` when unset.

**Why a duration and not an end datetime.** This is the one decision everything
else in C follows from, so the reasoning is recorded in full.

- **A duration is a single-field invariant.** `1 <= n <= 1439` is checkable by
  looking at one column. An `occurrence_end` datetime would have to be *after*
  `occurrence_date` and *less than a day later* — a cross-field rule, in a
  system whose merge is explicitly **whole-row last-writer-wins with no
  cross-field awareness**. Four separate writers touch `occurrence_date`
  (`setWhen`, `addTask`, `clarifyToNextAction`, `mintOps`); any one of them that
  moved the start without recomputing the end would store `end < start`, which
  `validateChange` would reject `invalid` — and because `validateChange` runs
  *before* `deleted_at` is read, that row would also become **undeletable**.
  With a duration that failure mode does not exist: moving a start leaves a
  still-valid row that means "the same length, moved", which is also the better
  product behaviour.
- **The mint becomes trivial.** The user pointed at `mintOps`' defer-offset
  carry-forward as the precedent. It is the right precedent for the *problem*,
  and a duration **dissolves** it: the minted instance carries
  `occurrence_minutes` verbatim, in the same list as `rrule` and `sort_key`,
  with no `diffDays`, no re-anchoring, and no month-end case (§3.5).
- **There is a fact stored once.** This project's DOX repeatedly refuses a
  second copy of a fact with no rule for resolving a disagreement — no
  `recurrence_mode` column, no stored next action, one canonical datetime form.
  An end datetime that must agree with the start is precisely that pattern.
- **The end's *date* is never stored, and must not be.** A task starting 23:30
  Monday is a Monday row. Storing a second date would eventually tempt someone
  to sort or filter Scheduled by it, and membership deliberately reads nothing
  but `occurrence_date`.

**Rejected alternatives, so they are not re-proposed:**

- **`occurrence_end TEXT` (`YYYY-MM-DDTHH:MM`).** Symmetrical, sorts, needs no
  display arithmetic — and carries the cross-field invariant above. Rejected.
- **`occurrence_end_time TEXT` (`HH:MM`, time of day only).** Weaker
  cross-field rule (only `end != timeOfDay(start)`), but still one that a
  partial write of the start's *time* can trip, plus a new 5-character grammar
  to parse on both sides. Rejected.
- **An ISO-8601 duration string (`PT90M`).** Avoids the numeric-decode hazard
  below at the cost of a new grammar in the port pair. Not worth it for one
  integer.

**The cost this choice carries, named: one new whole-batch-400 surface.** A JSON
body with a non-integer `occurrence_minutes` (`90.5`, `"90"`, `1e400`) fails
`json.Unmarshal` into `*int` **before** any per-row path runs, so it is a
**400 for the whole batch** — stall mechanism 2 in `web/DOX.md`'s table, whose
blast radius is the entire outbox. It is the same mechanism `sort_key` already
has, and it is closed the same way:

- the client's only producer computes the value with **integer arithmetic on
  two-digit substrings** (`(h·60+m)` differences), so it cannot produce a
  fraction;
- `checkOccurrenceMinutes` is the single validation point and throws on
  anything that is not a whole number in range, returning the value to store;
- `assertStorable` re-asserts it in `writeOp` (§4.7), the same last-line-of-
  defence `sort_key`'s `finiteKey()` is.

A Go test documents the 400 executably (§6.4 P6) so nobody is surprised by it,
and a client test proves the client cannot reach it (§6.6 W3).

**The orphan rule (`occurrence_minutes` with no `occurrence_date`): the server
tolerates it; the client always clears both together. (**U8**)** This follows
the `series_id` precedent, not the `rrule` precedent, and deliberately so:
`rrule` *needs* an anchor to mint, so a rule without one is rejected; a length
is an **attribute of** an occurrence, like its time of day, so an orphan is
merely inert — and rejecting it would create exactly the undeletable-row class
this design exists to avoid. Concretely:

- `ValidateItemDates` checks **only** `1 <= n <= 1439`. It does **not** require
  an `occurrence_date`.
- `setWhen({kind:'none'})` clears `rrule`, `occurrence_date` **and**
  `occurrence_minutes`, so the client never leaves one behind.
- Every read guards on `occurrence_date !== null` first, so an orphan renders
  nothing and sorts nothing.

### 3.2 The boundary, stated precisely (**U1**)

**`0 < occurrence_minutes < 1440`** — that is, the integers `1 … 1439`
inclusive. Lower edge **exclusive of 0**; upper edge **exclusive of 1440**.
In words: *more than zero, and strictly less than 24 hours.*

Both sides of the port agree on exactly this predicate and nothing else:

| Side | Surface |
| --- | --- |
| Go | `domain.MaxOccurrenceMinutes = 1439`; `domain.ValidOccurrenceMinutes(n int) bool`; called from `ValidateItemDates` |
| TS | `MAX_OCCURRENCE_MINUTES = 1439`; `validOccurrenceMinutes(n)`; `checkOccurrenceMinutes(n)` (the canonical-returning, throwing variant — the same one-directional extra `validate.ts` already has over `validate.go`) |

Both live in the **existing `dates.go` ↔ `dates.ts` pair** and are asserted on
both sides against one new shared fixture, `occurrenceMinutesFixture`. Neither
addition imports `time` or `Date`, so the existing source-scan pins hold. **Six
port pairs before, six after.**

**Why 0 and 1440 are the right exclusions.**

- `1440` would be exactly 24 hours, which the user's own cap excludes ("less
  than 24 hours"), and it is also the value the UI's wrap arithmetic produces
  for `end == start`, which is a typo rather than a day-long task.
- `0` is not "no end" — `NULL` is. A zero-length event is not expressible in
  this model and nothing would render it.
- **Nothing above 1439 is representable from the UI at all.** The control is two
  times-of-day and the duration is `((end − start) + 1440) mod 1440`, whose
  range is `0 … 1439`. So the cap is a property of the input's shape, and the
  only case the user can actually produce that the bound rejects is
  `end == start` — handled at the control, in words, in §3.3.

Multi-day spanning is out of scope by the user's decision, and this bound is
what makes that structural rather than a policy.

### 3.3 The control: two time-of-day inputs behind `add an end` (**U2**, **U7**)

**Decision: extend `WhenFields`' existing `AnchorRow` with a second
`type="time"` input, revealed by an `add an end` micro-link, and a live line
stating the resulting duration.** Rendered:

```
On
[ 2026-03-09 ] [ 14:00 ] to [ 15:00 ]  remove end
1 hour
The day — and, if you want, the time — this happens.
```

**Why this and not a duration-chip picker.** Judged against the existing
controls' conventions, as this project's designs always are:

- **`WhenFields` already has exactly this affordance.** `add a time` reveals a
  native `type="time"`, `remove time` clears it. Extending the same pattern one
  step adds **no new control idiom** to the file. A 30 m / 1 h / 2 h / custom
  chip row would be a fifth idiom: `WhenFields` uses toggle buttons for
  *enumerations* (frequency, weekdays, ordinals, "Last day") and native inputs
  for every *quantity* (`Interval`, `After`, `Day of month`). A duration is a
  quantity.
- **"custom" needs a numeric input anyway**, so the chip row is a shortcut in
  front of the thing it was meant to replace.
- **The user's mental model is a calendar** — "2–3pm", not "a 60-minute thing".
  The badge format in §3.4 reads the same way.
- **The wraparound question the chips were meant to avoid does not arise**, and
  it does not arise *because* of §3.1: with a duration stored, the wrap is a
  pure display fact, computed once, in one client-only function.

**The rules of the control, each decided:**

1. **An end requires a start time.** `add an end` renders only when
   `anchorTime !== null`. `remove time` clears the end too. A `T00:00` (date-only)
   occurrence has no end — an "all-day" task ending at 3pm is meaningless here.
   *Fixed in v1.34.0 (was an accepted wart):* `initialState` used to map every
   stored `00:00` to `anchorTime = null`, so a midnight start given an end lost
   that end on the next reopen and save. Minutes are only written when a start
   time was chosen, so `T00:00` **with** minutes now seeds a `00:00` start and
   its end (a chore still never has one, U7); `T00:00` with null minutes stays
   "no time". A `00:00` start with **no** end still saves as a date only, and the
   control says so under the time ("A 00:00 start with no end is saved as a
   date only.").
2. **Seed: start + 60 minutes**, wrapped. `14:00` → `15:00`; `23:30` → `00:30`.
   One hour is the calendar-app default and the most common real window.
3. **Editing `Starts` shifts `Ends` by the same delta** (the duration is
   preserved), which is Google Calendar's behaviour and removes the whole class
   of accidental 23-hour windows created by moving a start past a fixed end.
   Editing `Ends` sets the duration, wrapping if it is at or before the start.
4. **The live duration line is the honest surface for the wrap**, and it is
   where `end == start` is reported:
   - normal: `1 hour` · `1 hour 30 minutes` · `45 minutes`
   - overnight: `45 minutes — ends 12:15am the next day`
   - equal: `An end must be after the start — no end will be saved.`, in
     `text-red-700`. **No new error plumbing**: `WhenFields` has no error
     surface by design (it degrades to a valid `WhenValue`, exactly as
     `buildRule` returns `null` for weekly-with-no-day), the words carry the
     meaning rather than the colour, and the only thing lost is the end the user
     has not finished typing. It is not a `role="alert"` because nothing failed
     — this is a live validity note at the control, not a rejected mutation.
5. **Offered in `On a date` and `On a schedule` only — never on a chore's
   anchor. (U7)** `AnchorRow` takes an `allowEnd` flag; `completion` mode passes
   `false`. A chore's anchor is a *due day*, not an appointment; its time of day
   is already near-vestigial (the mint carries it verbatim and nothing reads it);
   and offering it on Next's new chore form (§3.6) would put a third control on
   the form that milestone keeps minimal. Switching **into** `completion` mode
   drops the end; switching between `once` and `calendar` keeps it.
6. **Native inputs at `text-base` (16 px)** so Android does not zoom — the
   file's existing rule.

**Where the control lives — verified, not assumed.** `WhenFields` is one
component with four mounts; `InlineDateEditor` (the Engage row's and the project
row's Dates panel) and `AddTask` (Scheduled's `More…`, and now Next's) both
render it. **Designing it once in `WhenFields` gives both call sites the feature
with no second implementation**, which is the shared-component fact the request
asked to verify.

**Nothing enters any collapsed row.** M16 spent a whole milestone on
`AddTask`'s collapsed geometry; the end control is behind `More…` on every tab,
and the collapsed DOM is **byte-unchanged**. M16's own geometry cases
(`theCollapsedFormIsOneDeclaredRowOnNextWaitingAndSomeday`,
`theScheduledCollapsedFormIsTwoDeclaredRows`,
`theTitleInputIsNeverAFlexSiblingOfTheDateInput`, and the rest) must pass
**unmodified**.

### 3.4 The badge format (**U3**)

`formatOccurrence(occ, minutes?)` gains an optional second argument. **With no
minutes the output is byte-identical to today** — which is what keeps every
existing badge assertion in the suite green. A `T00:00` start with minutes is a
real midnight start (v1.34.0) and renders its window.

With an end:

| `occurrence_date` | minutes | badge (one-off) |
| --- | --- | --- |
| `…T14:00` | 60 | `On Mon 9 Mar, 2–3pm` |
| `…T09:00` | 90 | `On Mon 9 Mar, 9–10:30am` |
| `…T11:30` | 90 | `On Mon 9 Mar, 11:30am–1pm` |
| `…T12:00` | 30 | `On Mon 9 Mar, 12–12:30pm` |
| `…T23:30` | 45 | `On Mon 9 Mar, 11:30pm–12:15am+1` |
| `…T23:00` | 1439 | `On Mon 9 Mar, 11pm–10:59pm+1` |
| `…T00:00` | 60 | `On Mon 9 Mar, 12–1am` (v1.34.0; until then the end was ignored) |

A repeat's anchor badge is the same without the `On ` prefix, as today.

**The rules, in order:**

1. `:00` minutes are dropped on both endpoints — the existing formatter's rule.
2. **The start's meridiem is elided when the window does not cross midnight and
   both endpoints share it** (`2–3pm`, `9–10:30am`). The end always carries
   its own. This is the calendar-app convention and it saves two characters in
   the common case, which matters because of rule 4.
3. **A window that crosses midnight appends `+1`** and never elides the
   meridiem. Without it, `11pm–10:59pm` reads as ending before it starts. `+1`
   is the airline convention, costs two characters, and is unambiguous under a
   `< 24 h` cap.
4. **The separator is an en dash `–` (U+2013) with no spaces.** Non-ASCII
   punctuation is already in the badge vocabulary (`Repeating: N open — keep
   one`), and spaces around it would cost four characters on the one element
   that is width-critical.

**The width cost, measured against the recorded numbers and accepted.** The
head badge grows by roughly 2–6 characters (≈ 11–33 px at `text-xs`). The
Engage meta line is 174/204/226 px synced and 122/152/174 px pending at
360/390/412 px, and a dated row's date **already** truncates at 360 px (M-25's
recorded WARN). So:

- **a row with an end truncates its badge earlier than one without**, at 360 px
  and possibly at 390 px;
- it degrades by **truncation**, because the head badge is
  `min-w-0 shrink truncate` — it never disappears, never clips `+N`, and never
  drops a chip below its 44 px floor;
- **no class changes and no element moves**, so M-25 / M-30 / M-33 / M-36 hold
  exactly. M-41 re-measures and records the new truncation points (§7).

**No `sr-only` expansion of `+1` on the row.** `ROW_META` is
`overflow-hidden`, and an `sr-only` node inside it without a positioned
ancestor is the 468 px-page bug M11 fixed. The **editor's** duration line says
`the next day` in full words; the row is the glance, the panel is the truth —
the DOX's existing rule.

**All end-time arithmetic is client-only.** `endTimeOfDay(occ, minutes)` and
`durationLabel(minutes)` go in `ui/dates/dateLabel.ts`, which is **deliberately
not a port** (`describeRule.ts`'s precedent: Go never renders). Go gains no
minute arithmetic whatsoever — only the integer bound of §3.2.

### 3.5 The mint: carried verbatim, with no offset (**the user's question, answered**)

`mintOps` gains **one line** in its carry-forward list:

```
occurrence_minutes: validOccurrenceMinutes(cur.occurrence_minutes) ? cur.occurrence_minutes : null,
```

beside `rrule`, `series_id` and `sort_key`.

**This is deliberately *not* the defer-offset pattern, and that is the point.**
`deferOffset = diffDays(occDate, cur.defer_date)` exists because a defer date is
an *absolute day* that has to be re-expressed relative to a new occurrence. A
duration is already relative, so:

- no `diffDays`, no `addDays`, no re-anchoring;
- **no month-end case.** `BYMONTHDAY=31` running 31 Jan → 28 Feb → 31 Mar, and
  `AFTER=1;UNIT=MONTH` clamping 31 Jan → 28 Feb, both change the date only; the
  time of day is carried verbatim and the duration is carried verbatim, so
  "every Monday 2–3pm" is 2–3pm on every minted instance, forever;
- nothing new can go wrong in the two-devices-complete-the-same-instance race:
  both twins carry the same minutes.

The `validOccurrenceMinutes(...)` guard is **self-healing for a legacy or
foreign row**, exactly as the mint's `ellipsize(cur.title, MAX_TITLE_LEN)` is:
identity for every valid row, and a row that somehow holds an out-of-range value
mints a successor with no end rather than turning a completion into a thrown
error. Named so it is not "simplified" into a verbatim copy.

### 3.6 Chores from Next — U6 reopened, and the seeding fix (**U4**, **U6-reopened**)

**Decision: Next's `More…` offers the When control restricted to
`modes={['none','completion']}`, and `WhenFields` seeds a *fresh* completion-mode
anchor to today.**

This is M15's U6b, which the user declined then and asks for now. It becomes
correct — rather than merely permitted — because of the seeding fix.

**The seeding fix, and why it needs no flag (U4).** `seededCompletionDate` is
**deleted**, together with `effAnchorDate`'s completion branch. A completion-mode
anchor now seeds to `today`, in every host, unconditionally.

- **It is the right meaning of the rule.** "Water the plants every 14 days after
  I do it" says nothing about when the *first* watering is. The only thing that
  computes "N after completion" is `nextOccurrence`'s completion branch, and it
  runs only when something is completed. A task that has never been completed
  therefore has no derived due date, and the only honest first occurrence is
  *now*.
- **It resolves U6's objection instead of routing around it.** `notYet` is
  strict — a start day equal to today has arrived — so a chore created today
  renders **live and un-greyed**, at its ordinary `(created_at, id)` place in
  Next. The "did that work?" feeling U6 was avoiding does not occur.
- **A flag would make two surfaces disagree.** `initialState` marks
  `anchorTouched: true` for every seeded value, so the old seed was reachable
  only when *creating* a chore — from the add form **or** from the row's Dates
  panel on an undated task. The meaning is the same in both, so the seed must be
  the same in both. A `seedCompletionToday` prop would be a second definition of
  what the rule means, chosen by call site.
- **The "I just did it" flow is not lost, it is improved.** Previously you
  expressed it by leaving the `today + 14` seed alone. Now you create it due
  today and tick it off — one tap, which *also records the completion*, and the
  mint puts the next one 14 days out. The user still may set the date by hand.
- **Cost, named:** one existing test asserts the old seed explicitly
  (`completionModeWritesCanonicalRuleAndSeedsAnchor`, §6.9 X7). It changes, with
  every other assertion in it intact.

**The rest of Next's form.** Next's membership rule requires nothing, so there
is **no guard** and no rejection: `No date` (the default) creates an ordinary
Next task, exactly as today; `After I complete it` creates a chore with
`series_id` seeded from the new row's own id (`addTask`'s existing rule). Both
land in Next.

**`On a date` and `On a schedule` stay absent from Next**, and this is forced,
not chosen: verified against `engageTab`, both would produce
`occurrence_date !== null && !isChore(r)` → **Scheduled**, so the row would
leave the tab it was added from and break M15's binding invariant. This is
exactly the M15 §3.5 / §10 scope constraint the request asked me to verify, and
it stands unrevised.

**No end time on Next's form**, by §3.3 rule 5 — `completion` mode never offers
one.

### 3.7 A defer date on Next's add form (**U5**)

**Decision: Next's `More…` gains a `Defer until` field. Next only.**

- **It is presentation of an already-supported field**, verified in §2: M14
  treats a future `defer_date` on a Next row as a pure UI concern
  (`notYet`/`nextStartDay` grey the title span and rank the row last) and never
  moves it to another tab. No domain change, no query change.
- **Reuses `DateField` + `deferChoice` + `deferError` unchanged.** Chips
  `Tomorrow` / `Next Monday` / `Clear`, `min` = tomorrow, and
  `deferError(value, null, today)` run before `addTask` is called: a value of
  today or earlier shows `Defer to tomorrow or later.` in the form's existing
  `role="alert"`, keeps the typed text, and writes **nothing**. The seed is
  `null`, so any set value counts as changed. The rule stays device-side only,
  for the four reasons `web/DOX.md` records.
- **The consequence is named at the point of choice.** M15 cut "any 'this will
  land greyed at the bottom' warning" *because the form could not set a defer*.
  It can now, so when a defer is set the `More…` panel shows one muted line:
  `Starts <date> — it will sit at the bottom of Next until then.` No alert, no
  block. This is the honest version of M15's invariant: the row **is** in the
  tab, and the form says where to look. It is not a warning about a mistake; it
  is a description of a deliberate choice.
- **Next only** — not Scheduled, Waiting or Someday. On Scheduled a
  `defer` + `occurrence` row is legal but inert for placement (the DOX's
  standing rule), so the field would be pure noise; Waiting and Someday are out
  of scope by the user's own statement.
- `addTask` gains `deferDate?: string | null` on `NewTask`, validated with
  `parseDate` before the transaction opens. This **reverses**
  `addTaskNeverWritesADeferDate` and the `web/DOX.md` bullet behind it (§6.9 X3,
  §8).
- After a successful add the field resets to empty, and switching tab clears it
  — the existing tab-reset effect.

### 3.8 What does not change, verified rather than assumed

- **`db/queries.ts`: zero lines.** `occurrence_minutes` is read by nothing in
  the read layer: not `engageTab`, `isChore`, `nextStartDay`, `notYet`,
  `sortNext`, `sortScheduled`, `openInstancesOfSeries`, `duplicateSeriesIds`,
  `isDeferred` or `untaggedCount`. A row's tab, its order, and its grey are
  exactly what they were. Membership still reads no clock.
- **`routes.ts`: zero lines.** No new URL parameter, no new list value.
- **`ui/engage/ActionList.tsx`: zero lines.** Verified: `DateBadges` takes
  `row: ItemRow`, so the minutes arrive on the row and no consumer's props
  change; `AddTask` is `Engage.tsx`'s child, above `<ActionList>`. This answers
  the request's "verify whether this is even a real change" — it is not.
- **`ui/dates/describeRule.ts`: zero lines.** The grammar carries no time and no
  duration.
- **No new endpoint, route, status code, error shape, index, `KEYMAP` entry,
  Dexie index, undo variant or transaction site.** The 1 / 2 / 1 source-scan
  counts in `everyDateMutationGoesThroughWriteOp` must hold unmodified.
- **`ValidateItemDates` gains a fifth parameter with a new meaning.** This is
  **not** restoring the slot M10 deleted (`internal/domain/DOX.md` forbids
  that): the removed slot was `dueDate *string`, the new one is
  `occurrenceMinutes *int`, and the compiler breaks all three call sites, which
  is the property that makes an arity change safe here.

---

## 4. File by file — signatures, not code

### 4.1 `internal/domain/dates.go` — the bound (the port pair's only new surface)

```go
// MaxOccurrenceMinutes is the largest legal occurrence length: 1439 minutes,
// i.e. strictly less than 24 hours. Multi-day spans are out of the model.
const MaxOccurrenceMinutes = 1439

// ValidOccurrenceMinutes reports whether n is a legal occurrence length:
// 0 < n < 1440. NULL/absent is handled by the caller.
func ValidOccurrenceMinutes(n int) bool
```

No `time` import, no arithmetic, no rendering. `TestDatesPackageDoesNotImportTime`
holds unmodified.

### 4.2 `internal/domain/validate.go`

```go
func ValidateItemDates(deferDate, rrule, seriesID, occurrenceDate *string, occurrenceMinutes *int) error
```

One new clause, placed after the `occurrenceDate` clause:

- `occurrenceMinutes != nil && !ValidOccurrenceMinutes(*occurrenceMinutes)` →
  `%w: occurrence_minutes must be between 1 and 1439` wrapping `ErrValidation`.
- **No cross-field clause.** A length with no anchor is legal and inert (§3.1,
  U8).

Call sites the compiler will name: `store/sync_apply.go::validateChange`,
`api/items.go::createItem`, `api/items.go::patchItem`.

### 4.3 `internal/domain/item.go`

`Item` gains `OccurrenceMinutes *int`, documented beside the four `*string`
scheduling fields: *the occurrence's length in whole minutes, 1..1439; NULL
means no end; meaningless without `OccurrenceDate` and inert in that state.*

### 4.4 `internal/store/migrations/00006_occurrence_minutes.sql` — NEW

```sql
-- +goose Up
ALTER TABLE items ADD COLUMN occurrence_minutes INTEGER;  -- whole minutes, 1..1439
-- +goose Down
ALTER TABLE items DROP COLUMN occurrence_minutes;
```

- **One statement each way.** No index, no CHECK, **no data change** — the first
  purely additive migration since `00004`, and explicitly *not* `00005`'s class.
- **No CHECK, matching the four existing scheduling columns' own precedent.**
  A CHECK would let a bad value surface as a raw SQLite constraint error inside
  `Apply`'s single transaction — a 500 and a whole-batch rollback — which is
  the exact failure mode `validateChange` exists to replace with a clean,
  per-row rejection. `TestDateColumnsHaveNoCheckConstraints` gains this column.
  *(Verified directly against this project's actual driver,
  `modernc.org/sqlite`, before writing this: an earlier draft additionally
  claimed SQLite refuses `ALTER TABLE … DROP COLUMN` on a CHECK-constrained
  column. It does not — tested empirically, the column and its constraint
  drop cleanly. That claim was never load-bearing; the decision stands on the
  reason above alone.)*
- `ADD COLUMN` with an implicit NULL default leaves `server_seq`, `updated_at`,
  `created_at` and `deleted_at` untouched on every existing row, so **no device
  re-pulls its mirror** and a schema-only migration does not look like a change
  event.
- **Not a synced-table rebuild**, so no FK cascade. The anti-cascade row-count
  test (`items` **and** `item_contexts`, across Up **and** Down) applies.
- Every single-`goose.Down` test that targets an earlier schema uses
  `downTo(t, db, target)`; the new tests use `downTo(t, db, 5)`, and no existing
  `downTo` target changes.

### 4.5 `internal/store/items.go`, `internal/store/sync_apply.go`

The hand-written column lists — the recorded hazard class. **One change, all six
places:**

1. `itemCols` gains `occurrence_minutes` (after `occurrence_date`).
2. `ItemStore.Create`'s `INSERT`: one more `?` and one more arg.
3. `ItemStore.Update`'s `UPDATE … SET`: `occurrence_minutes = ?` and one more
   arg.
4. `scanItem`: one more `sql.NullInt64` and its `if …Valid` unwrap into `*int`.
5. `applyItem`'s `UPDATE … SET`: `occurrence_minutes=?` and one more arg.
6. `applyItem`'s `INSERT`: one more `?` and one more arg.

`ItemPatch` gains:

```go
OccurrenceMinutes      *int
ClearOccurrenceMinutes bool
```

with the same "clear wins" resolution as the other three clearable fields.
`ClearOccurrenceMinutes` exists for the same reason `ClearOccurrenceDate` does:
a state the UI can enter must be one it can leave. `ItemFilter` gains **nothing**
— the server never filters by date, series, mode or length.

`validateChange` passes `c.Item.OccurrenceMinutes` as the fifth argument.

### 4.6 `internal/api/` — the wire

- `syncItemRow` gains `OccurrenceMinutes *int \`json:"occurrence_minutes"\`` —
  an **explicit key, `null` when unset**, never omitted. Both mapping
  directions (`toSyncItemRow`, `fromSyncItemRow`) carry it.
- `itemDTO` (REST) gains the same key on the same terms. `projectDTO` and
  `syncProjectRow` gain **nothing** — dates are items only.
- `createItemRequest` gains `OccurrenceMinutes *int`.
- `patchItem`: a new `bindIntField(w, rm, field, dst **int) bool` beside
  `bindStringField` — a non-integer or non-null value is a **400**
  `occurrence_minutes must be an integer or null`, consistent with
  `bindStringField`'s 400. An explicit `null` sets
  `ClearOccurrenceMinutes = true`.
- `datePatchTouched`'s key list gains `occurrence_minutes`, so the post-patch
  combination is validated whenever it is present.
- `effectivePtr` needs an `int` twin (`effectiveIntPtr`) or a generic; either is
  fine, but it must follow the same clear-then-set-then-current order.
- **An out-of-range value is 422**, never 400 and never 500 — it decodes fine
  and fails `ValidateItemDates`.
- **No new route, status code or error shape.** Unknown keys stay
  accept-and-drop in both directions: **do not** add
  `DisallowUnknownFields`.

### 4.7 `web/src/` — the client

| File | Change |
| --- | --- |
| `sync/types.ts` | `WireItem` gains `occurrence_minutes: number \| null` — explicit key, never absent |
| `db/schema.ts` | **`db.version(5)`**, `.stores()` **byte-identical to v4** (no new index). Upgrade: `if (r.occurrence_minutes === undefined) r.occurrence_minutes = null` on every `items` row, and **nothing else** — no `updated_at`/`created_at`/`deleted_at`/`live`/`server_seq`, no outbox entry, no `ensureClock`/`writeOp`, `projects` untouched. `emptyRow('item')` gains `occurrence_minutes: null` |
| `domain/dates.ts` | `MAX_OCCURRENCE_MINUTES`, `validOccurrenceMinutes(n)`, `checkOccurrenceMinutes(n: number \| null): number \| null` (throws; returns the value to store). No `Date`, no `RegExp` beyond what is there |
| `db/mutate.ts` | `WhenValue`'s two dated shapes gain **required** `occurrenceMinutes: number \| null` (required, so `tsc -b` names every construction site — the discipline `internal/domain/DOX.md` praises about arity changes). `setWhen`: `none` clears all three fields; `once`/`repeat` write the minutes, validated by `checkOccurrenceMinutes` **before** the transaction opens. `NewTask` gains `deferDate?: string \| null`. `addTask` validates it with `parseDate` and the minutes with `checkOccurrenceMinutes`, both before the transaction. `mintOps` carries the minutes verbatim behind the `validOccurrenceMinutes` self-heal (§3.5). `clarifyToNextAction` carries them from its `WhenValue`. `assertStorable` asserts `occurrence_minutes` when present in `op.set`: `null`, or a whole number in `1..1439`. **No new transaction site, `clock.now()`, `meta.hlc` write or `upsertOutboxEntry` call** |
| `db/queries.ts` | **zero lines** |
| `routes.ts` | **zero lines** |
| `ui/dates/whenSeed.ts` | `seededWhen` reads `item.occurrence_minutes`; `sameWhen` compares it. Both are mandatory: without the first, an untouched Dates-panel Save **clears** an existing end (gap 5's defect class); without the second, an end-only change writes **nothing** |
| `ui/dates/dateLabel.ts` | `formatOccurrence(occ, minutes?)`; new `endTimeOfDay(occ, minutes): { time: string; nextDay: boolean }` and `durationLabel(minutes): string`. **TS-only, not a port** |
| `ui/dates/WhenFields.tsx` | `EditorState` gains `anchorEndTime: string \| null`. `seededCompletionDate` and `effAnchorDate`'s completion branch are **deleted** (§3.6). `AnchorRow` gains `endTime` / `onEndTime` / `allowEnd`, the `add an end` / `remove end` micro-links, the `to` separator, and the live duration line. The emitted `occurrenceMinutes` is `null` unless both times are set and differ |
| `ui/dates/InlineDateEditor.tsx` | **No change beyond what `WhenValue` forces.** It already seeds through `seededWhen` and gates on `sameWhen`, so the end time flows through it for free — this is the "design once for both call sites" payoff |
| `ui/clarify/OrganizePanel.tsx` | Only what `WhenValue`'s new required field forces (it already uses `seededWhen`/`sameWhen`) |
| `ui/engage/AddTask.tsx` | Next's `More…` gains `WhenFields modes={['none','completion']}` and a `DateField label="Defer until" inputId="add-defer"`; a `defer` state reset on tab change and after a successful add; `deferError` run before `addTask`; the muted `Starts <date> — …` line. `updateAnchorDate` **preserves** `occurrenceMinutes` when it rewrites the anchor's date. `defaultWhenFor` supplies `occurrenceMinutes: null`. **The collapsed DOM is byte-unchanged on every tab** |
| `ui/dates/DateBadges.tsx` | One call-site change: `formatOccurrence(row.occurrence_date, row.occurrence_minutes)`. No new badge, no reorder, no class change |

---

## 5. Edge cases, named

### The end time / duration

| # | Case | Decision |
| --- | --- | --- |
| E1 | `occurrence_minutes` set, `occurrence_date` null (orphan) | Server **accepts** (inert, `series_id` precedent, U8). Client never creates it: `setWhen({none})` clears all three. `DateBadges` guards on `occurrence_date !== null` first, so it renders nothing |
| E2 | `occurrence_minutes` set on a `T00:00` start | A real midnight start (v1.34.0): the badge shows its window (`12–1am`) and the control seeds `00:00` and the end. Before v1.34.0 it was ignored for display and dropped on the next save. The control never offers an end without a time, and `remove time` clears the end |
| E3 | `1439` / `1440` / `0` / `-1` / `1e9` | `1439` accepted (the maximum); every other value rejected — client throws with zero writes, server `invalid` per row (sync) or 422 (REST) |
| E4 | A non-integer on the wire (`90.5`, `"90"`, `1e400`) | **400 for the whole batch** — stall mechanism 2, named in §3.1, closed client-side by `checkOccurrenceMinutes` + `assertStorable`, documented executably by P6 and W3 |
| E5 | Window crosses local midnight (`23:30` + 45) | Stored as start + 45; no second date exists. Badge `11:30pm–12:15am+1`. The row is on its **start** day in Scheduled, and nothing changes at midnight |
| E6 | Window crosses a month or year end (`Dec 31 23:30` + 45) | Identical to E5. **The duration form has no month-end or year-end case at all** |
| E7 | A repeat mint | Minutes carried **verbatim**; `BYMONTHDAY=31`'s Jan→Feb→Mar walk and `AFTER=1;UNIT=MONTH`'s clamp both move the date only, so the window is identical on every instance |
| E8 | Legacy/foreign row with an out-of-range value, completed | `mintOps` self-heals: the successor gets `null` rather than throwing (the `ellipsize` precedent) |
| E9 | Two devices complete the same recurring instance offline | Two valid instances, **both carrying the same minutes** — the existing accepted degraded outcome, unchanged |
| E10 | A edits the end (60→90) while B completes the same instance | Whole-row LWW on the source; B's mint carries the value **B saw** (60). Accepted, exactly like the retag-vs-complete limit the user already accepted. Pinned by a convergence case |
| E11 | A pre-M17 client **pulls** a post-M17 row | No `occurrence_minutes` key → the old `formatOccurrence` never reads it → the badge renders exactly as before. **No `Due undefined` analogue** — strictly better than M10's case |
| E12 | A pre-M17 client **pushes** a row it holds | The key is absent, Go decodes `nil`, the column becomes NULL — **the end time is silently lost on that row**. This is the real compatibility cost of whole-row LWW and there is no way around it; the runbook's "relaunch every installed client" step is the mitigation. Same class: a pre-M17 `mintOps` mints a successor with no end |
| E13 | REST `PATCH {"occurrence_minutes": null}` / omitted | Clears / leaves untouched — the existing convention |
| E14 | REST `PATCH {"occurrence_date": null}` on a row with minutes | Clears the date only; the minutes survive as an inert orphan. Independent fields, U8 |
| E15 | REST `PATCH {"occurrence_minutes": 90}` on a dateless row | **200**, stored, inert. Not a 422 |
| E16 | `end == start` in the control | Live red line `An end must be after the start — no end will be saved.`; the emitted `occurrenceMinutes` is `null`; nothing is blocked and nothing else is lost |
| E17 | Editing `Starts` with an end present | `Ends` shifts by the same delta — the duration is preserved (§3.3 rule 3) |
| E18 | `remove time` with an end present | Both cleared; `occurrence_minutes: null` |
| E19 | Mode switch `once` ↔ `calendar` | Anchor **and end** kept (the end is part of the anchor's shape) |
| E20 | Mode switch into `completion` | End **dropped** (U7: a chore has no end) |
| E21 | Mode switch to `none` | Everything cleared, including the minutes |
| E22 | `sameWhen` blind to the minutes | Would make an end-only edit a no-op Save. **Must** compare it |
| E23 | `seededWhen` blind to the minutes | Would make an untouched Dates-panel Save **clear** the end. **Must** read it |
| E24 | `AddTask`'s collapsed Scheduled date input rewriting the anchor | Must **preserve** the minutes (and the time, as today) |
| E25 | `AddTask`'s `whenGen` remount | `WhenFields` re-seeds from `value`, which carries the minutes, so the end survives a tab switch back and a collapsed-date edit |
| E26 | `clarifyToNextAction` | Carries the minutes from its `WhenValue`; `tsc -b` names it |
| E27 | A row keeps its minutes when its rule is cleared (`setWhen once`) | Correct — a one-off can have an end |
| E28 | `undoComplete` after a mint | Tombstones what the mint wrote; nothing minutes-specific |
| E29 | Restore recovery (`reset` re-pull) | Field-blind: a strictly-newer local row is re-enqueued at its existing HLC with the minutes on it |
| E30 | Backup / restore across the migration | `00006` is additive and self-neutralising; the pre-migration snapshot fires (version 5 < 6) and a restored pre-M17 file gains the column NULL |
| E31 | Membership and sort | `occurrence_minutes` is read by **nothing** in `queries.ts`; pinned by the zero-lines source scan |

### Chores from Next (B)

| # | Case | Decision |
| --- | --- | --- |
| E32 | A chore created on Next today | `occurrence_date = <today>T00:00`, `notYet` false → **live, un-greyed**, in its ordinary `(created_at, id)` place in Next. The U6 objection, resolved |
| E33 | That chore completed the same day | `nextOccurrence` completion branch → `today + N`; minted into Next, **greyed** — correct, it is not due yet |
| E34 | Next's form left on `No date` | An ordinary undated Next task, exactly as today. **No guard**, because Next's rule requires nothing |
| E35 | Switching Next → Scheduled with a chore half-configured | The existing tab-reset effect replaces `when` with Scheduled's today one-off (M15's `switchingFromScheduledResetsTheWhenValue`, in the other direction) |
| E36 | A chore added under an active context filter | Inherits the contexts and is visible in the filtered list — the M15 invariant |
| E37 | `series_id` | The new item's own id — `addTask`'s existing rule, unchanged |
| E38 | A chore with a time of day | Allowed (`add a time` on the `Next due` anchor); **no end** (U7) |
| E39 | An existing undated task turned into a chore from the Dates panel | Seeds to today too — the same meaning, the same seed (U4) |

### A defer on Next's add form (A)

| # | Case | Decision |
| --- | --- | --- |
| E40 | A defer of today or earlier | `deferError` rejects inline (`Defer to tomorrow or later.`), the typed text is kept, **zero writes**. The seed is `null`, so any set value counts as changed |
| E41 | A defer set | The muted line `Starts <date> — it will sit at the bottom of Next until then.` renders; no alert, no block |
| E42 | A defer **and** a chore on the same add | Legal and inert-by-precedence: `nextStartDay` returns the defer when present, so the row is greyed and ranked by the defer. Existing behaviour, unchanged |
| E43 | After a successful add | The defer field resets to empty, like the who |
| E44 | Switching tab away from Next | The defer clears (the existing tab-reset effect) |
| E45 | Scheduled / Waiting / Someday | **No defer field**, collapsed or expanded |
| E46 | `addTask` with a malformed defer | `parseDate` throws before the transaction; zero writes, zero outbox entries, `meta.hlc` unmoved |

---

## 6. Test-case list

The implementer writes these; the architect reviews them against this list.

**Test idioms for M17.**

1. **Assert the DOM condition itself, never `waitFor(db)` then a synchronous
   read.** Dexie assertions come *after* the DOM condition holds. Three
   liveQuery→React races have reached `main`; `web/DOX.md` records the rule.
2. **Assert the tab a row landed in with the `tabOf` idiom**
   (`EngageMembership.test.tsx`) — never "it is not in the one other list I
   checked".
3. **Render through `<App>` at a URL for anything filter-dependent.**
4. **Pin every date-dependent case to its own day** with
   `vi.useFakeTimers({ toFake: ['Date'] })` + `setSystemTime`.
   `TODAY = 2026-06-15` (Mon), `T = 2026-06-16`, `Y = 2026-06-14`,
   `F = 2026-07-15`.
5. **Scope with `within()`** — the add form and an open row panel can both be on
   screen.
6. **Shared fixtures are edited on both sides or on neither.**
   `occurrenceMinutesFixture` must be mechanically identical in
   `internal/domain/dates_test.go` and `web/src/domain/dates.test.ts`.

### 6.1 The shared fixture

`occurrenceMinutesFixture` — rows `{ minutes, accept }`:

| minutes | accept |
| --- | --- |
| −1440 | false |
| −1 | false |
| 0 | **false** (the lower edge) |
| 1 | **true** (the lower edge) |
| 45 | true |
| 60 | true |
| 720 | true |
| 1439 | **true** (the upper edge) |
| 1440 | **false** (the upper edge — exactly 24 h) |
| 1441 | false |
| 100000 | false |

### 6.2 Go domain — `internal/domain/`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| D1 | `TestOccurrenceMinutesFixtureServerAgrees` | Drive `occurrenceMinutesFixture` through `ValidOccurrenceMinutes` | Every row's verdict matches `accept`. This is the byte-for-byte half of the port pair |
| D2 | `TestValidateItemDatesBoundsOccurrenceMinutes` | `ValidateItemDates` with a valid occurrence and each fixture row | `accept` rows nil; reject rows wrap `ErrValidation` and name `occurrence_minutes` |
| D3 | `TestValidateItemDatesAcceptsMinutesWithNoOccurrence` | `occurrenceMinutes = 60`, `occurrenceDate = nil`, no rule | **nil error.** U8's rule: a length with no anchor is inert, not invalid. This is the case whose rejection would make rows undeletable |
| D4 | `TestValidateItemDatesStillRequiresAnAnchorForARule` | unchanged | **Passes unmodified** — the fifth parameter changes no existing verdict |
| D5 | `TestValidateItemDatesTableAfterEndTimes` | The existing four-column accept/reject table, extended with a fifth column at `nil` | Every pre-existing row's verdict is **byte-identical**. A `nil` fifth argument must change nothing |
| D6 | `TestItemHasTheOccurrenceMinutesField` | Reflection over `domain.Item` | `OccurrenceMinutes` present, of type `*int`; `DueDate` still absent (the M10 pin, extended not replaced) |
| D7 | `TestDatesPackageDoesNotImportTime` | unchanged | **Passes unmodified** — the new bound imports nothing |

### 6.3 Go store — `internal/store/` (real temp-file SQLite)

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| S1 | `TestMigration00006Up` | Fresh DB at head | `items` has `occurrence_minutes`, type **INTEGER**, nullable, **no default**; `projects` does not; no column named `occurrence_end`, `duration`, or `occurrence_end_time` |
| S2 | `TestMigration00006AddsNoIndex` | index set at head vs after `downTo(…, 5)` | Identical |
| S3 | `TestOccurrenceMinutesHasNoCheckConstraint` | `sqlite_master` for `items` | No CHECK mentions `occurrence_minutes`. Extends `TestDateColumnsHaveNoCheckConstraints` — and it is what makes the Down possible |
| S4 | `TestMigration00006PreservesExistingRows` | Seed rows at schema 5, migrate Up | Every row's `created_at`, `updated_at`, `deleted_at`, `status`, `server_seq` **byte-identical**; `counters.server_seq` unmoved; `occurrence_minutes` NULL on every row |
| S5 | `TestMigration00006DoesNotCascade` | Seeded items + links, Up then `downTo(…, 5)` | `items` **and** `item_contexts` row counts unchanged in both directions |
| S6 | `TestMigration00006DownThenUpIsStable` | `downTo(…, 5)` then Up | Succeeds; the column is back and NULL on every row |
| S7 | `TestItemCreateAndUpdateRoundTripOccurrenceMinutes` | `Create` with 90; `Get`; `Update` to 1439; `Get` | Exact values through `scanItem`, both times. A missed `scanItem` binding silently drops the field — this is the guard |
| S8 | `TestItemPatchClearsOccurrenceMinutes` | `ClearOccurrenceMinutes: true` on a row with 90 | The column is NULL, `occurrence_date` / `rrule` / `series_id` **untouched**, one fresh `server_seq` |
| S9 | `TestApplyItemUpdatesEveryDateColumnIncludingMinutes` | `Apply` an update touching all **five** scheduling columns | **Nil error** (a returned error *is* the 500) and all five stored. Extends `TestApplyItemUpdatesEveryDateColumn`; do not weaken the nil-error assertion |
| S10 | `TestApplyRejectsAnOutOfRangeOccurrenceMinutes` | Push rows with `0`, `1440`, `-1` | Each `rejected: invalid`, **nil error**, nothing stored, every other row in the batch applied |
| S11 | `TestApplyAcceptsOccurrenceMinutesWithNoOccurrenceDate` | Push `{occurrence_minutes: 60, occurrence_date: null}` | `applied`, stored, nil error. U8 |
| S12 | `TestApplyAcceptsARowWithNoOccurrenceMinutesKey` | Push a row whose JSON omits the key (a pre-M17 client) | `applied`, the column NULL, every other column intact. E12's server half |
| S13 | `TestNoRowThatValidateChangePassesCanFailATableCheck` | unchanged | **Passes unmodified.** The new column has no CHECK, so the invariant is untouched |
| S14 | `TestApplyMintsNothingAndIsModeAgnostic` | unchanged, plus a minutes-bearing recurring instance | **Exactly one row** written. The store still mints nothing and reads no length |
| S15 | `TestItemFilterStillHasNoDateFields` | Reflection over `ItemFilter` | No `OccurrenceMinutes`, no length or duration field. The server never filters by it |
| S16 | `TestItemPatchHasTheMinutesClearFlag` | Reflection over `ItemPatch` | `OccurrenceMinutes` and `ClearOccurrenceMinutes` present; `DueDate`/`ClearDueDate` still absent |

### 6.4 Go API — `internal/api/`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| P1 | `TestSyncItemRowCarriesOccurrenceMinutes` | `GET /api/sync` for a row with 90 | The key is present with `90`; the project row has no such key |
| P2 | `TestOccurrenceMinutesIsAnExplicitNullNotAbsent` | A row with no end | `"occurrence_minutes": null` is **present** in both the sync row and the REST DTO. Extends `TestDateFieldsAreExplicitNullNotAbsent` |
| P3 | `TestSyncItemRowWithAnEndPostsBackAsDuplicate` | Take a GET row, POST it back unchanged | `duplicate`, **zero** server writes. Proves the round trip is lossless |
| P4 | `TestCreateItemAcceptsOccurrenceMinutes` | `POST /api/items` with a date and 90 | 201, the DTO carries 90 |
| P5 | `TestCreateItemRejectsAnOutOfRangeOccurrenceMinutes` | `0`, `1440` | **422** each, never 400, never 500 |
| P6 | `TestCreateItemRejectsANonIntegerOccurrenceMinutes` | `"90"`, `90.5` | **400** (`must be an integer or null`) — the decode boundary, stated executably |
| P7 | `TestPatchClearsOccurrenceMinutesOnExplicitNull` | `PATCH {"occurrence_minutes": null}` | Cleared; `occurrence_date`, `rrule`, `series_id` **untouched** |
| P8 | `TestPatchOmittingOccurrenceMinutesDoesNotClearIt` | `PATCH {"title": "x"}` on a row with 90 | Still 90 |
| P9 | `TestPatchAcceptsMinutesOnADatelessRow` | `PATCH {"occurrence_minutes": 90}` with no occurrence | **200**, stored, inert. U8's REST half |
| P10 | `TestPatchClearingTheOccurrenceLeavesTheMinutes` | `PATCH {"occurrence_date": null}` on a row with 90 | The date is NULL, the minutes survive. Independent fields (E14) |
| P11 | `TestPatchValidatesMinutesAgainstThePostPatchCombination` | `PATCH {"occurrence_minutes": 1440}` | 422 — `datePatchTouched` includes the new key |
| P12 | `TestSyncIgnoresAnUnknownKeyStill` | A row carrying `occurrence_end` (a field this design rejected) | `applied`, nothing stored, nil error. Accept-and-drop is unchanged; **no `DisallowUnknownFields`** |
| P13 | `TestGetSyncItemRowIsNotTheRESTDTO` | unchanged | **Passes unmodified** |
| P14 | `TestListItemsHasNoDurationQueryParams` | `?minutes=`, `?ends_before=` | Ignored, not an error |

### 6.5 Go convergence — multi-client, `internal/api/` (the mandatory layer)

New block at the end of `internal/api/end_time_convergence_test.go` (new file),
on the existing `fakeClient` rig. **Every case asserts `assertMirrorsAgree` and
both outboxes empty.**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C1 | `TestConvergeAnEndTimeRoundTripsBothWays` | A creates a dated task with 90 minutes and syncs; B pulls; B re-pushes | Both mirrors hold 90; the re-push is `duplicate` with **zero** server writes |
| C2 | `TestConvergeAMintCarriesTheOccurrenceMinutes` | A holds `FREQ=WEEKLY;BYDAY=MO` at `…T14:00` with 60 minutes; A completes it (the rig's `completeInstance`, which must carry the field) | **Exactly two** rows in the series; the successor's `occurrence_date` is the next Monday at `T14:00` and its `occurrence_minutes` is **60**; identical on both mirrors. The "every Monday 2–3pm" case |
| C3 | `TestConvergeACompletionModeMintCarriesTheOccurrenceMinutes` | `AFTER=14;UNIT=DAY` at `…T09:00` with 30 minutes, completed late | Successor at completion + 14 at `T09:00` with **30**. The asymmetry between the modes changes nothing about the length |
| C4 | `TestConvergeTwoDevicesCompleteTheSameRecurringTaskWithAnEnd` | **Mandatory.** A and B both complete the same minutes-bearing instance offline, then sync | **Two** valid instances, distinct ids, **both carrying the same `occurrence_minutes`**, no data loss, no lost tombstone, identical on both mirrors — the existing accepted degraded outcome, now pinned for the new field |
| C5 | `TestNoLostTombstoneWhenTheOtherDeviceEditsTheEndTime` | **Mandatory, both HLC orders.** A deletes the row; B changes its minutes 60→90 | Higher HLC wins in each direction: the tombstone wins when later (no resurrection); the edit wins when later (the row is live with 90). A tombstone is **ordered, not privileged** |
| C6 | `TestConvergeEndTimeEditVersusCompletionOfTheSameInstance` | **Both orders.** A sets 90; B completes and mints | Whole-row LWW on the source; **B's successor carries the value B saw (60)**. E10, the accepted limit, pinned rather than left to be discovered |
| C7 | `TestConvergeAStaleClientPushesARowWithNoMinutesKey` | B (simulating pre-M17) pushes its copy of a 90-minute row with the key omitted, at a strictly greater HLC | `applied`; the row ends with **no** end time. E12's accepted cost, stated executably so nobody believes it is preserved |
| C8 | `TestConvergeUndoDeleteOfARowWithAnEndTime` | Delete then `undoDelete` at a fresh, strictly greater HLC | The row is live again **with its 90 minutes intact** |
| C9 | `TestConvergeAnOrphanMinutesValueSurvivesAndIsNotRejected` | A clears the occurrence by SQL but leaves the minutes, then syncs | `applied`, no rejection, the row is **deletable** afterwards. U8's whole point |

**Must pass unmodified:** the entire `sync_convergence_test.go` (the M7 / M8 /
M9 / M13 / M15 blocks), the entire `recurrence_convergence_test.go`, the entire
`retire_due_date_convergence_test.go`, and `go test ./...`.

**`completeInstance` (the rig's server-side mirror of `mintOps`) must be kept
honest**: it gains the verbatim minutes carry and nothing else — no offset, no
recomputation. If it diverges from `mintOps`, C2–C4 pin the wrong thing.

### 6.6 The client port and write path

**`web/src/domain/dates.test.ts`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W1 | `occurrenceMinutesFixtureClientAgrees` | The shared fixture through `validOccurrenceMinutes` | Every verdict matches `accept`, **and the fixture table is mechanically identical to the Go one** |
| W2 | `checkOccurrenceMinutesReturnsTheValueToStore` | `60` → `60`; `null` → `null` | Returns, does not merely validate — the one-directional extra the TS side always has |
| W3 | `checkOccurrenceMinutesThrowsOnANonWholeNumber` | `90.5`, `NaN`, `Infinity`, `'60'` | Throws on each. **This is the guard that keeps the whole-batch 400 unreachable** |
| W4 | `datesPortStillHasNoDateOrHash` | Source scan | No `new Date`, `Date.now`, `toISOString`, `getTimezoneOffset`, `uuidv5`, `sha1` in `domain/dates.ts`. **Passes unmodified** |

**`web/src/db/mutate.test.ts`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W5 | `setWhenOnceWritesTheOccurrenceAndItsMinutes` | `{kind:'once', occurrenceDate:'2026-06-19T14:00', occurrenceMinutes:60}` | Both stored, `rrule` null, `series_id` unchanged, one transaction, one outbox entry |
| W6 | `setWhenRepeatWritesTheMinutesAndSeedsTheSeries` | A weekly rule with 90 | Rule, anchor, `series_id` and 90 stored |
| W7 | `setWhenNoneClearsTheMinutesToo` | `{kind:'none'}` on a row with rule + anchor + 90 | **All three** null; `series_id` kept as provenance. Without this the client creates U8's orphan |
| W8 | `setWhenThrowsOnAnOutOfRangeMinutesBeforeTheTransaction` | `0`, `1440`, `90.5` | Throws each time: **zero** mirror writes, **zero** outbox entries, `meta.hlc` unmoved, transaction spy **0** |
| W9 | `setWhenAcceptsANullMinutesOnADatedRow` | `{kind:'once', …, occurrenceMinutes:null}` on a row with 90 | The minutes become null — an end can be removed |
| W10 | `addTaskWritesAnEndTime` | `{when:{kind:'once', occurrenceDate:'2026-06-19T14:00', occurrenceMinutes:60}}` | Item created with both; one transaction |
| W11 | `addTaskWritesADeferDate` | `{status:'next_action', deferDate:'2026-06-16'}` | `defer_date` stored. **Replaces** `addTaskNeverWritesADeferDate` (X3) |
| W12 | `addTaskThrowsOnAMalformedDeferDateWithZeroWrites` | `'2026-06-31'`, `'tomorrow'` | Throws; zero items, zero outbox entries, `meta.hlc` unmoved |
| W13 | `addTaskCreatesAChoreSeededToToday` | `{when:{kind:'repeat', rrule:'AFTER=14;UNIT=DAY', occurrenceDate:`${TODAY}T00:00`, occurrenceMinutes:null}}` | Stored with that rule, `series_id === the returned id`, occurrence on **today**. Retargets `addTaskCanCreateAChoreEvenThoughTheFormDoesNot` (X6) |
| W14 | `theMintCarriesTheOccurrenceMinutesVerbatim` | Complete a weekly `…T14:00` row with 60 | The successor's minutes are **exactly 60** — not recomputed, not offset. Asserted in **both** modes |
| W15 | `theMintDropsAnOutOfRangeLegacyMinutesValue` | A seeded row with `occurrence_minutes: 1440`, completed | The completion **succeeds** and the successor's minutes are `null`. The `ellipsize` self-heal, applied to the new field |
| W16 | `theMintStillCarriesTheDeferOffsetAndTheMinutes` | A row with a defer **and** 60 minutes, across a catch-up jump | The defer keeps its whole-day offset **and** the minutes are verbatim — the two mechanisms are independent |
| W17 | `assertStorableRejectsABadOccurrenceMinutesOp` | `applyLocal` with `set: { occurrence_minutes: 1440 }`, and with `90.5` | Throws, and the **whole** transaction aborts: every row and `meta.hlc` unmoved |
| W18 | `everyDateMutationGoesThroughWriteOp` | The 1 / 2 / 1 source-scan counts | **Passes unmodified.** If they move, a second transaction site was opened |
| W19 | `mutateExportsNoSetRecurrence` | The brace-bounded `occurrence_date:` writers | Still **exactly four** (`mintOps`, `clarifyToNextAction`, `setWhen`, `addTask`) and no fifth. Extend it to count `occurrence_minutes:` writers as the **same four** |
| W20 | `aOneOffWithAnEndMintsNothingOnCompletion` | Complete a one-off with 60 minutes | `{mintedId: null, spawned: []}`, no second row; its undo tombstones nothing |

**`web/src/db/schema.test.ts`** (opened against a **real v4** database)

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W21 | `v5UpgradeBackfillsOccurrenceMinutesToNull` | Real v4 items rows | Every row has `occurrence_minutes === null`; `'occurrence_minutes' in row === true` |
| W22 | `v5UpgradeLeavesTheSyncColumnsUntouched` | items **and** projects | `updated_at`, `created_at`, `deleted_at`, `live`, `server_seq` byte-identical |
| W23 | `v5UpgradeLeavesTheOutboxByteIdentical` | The outbox around the upgrade | `seq` / `attempts` / `last_error` included; zero entries added or removed |
| W24 | `v5UpgradeStampsNoHlc` | `meta.hlc` around the upgrade | Unmoved; no `ensureClock`/`writeOp` call |
| W25 | `v5UpgradeTouchesProjectsNotAtAll` | projects rows | Byte-identical, no new key |
| W26 | `v5StoresIsByteIdenticalToV4` | The two `.stores()` literals | Equal — no new index |
| W27 | `emptyRowItemHasTheOccurrenceMinutesKey` | `emptyRow('item')` | `occurrence_minutes: null` present. Without it, a row first built from an op reintroduces an absent key after the upgrade cleaned the rest |
| W28 | `wireItemTypeHasOccurrenceMinutes` (`sync/types.test.ts`) | Source scan | `occurrence_minutes: number \| null` present; `due_date` still absent |

**`web/src/db/queries.test.ts`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W29 | `queriesNeverReadsTheOccurrenceMinutes` | Source scan of `db/queries.ts` | The string `occurrence_minutes` appears **zero** times. The "zero lines" claim, made executable |
| W30 | The whole M14 membership block | `engageTabTable`, `engageListsPartitionTheMirror`, `aRowsTabNeverChangesWithTheClock`, `waitingAlwaysWins`, `scheduledHoldsOnlyDatedCommitments`, `aChoreIsInNextAndNeverInScheduled`, `nextStartDayAndNotYetTable`, … | **Passes unmodified** |
| W31 | `aMinutesBearingRowIsInTheSameTabAsOneWithout` | Two identical rows, one with 60 minutes | Same tab, same relative sort position. The length is invisible to the read layer |

### 6.7 The formatter — `web/src/ui/dates/dateLabel.test.ts`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| Y1 | `formatOccurrenceIsUnchangedWithoutMinutes` | Every existing case, plus explicit `null` and `undefined` | **Byte-identical** to today's output. This is what keeps the suite's bare-time assertions green |
| Y2 | `formatOccurrenceRendersAMidnightStartWithMinutesAsAWindow` (v1.34.0; was `formatOccurrenceIgnoresMinutesOnAMidnightStart`) | `'2026-03-09T00:00'`, 60 | `'Mon 9 Mar, 12–1am'`; with null minutes still `'Mon 9 Mar'` |
| Y3 | `formatOccurrenceRendersARangeTable` | The §3.4 table, all seven rows | Exact strings: `Mon 9 Mar, 2–3pm`, `Mon 9 Mar, 9–10:30am`, `Mon 9 Mar, 11:30am–1pm`, `Mon 9 Mar, 12–12:30pm`, `Mon 9 Mar, 11:30pm–12:15am+1`, `Mon 9 Mar, 11pm–10:59pm+1` |
| Y4 | `theSharedMeridiemIsElidedOnlyWhenTheWindowDoesNotWrap` | `T14:00`+60 vs `T23:00`+1439 | The first elides (`2–3pm`); the second does **not** and carries `+1`. The rule that keeps `11pm–10:59pm` from reading backwards |
| Y5 | `theSeparatorIsAnEnDashWithNoSpaces` | Any range | The output contains `U+2013` and no `' - '`, `' – '` or `'to'`. Written as an escape, not a literal (the M15 lesson) |
| Y6 | `endTimeOfDayWrapsAtMidnight` | `('…T23:30', 45)` → `{time:'00:15', nextDay:true}`; `('…T14:00', 60)` → `{time:'15:00', nextDay:false}`; `('…T23:00', 60)` → `{time:'00:00', nextDay:true}` | Exact. The `00:00` boundary is the one that would be mis-flagged by a `>=`/`>` slip |
| Y7 | `durationLabelTable` | 1, 45, 60, 90, 120, 720, 1439 | `1 minute`, `45 minutes`, `1 hour`, `1 hour 30 minutes`, `2 hours`, `12 hours`, `23 hours 59 minutes` |
| Y8 | `dateLabelStillHasNoGoTwinObligation` | Source scan | `formatOccurrence`/`endTimeOfDay`/`durationLabel` exist only here, and `internal/domain/` contains no end-time arithmetic. The port surface is one integer bound |
| Y9 | `rowsAndInboxShareOneDateFormatter` | unchanged | **Passes unmodified** — `deferLabel` still routes through `formatOccurrence` with no minutes |

### 6.8 The components

**`web/src/ui/dates/WhenFields.test.tsx`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| N1 | `noEndControlUntilAStartTimeExists` | `On a date`, no time | No `add an end`, no `On end time` input. Add a time → `add an end` appears |
| N2 | `addAnEndSeedsOneHourLater` | Time `14:00`, click `add an end` | `On end time` reads `15:00`; the emitted `occurrenceMinutes` is **60** |
| N3 | `addAnEndWrapsItsSeedAtMidnight` | Time `23:30`, `add an end` | Seed `00:30`, emitted **60** |
| N4 | `editingTheEndSetsTheDuration` | `14:00` → end `15:30` | Emitted **90** |
| N5 | `editingTheEndBeforeTheStartWrapsToTheNextDay` | `23:30` → end `00:15` | Emitted **45**, and the duration line says `ends 12:15am the next day` |
| N6 | `editingTheStartShiftsTheEndAndKeepsTheDuration` | `14:00`–`15:00`, change the start to `16:00` | End reads `17:00`; emitted still **60**. The accidental-23-hour case, eliminated |
| N7 | `anEndEqualToTheStartEmitsNoEndAndSaysSo` | `14:00` → end `14:00` | Emitted `occurrenceMinutes: null`, the line reads `An end must be after the start — no end will be saved.`, and it is **not** a `role="alert"` |
| N8 | `removeEndClearsTheMinutes` | An end set, click `remove end` | Emitted `null`; the start time survives |
| N9 | `removeTimeClearsTheEndToo` | An end set, click `remove time` | Emitted anchor is `T00:00` and `occurrenceMinutes` is `null` |
| N10 | `theDurationLineReadsTheCurrentWindow` | 60, then 90, then 1439 | `1 hour`, `1 hour 30 minutes`, `23 hours 59 minutes` — live, without a Save |
| N11 | `theEndControlIsAbsentInCompletionMode` | `After I complete it`, add a time | **No** `add an end` and no end input, ever. U7 |
| N12 | `switchingBetweenOnceAndScheduleKeepsTheEnd` | `once` with 60 → `calendar` → back | Emitted `occurrenceMinutes` stays 60 across both switches |
| N13 | `switchingIntoCompletionModeDropsTheEnd` | `calendar` with 60 → `completion` | Emitted `occurrenceMinutes` is `null` |
| N14 | `aSeededEndIsShownOnMount` | `value = {kind:'repeat', rrule:'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', occurrenceDate:'2026-06-22T14:00', occurrenceMinutes:60}` | The end input reads `15:00` on the first render, and the mount-time re-emit carries 60 unchanged |
| N15 | `completionModeSeedsItsAnchorToTodayNotTodayPlusN` | `After I complete it`, `After` = 14, `Unit` = days | `Next due date` reads **`TODAY`**, and it does **not** move when `After` or `Unit` change. The U4 fix; this is the case that reverses the old seed |
| N16 | `restrictingModesChangesNoEmittedValue` | unchanged | **Passes unmodified** — `modes` is still a display filter only |
| N17 | `whenFieldsShowsAllFourModesByDefault` | unchanged | **Passes unmodified** |

**`web/src/ui/dates/DateBadges.test.tsx`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| N18 | `aRowWithNoEndRendersTheSameBadgeAsBefore` | Every existing badge case | **Byte-identical** text and class strings. The M10/M11/M14 badge pins hold |
| N19 | `aOneOffWithAnEndReadsOnDateAndTheRange` | `occurrence_date:'2026-03-09T14:00'`, minutes 60, `rrule: null` | `On Mon 9 Mar, 2–3pm`, in the **head** part, class prefix unchanged |
| N20 | `aRepeatWithAnEndReadsTheBareRange` | Same with a rule | `Mon 9 Mar, 2–3pm` (no `On `) beside `Repeats …`, and the ↻ marker still first in the head |
| N21 | `anOvernightWindowCarriesThePlusOne` | `…T23:30`, 45 | `On Mon 9 Mar, 11:30pm–12:15am+1`; **no `sr-only` node is added anywhere** inside the badge |
| N22 | `aPastRangeBadgeHasTheSameClassAsAFutureOne` | Two minutes-bearing rows, one past, one future | Class strings **byte-identical**. There is still no overdue styling |
| N23 | `anOrphanMinutesValueRendersNoBadge` | `occurrence_date: null`, minutes 60 | `DateBadges` renders no occurrence badge and does not throw |
| N24 | `aMidnightStartWithMinutesRendersItsWindow` (v1.34.0; was `aMidnightStartWithMinutesRendersDateOnly`) | `…T00:00`, 60 | `On Mon 9 Mar, 12–1am` |

**`web/src/ui/engage/EngageDates.test.tsx`** (the Dates panel — the second call
site, which must get the feature for free)

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| N25 | `theDatesPanelSetsAnEndTimeOnAnExistingRow` | Engage row, `⋯` → `Dates`, `On a date`, time `14:00`, `add an end` `15:30`, Save | The row's `occurrence_minutes` is **90**, its badge reads `On … 2–3:30pm`, one outbox entry, zero fetches |
| N26 | `anUntouchedDatesPanelSaveDoesNotClearAnExistingEnd` | A row with 60; open the panel, change **only** the defer date, Save | `occurrence_minutes` is **still 60**. This is gap 5's defect class for the new field — `seededWhen` must read it |
| N27 | `anEndOnlyChangeIsWritten` | A row with 60; open the panel, change only the end to 90, Save | `occurrence_minutes` is **90**. `sameWhen` must compare it, or this writes nothing |
| N28 | `theDatesPanelRemovesAnEndTime` | A row with 60; `remove end`, Save | `occurrence_minutes` is `null`, `occurrence_date` **unchanged** |
| N29 | `anUntouchedPanelDoesNotClearAnExistingSchedule` / `…AOneOff` | unchanged | **Pass unmodified** |

**`web/src/ui/engage/EngageAddTask.test.tsx`**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| N30 | `theCollapsedFormIsByteUnchangedOnEveryTab` | All four tabs, collapsed | Exactly one textbox, the submit, `More…`; no date input except on Scheduled; **no defer input, no When tablist, no end input**. M16's geometry is untouched |
| N31 | `moreOnNextOffersTheTwoChoreModesAndTheDeferField` | Next, expanded | A `When mode` tablist with exactly `No date` and `After I complete it`; `On a date` and `On a schedule` **absent from the DOM**; a `Defer until` label and `#add-defer`; the shared `Contexts` picker |
| N32 | `moreOnWaitingAndSomedayStillOfferNoWhenAndNoDefer` | Waiting, Someday, expanded | No `When mode` tablist, no date input, no `Defer until`, no `#add-defer`. Waiting still has its who field |
| N33 | `moreOnScheduledStillOffersOnlyTheTwoDatedModesAndNoDefer` | Scheduled, expanded | Tabs exactly `On a date`, `On a schedule`; no `Defer until`; no `#add-defer` |
| N34 | `addingAChoreOnNextLandsInNextUndatedGreyFree` | Next: title `Water the plants`, `More…`, `After I complete it`, `After` 14, submit | The row appears **in Next** (`tabOf === 'next'`); Dexie holds `{status:'next_action', rrule:'AFTER=14;UNIT=DAY', occurrence_date:`${TODAY}T00:00`, series_id: <the new id>}`; its title span does **not** carry `text-gray-500`; the row shows the ↻ marker. **This is the case that resolves U6** |
| N35 | `theChoreAnchorSeedsToTodayInTheAddForm` | Next, `After I complete it`, change `After` to 30 | The emitted/stored occurrence is still **today**, not today + 30 |
| N36 | `completingAFreshlyAddedChoreMintsTheNextOneGreyed` | N34's row, tick its checkbox | The source is `done`; one minted `next_action` with the **same `series_id`** at `TODAY + 14`, in **Next**, with `text-gray-500` on its title. The full chore loop from one form |
| N37 | `addingOnNextWithADeferLandsInNextGreyedAndSaysSo` | Next: title, `More…`, defer = `T`, submit | The row is in **Next**, greyed, sorted last; `defer_date === T`; and before submitting, the muted line `Starts … — it will sit at the bottom of Next until then.` was visible |
| N38 | `aTodayOrPastDeferIsRejectedInline` | Next: defer = `TODAY`, then `Y`, submit each time | `role="alert"` reads `Defer to tomorrow or later.`; `db.items.count() === 0`; zero outbox entries; the typed title kept |
| N39 | `theDeferFieldsEarliestPickIsTomorrow` | Next, expanded | The input's `min` is `T`; chips `Tomorrow`, `Next Monday`, `Clear` |
| N40 | `theDeferFieldResetsAfterAnAddAndOnATabSwitch` | Next: defer, add; then defer, switch to Someday and back | Empty both times; the second add has `defer_date: null` |
| N41 | `addingAnEndTimeOnScheduled` | Scheduled: title, `More…`, `On a date`, time `09:00`, `add an end` `10:30`, submit | `{occurrence_date:'2026-06-15T09:00', occurrence_minutes:90}`; the row is in Scheduled; its badge reads `On Mon 15 Jun, 9–10:30am` |
| N42 | `addingARepeatWithAnEndOnScheduled` | Scheduled: `On a schedule`, weekly Monday, anchor `2026-06-22T14:00`, end `15:00`, submit | `{rrule:'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', occurrence_date:'2026-06-22T14:00', occurrence_minutes:60, series_id:<the new id>}` |
| N43 | `theCollapsedDateEditDoesNotLoseTheEnd` | Scheduled: set a `14:00`–`15:00` window in `More…`, then change the **collapsed** date input | The created row keeps `occurrence_minutes: 60` and its `14:00` time; only the date moved. E24 |
| N44 | `switchingTabsClearsTheEndAndTheDefer` | Scheduled with an end → Next → back to Scheduled | The end is gone (the tab reset); adding now writes `occurrence_minutes: null` |
| N45 | `theAddFormStillIssuesZeroFetches` | Every new control exercised on every tab | `fetch` called **zero** times |
| N46 | `everyNewAddFormControlCarriesThe44pxFloor` | Next and Scheduled, expanded | Every new button and input carries `min-h-[2.75rem]` **except** the `add an end` / `remove end` / `More…` micro-links, which are the documented app-wide 16 px text-link pattern. Class-string assertions only — jsdom does no layout |

### 6.9 Existing tests that change

**Built by grepping the data shape, not from files I happened to open** — the
rule `web/DOX.md` records after M13, M14 and M16. The shapes swept, and the
commands:

```
grep -rln "occurrence_date\|defer_date\|FREQ=\|AFTER=\|occurrenceDate" web/src --include=*.test.ts --include=*.test.tsx
grep -rn "am'\|pm'\|, 2pm\|, 9am\|formatOccurrence\|On Mon\|On Tue\|On Wed\|On Thu\|On Fri\|On Sat\|On Sun" web/src --include=*.test.ts --include=*.test.tsx
grep -rn "getAllByRole('tab')\|findAllByRole('tab')\|'When mode'\|add-defer\|Defer until\|Next due\|Anchor time\|On time" web/src --include=*.test.tsx
grep -rn "occurrence_date\|ValidateItemDates\|itemCols\|table_info\|NumField" internal --include=*_test.go
```

| # | Test(s) | File | Change |
| --- | --- | --- | --- |
| X1 | `TestApplyItemUpdatesEveryDateColumn` | `store/dates_test.go` | **Extended, not loosened**, to five columns (S9). Keep the **nil-error** assertion — a returned error *is* the 500 |
| X2 | `TestItemUpdateWritesAllFourColumns`, `TestItemCreateRoundTripsDateColumns`, `TestItemUpdatePatchesEachDateColumn`, `TestItemUpdateClearFlags`, `TestDateColumnsHaveNoCheckConstraints`, `TestItemPatchHasNoDueDateFields`, `TestItemFilterHasNoDateFields`, `TestItemHasNoDueDateField` | `store/dates_test.go`, `domain/item_test.go` | **Extended** to include the fifth column / field. Every existing assertion intact; the "no due date" halves stay exactly as they are. Rename the "AllFour" test to name five |
| X3 | `addTaskNeverWritesADeferDate` | `db/mutate.test.ts` | **Reversed and retargeted** to `addTaskWritesTheDeferDateItWasGiven` (W11) plus `addTaskWritesNoDeferDateWhenNoneIsGiven`. Request A is the user's explicit reversal of M15's rule; the `web/DOX.md` bullet behind it is rewritten in §8 |
| X4 | `noDeferFieldExistsAnywhereInTheAddForm` | `engage/EngageAddTask.test.tsx` | **Reversed and retargeted** to `theDeferFieldExistsOnNextOnly` (N31 + N32 + N33): present on Next **expanded**, absent on Next **collapsed** and on all three other tabs in both states |
| X5 | `moreOnScheduledOffersOnlyTheTwoDatedWhenModes` | `engage/EngageAddTask.test.tsx` | **Split.** Its Scheduled half is unchanged (N33). Its second loop — "Next, Waiting and Someday expanded show no tablist" — narrows to **Waiting and Someday**, and Next gains N31 |
| X6 | `addTaskCanCreateAChoreEvenThoughTheFormDoesNot` | `db/mutate.test.ts` | **Retargeted** (name now false) to `addTaskCreatesAChoreSeededToToday` (W13). The entry point is still mode-blind; the form now uses it |
| X7 | `completionModeWritesCanonicalRuleAndSeedsAnchor` | `clarify/OrganizeDates.test.tsx` | **Changed**: `Next due date` now reads `localToday()`, not `addDays(localToday(), 14)`, and the stored occurrence is `${TODAY}T00:00`. Every other assertion in it — the canonical rule string — is **unmodified**. This is the one existing assertion U4 reverses |
| X8 | `theCollapsedFormOnNextIsTitleAndAddOnly`, `theCollapsedFormIsOneDeclaredRowOnNextWaitingAndSomeday`, `theScheduledCollapsedFormIsTwoDeclaredRows`, `theTitleInputIsNeverAFlexSiblingOfTheDateInput`, `everyAddFormControlCarriesThe44pxFloor`, `theTitleInputKeepsTheSixteenPixelFontFloor`, `noPartOfTheCollapsedFormUsesFlexWrap`, `theScheduledTitleIsFullWidthAndTheDateIsTheOneThatGivesWay`, `switchingIntoAndOutOfScheduledReusesTheSameTitleInput` | `engage/EngageAddTask.test.tsx` | **Verify unmodified.** All of M16's geometry cases assert the **collapsed** form, which is byte-unchanged. A failure here means a control leaked into the collapsed row — a defect, not a test to edit |
| X9 | `everyAccessibleNameInTheAddFormIsUnchanged` | `engage/EngageAddTask.test.tsx` | **Extended** with Next's new names (`Defer until`, `On end time`, the `When mode` tablist). Every existing name assertion intact |
| X10 | `findAllByRole('tab')` at `engage/Engage.test.tsx:101,113,123` | `engage/Engage.test.tsx` | **Verify unmodified** — and this is a **recorded live hazard**: `web/DOX.md` already flags that `AddTask` mounts a second `tablist` on Scheduled once `More…` is expanded; Next now does too. These three call sites are unscoped and exact-array. They pass only because nothing expands `More…`; if one ever does, scope with `within(filterBar)` and change nothing else |
| X11 | Unscoped `getByLabelText('On date')` at `EngageDates.test.tsx` and `EngageMembership.test.tsx` (three call sites) | — | **Verify unmodified** — the other recorded hazard: they are ambiguous the moment one renders the Scheduled tab. M17 adds no new `On date` label |
| X12 | Every bare-time badge assertion — `EngageMembership.test.tsx:221,355,387,659,703`, `EngageDates.test.tsx:85`, `Engage.test.tsx:246,257`, `EngageStatusMoves.test.tsx:80,252,389`, `EngageAddTask.test.tsx:363,384`, `DateBadges.test.tsx` (nine string literals) | — | **Verify unmodified.** None of those seeds carries `occurrence_minutes`, and Y1 guarantees a minutes-free row formats byte-identically. If any breaks, `formatOccurrence`'s no-minutes path changed — a defect |
| X13 | Every `WhenFields` mount — `dates/WhenFields.test.tsx`, `clarify/OrganizeDates.test.tsx`, `engage/EngageDates.test.tsx`, `engage/EngageMembership.test.tsx`, `project/ProjectDates.test.tsx`, `engage/EngageAddTask.test.tsx` | — | **Verify unmodified apart from X7.** The end control is absent until a start time exists, and `allowEnd` is false in completion mode. `EngageMembership.test.tsx`'s mode-switch case seeds a row that already has an occurrence, so `anchorTouched` is true and U4's seed change cannot reach it — verify that, do not assume it |
| X14 | Every `seedItem` call | `web/src/test/seed.ts` | **One line**: `occurrence_minutes: null` in the defaults. Without it every seeded row has the key **absent** rather than null, which is a different value from the mirror's and would make N23/N24-shaped guards lie |
| X15 | `noDueDateAnywhereInTheClient`, `mutateExportsNoSetRecurrence`, `everyMutationGoesThroughWriteOp`, `everyDateMutationGoesThroughWriteOp`, `genericMutateIsNotReachableFromTheUi`, `restoreOpFlagIsTheOnlyWayToClearDeletedAt`, `undoIsNeverARollback`, `validateIsSmallEnoughForTheCapturePath`, `recurrenceNotOnTheCapturePath`, `bothRowsUseTheSharedRowLayout`, `queriesExportsNoOverduePredicate`, `queriesNoLongerExportsShowFromDayOrIsUpcoming` | `mutate.test.ts`, `App.test.tsx`, `queries.test.ts` | **Verify unmodified** (W19 extends one assertion *inside* `mutateExportsNoSetRecurrence` rather than loosening it) |
| X16 | `TestNoDueDateAnywhereInGo`, `TestStatusCheckMatchesDomainValid`, `TestSqliteTextLenMatchesSqliteLength`, `TestNoRowThatValidateChangePassesCanFailATableCheck`, `TestDownToReachesTheRequestedVersion`, `TestMigration00004AddsNoIndex`, `TestMigration00004DownOrderIsNotLoadBearing`, the whole of `retire_due_date_test.go` | `internal/` | **Verify unmodified.** `00006` adds no CHECK, no index and no status, and every `downTo` target is unchanged |
| X17 | `internal/api/dates_test.go`'s `TestDateFieldsAreExplicitNullNotAbsent` | `internal/api/` | **Extended** to five keys (P2). Every existing key assertion intact |
| X18 | `TestSnapshotBeforeMigrationRunsWhenPending`, `TestSnapshotSkippedOnAFreshDatabase`, `TestSnapshotFailureAbortsOpenAndTheMigration`, `TestSnapshotDisabledSkipsEvenWhenPending`, `TestSnapshotSizeGuardSkipsALargeDatabase` | `internal/store/backup_test.go` | **Added at the test review — this row was missing from the sweep above.** Five `gooseVersionRaw(…) != 5` head-version literals become `!= 6`. Mechanical, and *not* a weakening: the assertion is still "the DB reached head", equally strict, against the new head; every surrounding assertion (the snapshot taken at v3, no `defer_date` in the snapshot, the skip and size-guard cases) is untouched. **Why it was missed, recorded because it will recur:** the sweep grepped the *field* shapes (`occurrence_date`, `ValidateItemDates`, `itemCols`, `table_info`, `NumField`) and a bare integer literal matches none of them. **A migration's data shape includes the head version number itself.** Add `grep -rn "gooseVersionRaw\|GetDBVersion" internal --include=*_test.go` to the sweep for any milestone that lands a migration. (`downTo(t, db, N)` targets are *not* affected — `downTo` loops to an absolute version, which is exactly why it exists; all eighteen existing call sites are unchanged.) A sibling of the same class, inside the swept set but not enumerated as a row: `sync/loop.test.ts`'s exact pushed-wire-row key set, which legitimately gains `occurrence_minutes` |

### 6.10 Must pass unmodified

- **Go:** `go test ./...`, including `sync_convergence_test.go`,
  `recurrence_convergence_test.go` and `retire_due_date_convergence_test.go` in
  full.
- **`db/queries.test.ts`: entire** — `queries.ts` changes by zero lines.
- **`routes.test.ts`: entire.**
- **`ui/engage/`:** `EngageRowMenu`, `EngageStatusMoves`, `EngageSafeCompletion`,
  `EngageEdit`, `EngageMembership`, `Engage` — `ActionList.tsx` is byte-unchanged.
- **`ui/project/`: entire**, including `ProjectDates.test.tsx`.
- **`ui/inbox/InboxDates.test.tsx`: entire** — `deferLabel` is untouched.
- **`UndoBar.test.tsx`, `useUndo`'s pins, `keys.test.ts`, `GlobalKeys.test.tsx`**
  — no `KEYMAP` change, no undo variant.
- **`theme.test.ts`** — the new red duration line uses `text-red-700` (already
  in use); no `text-gray-400`, no `dark:` variant.
- **The act() gate: zero `not wrapped in act` warnings.** Because several new
  cases assert the DOM after a write, **run the web suite ~25 times and report
  the tally** before declaring it green — `web/DOX.md` records that
  liveQuery→React races pass one run and redden `main`.

---

## 7. Manual / not automated

New checks, filed in `docs/operations.md` as **M-41 … M-44** (M-40 is M16's).

- **M-41 — the badge and the expanded form, measured.** M-25's/M-30's/M-33's/
  M-40's harness and font, against the real `gtdd` binary on a fresh database,
  at **360/390/412 px** (320 and 768 recorded, not blocking). Seed one row of
  each shape: undated, defer-only, one-off with no time, one-off with a time,
  one-off with a time **and an end**, weekly repeat with an end, overnight
  window, chore. **Record** the head badge's natural and rendered width per
  shape and width, and the expanded add-form height on Next and Scheduled.
  **FAIL** on any of: sideways overflow; a chip below its 44 px floor; `+N`
  clipped or wrapped; a visible meta-line item between 0 and 16 px; any closed
  row not 60 px (61 with the divider); the ↻ marker not exactly 16 px and first
  in the head; a `synced` word on Engage; **any element moving by more than
  0.5 px versus the same seed without an end** (the badge's *text* may
  truncate; nothing else may move); any M-25/M-30/M-33/M-36/M-40 collapsed-form
  FAIL line. **WARN and record, do not block:** the widths at which a range
  badge truncates — expected to be 360 px for every range and possibly 390 px
  for an overnight one, since a bare `2pm` date already truncates at 360 px.
- **M-42 — an end time end to end, on the phone, offline.** Airplane mode,
  installed PWA. Engage → Scheduled → `More…` → `On a date`, a time, `add an
  end`; confirm the duration line; add. Confirm the row's `9–10:30am` badge.
  Then `⋯` → `Dates` on an existing row: change only the defer and Save,
  confirm **the end survives**; reopen, change only the end, Save, confirm it
  is written. Make one overnight window (11:30pm → 12:15am) and confirm the
  badge's `+1` and the panel's `the next day`. Reconnect and confirm the
  desktop client shows the same window within one sync interval.
- **M-43 — two devices, both offline.** A sets a recurring "every Monday
  2–3pm"; B completes the current instance. Both go online. Confirm both settle
  on **one** open successor at 2–3pm on the next Monday, with an **empty outbox
  on each**. Then repeat with both devices completing the same instance and
  confirm two instances, both 2–3pm, and that deleting one is a one-action fix.
- **M-44 — the migration on the live deployment.** `gtdd backup` first, then the
  new image; confirm the pre-migration snapshot is logged, `/healthz` reports
  the new revision, and an installed client shows existing dated rows
  **unchanged** before it is relaunched. Then relaunch every installed client —
  a pre-M17 build that pushes a row will silently drop that row's end time
  (E12), so this step is not optional.
- **Not re-run: M-7 (capture latency).** `App.tsx`, `Capture.tsx`, `main.tsx`,
  `ItemList.tsx`, `TabBar` and `GlobalKeys` are untouched; every changed client
  module sits in an already-lazy chunk or under `ui/dates/`, and the
  first-commit pins must pass unmodified.

---

## 8. Build, commits and the DOX closeout

**Build:** `make build-web`, then `git add web/dist` (never `git add -u`), in
every commit that touches `web/src`. `VERSION` becomes **1.10.0**. `make test`
is the gate.

**Commit plan** — one logical unit each, GPG-signed, each green on its own:

1. `feat(domain): bound an occurrence's length in minutes` — `dates.go`,
   `validate.go`, `item.go`; D1–D7.
2. `feat(store): store an occurrence's length` — migration `00006`, `itemCols`,
   `ItemPatch`, `scanItem`, `applyItem`; S1–S16.
3. `feat(api): carry occurrence_minutes on both wire shapes` — `sync.go`,
   `render.go`, `items.go`, `bindIntField`; P1–P14.
4. `test(api): converge an end time across a mint and two devices` — C1–C9.
5. `feat(web): port the occurrence-length bound and bump the mirror to v5` —
   `domain/dates.ts`, `sync/types.ts`, `db/schema.ts`; W1–W4, W21–W28, X14.
6. `feat(web): one when value carries the occurrence's length` — `WhenValue`,
   `setWhen`, `addTask`, `mintOps`, `clarifyToNextAction`, `assertStorable`,
   `whenSeed.ts`; W5–W20, W29–W31, X3, X6.
7. `feat(ui): an end time on the when control` — `WhenFields`, `AnchorRow`,
   `dateLabel.ts`, `DateBadges`; N1–N29, Y1–Y9, X12, X13.
8. `feat(ui): a chore and a defer from Next's add form` — `AddTask.tsx`;
   N30–N46, X4, X5, X7, X9.
9. `chore: VERSION 1.10.0`, plus M-41…M-44 in `docs/operations.md` and the
   upgrade section for `00006`.

Commit 6 is the one that `tsc -b` will drive: making `occurrenceMinutes`
required on `WhenValue` breaks every construction site, and that is the point.

**Correction, recorded at the test review — the original claim here was wrong.**
This section first said *"commits 1–3 are each green alone because the new field
is additive and nullable everywhere"*. That is true of the **column** and false
of the **function**: `ValidateItemDates` gaining a required fifth parameter
breaks all three of its callers, in three different packages, in the same
instant. Verified by checking the commits out and building each:

```
acb11a1 (domain only)     go build ./... exit 1 — internal/store/sync_apply.go:620
bd5b4c9 (domain + store)  go build ./... exit 1 — internal/api/items.go:92
4b00f49 (domain + store + api)  go build ./... exit 0
```

**The deviation is blessed as necessary and disclosed, not a shortcut.** The
only ways to make the intermediate commits build are a variadic parameter, an
options struct, or a throwaway compatibility shim — and each of those destroys
the property §3.8 and §9 rely on, that *the compiler enumerates every call
site*, which is the entire safety argument for changing the arity at all.
Trading that for a green intermediate commit would be trading a real guarantee
for a cosmetic one. This is the same mechanism §8 already accepted one commit
later ("commit 6 is the one that `tsc -b` will drive … that is the point"),
arriving three commits earlier than this plan anticipated. The final state is
green, each of the three commits is a coherent logical unit, and `main` only
ever sees the merge. **The durable rule this leaves:** a commit plan may not
promise per-commit greenness across a change that alters an exported signature
used by more than one package — say so up front, or squash those commits.

**DOX delta** — the architect's closeout, after `make test` is green:

- **root `DOX.md`:** an M17 status paragraph (the first milestone since M10 to
  change the Go domain, the schema and the wire; the second migration; Dexie
  v5; `queries.ts`/`routes.ts`/`ActionList.tsx` at zero lines); the **"Dates,
  one-offs & recurrence"** feature entry gains the occurrence length and names
  `00006`; **"Manual verification"** gains M-41…M-44; the cut list gains §10.
  The M15 cut-list line *"a defer field on the add form, and any 'this will
  land greyed at the bottom' warning"* is **deleted and replaced** — M17
  reverses it for Next, and a stale cut list is worse than none.
- **`internal/domain/DOX.md`:** `Item` now carries **five** scheduling fields,
  with the length's semantics and the `0 < n < 1440` bound; `ValidateItemDates`
  is arity **five** and the new parameter is **not** the slot M10 deleted;
  `dates.go` owns the bound and **no** end-time arithmetic; the **why a
  duration and not an end datetime** paragraph (§3.1), because it is the
  decision a later milestone will want to reverse without knowing the cost; and
  the finding that **`nextOccurrence`'s completion branch runs only at
  completion, so a fresh chore is due now** (§3.6), which is what let U6 be
  reopened.
- **`internal/store/DOX.md`:** `00006` in the migration list (one `ADD COLUMN`,
  no index, **no CHECK — matching the four existing scheduling columns'
  precedent, and why a CHECK would let a bad value surface as a raw SQL error
  inside `Apply`'s transaction instead of `validateChange`'s clean rejection**);
  the five scheduling columns; `ItemPatch`'s **four** clear
  flags; the hand-written-column-list hazard restated with the new column; and
  that the store still reads no length, mints nothing and filters by nothing.
- **`internal/api/DOX.md`:** both DTO sets carry five scheduling fields as
  explicit nulls; the out-of-range 422 and the non-integer **400**, with the
  whole-batch blast radius named beside `sort_key`'s; `bindIntField`; an M17
  block naming the nine convergence cases and what each pins.
- **`web/DOX.md`:** "The Go ports" states that M17 added **no pair** — one
  integer bound in the existing `dates` pair, one new shared fixture, and all
  end-time arithmetic client-only in `dateLabel.ts` (`describeRule.ts`'s
  precedent); "Local writes" gains the `WhenValue` fifth field, `setWhen`'s
  three-field clear, `addTask`'s `deferDate` (**rewriting** the "It never writes
  `defer_date`" bullet), `mintOps`' verbatim carry **with the explicit contrast
  against the defer offset**, and `assertStorable`'s new non-text assertion;
  "Screen reads" states `queries.ts` at **zero lines** and that the length is
  invisible to membership and both sorts; the **Dexie schema** section becomes
  version 5 with its upgrade's prohibitions; "Current scope" gains M17's
  paragraph; the three "three ways a bad row stalls the outbox" rows gain
  `occurrence_minutes` under mechanism 2; **Work Guidance** gains the
  bare-time-badge grep to the data-shape sweep list; the Feature Map's "Dates,
  one-offs and recurrence (client surface)" gains the end time.
- **`web/src/ui/DOX.md`:** the **Date and When controls** section gains the end
  control (its five rules, the duration line, `allowEnd`, and that a chore
  never offers one), the new badge format with the `+1` rule and the no-`sr-only`
  reason, and the **today** seed for a fresh chore; the **Engage** section's add
  form gains Next's two chore modes and its defer field with the muted "sits at
  the bottom of Next" line, **and states that no control enters the collapsed
  row on any tab**; the one-line-row section records that a range badge
  truncates earlier at 360 px and that no element moves; Verification lists the
  new and changed cases.
- **Left unchanged, and why:** `cmd/gtdd/DOX.md` (no file under it changes; the
  pre-migration snapshot path already covers a new migration), `internal/auth/
  DOX.md`, `.gitea/DOX.md` and `.claude/agents/DOX.md` — no file under any of
  them changes.

---

## 9. What the implementer must not do

- **Do not store an end datetime, an end time-of-day, or a duration string.**
  One nullable INTEGER, `occurrence_minutes`. §3.1 is the whole argument.
- **Do not add a CHECK constraint** to the new column. It would make the Down
  impossible and put a 500 inside `Apply`'s single transaction.
- **Do not make the server require an `occurrence_date` for the minutes.** An
  orphan is inert; rejecting it makes rows undeletable (U8).
- **Do not add an index**, and do not change `.stores()` between v4 and v5.
- **Do not recompute the end in `mintOps`.** Carry the minutes verbatim behind
  the `validOccurrenceMinutes` self-heal, and do **not** copy the defer-offset
  pattern.
- **Do not put any new control in `AddTask`'s collapsed row on any tab.** M16
  was a whole milestone about that row.
- **Do not change `queries.ts`, `routes.ts`, `ActionList.tsx`, `describeRule.ts`
  or `rowLayout.ts`.** Not one line.
- **Do not make `occurrenceMinutes` optional on `WhenValue`.** Required is what
  makes `tsc -b` enumerate every construction site.
- **Do not let `sameWhen` or `seededWhen` ignore the new field** — one omission
  silently clears a user's end time on an unrelated Save.
- **Do not offer an end in completion mode**, and do not offer `On a date` or
  `On a schedule` on Next's add form (either would move the row to Scheduled).
- **Do not keep a `today + N` chore seed behind a flag.** Delete
  `seededCompletionDate`.
- **Do not add a `role="alert"` for `end == start`.** Nothing failed; the live
  duration line is the surface.
- **Do not add an `sr-only` node inside a badge** — `ROW_META` is
  `overflow-hidden`.
- **Do not open a second transaction site**, stamp an HLC outside `writeOp`, or
  move the 1 / 2 / 1 source-scan counts.
- **Do not add `DisallowUnknownFields`**, a `KEYMAP` entry, an undo variant, an
  endpoint, a route, a query parameter or a status value.
- **Do not edit an existing test beyond §6.9.** A failure outside that list is a
  defect to report, not a test to change.
- **Do not declare the web suite green on one run.** Repeat it ~25 times and
  report the tally.

---

## 10. Explicitly cut — not deferred by accident

- **Multi-day and all-day spanning events.** The `< 24 h` bound is structural,
  by the user's decision.
- **An `occurrence_end` / `occurrence_end_time` column**, and any second stored
  datetime for a task.
- **An end on a chore's anchor** (U7), and an end on a `T00:00` (date-only)
  occurrence.
- **A duration-chip picker** (30 m / 1 h / 2 h / custom), and any visible
  `Starts` / `Ends` relabelling of the existing time input.
- **Calendar-anchored repeat creation from Next** — it would land the row in
  Scheduled. M15 §3.5's constraint stands unrevised.
- **Any change to Waiting's or Someday's add forms.**
- **Any end-time control in a collapsed add row**, on any tab.
- **Sorting, filtering, grouping or a calendar view by the end** — Scheduled
  still sorts by `occurrence_date` alone, and the calendar view is still not
  built.
- **A conflict or overlap warning** between two dated tasks.
- **A time zone, an offset, or seconds** anywhere. Still no minute-resolution
  ticker, no reminder, no notification, no scheduler, no cron, no server job.
- **Any form of overdue** — still nothing.
- **A defer field on Scheduled, Waiting or Someday's add form.**
- **A `ClearSeriesID`**, a repair sweep over existing rows, and a client-side
  replica of any migration.
- **Keeping `due_date`-style compatibility for the end time** — a pre-M17
  client that pushes a row drops its end (E12); the answer is the runbook's
  relaunch step, not a wire shim.
- **Undo for an add**, Delete on Engage, and a status picker on the add form.

---

## 11. Summary for the approval gate

**What M17 does.**

1. **A dated task can have an end time.** Open `More…` (in the add form, or in
   any row's `⋯` → *Dates* panel — it is the same control), give it a time, tap
   `add an end`, and pick one. The row then reads `On Mon 9 Mar, 2–3pm` instead
   of `On Mon 9 Mar, 2pm`. It works on a one-off **and** on a repeat, and a
   repeating "every Monday 2–3pm" keeps its 2–3pm on every future instance.
2. **A window may cross midnight** (11:30pm→12:15am) as long as it is under 24
   hours. The row shows `11:30pm–12:15am+1`; the editor says `ends 12:15am the
   next day` in words.
3. **Next's add form can create a chore in one step** — `More…` → *After I
   complete it* → "14 days". The chore is **due today**, so it appears live in
   Next straight away; the 14-day countdown starts when you first tick it off.
   This reverses M15's decision, and it reverses it because the reason for that
   decision (a new chore would arrive greyed and look broken) no longer holds.
4. **Next's add form can set a defer date** — `More…` → *Defer until*, earliest
   tomorrow. The form tells you, before you add, that the task will sit greyed
   at the bottom of Next until then.
5. **Nothing else moves.** Which tab a task is in, the sort, the grey, the row
   layout, the filters, the URL, the keyboard and the collapsed add form are all
   untouched.

**Limits to know about:**

- **Under 24 hours only.** A two-day event is not expressible, by your own
  scope decision.
- **An end needs a start time.** A date-only task has no end. (A task starting
  at exactly midnight can have one since v1.34.0; without an end, a `00:00`
  start saves as a date only, and the control says so.)
- **A chore's anchor gets no end time.** A chore is work, not an appointment.
- **After the deploy, relaunch every installed client.** A device still running
  the old build will silently drop the end time from any row it pushes. This is
  the same class as M10's relaunch step and there is no way around whole-row
  last-writer-wins.
- **On a 360 px phone, a row with an end truncates its date badge earlier** than
  one without. It truncates — it never disappears, and no chip or `+N` is lost.
  M-41 measures exactly where.
- **If two devices race, the one that completes a repeat wins with the end time
  it could see.** Editing the end on one device while another completes the same
  instance leaves the successor with the old length. Same accepted limit as
  retagging during a completion.

**What it does not do.**

- No new endpoint, route, URL parameter, index, keyboard key or undo behaviour;
  no change to `queries.ts` at all.
- No reminders, notifications, alarms, overlap warnings, calendar view,
  time zones or seconds. Still no scheduler, cron or server job anywhere.
- No change to Waiting's or Someday's add forms.

**Decisions — all eight APPROVED as designed, none taken differently.**

- **U1 — store a *duration in minutes*, `0 < n < 1440`, not an end datetime.**
  *Recommended.* A length is a one-column fact: no partial write can make the
  row invalid, the recurrence mint carries it verbatim with no arithmetic, and
  there is no month-end or year-end case at all. **The boundary is exactly
  `1 … 1439` minutes** — more than zero, strictly under 24 hours — and it is
  unreachable from the UI in the first place, because two times-of-day cannot
  express 24 hours. *Rejected alternative:* an `occurrence_end` datetime, which
  must always agree with the start; four separate code paths write the start,
  and any one that forgot to move the end would store a row the server rejects
  — and a rejected row cannot be deleted either. *Accepted cost:* an integer
  field on the wire adds one more way a malformed JSON number could stall the
  push queue, the same way `sort_key` already can; it is closed by the same kind
  of one-line guard and documented by a test.
- **U2 — the control is two time boxes behind an `add an end` link, with a live
  line saying `1 hour` or `45 minutes — ends 12:15am the next day`.**
  *Recommended*, because `More…`'s date control **already** works exactly this
  way (`add a time` / `remove time`), so this adds no new kind of widget, and
  because "2–3pm" is how you described it. Editing the start moves the end with
  it, so you cannot accidentally create a 23-hour task. *Rejected alternative:*
  a 30 m / 1 h / 2 h / custom chip row — it avoids the wraparound question, but
  the wraparound question is already answered by U1, and "custom" needs a
  numeric box anyway, so it would be a fifth style of control in a panel that
  has four.
- **U3 — the badge reads `2–3pm`, with `+1` when it crosses midnight.**
  *Recommended.* The shared `pm` is dropped in the common case to save width on
  a phone, and `+1` appears only when the window wraps, because without it
  `11pm–10:59pm` reads backwards. *Rejected alternative:* always printing both
  meridiems (`2pm–3pm`) — two more characters on the one element that is already
  truncating at 360 px.
- **U4 — a freshly created chore is seeded to *today*, in every place, with no
  flag.** *Recommended.* "Every 14 days after I do it" says nothing about the
  first time, and the only code that computes "completion + 14" runs when you
  tick something off. So a chore you have never done is due now. *Rejected
  alternative:* a flag so only the add form seeds today — it would make the add
  form and the Dates panel disagree about what the same rule means. *Cost:* if
  you set up a chore you have **just** done, you now tick it off once instead of
  leaving a pre-filled future date — one tap, which also records that you did
  it.
- **U5 — the defer field goes on Next's add form only.** *Recommended*, and it
  is where you asked for it. On Scheduled a defer changes nothing about the row's
  placement, so it would be noise; Waiting and Someday are out of scope by your
  own statement. *Rejected alternative:* a defer on every tab.
- **U6-reopened — Next's add form offers `No date` / `After I complete it`.**
  *Recommended*, which reverses M15's U6. I verified the claim independently:
  the `today + N` seeding was a UI convention inside one component, not a
  domain rule, so seeding a new chore to today is legitimate — and it removes
  the exact objection U6 recorded. *Rejected alternative:* leave chore creation
  as two steps (add on Next, then `⋯` → *Dates*).
- **U7 — a chore's anchor never offers an end time.** *Recommended.* A chore's
  date is a "due again" day, not an appointment, and Next's form stays a title
  plus two optional things rather than three. *Rejected alternative:* offer it
  everywhere a time exists.
- **U8 — the server accepts a length with no date (inert), rather than
  rejecting it.** *Recommended.* A rejected row's *tombstone* is rejected too,
  so it can never be deleted; that is too high a price for a bookkeeping field.
  The client clears both together, so the state should never occur. This follows
  `series_id`, which is allowed to dangle for the same reason. *Rejected
  alternative:* reject it, as a rule without a date is rejected.

**Ships as `VERSION` 1.10.0** on branch `m17-end-times-chores-and-defers`, off
`main` at v1.9.1 (`58aae8d`).
