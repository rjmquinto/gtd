# M5 — Dates & recurrence (design + test plan)

Status: **implemented and closed out** (revision 3 as approved). `make test`
green — the Go suite plus 251 frontend tests across 29 files. Kept as the
milestone's design record; **the DOX tree is the living contract.**

**What changed between this design and the code**, recorded because §6's file
list is otherwise wrong:

- `useToday` lives in **`web/src/ui/dates/useToday.ts`**, not `web/src/db/`. It
  is a React hook, and `src/db/` owns the mirror and its read/write paths, not
  component state. §5.5 already placed it under `ui/dates/`; §6's list did not.
- `web/src/db/queries.ts` gained **`seriesOpenCounts()`** (a `Map<seriesId,
  count>`) because the duplicate badge renders "N open"; `duplicateSeriesIds()`
  is derived from it and keeps the signature this document specifies.
  `isDueToday` also ships, as §5.2 listed.
- `clarifyToNextAction` takes optional `deferDate` / `dueDate` / recurrence and
  writes them in the **one** existing transaction, per §5.6's "threads the
  panel's dates/rule into `clarifyToNextAction`". `clarifyDoNow` returns
  `{ mintedId }` instead of `void` so a do-now undo can tombstone what the mint
  created (§8.2's undo rule).
- `today` is a **required** parameter on `inboxQueue` and `engageList` rather
  than an optional one — the §5.2 rule that a query module never reads the
  clock, enforced by the type system. Undated rows behave exactly as at M4.
- **`web/src/ui/dates/InlineDateEditor.tsx`** is a sixth file in `ui/dates/`
  beyond §5.5's five: pure composition of `DateFields` + `RepeatFields` shared
  by the Engage `⋯` expander and the project action row, writing through the
  same `mutate.ts` entries.
- The Go fixtures gained a **`mode2Fixture`** (extracted so the TypeScript port
  can share it) and the canonical-integer rejection rows (`INTERVAL=01`,
  `BYMONTHDAY=+1`, `AFTER=014`) that the backend test review asked for.

**Two test-coverage gaps were open at closeout** (behaviour verified correct in
both languages; the tests do not yet pin it):

1. **No fixture row distinguishes the k = 0 lattice search from k = 1.** The row
   added for it (`FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15`, from
   `2026-03-20T09:00`) has an anchor *after* its month's lattice point, so the
   `cand > from` guard rejects k = 0's candidate and both forms return
   `2026-04-15T09:00`. Proven: 0 of the 29 `mode1Fixture` rows distinguish them.
   A row that does: same rule, from `2026-03-05T09:00`, today `2026-03-01`, want
   `2026-03-15T09:00` (k = 1 would give `2026-04-15T09:00`). Add it on **both**
   sides.
2. **`emptyItemRowHasFiveNullDateFields` was dropped.** `emptyRow('item', …)`
   does carry the five nulls, so the behaviour is right and the wire contract in
   §2.4 holds; only the named guard is missing.

**Revision 3 (user decision, pre-implementation): recurrence has TWO MODES**,
mimicking TickTick.

- **Mode 1 — calendar-anchored** ("the Xth day of every Y"). The schedule is
  fixed to the calendar and does not care when you actually completed. Missed
  occurrences are **skipped**: the next occurrence is the first scheduled one on
  or after local today. Grammar covers "first day of the month", "last day of the
  month", "2nd Tuesday of the month", "last Friday of the month", "every
  Tuesday", "October 14 every two years".
- **Mode 2 — completion-anchored** ("X days/weeks/months since I last finished
  it"). The next occurrence is **completion date + interval**, full stop. No
  calendar lattice, no weekday set, no roll-forward. "Every 14 days" completed 2
  days late is next due 14 days from that late completion, not 12.

Revision 3 also restores grammar that revision 2 excluded — **YEARLY, ordinal
weekday (`2TU`, `-1FR`), `BYMONTH`, and negative day-of-month (`-1`)** — all of
it **only** for mode 1.

Revisions 1 and 2 stand where not contradicted: dates are civil `YYYY-MM-DD`
TEXT; `occurrence_date` is a `YYYY-MM-DDTHH:MM` local wall-clock datetime with no
zone; there is **no scheduler, no cron and no server job**; the mint id is a plain
UUIDv7 (no `uuidv5`, no namespace, no SHA-1); the double-complete race yields two
flagged rows the user resolves in one tap; and the rule is one canonical string
parsed strictly.

Everything M3 bought stays bought — **icon tap → caret in the capture field
under 500 ms** is still the binding constraint. `internal/domain` gains real M5
content and stays free of DB and HTTP imports.

---

## 1. Decisions (each one, and why)

| Question | Decision | Tradeoff taken |
| --- | --- | --- |
| **Recurrence modes** | **Two, and they are genuinely different functions, not one function with a flag.** *Calendar-anchored* is a lattice you land on; *completion-anchored* is a stopwatch you restart. | Both are real GTD patterns and neither simulates the other. "Rent, 1st of the month" must not drift when you pay late; "descale the kettle every 6 weeks" must not fire twice in a week because you were late once. One mode would force the user to fake the other. |
| **How is the mode encoded?** | **In the `rrule` string itself. Mode 1 rules begin `FREQ=`; mode 2 rules begin `AFTER=`.** The first token disambiguates, and `ParseRule` branches on it before reading anything else. **No `recurrence_mode` column.** | A mode column would be a **sixth** column carrying a fact already derivable from `rrule` — two sources of truth for one thing, with no rule for resolving them when a hand-written REST call or a client bug makes them disagree. It would also add a field to both DTO sets, the mirror, the validator and the upgrade, for zero query benefit: nothing filters by mode. |
| **Mode 1 grammar** | `FREQ=<DAILY\|WEEKLY\|MONTHLY\|YEARLY>;INTERVAL=<n>` plus a per-frequency qualifier. Canonical key order is fixed: `FREQ, INTERVAL, BYMONTH, BYDAY, BYMONTHDAY`. | Shaped like RFC 5545 so it is readable in a DB dump, but it is **our** subset and is parsed strictly — not a general iCalendar parser. |
| **Mode 1 catch-up** | **Roll forward.** The next occurrence is the earliest lattice point **strictly after `from`** whose **date is on or after local today**. Missed occurrences are skipped, never replayed. | This is the decision the user already made; revision 3 scopes it to mode 1, where it is the only sane reading of "the 1st of every month". Cost: the mint reads "now" — fine, it runs on a **completion tap**, a user action, not a timer. |
| **Mode 1, completed early** | **Step exactly once.** No special case is needed: when `from ≥ today` the "strictly after `from`" clause dominates and the "on or after `today`" clause is free. | `today` is a **floor**, never a magnet. The alternative ("do not advance") leaves the series with a `done` head and nothing open — a silent stall. |
| **Mode 2 grammar** | `AFTER=<n>;UNIT=<DAY\|WEEK\|MONTH>`, `n` in `1..366`. Two tokens, nothing else. | The coordinator floated `FROM=COMPLETION` as a third token; it is dropped because it is a **constant** — every rule of this shape is completion-anchored, so storing it invites a second canonical form that omits it. The distinct first token already carries the mode. |
| **Mode 2 arithmetic** | `next = completionDate + interval`, where `completionDate` is the **device's local calendar day at the moment of the completion tap**. `today` is not a floor here; it is the sole date input. `MONTH` clamps the day (`31 Jan + 1 month = 28 Feb`). | Inherently anchored to when you finished — that is the whole feature. |
| **Does the mode-2 completion date come from `completed_at`?** | **No.** `completed_at` is an **HLC** (UTC milliseconds plus a logical counter). Deriving a calendar day from it is off by a day near midnight for anyone not on UTC. Mode 2 uses `localToday()`, the same local-components read every date filter uses. | Named because reaching for `completed_at` is the obvious wrong move. |
| **Mode 2 and the month-end ratchet** | **It ratchets, by design.** `AFTER=1;UNIT=MONTH` completed 31 Jan → 28 Feb; completed 28 Feb → 28 Mar. Mode 1's anchor is preserved (31 Jan → 28 Feb → **31 Mar**); mode 2's is not. | These look inconsistent and are not: mode 2 **re-anchors on the completion every cycle by definition**, so there is no anchor to preserve. A reader will notice, so it is stated rather than left to be discovered as a bug. |
| **Time of day** | **Always carried verbatim from the completed instance's `occurrence_date`, in BOTH modes.** Never sampled from the wall clock, never derived from the rule. | A chore ticked off at 23:47 must not become a 23:47 commitment. One rule for both modes and no branch. |
| **`occurrence_date` semantics** | Same column, same format, **different meaning per mode.** Mode 1: a **lattice point** of the calendar rule — editing it shifts the series' phase. Mode 2: **the derived next-due datetime** (previous completion + interval) — editing it moves only this instance and is forgotten at the next completion. | One column, because both are "when is this instance scheduled" and every consumer (sort, display, the guard) treats them identically. The difference is authorship, not shape. |
| **Does `NextOccurrence` keep one signature?** | **Yes:** `NextOccurrence(r Rule, from DateTime, today Date) (DateTime, error)`, branching internally on `r.Mode`. In mode 1 `today` is a floor and `from` is the lattice anchor; in mode 2 `today` **is** the completion date and `from` supplies **only the time of day**. | One call site in `mintOps`, one fixture table shape, one port. The parameter meanings are documented at the function, which is the honest place for them. |
| **Is `next > from` still an invariant?** | **Mode 1 only.** Mode 2 completed early legitimately returns a datetime **earlier** than `from` (occurrence next year, completed today, `AFTER=3;UNIT=DAY` → three days from now). Mode 2's invariant is `next.Date() > today`. | Stated explicitly because revision 2 asserted the stronger invariant globally, and a test that keeps asserting it would fail correct mode-2 behaviour. |
| **Mint id** | **Plain client-minted `uuidv7()`**, both modes. No `uuidv5`, no namespace constant, no SHA-1 anywhere in the codebase. | Revision 2's decision, unchanged. **Upside worth restating:** a deliberately deleted instance can never be resurrected by another device's offline mint, because that mint produces a different id. |
| **The soft guard against double-advance** | **Suppress the mint when the series already has another open instance scheduled on or after today.** `openInstancesOfSeries(seriesId, onOrAfter: today)` — live rows in the series, status not `done`/`trash`, `occurrence_date` date part `>= today`, excluding the row being completed. **Applies to both modes.** | **Changed from revision 2**, which compared against the *completed instance's* occurrence. That breaks for a mode-2 early completion, where the new occurrence is legitimately **earlier** than the completed one. Comparing against **today** asks the right question — "does a future open instance already exist?" — and works identically in both modes. A stale overdue instance (occurrence in the past) still does not block, so a forgotten occurrence cannot silently stall the series. |
| **The duplicate flag** | **A different predicate on purpose: more than one open instance in the series, regardless of date.** Every member badges amber "Repeating: N open — keep one". | The guard asks "do I need to mint?"; the flag asks "does this series have more open work than it should?". The flag is deliberately broader: a missed occurrence sitting beside a current one is **also** surfaced, and for a recurring commitment that is a signal worth seeing, not a false positive. |
| **The double-complete race** | **Accepted. Two rows, both valid, badged, one tap to resolve.** No new table, no new `Kind`, no coordination round-trip, no server change. | The user's stance: divergence is rare and one device is expected to have synced before the other is touched. **Mode 2 nuance:** because the time of day is *carried*, not sampled, two devices completing on the **same local day** produce **byte-identical** `occurrence_date`s; only completions on **different local days** produce twins a day or more apart. Either way it is one series with two open instances. |
| **Recurrence on projects?** | **No. Items only.** No `rrule`, `series_id`, `occurrence_date`, `defer_date` or `due_date` on `projects`. | A project's deadline is its next action's `due_date`. Dates on `projects` would spread the overdue query across two tables for no M5 payoff. |
| **`defer_date` / `due_date` type** | `TEXT`, `YYYY-MM-DD`, nullable, local calendar day. **No time.** | Both are compared against "today". A time on them would demand a minute-resolution ticker to keep the badges honest — a scheduler by another name. |
| **`occurrence_date` type** | `TEXT`, `YYYY-MM-DDTHH:MM`, nullable. Local wall time, **no zone offset, no seconds**. Single canonical form: a date-only chore stores `T00:00`; `ParseDateTime` **rejects a bare `YYYY-MM-DD`**. | A recurring meeting is "2 pm wherever I am"; an offset reintroduces the ambiguity the date-only choice removed. One form, because `"2026-03-09" < "2026-03-09T00:00"` under byte compare — two forms would interleave *coincidentally* correctly today and break the first time anyone touches a sort. |
| **Canonical-only parsing** | `ParseRule` accepts **only** the exact canonical form for both grammars and rejects every variant: lowercase, reordered keys, whitespace, implicit defaults, mixed grammars (`FREQ=…;UNIT=DAY`). | A lenient parser plus a canonical serializer lets two devices store byte-different strings for the same semantics; per-entity LWW then flaps between them forever with no visible cause. The only producer is our own UI, which serializes through `Rule.String()`. |
| **Does the time make something overdue?** | **No. Overdue is `due_date` only, date-only, against local today.** An occurrence at 14:00 is not overdue at 14:01. | Minute-resolution overdue needs a minute-resolution ticker. `occurrence_date`'s time surfaces in **sort order within a day** and in **row display**, nowhere else. |
| **Does the derived leader change?** | **No. `ActionLess`, `LeadingNextAction` and `IsStalled` are byte-for-byte unchanged. A deferred action is still an eligible leader.** | Making the leader depend on `today` makes it depend on timezone and on the current minute — repealing the derived-`min` invariant M4 rests on. Engage computes the leader first and applies the deferred filter **after**, exactly as it already does for the context filter. |
| **A midnight job?** | **None.** But `liveQuery` alone is not enough: it re-fires on data change, and an app left open across local midnight has none. A pure `useToday()` hook (a `setTimeout` to next local midnight + a `visibilitychange` listener) bumps React state. | It writes nothing, stamps no HLC, touches no Dexie table and issues no fetch. A render trigger, not a scheduler. |
| **A "Today"/tickler screen?** | **No new screen, no new tab, no new route.** A **fourth Engage list tab: `scheduled`.** | One value in an existing enum, in the URL for free, no lazy chunk, no `TabBar` change. |
| **Overdue surfacing** | **Sort bump + per-row badge**, plus an overdue count in the Engage header. **No tab badge.** | `web/src/ui/DOX.md` forbids `TabBar` importing Dexie or `queries.ts`, and a count badge needs exactly that. That rule is load-bearing for the boot budget. |
| **The clarify defer branch** | **A modifier on `n`, not a third option.** The organize panel gains **Defer until**, **Due** and **Repeat** (with the mode toggle). Panel-local keys `d` / `u` / `r`. No new L1 or L2 verb. | The decision tree does not grow a level. Supersedes M4's "the defer branch means only → next_action or → someday". |
| **New SQL index?** | **None.** | Nothing server-side queries by date, series or mode: no scheduler, no server job, and REST is the dev console. Consequence: **00004's Down has no ordering constraint** (unlike 00003, whose partial index had to be dropped first). |
| **New Dexie index?** | **One: `series_id` on `items`.** | The guard runs on the **write path** and cannot be a full-table scan. IndexedDB does not index `null`, so the index holds **only recurring rows** — here the null trap works in our favour, and it is asserted so nobody "fixes" it into a scan. |
| **Human-readable rule text** | **TypeScript-only, in `ui/dates/describeRule.ts`. Deliberately NOT part of the Go↔TS port.** | Go never renders a rule. Only the **machine grammar** is fixture-shared, so the two languages cannot disagree about *behaviour* while remaining free to word things differently. |
| **Go↔TS port count** | **Two file pairs**: `dates.{go,ts}` and `recurrence.{go,ts}`. | `dates` owns the civil date/datetime types and is used independently by `queries.ts`; `recurrence` owns both grammars and both next-occurrence branches. `web/DOX.md`'s port table goes from three rows to five. |
| **`web/src/sync/` DOX boundary** | **No.** The ports land in `web/src/domain/`, and `src/sync/` is **completely untouched by M5**. | M4 recorded the trigger as "if the loop outgrows one file". It did not. |
| **`web/src/domain/` DOX boundary** | **Still no.** Four pure files under one contract (port parity), stated once in `web/DOX.md` beside the identical HLC rule. | New revisit trigger recorded: **if `src/domain/` gains a non-port module, it earns a doc.** |

---

## 2. Schema

### 2.1 Migration `internal/store/migrations/00004_dates.sql`

**Five `ADD COLUMN`s on `items` — confirmed unchanged by revision 3.** Two modes
add no column: the mode lives in the `rrule` string's first token (§1). **No
table rebuild, no index, no CHECK constraints.** A rebuild would need
`DROP TABLE items`, and with the fixed `foreign_keys=ON` pragma that
cascade-**deletes** every `item_contexts` row — hard deletes, no tombstones,
invisible to every other device forever.

```sql
-- +goose Up
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN defer_date TEXT;       -- YYYY-MM-DD, local day
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN due_date TEXT;         -- YYYY-MM-DD, local day
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN rrule TEXT;            -- canonical; FREQ=… or AFTER=…
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN series_id TEXT;        -- UUIDv7 of the series root
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items ADD COLUMN occurrence_date TEXT;  -- YYYY-MM-DDTHH:MM, local wall time
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN occurrence_date;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN series_id;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN rrule;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN due_date;
-- +goose StatementEnd
-- +goose StatementBegin
ALTER TABLE items DROP COLUMN defer_date;
-- +goose StatementEnd
```

- **No `recurrence_mode` column** — see §1. The mode is a property of the rule,
  and a duplicate of it in a column is a second source of truth with no
  resolution rule.
- **No CHECK constraints**, consistent with 00003: `domain.ValidateItemDates` is
  the enforcement (via `validateChange` on the sync path, via `../api` on REST).
  `internal/store/DOX.md` already says a CHECK must never be what catches a bad
  row, and no CHECK keeps Down as five plain `DROP COLUMN`s.
- **No index, therefore no Down ordering constraint** — unlike 00003, whose
  `idx_items_project_next` had to be dropped before `sort_key`. Say so in the
  file's comment so nobody "fixes" the order later.
- **`series_id` has no `REFERENCES` clause and is excluded from `checkParents`**,
  for the same reason as `source_item_id`: it may point at a row in the same
  batch or at nothing, and a `missing_parent` rejection would wedge a whole
  completion over a bookkeeping field.
- **The migration must not touch `server_seq` or `updated_at` on any row.**
  `ADD COLUMN` with an implicit NULL default does not — that is precisely why it
  is used. A migration that bumped `server_seq` would make every device re-pull
  its entire mirror on the next sync.

### 2.2 `occurrence_date`, per mode

Same column, same `YYYY-MM-DDTHH:MM` form, same comparisons, same sort, same
display. Only the **authorship** differs:

| | Mode 1 — calendar (`FREQ=…`) | Mode 2 — completion (`AFTER=…`) |
| --- | --- | --- |
| What it is | A **lattice point** of the rule | The **derived next-due** datetime |
| Who sets it | The user picks the phase; the mint lands on the next lattice point | The mint computes it as `completionDate + interval` |
| Editing it | Shifts the **whole series' phase** — every future occurrence moves | Moves **only this instance**; the next completion recomputes from scratch |
| Required? | Yes when `rrule` is set (a lattice needs a phase) | Yes when `rrule` is set (the UI seeds it to `today + interval`) |
| Time of day | Carried verbatim to the next instance | Carried verbatim to the next instance |

### 2.3 Dexie `db.version(3)` — `web/src/db/schema.ts`

**One new index: `series_id` on `items`.** Every v2 key is carried forward —
removing a key from a version drops that index.

```
items:         'id, live, status, [live+status], project_id,
                [live+project_id], [live+status+project_id], series_id'
projects:      'id, live, status, [live+status]'
contexts:      'id, live, name'
item_contexts: 'id, live, item_id, context_id, [item_id+context_id],
                [live+item_id], [live+context_id]'
outbox:        '++seq, kind, id, [kind+id]'
meta:          'key'
```

`series_id` backs `openInstancesOfSeries()` — the soft guard on the write path
and the duplicate flag on the read path. **IndexedDB does not index `null`, so
this index contains only recurring items.** That is the desired behaviour and is
asserted, so nobody later "fixes" the null trap into a scan.

The upgrade backfills, and does nothing else:

```ts
.upgrade(async (tx) => {
  await tx.table('items').toCollection().modify((r) => {
    if (r.defer_date === undefined) r.defer_date = null
    if (r.due_date === undefined) r.due_date = null
    if (r.rrule === undefined) r.rrule = null
    if (r.series_id === undefined) r.series_id = null
    if (r.occurrence_date === undefined) r.occurrence_date = null
  })
})
```

**Same prohibitions as v2, restated because this is the most dangerous code in
the client.** The v3 upgrade MUST NOT change any row's `updated_at`,
`created_at`, `deleted_at`, `live` or `server_seq`; MUST NOT add, remove or
modify any `outbox` entry; MUST NOT call `ensureClock()`, `writeOp()` or anything
in `mutate.ts`. If it stamped an HLC and enqueued, every device would push its
entire mirror on upgrade and the last device to upgrade would win LWW on every
row in the database. It is a schema fix, not a mutation. `projects` is **not**
touched.

`emptyRow('item', id)` gains the same five `null` defaults. **No new `meta` key.**

### 2.4 Wire and DTO changes

`internal/api/sync.go` — `syncItemRow` gains, in both directions:

```go
DeferDate      *string `json:"defer_date"`       // YYYY-MM-DD
DueDate        *string `json:"due_date"`         // YYYY-MM-DD
RRule          *string `json:"rrule"`            // FREQ=… (mode 1) or AFTER=… (mode 2)
SeriesID       *string `json:"series_id"`
OccurrenceDate *string `json:"occurrence_date"`  // YYYY-MM-DDTHH:MM, local wall time
```

`internal/api/render.go` — `itemDTO` gains the identical five. `syncProjectRow`
and `projectDTO` gain **nothing**. REST DTOs still omit `deleted_at`; the guard
`TestGetSyncItemRowIsNotTheRESTDTO` still holds.

`web/src/sync/types.ts` — `WireItem` gains the five as `string | null`.
`WireProject` unchanged. **All five are always explicit keys, `null` when unset**
— never omitted — so the client never has to distinguish absent from null.

**Mixed-version behaviour, stated so nobody "fixes" it:** a v2 client re-pushing
a row it pulled preserves the unknown keys verbatim (the mirror stores the whole
wire object). A row that genuinely lacks the keys decodes to Go `nil`. That only
happens when the old client's HLC is newer, i.e. the user really did edit it
there, so losing the schedule is the honest per-entity LWW outcome. **No
special-casing.**

---

## 3. `internal/domain`

Still **no database and no HTTP imports**. `dates.go` and `recurrence.go`
deliberately do **not** import `time`.

### 3.1 `internal/domain/dates.go` (new) — civil date and civil datetime

```go
// Date is a local calendar day, YYYY-MM-DD. No time, no timezone, no offset.
// Arithmetic is hand-rolled over (y, m, d) integers so web/src/domain/dates.ts
// can be a byte-identical port; time.Time is deliberately NOT used.
type Date string

// DateTime is a local WALL-CLOCK date and time, YYYY-MM-DDTHH:MM. No zone
// offset, no seconds. Fixed width, so byte order == chronological order.
type DateTime string

type Weekday int // 0 = Monday … 6 = Sunday, matching BYDAY order.
const (
    Mon Weekday = iota
    Tue; Wed; Thu; Fri; Sat; Sun
)

func ParseDate(s string) (Date, error)      // strict; wraps ErrValidation
func (d Date) Valid() bool
func (d Date) YMD() (y, m, day int)
func (d Date) AddDays(n int) Date           // n may be negative
func (d Date) AddMonths(n int) Date         // clamps the day: 31 Jan +1 -> 28 Feb
func (d Date) Weekday() Weekday
func (d Date) DiffDays(o Date) int          // d - o, whole days
func DaysInMonth(y, m int) int              // leap-year aware
func MakeDate(y, m, d int) Date

// NthWeekdayOfMonth resolves an ordinal weekday within one month.
// ordinal is 1..4 or -1 (last). Returns ok=false when the month has no such
// occurrence (only reachable for a 5th, which the grammar forbids).
func NthWeekdayOfMonth(y, m int, w Weekday, ordinal int) (Date, bool)

// DayOfMonth resolves a day-of-month spec within one month. day is 1..31 or -1
// (last day). A day past the month's end CLAMPS to the last day; the caller's
// stored anchor is never rewritten.
func DayOfMonth(y, m, day int) Date

func ParseDateTime(s string) (DateTime, error)  // strict; wraps ErrValidation
func (t DateTime) Valid() bool
func (t DateTime) Date() Date               // the date half
func (t DateTime) TimeOfDay() string        // "HH:MM"
func (t DateTime) WithDate(d Date) DateTime // same wall time, new day
func MakeDateTime(d Date, hhmm string) DateTime
```

`ParseDate` is **strict**: exactly ten characters, `dddd-dd-dd`, month `1..12`,
day `1..DaysInMonth`. Rejects `2026-1-1`, `20260101`, `2026-13-01`, `2026-02-30`,
`2027-02-29`, `1900-02-29`, `" 2026-01-01"`, `"2026-01-01T00:00:00Z"`, `""`.
Leap rule is the full Gregorian one (2000 leap, 1900 not).

`ParseDateTime` is **strict and single-form**: exactly sixteen characters,
`<valid Date>` + `T` + `HH:MM`, hours `00..23`, minutes `00..59`. It **rejects a
bare `YYYY-MM-DD`**, `T24:00`, seconds, any zone suffix (`Z`, `+08:00`),
lowercase `t`, and a space separator. A date-only occurrence is stored `T00:00`.

**No timezone conversion exists anywhere in this package.** A `DateTime` is a
wall-clock reading, not an instant.

### 3.2 `internal/domain/recurrence.go` (new) — both grammars, both branches

```go
type Mode string
const (
    ModeCalendar   Mode = "calendar"   // FREQ=…  — a lattice you land on
    ModeCompletion Mode = "completion" // AFTER=… — a stopwatch you restart
)

type Freq string
const (
    FreqDaily   Freq = "DAILY"
    FreqWeekly  Freq = "WEEKLY"
    FreqMonthly Freq = "MONTHLY"
    FreqYearly  Freq = "YEARLY"
)

type Unit string
const (
    UnitDay   Unit = "DAY"
    UnitWeek  Unit = "WEEK"
    UnitMonth Unit = "MONTH"
)

type Rule struct {
    Mode Mode

    // --- ModeCalendar only ---
    Freq       Freq
    Interval   int       // 1..366
    ByMonth    int       // YEARLY only: 1..12
    ByDay      []Weekday // WEEKLY only: 1..7 distinct, Monday-first order
    Ordinal    int       // MONTHLY ordinal-weekday only: 1..4 or -1
    OrdDay     Weekday   // MONTHLY ordinal-weekday only
    ByMonthDay int       // MONTHLY/YEARLY day-of-month: 1..31 or -1 (last day)

    // --- ModeCompletion only ---
    After int  // 1..366
    Unit  Unit
}

// ParseRule accepts ONLY the canonical form of EITHER grammar and dispatches on
// the first token: "FREQ=" -> ModeCalendar, "AFTER=" -> ModeCompletion.
// Every failure wraps ErrValidation. Mixing the grammars is rejected.
func ParseRule(s string) (Rule, error)

// String is the canonical serialization. ParseRule(r.String()) == r, always.
func (r Rule) String() string

// NextOccurrence returns the series' next occurrence. It BRANCHES ON r.Mode,
// and the two parameters mean different things in each branch:
//
//   ModeCalendar   — `from` is the completed instance's lattice point and
//                    `today` is a FLOOR. Result: the earliest lattice point
//                    strictly after `from` whose DATE is on or after `today`.
//                    Missed occurrences are skipped. Invariant: next > from.
//
//   ModeCompletion — `today` IS the completion date and is the sole date input;
//                    `from`'s DATE IS IGNORED. Result: today + interval.
//                    There is no floor and no lattice. Invariant:
//                    next.Date() > today. `next` MAY be earlier than `from`
//                    (completed long before it was due) — that is correct.
//
// In BOTH modes the time of day is carried verbatim from `from`. It is never
// sampled from the wall clock and never derived from the rule.
func NextOccurrence(r Rule, from DateTime, today Date) (DateTime, error)
```

There is **no `uuidv5`, no `RecurrenceNamespace`, no `NextInstanceID`, no
`InstanceLinkID` and no SHA-1** — revision 2 deleted them and revision 3 does not
bring them back.

#### 3.2.1 Mode 1 grammar — calendar-anchored

Uppercase, no whitespace, keys in exactly this order:
**`FREQ`, `INTERVAL`, `BYMONTH`, `BYDAY`, `BYMONTHDAY`.**

```
FREQ=DAILY;INTERVAL=<n>
FREQ=WEEKLY;INTERVAL=<n>;BYDAY=<D>[,<D>]…                 plain days, no ordinal
FREQ=MONTHLY;INTERVAL=<n>;BYDAY=<ord><D>                  exactly one ordinal day
FREQ=MONTHLY;INTERVAL=<n>;BYMONTHDAY=<1..31|-1>
FREQ=YEARLY;INTERVAL=<n>;BYMONTH=<1..12>;BYMONTHDAY=<1..31|-1>
```

- `INTERVAL` is **required**, `1..366`, one bound for every frequency. No
  implicit default — an implicit default is a second canonical form.
- `BYDAY` days are `MO,TU,WE,TH,FR,SA,SU`.
  - **`FREQ=WEEKLY`**: 1–7 **distinct** days, listed in that fixed Monday-first
    order, and **no ordinal prefix is permitted**. `BYDAY=WE,MO` is rejected, not
    reordered.
  - **`FREQ=MONTHLY`**: **exactly one** day with **exactly one** ordinal prefix,
    `1`, `2`, `3`, `4` or `-1`. `BYDAY=2TU` is "2nd Tuesday"; `BYDAY=-1FR` is
    "last Friday". A list (`2TU,3WE`), a bare day (`MO`), and a 5th (`5TU`) are
    all rejected.
  - The two forms are therefore **syntactically disjoint** — an ordinal prefix is
    forbidden in one and required in the other — so RFC 5545's overloading of
    `BYDAY` cannot become an ambiguity here.
- `BYMONTHDAY` is `1..31` or **`-1`** ("last day of the month"). **`-1` is the
  only negative value accepted**; `-2` and below are rejected. "Second-to-last
  day" is not a commitment anyone schedules and each extra negative is another
  clamp case to carry.
- `BYMONTH` (`1..12`) is **required for YEARLY and forbidden elsewhere**.
- `MONTHLY` takes **exactly one** of `BYDAY` or `BYMONTHDAY`, never both, never
  neither. `DAILY` takes neither. `YEARLY` takes `BYMONTH` + `BYMONTHDAY` and
  **no `BYDAY`** — a yearly ordinal weekday ("last Thursday of November") is out
  of scope.
- Anything else — lowercase, reordered keys, whitespace, a trailing `;`, a
  duplicate key, `COUNT=`, `UNTIL=`, `BYSETPOS=`, `EXDATE=`, `FREQ=HOURLY` — is
  `ErrValidation`.
- **The grammar carries no time of day.** It describes the pattern; the clock
  lives in `occurrence_date`.

The user's six examples, in canonical form:

| Wanted | Canonical `rrule` |
| --- | --- |
| first day of the month | `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1` |
| last day of the month | `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1` |
| 2nd Tuesday of the month | `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU` |
| last Friday of the month | `FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR` |
| every Tuesday | `FREQ=WEEKLY;INTERVAL=1;BYDAY=TU` |
| October 14 every two years | `FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14` |

#### 3.2.2 Mode 2 grammar — completion-anchored

```
AFTER=<n>;UNIT=<DAY|WEEK|MONTH>            n in 1..366
```

Two tokens, in that order, uppercase, no whitespace. Rejected: `AFTER=0`,
`AFTER=367`, `AFTER=-1`, `UNIT=YEAR`, `UNIT=day`, a missing `UNIT`, a reordered
`UNIT=DAY;AFTER=14`, an extra `FROM=COMPLETION`, and **any mixing with the
calendar grammar** (`AFTER=14;UNIT=DAY;BYDAY=MO`, `FREQ=DAILY;INTERVAL=1;UNIT=DAY`).

| Wanted | Canonical `rrule` |
| --- | --- |
| every 14 days after I finish it | `AFTER=14;UNIT=DAY` |
| every 6 weeks after I finish it | `AFTER=6;UNIT=WEEK` |
| every 3 months after I finish it | `AFTER=3;UNIT=MONTH` |

#### 3.2.3 The forward sequence — mode 1

Let `F = from.Date()`; every candidate inherits `from.TimeOfDay()`. Take the
first candidate that is **strictly after `F`** and whose date is **`>= today`**.

- **DAILY** — `F.AddDays(k*Interval)` for `k = 1, 2, 3, …`.
- **WEEKLY** — let `W0` be the Monday of `F`'s week; blocks are
  `Wj = W0.AddDays(j*Interval*7)`. Candidates in order: the `BYDAY` days inside
  `W0` after `F`, then every `BYDAY` day of `W1`, then `W2`, … This is RFC 5545
  weekly-with-interval behaviour: `INTERVAL=2;BYDAY=MO,WE,FR` is "Mon/Wed/Fri
  every other week", not "every other Mon/Wed/Fri".
- **MONTHLY, day-of-month** — month `M0 + k*Interval` (carrying the year), date
  `DayOfMonth(y, m, ByMonthDay)`. `-1` resolves to that month's last day; a
  positive day past the month's end **clamps**.
- **MONTHLY, ordinal weekday** — month `M0 + k*Interval`, date
  `NthWeekdayOfMonth(y, m, OrdDay, Ordinal)`. No clamp is possible: the grammar
  forbids a 5th, and `-1` always exists.
- **YEARLY** — year `Y0 + k*Interval`, month `ByMonth`, date
  `DayOfMonth(y, ByMonth, ByMonthDay)` — so `BYMONTH=2;BYMONTHDAY=29` clamps to
  28 Feb in a common year.

**The anchor is never rewritten in mode 1.** The clamp applies to the *output*,
freshly at every step, so `BYMONTHDAY=31` runs Jan 31 → Feb 28 → **Mar 31**, and
`BYMONTH=2;BYMONTHDAY=29;INTERVAL=1` runs 2024-02-29 → 2025-02-28 → 2026-02-28 →
2027-02-28 → **2028-02-29**. Catch-up re-clamps per step for the same reason.

#### 3.2.4 The arithmetic — mode 2

`from`'s date is ignored. Let `C = today` (the completion day):

- **DAY** — `C.AddDays(After)`
- **WEEK** — `C.AddDays(After * 7)`
- **MONTH** — `C.AddMonths(After)`, which clamps the day (31 Jan +1 → 28 Feb).

Result is `MakeDateTime(thatDate, from.TimeOfDay())`.

**Mode 2 has no anchor to preserve**, because it re-anchors on the completion
every cycle by definition. So `AFTER=1;UNIT=MONTH` completed 31 Jan → 28 Feb, and
completed again on 28 Feb → 28 Mar: it **ratchets**. Mode 1 does not. The two are
consistent with their own definitions, and the difference is stated here because
a reader will otherwise find it and file it as a bug.

#### 3.2.5 Worked examples — the table the tests pin

**Mode 1 — calendar-anchored**

| rule | from | today | result | why |
| --- | --- | --- | --- | --- |
| `FREQ=DAILY;INTERVAL=1` | `2026-03-09T00:00` | `2026-03-09` | `2026-03-10T00:00` | on time, one step |
| `FREQ=DAILY;INTERVAL=1` | `2026-03-09T00:00` | `2026-04-01` | `2026-04-01T00:00` | 23 missed days skipped |
| `FREQ=DAILY;INTERVAL=7` | `2026-03-09T00:00` | `2026-04-01` | `2026-04-06T00:00` | lands on the lattice, not on today |
| `FREQ=WEEKLY;INTERVAL=1;BYDAY=TU` | `2026-03-03T14:00` | `2026-03-03` | `2026-03-10T14:00` | "every Tuesday", 14:00 preserved |
| `FREQ=WEEKLY;INTERVAL=1;BYDAY=TU` | `2026-03-03T14:00` | `2026-03-24` | `2026-03-24T14:00` | three missed Tuesdays skipped |
| `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR` | `2026-03-02T00:00` | `2026-03-02` | `2026-03-04T00:00` | next day in the same week |
| `FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR` | `2026-03-06T00:00` | `2026-03-06` | `2026-03-16T00:00` | Friday → the Monday **two** weeks on |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1` | `2026-03-01T00:00` | `2026-03-01` | `2026-04-01T00:00` | "first day of the month" |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1` | `2026-01-31T00:00` | `2026-02-01` | `2026-02-28T00:00` | "last day", resolved per month |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1` | `2026-02-28T00:00` | `2026-03-01` | `2026-03-31T00:00` | `-1` is 31 in March |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31` | `2026-01-31T09:30` | `2026-02-01` | `2026-02-28T09:30` | output clamp |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31` | `2026-02-28T09:30` | `2026-03-01` | `2026-03-31T09:30` | **anchor not rewritten** |
| `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31` | `2026-01-31T09:30` | `2026-03-15` | `2026-03-31T09:30` | catch-up re-clamps per step |
| `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU` | `2026-03-10T00:00` | `2026-03-10` | `2026-04-14T00:00` | "2nd Tuesday" |
| `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU` | `2026-03-10T00:00` | `2026-06-01` | `2026-06-09T00:00` | two missed 2nd-Tuesdays skipped |
| `FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR` | `2026-03-27T00:00` | `2026-03-28` | `2026-04-24T00:00` | "last Friday" (Apr has no 5th Fri) |
| `FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14` | `2026-10-14T00:00` | `2026-10-14` | `2028-10-14T00:00` | "October 14 every two years" |
| `FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29` | `2024-02-29T00:00` | `2025-01-01` | `2025-02-28T00:00` | leap-day clamp |
| `FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29` | `2027-02-28T00:00` | `2028-01-01` | `2028-02-29T00:00` | anchor kept — returns to the 29th |
| `FREQ=DAILY;INTERVAL=1` | `2026-05-01T00:00` | `2026-03-09` | `2026-05-02T00:00` | **completed early — exactly one step**; today is a floor only |

**Mode 2 — completion-anchored**

| rule | from | today (= completion day) | result | why |
| --- | --- | --- | --- | --- |
| `AFTER=14;UNIT=DAY` | `2026-03-09T08:00` | `2026-03-09` | `2026-03-23T08:00` | on time |
| `AFTER=14;UNIT=DAY` | `2026-03-09T08:00` | `2026-03-11` | `2026-03-25T08:00` | **2 days late → 14 days from the LATE completion, not 12** |
| `AFTER=2;UNIT=WEEK` | `2026-03-09T08:00` | `2026-03-20` | `2026-04-03T08:00` | week unit |
| `AFTER=1;UNIT=MONTH` | `2026-01-15T00:00` | `2026-01-31` | `2026-02-28T00:00` | month unit clamps from the **completion** day |
| `AFTER=1;UNIT=MONTH` | `2026-02-28T00:00` | `2026-02-28` | `2026-03-28T00:00` | **ratchets — by design** (§3.2.4) |
| `AFTER=3;UNIT=DAY` | `2026-05-01T00:00` | `2026-03-09` | `2026-03-12T00:00` | completed months early: result is **earlier than `from`** — correct, and why `next > from` is a mode-1-only invariant |
| `AFTER=14;UNIT=DAY` | `2026-03-09T08:00` | `2026-09-01` | `2026-09-15T08:00` | no roll-forward, no catch-up, no lattice — just completion + interval |

### 3.3 `internal/domain/validate.go`

```go
// ValidateItemDates checks the M5 scheduling fields. Every failure wraps
// ErrValidation. A nil pointer is "absent" and always passes.
func ValidateItemDates(deferDate, dueDate, rrule, seriesID, occurrenceDate *string) error
```

- non-nil `defer_date` / `due_date` must satisfy `ParseDate`;
- non-nil `occurrence_date` must satisfy `ParseDateTime` — **a bare
  `YYYY-MM-DD` is rejected here**, the one place a v2-era or hand-written client
  would trip;
- non-nil `rrule` must satisfy `ParseRule` (**either** grammar) **and** requires
  non-nil `seriesID` **and** non-nil `occurrenceDate` — neither mode can mint
  without a series and an anchor;
- non-nil `seriesID` must be valid UUID text;
- **no relation is enforced between `defer_date` and `due_date`.** A defer after
  the due date is unusual but legal ("don't show me this until the day it's
  due"). Rejecting it would be the app second-guessing the user, and on the sync
  path a rejection is an `invalid` that never clears the outbox entry.
- **The mode is not separately validated** — it is whatever `ParseRule` says, and
  there is no second field to disagree with.

`ValidateItem` and `ValidateItemDetail` are unchanged.

### 3.4 What is **not** changed in `internal/domain`

`actions.go` (`ActionLess`, `LeadingNextAction`, `IsStalled`), `transitions.go`
(the 7×7 matrix), `hlc.go`, `ids.go`, `context.go`, `item_context.go` and
`project.go` are **untouched**. `item.go` gains exactly five `*string` fields.
No new status, no change to the transition matrix.

---

## 4. `internal/store` and `internal/api`

The server is **mode-agnostic**. It stores five strings and validates their
shape. It never mints, never rolls forward, never computes a completion
interval, never dedupes a series, and never inspects which mode a rule is in.

### 4.1 `internal/store/items.go`

- `itemCols` gains exactly `defer_date, due_date, rrule, series_id, occurrence_date`.
  `scanItem` scans them through `sql.NullString`.
- `ItemPatch` gains `DeferDate *string`, `DueDate *string`, `RRule *string`,
  `SeriesID *string`, `OccurrenceDate *string`, plus **three** clear flags:
  `ClearDeferDate`, `ClearDueDate`, `ClearRRule` (the "clear wins" convention).
  There is deliberately **no `ClearSeriesID` and no `ClearOccurrenceDate`**:
  clearing a rule leaves the series membership and the schedule anchor as
  provenance, and `ValidateItemDates` constrains only the forward direction
  (rule ⇒ anchor), never the reverse.
- **`Update`'s hand-written `UPDATE` must list all five new columns.** Missing
  one silently drops that field on every REST edit — the exact landmine
  `internal/store/DOX.md` already names.
- **`ItemFilter` gains nothing.** The server does not filter by date, series or
  mode, ever.
- `List` keeps `ORDER BY created_at, id`. Unchanged.

### 4.2 `internal/store/sync_apply.go`

- **`applyItem`'s hand-written `UPDATE` gains all five columns**; the `INSERT`
  picks them up from `itemCols` automatically. The `UPDATE`s do not — a missed
  one silently drops that field on every merge.
- `validateChange` calls `domain.ValidateItemDates(...)` for `KindItem`, so a
  malformed date, datetime or rule — **in either grammar, including a mixed
  one** — is a per-row `invalid` on that row only.
- **`checkParents` deliberately does NOT validate `series_id`.** Add the comment
  at the call site, beside the existing `source_item_id` one.
- `applyProject` is unchanged.

### 4.3 Deliberately unchanged in `internal/store`

`sync.go` needs **no change** — its feed queries build their column lists from
`itemCols` and scan through `scanItem`, `mergeChanges` orders on `ServerSeq()`
alone, `MaxHLC` touches only `updated_at`, and `Change` is a union with no field
enumeration. `projects.go`, `contexts.go`, `item_contexts.go`, `seq.go` and
`store.go` are untouched.

### 4.4 `internal/api`

- `items.go` — `createItem` / `patchItem` accept the five fields through the
  existing `map[string]json.RawMessage` absent-vs-null path, so
  `"defer_date": null` clears while omitting the key leaves it untouched.
  Validation via `domain.ValidateItemDates` **before** the store call; 422 on
  failure.
- `listItems` gains **no query parameter**. No `?due_before=`, no `?overdue=`,
  no `?mode=`.
- `sync.go`, `render.go` — DTO fields as in §2.4.
- **No new route, no new status code, no new error shape.**
- `static.go`, `api.go` routing, `auth.go`, `projects.go` — untouched.

**Wire failure mode, restated:** a malformed rule or date is a **normal per-row
`invalid`**, not a batch 400, because both are JSON strings and always decode.
(Unlike the non-finite `sort_key` case, which 400s the whole batch because JSON
has no `NaN` literal.) The `invalid` branch of the client loop bumps `attempts`
and **never clears the outbox entry**, so a malformed rule written offline would
wedge that one row forever — which is why `mutate.ts` validates every date,
datetime and rule **before** writing (§5.3), exactly as it guards `finiteKey`.

---

## 5. Frontend

### 5.1 `web/src/domain/dates.ts` and `web/src/domain/recurrence.ts` (new)

Behaviour-identical ports of §3.1 and §3.2, asserted against the **same fixture
tables** as the Go tests — including **both** worked-example tables in §3.2.5.
Pure: no Dexie, no React, no fetch, and — the M5-specific rule — **no `new
Date`, no `Date.now()`, no `toISOString()`, no `getTimezoneOffset()` anywhere in
either file.** A source-level test asserts it. The client reads "now" in exactly
one place, `queries.localToday()`, and passes it in as an argument everywhere
else.

**The human-readable rule description is NOT ported.** `describeRule(rule):
string` lives in `web/src/ui/dates/describeRule.ts` and has no Go counterpart —
Go never renders a rule. Only the **machine grammar** is fixture-shared, so the
two languages cannot diverge in *behaviour* while remaining free to word things
differently.

`web/DOX.md`'s port table becomes five rows:

| TypeScript | Go original | Shared fixture |
| --- | --- | --- |
| `src/sync/hlc.ts` | `hlc.go` | the five golden vectors |
| `src/domain/transitions.ts` | `transitions.go` | the 7×7 matrix |
| `src/domain/actions.ts` | `actions.go` | the action-order fixture |
| `src/domain/dates.ts` | `dates.go` | the date/datetime parse + arithmetic table |
| `src/domain/recurrence.ts` | `recurrence.go` | both grammar tables + **both** next-occurrence tables (§3.2.5) |

### 5.2 `web/src/db/queries.ts` — read-only, still the only screen read path

```ts
// localToday derives YYYY-MM-DD from LOCAL date components. NEVER
// toISOString().slice(0,10) — that is UTC and is off by a day for half the
// planet for part of every day. This is the ONE place the client reads "now"
// for date purposes; everything else takes `today` as an argument.
export function localToday(now: Date = new Date()): string

export function isDeferred(row: ItemRow, today: string): boolean  // defer_date > today
export function isOverdue(row: ItemRow, today: string): boolean   // due_date  < today
export function isDueToday(row: ItemRow, today: string): boolean  // due_date === today

export function inboxQueue(today: string): Promise<ItemRow[]>
export function inboxDeferred(today: string): Promise<ItemRow[]>
export function engageList(f: EngageFilters, today: string): Promise<ItemRow[]>
export function overdueCount(today: string): Promise<number>

// openInstancesOfSeries — live rows in the series whose status is not
// done/trash. onOrAfterDate, when given, keeps only rows whose occurrence_date
// DATE PART is >= it.
export function openInstancesOfSeries(
  seriesId: string,
  onOrAfterDate?: string,
): Promise<ItemRow[]>

// duplicateSeriesIds — series with MORE THAN ONE open instance, ANY date.
export function duplicateSeriesIds(): Promise<Set<string>>

export function projectActions(projectId: string): Promise<ItemRow[]>          // UNCHANGED
export function leadingNextActionId(projectId: string): Promise<string | null> // UNCHANGED
export function projectSummaries(): Promise<ProjectSummary[]>                  // UNCHANGED
```

**Two predicates, deliberately different, off one query function:**

- **The guard** (write path) calls `openInstancesOfSeries(series, today)` — "is
  there already a **future** open instance? then I do not need to mint one." A
  stale, overdue open instance does **not** block, so a forgotten occurrence can
  never silently stall a series.
- **The flag** (read path) calls `duplicateSeriesIds()` — "does this series have
  more open work than it should?" — with **no** date filter. It is broader on
  purpose: a missed occurrence sitting beside a current one is also surfaced, and
  for a recurring commitment that is a signal worth seeing, not a false positive.

**Revision-3 change:** the guard now compares against **today**, not against the
completed instance's occurrence (revision 2's rule). That rule breaks for a
mode-2 early completion, where the new occurrence is legitimately *earlier* than
the completed one, and the guard would then fail to fire on a re-complete.

`today` is a **parameter, not a module-level clock read**: a query module that
reads the wall clock is untestable and would force fake timers into every screen
test. Screens get it from `useToday()`.

**Boundaries, stated because off-by-one here is the classic date bug:**
`defer_date === today` is **not** deferred (it has arrived).
`due_date === today` is **not** overdue (it is due today).
Both are plain `<` / `>` string compares — `YYYY-MM-DD` sorts lexically as it
sorts chronologically, which is the whole reason for the format.
**`occurrence_date`'s time never enters either comparison, in either mode.**

**`engageList` composition, in order** — the leader step is unmoved:

1. status set for `f.list` via `[live+status]` (for `scheduled`, the union of
   `next_action` and `waiting_for`).
2. `f.list === 'next'` only: compute each project's leader over the **full** live
   `next_action` set, **before any narrowing**. Unchanged from M4.
3. context OR-intersect via `[live+context_id]`. Unchanged.
4. **NEW — deferred filter**: drop `isDeferred(r, today)` rows for `next` and
   `waiting`. **`someday` shows deferred rows** — someday is the review list, and
   an item invisible on every screen is an item you will believe you lost. For
   `scheduled` it inverts: keep rows with a future `defer_date`, any `due_date`,
   or any `occurrence_date`.
5. `f.list === 'next'` only: keep `project_id === null` **or** the project's
   leader from step 2. Unchanged.
6. **NEW — sort.**
   `next`: `(due_date ?? '9999-12-31', occurrence_date ?? '9999-12-31T00:00', created_at, id)`.
   `scheduled`: `(defer_date ?? due_date ?? dateOf(occurrence_date), occurrence_date ?? '9999-12-31T00:00', created_at, id)`.
   `waiting` and `someday`: `(created_at, id)`, unchanged.
   **This is where the time of day surfaces**: two rows on the same day order
   09:00 before 14:00. Undated rows keep M4's oldest-first order among themselves.

**Steps 2 and 4 are deliberately separated**, exactly as steps 2 and 3 are. The
leader is a property of the **project**, computed over the unfiltered set, and it
must not depend on `today` — otherwise two devices in different timezones would
name different leaders for the same project and the engage list would contradict
the project view. **Accepted consequence:** a project whose leader is deferred
shows nothing for that project in Engage until the defer date. The project view
badges the leader "Deferred until …", and the project is **not** flagged stalled
(`IsStalled` is unchanged and date-blind).

### 5.3 `web/src/db/mutate.ts` — new entry points, still ONE write path

Every one builds a `LocalOp[]` and calls the existing `applyLocal`. `writeOp` is
unchanged. Nothing below duplicates the HLC / outbox / `meta.hlc` logic.

```ts
export async function setItemDates(
  id: string,
  d: { deferDate?: string | null; dueDate?: string | null },
): Promise<void>

// setRecurrence(id, null) clears rrule only; series_id and occurrence_date stay.
// On first set, series_id defaults to the item's OWN id — the first instance is
// the series root. `rrule` may be EITHER grammar; occurrenceDate is always a
// full YYYY-MM-DDTHH:MM (a date-only chore passes T00:00).
export async function setRecurrence(
  id: string,
  r: { rrule: string; occurrenceDate: string } | null,
): Promise<void>

export async function undoComplete(entry: UndoEntry): Promise<void>
```

`setItemDates` and `setRecurrence` validate through the ported `parseDate` /
`parseDateTime` / `parseRule` and **throw before opening the transaction** —
zero mirror writes, zero outbox entries. This mirrors `finiteKey()`: a bad value
on the wire is a per-row `invalid` that never clears its outbox entry.

**The mint lives inside `setItemStatus`, not in a separate call.** Every
completion site — Engage `Enter` and row tap, Project detail `space`, Clarify `d`,
`ItemList` — already routes through `setItemStatus(id, 'done')` (or
`completeItem`, refactored to call it). Putting the mint anywhere else guarantees
one site forgets.

```
setItemStatus(id, status):
  assertTransition(id, status)                      // unchanged
  ops = [ statusOp(id, status) ]
  minted = null
  if status === 'done':
      minted = await mintOps(cur, localToday())     // may be null
      if (minted) ops.push(...minted.ops)
  applyLocal(ops)                                   // ONE transaction
  return { mintedId: minted?.id ?? null }
```

`mintOps(cur, today)` — one body, one `nextOccurrence` call, the mode branch
entirely inside the ported function:

```
if (!cur.rrule || !cur.occurrence_date || !cur.series_id) return null

// --- THE SOFT GUARD, both modes -------------------------------------------
// Skip when the series already has ANOTHER open instance scheduled on or after
// today. Catches: reopening a done instance and re-completing it; completing
// the same instance from two screens; and any device that pulled a sibling's
// instance before acting — the normal case. A stale OVERDUE open instance does
// NOT block, so a forgotten occurrence cannot stall the series.
// It CANNOT catch a true simultaneous-offline race, and does not pretend to.
open = await openInstancesOfSeries(cur.series_id, today)
if (open.some(r => r.id !== cur.id)) return null

rule = parseRule(cur.rrule)          // FREQ=… -> calendar, AFTER=… -> completion
next = nextOccurrence(rule, cur.occurrence_date, today)
   // mode 1: earliest lattice point after occurrence_date whose date >= today
   // mode 2: today + interval; occurrence_date supplies ONLY the time of day
   // BOTH: time of day carried verbatim

nextId = uuidv7()                    // plain v7, both modes

deferOffset = cur.defer_date ? diffDays(dateOf(cur.occurrence_date), cur.defer_date) : null
dueOffset   = cur.due_date   ? diffDays(dateOf(cur.occurrence_date), cur.due_date)   : null

ops = [{ kind:'item', id: nextId, set: {
    title, note, project_id, sort_key, delegated_to,   // VERBATIM from cur
    rrule, series_id,                                  // VERBATIM from cur
    status:          'next_action',                    // always
    occurrence_date: next,
    due_date:        dueOffset   === null ? null : dateOf(next).addDays(-dueOffset),
    defer_date:      deferOffset === null ? null : dateOf(next).addDays(-deferOffset),
    source_item_id:  cur.id,
    completed_at:    null,
} }]

for (link of live item_contexts rows on cur.id):
    ops.push({ kind:'item_context', id: uuidv7(),
               set: { item_id: nextId, context_id: link.context_id } })

return { id: nextId, ops }
```

Every rule in that block, named:

- **`today` enters here and only here**, and it is `localToday()` — **not**
  derived from `completed_at`. `completed_at` is an **HLC** (UTC ms + a logical
  counter); a calendar day taken from it is off by a day near midnight for anyone
  not on UTC, which would corrupt every mode-2 interval. Named because reaching
  for `completed_at` is the obvious wrong move.
- **The mint runs on a completion tap** — a user action, not a timer, not a poll.
  Reading the clock in an event handler is not a scheduler.
- **The time of day is carried verbatim in both modes.** A chore ticked off at
  23:47 must not become a 23:47 commitment.
- **`due_date` and `defer_date` keep their whole-day offsets** from the
  occurrence, so "due on the day, visible three days before" survives a mode-1
  catch-up jump and a mode-2 late completion alike.
- **`sort_key` is copied verbatim, never recomputed.** A `maxKey + 1` computation
  would move the series to the end of its project every cycle. Verbatim keeps the
  slot; the completed instance leaves the leader set by becoming `done`, so the
  slot re-derives with no extra write.
- **Status is always `next_action`**, in both modes. One rule, no table of cases.
- **`source_item_id` records the completed instance** — the soft provenance
  breadcrumb it was built to be. No sixth column.
- **Spawned context links get plain UUIDv7 ids.** In the rare double-mint each
  duplicate carries its own complete link set, so deleting either leaves a
  fully-tagged survivor.
- **The mint and the completion are ONE `applyLocal`.** Two transactions with a
  crash between them loses the series.

**The mode-2 twin case, stated precisely** (and it corrects the obvious guess):
because the time of day is **carried, not sampled**, two devices completing the
same mode-2 instance on the **same local day** produce **byte-identical**
`occurrence_date` values. Twins differ only when the two completions fall on
**different local days** (a late-night/early-morning split, or a date-line
crossing), in which case the twins are a day or more apart. Either way it is one
series with two open instances, both badged, one tap to resolve — and in the
different-day case the "keep one" choice is *meaningful*, because the user is
choosing which schedule to keep.

`undoComplete(entry)` is a **new forward mutation, never a rollback**, matching
`undoClarify`: tombstone every id in `entry.spawnedIds`, restore
`entry.priorStatus`, clear `completed_at`, one transaction. **Only a mint that
actually wrote goes into `spawnedIds`** — `setItemStatus` returns `mintedId`, and
the callers that build an `UndoEntry` push it. If the guard suppressed the mint,
`mintedId` is `null` and undo must not tombstone a row this action did not
create.

Unchanged and explicitly so: `writeOp`, `applyLocal`, `captureShared`, `uuidv7`,
`deleteItem`, `deleteProject`, `deleteContext`, `linkContext`, `unlinkContext`,
`promoteNextAction`, `moveAction`, `renumberProject`, `finiteKey`,
`clarifyDecompose`, `clarifyToProject`, `undoClarify`.

### 5.4 `web/src/routes.ts`

`EngageList` gains `'scheduled'`; `ENGAGE_LISTS` gains it. `parseEngageFilters`
still falls back to `'next'` on anything unknown and still never throws.
`engageSearch` unchanged in shape. **No new route, no new path.** The file stays
pure.

### 5.5 `web/src/ui/dates/` (new grouping folder — no DOX.md)

- **`useToday.ts`** — `useToday(): string`. Returns `localToday()`, re-rendering
  on (a) a `setTimeout` armed to the next local midnight + 1 s, re-armed after
  each fire, and (b) `visibilitychange` → visible (Android resumes a suspended
  tab hours later and the timer may not have fired). It writes nothing, stamps no
  HLC, touches no Dexie table and issues no fetch.
- **`DateFields.tsx`** — Defer-until and Due: a native `<input type="date">` each
  (Android's native picker is a large thumb target, zero code, and yields exactly
  `YYYY-MM-DD`), class `text-base` (**16 px, so Android does not zoom on
  focus**), plus one-tap chips **Today / Tomorrow / Next week / Clear**.
- **`RepeatFields.tsx`** — **the mode toggle and both editors.** A two-option
  segmented control at the top, each option a ≥48 px row:

  ```
  ┌──────────────────────┬──────────────────────┐
  │  On a schedule       │  After I complete it │      <- mode toggle
  └──────────────────────┴──────────────────────┘

  MODE 1 "On a schedule"        (emits FREQ=…)
    Frequency   [ Daily | Weekly | Monthly | Yearly ]   segmented, ≥48px
    Every       [ N ]  day/week/month/year(s)           number input, 16px
    · Weekly    weekday chips  MO TU WE TH FR SA SU     multi-select, ≥48px
    · Monthly   sub-toggle:
                  ( ) Day of month  ->  [ N ] + chip "Last day"   (-1)
                  ( ) Day of week   ->  [1st|2nd|3rd|4th|Last] + [weekday]
    · Yearly    [ month select ] + [ N ] + chip "Last day"
    Anchor      [ date ]  + "add a time" -> [ time ]
                helper: "This sets which day of the cycle it lands on."

  MODE 2 "After I complete it"  (emits AFTER=…)
    Repeat      [ N ] [ days | weeks | months ]  after completion
    Next due    [ date ] + "add a time" -> [ time ]
                seeded to today + N units; helper:
                "Each time you finish it, the next one is N <unit> later."
  ```

  Switching modes **discards the other mode's qualifiers** rather than trying to
  translate them — there is no honest translation from "2nd Tuesday" to "every N
  days" — and the anchor is kept. It serializes the rule through
  `Rule.toString()` and the anchor through `makeDateTime()`: **the UI never
  hand-builds either string**, and with no time chosen it writes `T00:00`.
- **`describeRule.ts`** — `describeRule(rule): string`, the human wording
  ("2nd Tuesday of every month", "14 days after completion"). **TypeScript-only,
  not ported, not fixture-shared** (§5.1).
- **`DateBadges.tsx`** — `Overdue · due <date>` (red), `Due today`, `Due <date>`,
  `Deferred until <date>`, `Repeats <describeRule(…)>` and the occurrence chip.
  **Display rule: an occurrence at `T00:00` renders date-only ("Mon 9 Mar"); any
  other time renders with it ("Mon 9 Mar, 2pm").** Plus the duplicate flag —
  **`Repeating: N open — keep one`** (amber) on every member of a series in
  `duplicateSeriesIds()`.

### 5.6 Screens that change

| File | Change |
| --- | --- |
| `ui/clarify/OrganizePanel.tsx` | Five controls: contexts, project, **Defer until**, **Due**, **Repeat** (with the mode toggle). Panel-local keys `d` / `u` / `r`; `c` / `j` / `Enter` / `Esc` unchanged. Still **no minutes and no energy control.** |
| `ui/clarify/Clarify.tsx` | Threads the panel's dates/rule into `clarifyToNextAction` / `clarifyDelegate`; passes `today` into its `inboxQueue()` call. |
| `ui/clarify/useClarifyQueue.ts` | Takes `today`; deferred inbox items are excluded from the queue. |
| `ui/inbox/Inbox.tsx` | Deferred inbox items move into a collapsed **"Deferred (N)"** group below the list. Excluded from the count and from "Process inbox", but **visible** — an item you cannot see anywhere is an item you will believe you lost. |
| `ui/engage/FilterBar.tsx` | Fourth list tab **Scheduled**. |
| `ui/engage/ActionList.tsx` | `today` from `useToday()`; `DateBadges` per row (incl. the duplicate flag); overdue count in the header; a `⋯` button toggling an inline `DateFields`/`RepeatFields` panel. **Tap-the-title still completes** — the expander must not steal the primary tap. |
| `ui/project/ActionRow.tsx` | `DateBadges` plus the same inline date/repeat editor. |
| `ui/project/ProjectDetail.tsx` | Threads `today`; badges a **deferred leader** in the next-action slot rather than emptying it. No stalled badge for that case. |

Deliberately unchanged: `App.tsx` (no new route, no new lazy screen),
`main.tsx`, `boot.ts`, `nav.ts`, `Capture.tsx`, `ItemList.tsx`, `Login.tsx`,
`ShareTarget.tsx`, `SyncStatus.tsx`, **`ui/nav/TabBar.tsx`** (still may not import
Dexie or `queries.ts` — that is why there is no tab badge), `ui/more/*`,
`sync/loop.ts`, `sync/client.ts`, `sync/hlc.ts`, `db/applyRemote.ts` (it copies
whole wire rows, so the five fields flow through untouched), `index.html`,
`public/manifest.webmanifest`, `pwa/`, `domain/actions.ts`,
`domain/transitions.ts`.

**`ui/dates/`, `domain/dates.ts` and `domain/recurrence.ts` must not reach the
entry chunk.** `App.tsx` and `Capture.tsx` import none of them statically; every
consumer is inside an already-`React.lazy` screen. A test asserts it, for the
same reason `screensAreLazyLoaded` exists.

---

## 6. Files to create / change

**Backend — create**
`internal/store/migrations/00004_dates.sql`, `internal/domain/dates.go`,
`internal/domain/recurrence.go`

**Backend — change**
`internal/domain/item.go`, `internal/domain/validate.go`,
`internal/store/items.go`, `internal/store/sync_apply.go`,
`internal/api/sync.go`, `internal/api/render.go`, `internal/api/items.go`

**Backend — unchanged, deliberately**
`internal/store/sync.go`, `internal/store/projects.go`,
`internal/store/contexts.go`, `internal/store/item_contexts.go`,
`internal/store/seq.go`, `internal/store/store.go`,
`internal/domain/actions.go`, `internal/domain/transitions.go`,
`internal/domain/hlc.go`, `internal/domain/ids.go`,
`internal/domain/project.go`, `internal/api/static.go`, `internal/api/api.go`,
`internal/api/projects.go`, `internal/auth/*`, `cmd/gtdd/main.go`

**Frontend — create** *(as built)*
`web/src/domain/dates.ts`, `web/src/domain/recurrence.ts`,
`web/src/ui/dates/useToday.ts`, `web/src/ui/dates/DateFields.tsx`,
`web/src/ui/dates/RepeatFields.tsx`, `web/src/ui/dates/DateBadges.tsx`,
`web/src/ui/dates/InlineDateEditor.tsx`, `web/src/ui/dates/describeRule.ts`

**Frontend — change**
`web/src/sync/types.ts`, `web/src/db/schema.ts`, `web/src/db/mutate.ts`,
`web/src/db/queries.ts`, `web/src/routes.ts`,
`web/src/ui/clarify/OrganizePanel.tsx`, `web/src/ui/clarify/Clarify.tsx`,
`web/src/ui/clarify/useClarifyQueue.ts`, `web/src/ui/inbox/Inbox.tsx`,
`web/src/ui/engage/FilterBar.tsx`, `web/src/ui/engage/ActionList.tsx`,
`web/src/ui/project/ActionRow.tsx`, `web/src/ui/project/ProjectDetail.tsx`

**Remember `make build-web` + `git add web/dist`** (never `git add -u`) — Vite
fingerprints new asset filenames and deletes the old ones, and
`internal/api/embed_test.go` fails loudly when this is skipped.

**No `DOX.md` is created in M5.** Closeout updates `internal/domain/DOX.md`,
`internal/store/DOX.md`, `internal/api/DOX.md`, `web/DOX.md`,
`web/src/ui/DOX.md` and the root `DOX.md`.

---

## 7. What M5 explicitly does NOT do

**Now IN, having been excluded in revision 2 — mode 1 only:** `FREQ=YEARLY`,
ordinal weekday (`BYDAY=2TU`, `BYDAY=-1FR`), `BYMONTH`, and negative
day-of-month (`BYMONTHDAY=-1`). None of it is available in mode 2, whose grammar
is `AFTER=<n>;UNIT=<DAY|WEEK|MONTH>` and nothing else.

Still out:

- **No scheduler, no cron, no server job, no background-sync API, no
  notifications, no reminders, no Badging API.** The server stores five strings
  and validates their shape; it has **zero** date logic, is **mode-agnostic**,
  and never mints anything. `useToday()` is a render trigger. The mint's clock
  read happens on a completion tap.
- **No `recurrence_mode` column.** The mode is the rule's first token.
- **No `COUNT=`, `UNTIL=`, `BYSETPOS=`, `EXDATE=`, `BYWEEKNO=`, `BYYEARDAY=`,
  `WKST=`, `FREQ=HOURLY`/`MINUTELY`.** A series runs until you clear the rule or
  trash the instance.
- **No `BYMONTHDAY` below `-1`** ("second-to-last day"), **no multi-ordinal
  `BYDAY`** ("2nd Tuesday and 4th Thursday"), **no 5th-of-the-month ordinal**,
  and **no yearly ordinal weekday** ("last Thursday of November").
- **No mode translation.** Switching the toggle discards the other mode's
  qualifiers; there is no honest mapping from "2nd Tuesday" to "every N days".
- **No timezone offset anywhere.** `occurrence_date` is wall-clock local time
  with no zone suffix and no conversion. Flying across a date line changes what
  `localToday()` returns — and therefore what is *shown as* deferred or overdue,
  and which date a completion anchors to — but it never rewrites a stored value.
- **No seconds and no sub-minute precision** on `occurrence_date`, and **no bare
  date form** — `T00:00` is how a date-only chore is stored.
- **No time of day on `defer_date` or `due_date`**, and **the occurrence time
  never makes anything overdue**.
- **No deterministic instance ids.** No `uuidv5`, no namespace constant, no
  SHA-1 in this codebase.
- **No server-side dedupe of a duplicated series.** The soft guard is
  client-side and best-effort; the true race produces two flagged rows the user
  deletes one of.
- **No dates on `projects`** — not `defer_date`, not `due_date`, not `rrule`.
- **No change to `ActionLess`, `LeadingNextAction` or `IsStalled`**, and no
  change to the 7×7 transition matrix or to the item status set.
- **No time-available and no energy — anywhere.** Cut at M4, not deferred.
- **No weekly review** (v2). **No stalled-project review workflow** (M6/v2).
- **No new server endpoint, no new route, no new status code, no new error
  shape**, no manifest change, no service-worker change, no
  `internal/api/static.go` change, no `web/index.html` change.
- **No new SQL index, no new `meta` key, no new sync `Kind`, no new table.**
  (One new **Dexie** index, `series_id` — §2.3.)
- **No `src/sync/` DOX split and no `src/domain/` DOX doc.**

---

## 8. User flows (structured, for diagramming)

### 8.1 Setting a date or a recurrence

```
ENTRY A — from clarify
  /clarify -> [D1] a (actionable) -> [D2] n (next action)  [or w (delegate)]
    |
    v
  [ORGANIZE PANEL]  five controls, all optional
    c  contexts        multi-select, type-ahead creates
    j  project         attach to an existing project
    d  DEFER UNTIL     <input type=date> + chips Today | Tomorrow | Next week | Clear
    u  DUE             <input type=date> + the same chips
    r  REPEAT          -> [MODE TOGGLE]
    Enter commits · Esc skips (nothing written)
    |
    v
  [MODE TOGGLE]  two ≥48px options; switching DISCARDS the other mode's
                 qualifiers (no honest translation exists) and KEEPS the anchor
    |
    |-- "On a schedule"        MODE 1, calendar-anchored
    |     Frequency  Daily | Weekly | Monthly | Yearly
    |     Every      N
    |     Weekly  -> weekday chips (multi)          -> BYDAY=MO,WE,FR
    |     Monthly -> ( ) Day of month: N | "Last day"  -> BYMONTHDAY=14 | -1
    |                ( ) Day of week:  1st|2nd|3rd|4th|Last + weekday
    |                                                 -> BYDAY=2TU | -1FR
    |     Yearly  -> month + day (+ "Last day")     -> BYMONTH=10;BYMONTHDAY=14
    |     Anchor     date + optional time
    |                helper: "This sets which day of the cycle it lands on."
    |     EMITS      FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU        (example)
    |
    |-- "After I complete it"  MODE 2, completion-anchored
          Repeat     N  [ days | weeks | months ]  after completion
          Next due   date + optional time,
                     SEEDED to today + N units
                     helper: "Each time you finish it, the next one is
                              N <unit> later."
          EMITS      AFTER=14;UNIT=DAY                         (example)
    |
    v
  ONE applyLocal:
    item.status        = 'next_action'   (or 'waiting_for')
    item.defer_date    = <YYYY-MM-DD | null>
    item.due_date      = <YYYY-MM-DD | null>
    if a rule was chosen:
        item.rrule           = Rule.toString()      canonical, EITHER grammar
        item.series_id       = item.id              FIRST INSTANCE IS THE ROOT
        item.occurrence_date = makeDateTime(anchorDate, time ?? '00:00')
                               ALWAYS the full YYYY-MM-DDTHH:MM form
    + N item_contexts rows, + project_id/sort_key if a project was chosen
    |
    v
  VALIDATION happens BEFORE the transaction opens. A malformed date, datetime or
  rule — in either grammar, or a MIXED one — throws with ZERO mirror writes and
  ZERO outbox entries. A bad value on the wire is a per-row `invalid` that never
  clears its outbox entry.

ENTRY B — from item detail
  /projects/<id> -> action row -> inline editor      (ui/project/ActionRow.tsx)
  /engage        -> row "⋯"    -> inline editor      (ui/engage/ActionList.tsx)
    same DateFields + RepeatFields (same mode toggle), same mutate.ts entries:
      setItemDates(id, { deferDate, dueDate })
      setRecurrence(id, { rrule, occurrenceDate } | null)
  Tapping the row TITLE still completes it — the expander must not steal the tap.

NOT AN ENTRY POINT: projects. A project carries no date and no rule (§7).
```

### 8.2 A recurring task through completion — both modes

```
USER COMPLETES the instance   (Engage Enter/tap · Project detail space ·
                               Clarify d · ItemList tap — every site funnels
                               through setItemStatus)
  |
  v
setItemStatus(I, 'done')
  |
  |-- assertTransition(I -> done)                       unchanged
  |
  |-- today = localToday()     <- LOCAL components, on a USER ACTION. Not a
  |                               timer. NOT derived from completed_at, which
  |                               is an HLC (UTC ms) and is off by a day near
  |                               midnight for anyone not on UTC.
  |
  |-- mintOps(I, today):
  |
  |   [SOFT GUARD — BOTH MODES]
  |     openInstancesOfSeries(S, onOrAfter = today), excluding I
  |       non-empty -> RETURN NULL. No mint, no HLC, no outbox entry.
  |     Catches: reopen-and-recomplete; completing I from two screens; a device
  |     that pulled a sibling's instance before acting (the normal case).
  |     A stale OVERDUE open instance does NOT block — a forgotten occurrence
  |     must never silently stall the series.
  |     Does NOT catch a simultaneous offline race; see below.
  |
  |   [BRANCH ON MODE — inside the ported nextOccurrence()]
  |
  |   ┌── MODE 1  rrule starts "FREQ="  — CALENDAR-ANCHORED ────────────────┐
  |   │  next = earliest lattice point STRICTLY AFTER I.occurrence_date     │
  |   │         whose DATE is ON OR AFTER today.                            │
  |   │  Missed occurrences are SKIPPED, never replayed.                    │
  |   │  today is a FLOOR, never a magnet.                                  │
  |   │                                                                     │
  |   │  e.g. FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU, occ 2026-03-10T00:00       │
  |   │     completed on time (today 2026-03-10) -> 2026-04-14T00:00        │
  |   │     completed 12 wks late (today 2026-06-01) -> 2026-06-09T00:00    │
  |   │        (two missed 2nd-Tuesdays skipped, NOT replayed)              │
  |   │     completed early (occ 2026-05-01, today 2026-03-09)              │
  |   │        -> exactly ONE step, 2026-05-02                              │
  |   │  Invariant: next > from.                                            │
  |   └─────────────────────────────────────────────────────────────────────┘
  |
  |   ┌── MODE 2  rrule starts "AFTER=" — COMPLETION-ANCHORED ──────────────┐
  |   │  next = today + interval.  I.occurrence_date's DATE IS IGNORED;     │
  |   │         it supplies ONLY the time of day.                           │
  |   │  No floor, no lattice, no roll-forward, no catch-up.                │
  |   │                                                                     │
  |   │  e.g. AFTER=14;UNIT=DAY, occ 2026-03-09T08:00                       │
  |   │     completed on time (today 2026-03-09) -> 2026-03-23T08:00        │
  |   │     completed 2 days LATE (today 2026-03-11) -> 2026-03-25T08:00    │
  |   │        14 days from the LATE completion, NOT 12                     │
  |   │     completed months early (today 2026-01-05) -> 2026-01-19T08:00   │
  |   │        EARLIER than I.occurrence_date — correct, and why            │
  |   │        "next > from" is a MODE-1-ONLY invariant                     │
  |   │  UNIT=MONTH clamps the day: completed 31 Jan +1 -> 28 Feb, and next │
  |   │  cycle 28 Feb +1 -> 28 Mar. It RATCHETS, by design: mode 2          │
  |   │  re-anchors on the completion every cycle, so there is no anchor to │
  |   │  preserve. (Mode 1 does preserve its anchor: 31 Jan -> 28 Feb ->    │
  |   │  31 Mar.) The two are each consistent with their own definition.    │
  |   │  Invariant: next.Date() > today.                                    │
  |   └─────────────────────────────────────────────────────────────────────┘
  |
  |   [BOTH MODES] time of day carried VERBATIM from I.occurrence_date.
  |                Never sampled from the wall clock. Never derived from the rule.
  |   [BOTH MODES] nextId = uuidv7().  Plain v7. No uuidv5, no namespace.
  |
  v
ONE applyLocal transaction, two-plus ops:
  op1  I.status='done', I.completed_at=<hlc>
       I keeps rrule / series_id / occurrence_date — it is the series history.
  op2  NEW item nextId:
         title, note, project_id, sort_key   <- VERBATIM from I
         delegated_to, rrule, series_id      <- VERBATIM from I
         status                              <- 'next_action'  (always)
         occurrence_date                     <- next (from the branch above)
         due_date    <- dateOf(next) - dueOffset      (whole-day offset kept)
         defer_date  <- dateOf(next) - deferOffset    (whole-day offset kept)
         source_item_id                      <- I
         completed_at                        <- null
  op3+ one item_contexts row per LIVE link on I, each with a fresh uuidv7()
  |
  v
WHERE IT LANDS  (identical in both modes)
  A future defer_date -> the new instance is DEFERRED: absent from Engage `next`
  and from the clarify queue; PRESENT in Engage `scheduled`; PRESENT in the
  project's action list with a deferred badge. On its defer date it appears in
  `next`, sorted by due_date and then by its time of day. Past its due_date it
  shows the red Overdue badge and sorts to the top.

  In a project: sort_key is verbatim, so the new instance takes exactly the slot
  I held. I is now `done` and leaves the leader set, so the next-action slot
  RE-DERIVES to the new instance with NO extra write.

TWO DEVICES COMPLETE THE SAME INSTANCE OFFLINE — the accepted degraded case
  Neither device can see the other's mint, so neither guard fires.
    A mints X (uuidv7)          B mints Y (uuidv7)        DIFFERENT ids
  |                            |
  +--------- both reconnect ---+
              |
              v
  Per-entity LWW: I -> ONE row, `done` from whichever HLC wins (both say done,
  so it is indistinguishable). X and Y each survive as their own row, each with
  its own complete context-link set.

  MODE 1: both devices roll forward to the SAME lattice point, so X and Y have
          IDENTICAL occurrence_date — unless the two completions fell on
          different local days AND the floor bit (a very late completion on one
          device only), in which case they differ by a lattice step.

  MODE 2: because the time of day is CARRIED, not sampled, two completions on
          the SAME local day give X and Y BYTE-IDENTICAL occurrence_date.
          Twins differ only when the completions fall on DIFFERENT local days
          (a late-night/early-morning split, or a date-line crossing), by
          exactly that difference. In that case "keep one" is a MEANINGFUL
          choice — the user is picking which schedule to keep.

  DEGRADED OUTCOME, both modes, stated plainly:
    * TWO next-instance rows, both live, both correct. NO DATA LOSS. No
      tombstone lost. A, B and the server agree row-for-row.
    * duplicateSeriesIds() sees series S with 2 open instances and badges BOTH
      rows amber: "Repeating: 2 open — keep one".
    * The user taps delete on one. ONE ACTION; the tombstone syncs normally.
    * Completing one of the twins instead is safe too: the surviving twin is an
      open instance dated on-or-after today, so the SOFT GUARD fires and no
      third instance is minted. (This is a genuine improvement over revision 2's
      guard, which compared against the completed instance's occurrence and
      could miss this.)

  WHY ACCEPTED: divergence is rare and one device is expected to have synced
  before the other is touched. The machinery that collapsed this case (a
  permanent namespace UUID, a hand-rolled SHA-1 in TypeScript, a fifth port
  fixture) is not worth it for a rare, visible, one-tap problem.

  UPSIDE OF PLAIN UUIDv7: an instance you deliberately DELETED can never be
  resurrected by another device's offline mint, because that mint produces a
  different id. The deterministic scheme's lost-tombstone hazard is gone.

MORE THAN ONE STEP AHEAD
  A offline: completes I -> mints X, then completes X -> mints Y. The guard does
  not fire on the second completion (after X is done, S has no OTHER open
  instance on or after today). B offline: completes I -> mints X'.
  Reconcile -> I(done), X(done), Y(live), X'(live): two open instances, both
  badged, one tap. No data loss.

REOPEN AND RE-COMPLETE — the guard's main single-device job, both modes
  A completes I -> X, syncs. A reopens I (done -> next_action) and completes it
  again. openInstancesOfSeries(S, onOrAfter=today) returns [X] -> the mint is
  SUPPRESSED. X is untouched: same updated_at, same server_seq.
  Without the guard this would mint a fresh instance on every re-complete.

UNDO OF A RECURRING COMPLETION
  setItemStatus returns { mintedId }. The completion records
  UndoEntry { sourceId: I, priorStatus, spawnedIds: mintedId ? [X, ...links] : [] }.
  undoComplete -> ONE new forward transaction: tombstone every spawnedId,
  restore I.status = priorStatus, clear completed_at.
  If the guard SUPPRESSED the mint, spawnedIds is empty and undo MUST NOT
  tombstone the pre-existing instance — this action did not create it.
```

### 8.3 Deferred item lifecycle

```
CAPTURE           item -> inbox, no dates.        Visible in Inbox and clarify.
     |
     v
CLARIFY  n + defer 2026-04-01
     |   WRITE status='next_action', defer_date='2026-04-01'
     v
BEFORE 2026-04-01   (today < defer_date)
     Engage `next`      ABSENT    (filtered AFTER the leader is computed)
     Engage `waiting`   ABSENT
     Engage `someday`   PRESENT   (someday is the review list — never hidden)
     Engage `scheduled` PRESENT   "Deferred until 2026-04-01"   <- the tickler
     Clarify queue      ABSENT
     Inbox screen       PRESENT, inside the collapsed "Deferred (N)" group,
                        excluded from the count and from "Process inbox"
     Project detail     PRESENT with a deferred badge
     leadingNextActionId  STILL RETURNS IT — the leader must not depend on today
     IsStalled            STILL FALSE — a deferred leader is not a stalled project
     |
     v
THE DATE ARRIVES     today === '2026-04-01'
     No job runs. Nothing is written. Nothing syncs.
     Two triggers re-render:
       (a) useToday()'s setTimeout, armed to the next local midnight + 1 s
       (b) visibilitychange -> visible  (Android resumed the tab hours later)
     `today` changes -> every useLiveQuery(..., [today]) re-runs
     |
     v
     defer_date === today is NOT deferred (strictly greater = deferred)
     The item appears in Engage `next` and in the clarify queue, with ZERO
     writes, ZERO outbox entries and ZERO fetches.
```

### 8.4 Overdue, and where the time surfaces

```
item.due_date = '2026-03-09'          (date-only, always)
  today < '2026-03-09'   -> badge "Due 2026-03-09"
  today = '2026-03-09'   -> badge "Due today"        (NOT overdue — boundary)
  today > '2026-03-09'   -> badge "Overdue · due 2026-03-09" (red)

item.occurrence_date = '2026-03-09T14:00'
  NEVER makes anything overdue, in EITHER mode. At 14:01 on 2026-03-09 the row
  still reads "Due today". Minute-resolution overdue would need a
  minute-resolution ticker, which is a scheduler by another name.

WHERE THE TIME DOES SURFACE — exactly two places:
  1. SORT ORDER WITHIN A DAY.
     Engage `next`:      (due_date, occurrence_date, created_at, id)
     Engage `scheduled`: (defer_date ?? due_date ?? occDate, occurrence_date,
                          created_at, id)
     Two rows due the same day: 09:00 renders above 14:00.
  2. ROW DISPLAY.
     occurrence_date ending 'T00:00' -> "Mon 9 Mar"          (date-only)
     any other time                  -> "Mon 9 Mar, 2pm"

WHERE OVERDUE SURFACES
  Engage `next`      overdue rows sort to the TOP (due_date is the primary key)
                     + header count "3 overdue"
  Engage `scheduled` listed with its due date and occurrence time
  Project detail     per-row red badge
  Inbox screen       per-row red badge
  TabBar             NOTHING. TabBar may never import Dexie or queries.ts —
                     a count badge would break the rule the boot budget rests on.

  A deferred item can also be overdue (defer 2026-04-01, due 2026-03-09).
  Deferral wins for VISIBILITY: hidden from `next` until 2026-04-01, then it
  appears already carrying the red badge. That is what deferring it asked for.
```

---

## 9. Test plan

Layers: **domain** (table-driven Go, no DB) · **store** (real temp-file SQLite) ·
**api** (real handler + httptest) · **sync multi-client** (two in-memory clients
that diverge offline and reconcile, on the existing `fakeClient` rig) ·
**frontend-unit** (vitest + jsdom + fake-indexeddb, `fetch` hand-stubbed) ·
**frontend-integration** (screens + Dexie together) · **manual**.

**Every existing assertion listed in each `DOX.md` Verification section must
still pass unchanged.** Nothing below replaces them.

**166 named automated cases** — domain-dates 16, domain-recurrence 46,
store 25, api 16, sync multi-client 10, frontend-unit 36, frontend-integration
17 — plus **10 manual checks**.

### 9.1 Domain — `internal/domain/dates_test.go` (16)

| Name | Scenario / input | Expected |
| --- | --- | --- |
| `TestParseDateAcceptsValidDates` | `2026-01-01`, `2026-12-31`, `2024-02-29`, `2000-02-29`, `0001-01-01`, `9999-12-31` | all parse; round-trip identical |
| `TestParseDateRejectsMalformed` | `2026-1-1`, `20260101`, `2026-13-01`, `2026-00-05`, `2026-02-30`, `2027-02-29`, `1900-02-29`, `2026-01-32`, `""`, `" 2026-01-01"`, `2026-01-01T00:00:00Z`, `abcd-ef-gh` | every one `ErrValidation`; none panics |
| `TestDateAddDaysCrossesMonth` | `2026-01-31 +1`, `2026-03-01 -1`, `2026-12-31 +1`, `2026-01-01 -1` | `2026-02-01`, `2026-02-28`, `2027-01-01`, `2025-12-31` |
| `TestDateAddDaysCrossesLeapDay` | `2024-02-28 +1`, `2024-02-28 +2`, `2025-02-28 +1`; `+0` is identity | `2024-02-29`, `2024-03-01`, `2025-03-01`, identity |
| `TestDateAddMonthsClampsTheDay` | `2026-01-31 +1`, `2024-01-31 +1`, `2026-01-31 +3`, `2026-11-30 +2`, `2026-01-15 +12` | `2026-02-28`, `2024-02-29`, `2026-04-30`, `2027-01-30`, `2027-01-15` |
| `TestDateAddMonthsNegativeAndZero` | `2026-03-31 -1`, `2026-01-15 -1`, `+0` | `2026-02-28`, `2025-12-15`, identity |
| `TestDateWeekdayGoldenVectors` | 14 dates spanning a leap year and a century boundary, incl. `2026-03-02` (Mon), `2026-03-03` (Tue), `2000-01-01` (Sat) | exact Monday-first values |
| `TestDateDiffDays` | `2026-03-09 - 2026-03-06`; `2026-03-01 - 2026-02-28` in a leap and a common year; `d - d` | `3`; `2`/`1`; `0`; and `a.DiffDays(b) == -b.DiffDays(a)` across the fixture |
| `TestDaysInMonthLeapRule` | all 12 months of 1900, 2000, 2024, 2026 | 48 exact values; Feb = 28/29/29/28 |
| `TestDayOfMonthResolvesPositiveAndClamps` | `(2026,2,31)`, `(2024,2,31)`, `(2026,4,31)`, `(2026,3,31)`, `(2026,3,1)` | `2026-02-28`, `2024-02-29`, `2026-04-30`, `2026-03-31`, `2026-03-01` |
| `TestDayOfMonthResolvesLastDay` | `(y,m,-1)` for Feb 2026, Feb 2024, Apr 2026, Dec 2026 | `2026-02-28`, `2024-02-29`, `2026-04-30`, `2026-12-31` |
| `TestNthWeekdayOfMonth` | 2nd Tue Mar 2026; 2nd Tue Apr 2026; 1st Fri Mar 2026; 4th Mon Jun 2026 | `2026-03-10`, `2026-04-14`, `2026-03-06`, `2026-06-22` |
| `TestNthWeekdayOfMonthLastOrdinal` | last Fri Mar 2026 (a 4-Friday month); last Fri Jul 2026 (a 5-Friday month); last Sun Feb 2024 | `2026-03-27`, `2026-07-31`, `2024-02-25` |
| `TestParseDateTimeAcceptsCanonical` | `2026-03-09T00:00`, `2026-03-09T14:00`, `2026-03-09T23:59`, `2024-02-29T09:05` | all parse; round-trip identical |
| `TestParseDateTimeRejectsNonCanonical` | **bare `2026-03-09`**; `2026-03-09T14:00:00`; `…T14:00Z`; `…T14:00+08:00`; `…t14:00`; `2026-03-09 14:00`; `…T24:00`; `…T14:60`; `…T4:00`; `2026-02-30T00:00`; `""` | every one `ErrValidation`. **The bare-date rejection pins the single-form decision** |
| `TestDateTimeAccessorsAndOrder` | `.Date()`, `.TimeOfDay()`, `.WithDate()` on `2026-03-09T14:05`; then 8 datetimes shuffled and sorted as plain strings | `2026-03-09`, `14:05`, `2026-04-01T14:05`; the sort is chronological — the fixed-width guarantee |

`TestDatesPackageDoesNotImportTime` lives in §9.2 (it covers both files).

### 9.2 Domain — `internal/domain/recurrence_test.go` (46)

**Grammar — both modes (9)**

| Name | Scenario / input | Expected |
| --- | --- | --- |
| `TestParseRuleDisambiguatesModeByFirstToken` | `FREQ=DAILY;INTERVAL=1`, `AFTER=14;UNIT=DAY` | `ModeCalendar`, `ModeCompletion`. The parser branches before reading any other token |
| `TestParseRuleAcceptsCalendarGrammar` | all four frequencies incl. **the user's six examples verbatim** (§3.2.1 table), plus `INTERVAL=366`, `BYDAY=MO,TU,WE,TH,FR,SA,SU`, `BYDAY=1MO`/`4TH`/`-1SU`, `BYMONTHDAY=-1`, `FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29` | all parse to the exact `Rule` struct |
| `TestParseRuleRejectsNonCanonicalCalendar` | lowercase; reordered (`INTERVAL=1;FREQ=DAILY`, `BYMONTHDAY=1;BYMONTH=10`); spaced; `INTERVAL=0`/`367`/`-1`; weekly with no `BYDAY`; **weekly with an ordinal (`BYDAY=2TU`)**; **monthly with a bare day (`BYDAY=MO`)**; monthly `BYDAY=2TU,3WE`; monthly `BYDAY=5TU`; monthly with both `BYDAY` and `BYMONTHDAY`; monthly with neither; `DAILY` with a qualifier; `BYMONTHDAY=0`/`32`/**`-2`**; `BYMONTH=0`/`13`; `BYMONTH` on `MONTHLY`; `YEARLY` without `BYMONTH`; `YEARLY` with `BYDAY`; `BYDAY=MO,MO`; `BYDAY=XX`; `FREQ=HOURLY`; `…;COUNT=5`; `…;UNTIL=20261231`; `…;BYSETPOS=1`; trailing `;`; `""` | every one `ErrValidation`; none panics. **`BYDAY=WE,MO` is rejected, not reordered**, and the ordinal-prefix rule makes weekly and monthly `BYDAY` syntactically disjoint |
| `TestParseRuleAcceptsCompletionGrammar` | `AFTER=1;UNIT=DAY`, `AFTER=14;UNIT=DAY`, `AFTER=6;UNIT=WEEK`, `AFTER=3;UNIT=MONTH`, `AFTER=366;UNIT=DAY` | all parse to the exact `Rule` |
| `TestParseRuleRejectsNonCanonicalCompletion` | `AFTER=0`; `AFTER=367`; `AFTER=-1`; `UNIT=YEAR`; `UNIT=day`; missing `UNIT`; reordered `UNIT=DAY;AFTER=14`; **extra `FROM=COMPLETION`**; `AFTER=14`; trailing `;`; `after=14;unit=day` | every one `ErrValidation` |
| `TestParseRuleRejectsMixedGrammars` | `FREQ=DAILY;INTERVAL=1;UNIT=DAY`; `AFTER=14;UNIT=DAY;BYDAY=MO`; `AFTER=14;FREQ=DAILY`; `FREQ=DAILY;AFTER=14` | every one `ErrValidation` — the two grammars never blend |
| `TestRuleStringIsCanonicalAndRoundTrips` | every accepted rule from both grammars | `ParseRule(r.String()) == r`, and `r.String()` equals the input byte-for-byte |
| `TestRuleGrammarCarriesNoTime` | every accepted rule, both modes | no `Rule` field holds a time; `String()` emits no `T` and no `:` |
| `TestDatesPackageDoesNotImportTime` | AST / `go list` scan of `dates.go` and `recurrence.go` | neither imports `time`; **and neither imports `crypto/sha1`** (revision 2 removed it) |

**Mode 1 — calendar-anchored `NextOccurrence` (22)**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestNextOccurrenceDailyOnTime` | `INTERVAL=1`, from `2026-03-09T00:00`, today `2026-03-09` | `2026-03-10T00:00` |
| `TestNextOccurrenceDailyRollsForward` | `INTERVAL=1`, from `2026-03-09T00:00`, today `2026-04-01` | `2026-04-01T00:00` — 23 missed days skipped |
| `TestNextOccurrenceDailyIntervalLandsOnTheLattice` | `INTERVAL=7`, from `2026-03-09T00:00`, today `2026-04-01` | `2026-04-06T00:00` — **not** today |
| `TestNextOccurrenceWeeklyEveryTuesday` | `INTERVAL=1;BYDAY=TU`, from `2026-03-03T14:00`, today `2026-03-03` | `2026-03-10T14:00` — the user's "every Tuesday" |
| `TestNextOccurrenceWeeklyCatchUpSkipsMissedDays` | `INTERVAL=1;BYDAY=TU`, from `2026-03-03T14:00`, today `2026-03-24` | `2026-03-24T14:00` — three missed Tuesdays skipped, 14:00 preserved |
| `TestNextOccurrenceWeeklySameWeek` | `INTERVAL=1;BYDAY=MO,WE,FR`, from `2026-03-02T00:00`, today `2026-03-02` | `2026-03-04T00:00` |
| `TestNextOccurrenceWeeklyRollsToNextWeek` | `INTERVAL=1;BYDAY=MO,WE,FR`, from `2026-03-06T00:00`, today `2026-03-06` | `2026-03-09T00:00` |
| `TestNextOccurrenceWeeklyIntervalSkipsWholeWeeks` | `INTERVAL=2;BYDAY=MO,WE,FR`, from `2026-03-06T00:00`, today `2026-03-06` | `2026-03-16T00:00` — two weeks on, not `2026-03-09` |
| `TestNextOccurrenceWeeklyIntervalKeepsIntraWeekDays` | `INTERVAL=2;BYDAY=MO,WE,FR`, from `2026-03-02T00:00`, today `2026-03-02` | `2026-03-04T00:00` — the interval applies to the week jump, not to each day |
| `TestNextOccurrenceWeeklyFromANonRuleDay` | `INTERVAL=1;BYDAY=MO`, from `2026-03-04T00:00` (Wed), today `2026-03-04` | `2026-03-09T00:00` |
| `TestNextOccurrenceFirstDayOfMonth` | `MONTHLY;INTERVAL=1;BYMONTHDAY=1`, from `2026-03-01T00:00`, today `2026-03-01` | `2026-04-01T00:00` — the user's "first day of the month" |
| `TestNextOccurrenceLastDayOfMonth` | `MONTHLY;INTERVAL=1;BYMONTHDAY=-1`, from `2026-01-31T00:00`, today `2026-02-01`; then from `2026-02-28T00:00`, today `2026-03-01` | `2026-02-28T00:00`; then **`2026-03-31T00:00`** — `-1` re-resolves per month, the user's "last day of the month" |
| `TestNextOccurrenceLastDayCatchUpAcrossFebruary` | `BYMONTHDAY=-1`, from `2026-01-31T00:00`, today `2026-04-15` | `2026-04-30T00:00` |
| `TestNextOccurrenceMonthlyClampsToMonthEnd` | `BYMONTHDAY=31` from `2026-01-31T09:30` (today `2026-02-01`); and from `2024-01-31T09:30` (today `2024-02-01`) | `2026-02-28T09:30`; `2024-02-29T09:30` |
| `TestNextOccurrenceMonthlyAnchorIsNotRewritten` | **mandatory.** `BYMONTHDAY=31`, stepping on time: `2026-01-31` → X → Y → Z | X=`2026-02-28`, **Y=`2026-03-31`**, Z=`2026-04-30`. A ratcheted anchor gives `2026-03-28` and fails |
| `TestNextOccurrenceMonthlyCatchUpAcrossFebruaryKeepsThe31st` | `BYMONTHDAY=31`, from `2026-01-31T09:30`, today `2026-03-15` | `2026-03-31T09:30` — catch-up re-clamps per step |
| `TestNextOccurrence2ndTuesday` | `MONTHLY;INTERVAL=1;BYDAY=2TU`, from `2026-03-10T00:00`, today `2026-03-10` | `2026-04-14T00:00` — the user's "2nd Tuesday of the month" |
| `TestNextOccurrence2ndTuesdayCatchUp` | same rule, from `2026-03-10T00:00`, today `2026-06-01` | `2026-06-09T00:00` — two missed 2nd-Tuesdays skipped |
| `TestNextOccurrenceLastFridayCrossesMonth` | `MONTHLY;INTERVAL=1;BYDAY=-1FR`, from `2026-03-27T00:00`, today `2026-03-28`; then from `2026-06-26`, today `2026-06-27` | `2026-04-24T00:00`; then `2026-07-31T00:00` (a 5-Friday July) — the user's "last Friday of the month" |
| `TestNextOccurrenceMonthlyCrossesYear` | `INTERVAL=2;BYMONTHDAY=15`, from `2026-11-15T00:00`, today `2026-11-15` | `2027-01-15T00:00` |
| `TestNextOccurrenceYearlyEveryTwoYears` | `YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14`, from `2026-10-14T00:00`, today `2026-10-14` | `2028-10-14T00:00` — the user's "October 14 every two years" |
| `TestNextOccurrenceYearlyEveryTwoYearsFeb29` | `YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29`: from `2024-02-29`, today `2025-01-01`; then from `2027-02-28`, today `2028-01-01`. Also `INTERVAL=2` from `2024-02-29`, today `2025-01-01` | `2025-02-28`; **`2028-02-29`** (the anchor is kept and returns to the 29th); and `2026-02-28` for the every-2-years case |

**Mode 1 invariants and mode-2 arithmetic (11)**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestNextOccurrenceCompletedEarlyStepsExactlyOnce` | `DAILY;INTERVAL=1`, from `2026-05-01T00:00`, today `2026-03-09` | `2026-05-02T00:00` — **`today` is a floor only** |
| `TestNextOccurrenceIsStrictlyAfterFromModeOneOnly` | every **mode-1** fixture row, including every catch-up row | `next > from` without exception. Explicitly scoped: **the assertion is not applied to mode 2** |
| `TestNextOccurrenceIsOnOrAfterTodayModeOneOnly` | every mode-1 row where `from.Date() < today` | `next.Date() >= today` |
| `TestCompletionModeIntervalFromCompletionNotDueDate` | `AFTER=14;UNIT=DAY`, from `2026-03-09T08:00`, today `2026-03-09` | `2026-03-23T08:00` |
| `TestCompletionModeLateCompletionUsesActualDate` | **mandatory.** same rule, today `2026-03-11` (2 days late) | `2026-03-25T08:00` — **14 days from the LATE completion, not 12** |
| `TestCompletionModeIgnoresRollForwardEntirely` | same rule, today `2026-09-01` (six months late) | `2026-09-15T08:00` — no lattice, no catch-up, no skipping |
| `TestCompletionModeEarlyCompletionMayGoBackwards` | `AFTER=3;UNIT=DAY`, from `2026-05-01T00:00`, today `2026-03-09` | `2026-03-12T00:00` — **earlier than `from`, and correct**. Pins why `next > from` is mode-1-only |
| `TestCompletionModeWeekUnit` | `AFTER=2;UNIT=WEEK`, from `2026-03-09T08:00`, today `2026-03-20` | `2026-04-03T08:00` |
| `TestCompletionModeMonthUnitClampsDay` | `AFTER=1;UNIT=MONTH`, from `2026-01-15T00:00`, today `2026-01-31`; and `AFTER=1` from any, today `2024-01-31` | `2026-02-28T00:00`; `2024-02-29T00:00` — clamped from the **completion** day |
| `TestCompletionModeMonthUnitRatchetsByDesign` | `AFTER=1;UNIT=MONTH` chained: today `2026-01-31` → X, then today `X.Date()` → Y | X=`2026-02-28`, **Y=`2026-03-28`** — the deliberate contrast with `TestNextOccurrenceMonthlyAnchorIsNotRewritten`. Both assertions live in the same file so the difference is impossible to miss |
| `TestCompletionModeIgnoresOccurrenceDateExceptTime` | `AFTER=7;UNIT=DAY`, today `2026-03-09`, with `from` = `2020-01-01T06:45`, `2030-12-31T06:45`, `2026-03-09T06:45` | all three return `2026-03-16T06:45` — only the time of day is read from `from` |

**Time of day, purity, and unchanged guards (4)**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestTimeOfDayCarriedVerbatimInBothModes` | every frequency and every unit, each run with `T07:15`, `T14:00`, `T23:59`, over on-time, late and early completions | the returned `TimeOfDay()` equals `from`'s in **every** case — never sampled, never derived |
| `TestNextOccurrenceIsPureGivenItsArguments` | the same `(rule, from, today)` called 100 times with the process `TZ` env changed between calls, both modes | byte-identical results; the function reads no clock of its own |
| `TestValidateItemDates` | table: all-nil; malformed `defer_date`; malformed `due_date`; **bare-date `occurrence_date`**; valid `rrule` with nil `series_id`; valid `rrule` with nil `occurrence_date`; malformed `rrule` (each grammar); **mixed grammar**; non-UUID `series_id`; **defer after due** | `ErrValidation` for each named failure; **nil for all-nil and for defer-after-due** — the latter pins the decision not to add that check |
| `TestActionOrderAndTransitionsUnchanged` | the M4 `ActionLess` fixture with all five new fields populated differently per row; the full 7×7 matrix; a deferred lowest-`sort_key` leader | the identical M4 sequence; the identical M1 matrix; the deferred item is still the leader and `IsStalled` is false |

`TestDomainHasNoDBOrHTTPImports` — `go list -deps ./internal/domain` shows no
`database/sql`, `net/http`, `internal/store`; **no `crypto/sha1`**; `time` not
newly introduced.

### 9.3 Store — `internal/store/dates_test.go` (25)

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestMigration00004Up` | open a fresh DB | `items` has exactly `defer_date, due_date, rrule, series_id, occurrence_date` added, all nullable `TEXT`; **no `recurrence_mode` column**; `projects` has none of them |
| `TestMigration00004AddsNoIndex` | `sqlite_master` before/after | the index set is unchanged — pins "no new SQL index" and the "no Down ordering constraint" consequence |
| `TestMigration00004Down` | migrate up, then goose `Down` one step | succeeds with **no error**; the five columns are gone; `items` **and** `item_contexts` still contain every row (the guard against a rebuild-and-FK-cascade) |
| `TestMigration00004DownOrderIsNotLoadBearing` | run Down with the five `DROP COLUMN`s permuted | still succeeds — documents that, unlike 00003, no index forces an order |
| `TestMigration00004PreservesExistingRows` | seed 3 items + 2 projects at 00003, then migrate up | every row's `id`, `created_at`, `updated_at`, `deleted_at` and **`server_seq` byte-identical**; the five new columns `NULL` |
| `TestMigration00004DoesNotBumpCounter` | note `counters.server_seq`, migrate up | unchanged |
| `TestMigrationIdempotentReopen` | `Open` twice | no error, no duplicate column, no duplicate index |
| `TestDateColumnsHaveNoCheckConstraints` | inspect the `items` DDL | no CHECK mentions any of the five |
| `TestItemCreateRoundTripsDateColumns` | `Create` with all five set, `occurrence_date = '2026-03-09T14:00'` | `Get` returns all five exactly, as `*string`, the datetime byte-identical |
| `TestItemCreateRoundTripsBothRuleGrammars` | one item with `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU`, one with `AFTER=14;UNIT=DAY` | both stored and returned byte-identically — the store is mode-agnostic |
| `TestItemCreateAcceptsAllNullDates` | `Create` with all five nil | succeeds; `Get` returns five nils, **not empty strings** |
| `TestItemUpdatePatchesEachDateColumn` | patch each of the five independently | only the patched column changes; a fresh `server_seq` and `updated_at` each time |
| `TestItemUpdateWritesAllFiveColumns` | set all five, then `Update` changing all five at once | all five changed in the DB — **the guard on the hand-written `UPDATE` column list** |
| `TestItemUpdateSwitchesRuleGrammar` | an item with a `FREQ=…` rule patched to an `AFTER=…` rule | stored verbatim; no residue of the old grammar anywhere |
| `TestItemUpdateClearFlags` | `ClearDeferDate` / `ClearDueDate` / `ClearRRule` | those columns `NULL`; **`series_id` and `occurrence_date` survive `ClearRRule`** |
| `TestItemFilterHasNoDateFields` | `ItemFilter{Status}` / `ItemFilter{ProjectID}` | behave exactly as at M4 — the guard that nobody added a date, series or mode filter |
| `TestSeriesIDIsNotAForeignKey` | `Create` an item whose `series_id` names an unknown id | succeeds — no FK error |
| `TestApplyItemUpdatesEveryDateColumn` | store a row, then `Apply` a newer-HLC row changing all five | all five updated — **the guard on `applyItem`'s hand-written `UPDATE`** |
| `TestApplyRejectsMalformedDate` | push `defer_date = "2026-02-30"` | `invalid` for that row only; the rest of the batch applies; nothing written for that row |
| `TestApplyRejectsBareDateOccurrence` | push `occurrence_date = "2026-03-09"` | `invalid`, that row only |
| `TestApplyRejectsMalformedRuleInEitherGrammar` | push `rrule = "freq=daily"`; push `rrule = "AFTER=0;UNIT=DAY"`; push `rrule = "FREQ=MONTHLY;INTERVAL=1;BYDAY=5TU"` | `invalid` each, that row only, rest of the batch applies |
| `TestApplyRejectsMixedGrammarRule` | push `rrule = "FREQ=DAILY;INTERVAL=1;UNIT=DAY"` | `invalid`, that row only |
| `TestApplyRejectsRRuleWithoutAnchor` | push a valid rule (each grammar) with `series_id = null` | `invalid`, that row only |
| `TestApplyDoesNotCheckSeriesIDParent` | push an item whose `series_id` names an unknown id | **applied**, not `missing_parent` |
| `TestApplyMintsNothingAndIsModeAgnostic` | push a completion (`status='done'`, `rrule` set) in each grammar | the server writes **exactly one row** each time — it never mints, never rolls forward, never computes an interval, never dedupes a series, never inspects the mode |

`TestApplyMissingDateFieldsDecodeToNull` and `TestChangesFeedCarriesDateColumns`
are folded into `TestItemCreateRoundTripsDateColumns` and
`TestApplyItemUpdatesEveryDateColumn` respectively as extra table rows —
`sync.go` needing no change is proved by the feed emitting a fully-populated
`domain.Item`.

### 9.4 API — `internal/api/dates_test.go` (16)

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestSyncItemRowCarriesDateFields` | `GET /api/sync` for an item with all five set | JSON has exactly the five keys with the stored values; `occurrence_date` in `YYYY-MM-DDTHH:MM` form |
| `TestSyncItemRowCarriesBothRuleGrammars` | one item per grammar | each `rrule` byte-identical on the wire; **no `recurrence_mode` key on either row** |
| `TestDateFieldsAreExplicitNullNotAbsent` | item with no dates | all five present as keys with value `null` in **both** the sync row and the REST DTO |
| `TestSyncProjectRowHasNoDateFields` | project row | none of the five keys present — pins "items only" |
| `TestSyncItemRowRoundTripsAsDuplicate` | take a dated, recurring row from `GET /api/sync`, `POST` it back unmodified | rejected `duplicate`, zero writes |
| `TestGetSyncItemRowIsNotTheRESTDTO` | existing guard | still passes; both carry the five, the sync row still has `deleted_at` and no `contexts` |
| `TestCreateItemAcceptsDateFields` | `POST /api/items` with all five | 201, DTO echoes them |
| `TestCreateItemAcceptsBothRuleGrammars` | one `POST` per grammar | 201 each; DTO echoes the rule byte-identically |
| `TestCreateItemRejectsMalformedDate` | `due_date = "2026-13-01"` | 422 with the `{"error": …}` shape — **not** 400, not 500 |
| `TestCreateItemRejectsBareDateOccurrence` | `occurrence_date = "2026-03-09"` | 422 |
| `TestCreateItemRejectsMalformedRule` | `FREQ=YEARLY;INTERVAL=1` (no `BYMONTH`); `AFTER=14` (no `UNIT`); `FREQ=MONTHLY;INTERVAL=1;BYDAY=MO` | 422 each |
| `TestCreateItemRejectsMixedGrammar` | `rrule = "AFTER=14;UNIT=DAY;BYDAY=MO"` | 422 |
| `TestCreateItemRejectsRRuleWithoutAnchor` | valid rule, no `occurrence_date` | 422 |
| `TestPatchItemClearsDeferDate` | `PATCH {"defer_date": null}`, then a second `PATCH` omitting the key | first clears to `null`; second leaves it untouched — both asserted |
| `TestPatchItemSwitchesRecurrenceMode` | `PATCH` a `FREQ=…` item to an `AFTER=…` rule and back | 200 each; DTO echoes the new rule; no residual qualifier from the previous grammar |
| `TestListItemsHasNoDateQueryParams` | `GET /api/items?due_before=2026-01-01&overdue=1&mode=completion` | ignored, not errors; result identical to the unfiltered call. Plus: `POST`/`PATCH` carrying dates with **no bearer token** → 401, not 200 and not 404 |

### 9.5 Sync multi-client — `internal/api/recurrence_convergence_test.go` (10)

Two in-memory clients (A and B) on the existing `fakeClient` rig against one real
handler; each diverges offline then reconciles push-then-pull until quiescent.
**Every case asserts full convergence: A's row set == B's row set == the
server's, including tombstones.**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestTwoDevicesCompleteSameRecurringInstance` | **MANDATORY — asserts the accepted degraded outcome.** Item I: `series_id=S`, `rrule=FREQ=WEEKLY;INTERVAL=1;BYDAY=MO`, `occurrence_date=2026-03-02T14:00`, `due_date=2026-03-02`. Both pull it, go offline, both complete it on the **same local day** — A mints `X`, B mints `Y` (different UUIDv7s). Reconcile. | **Two** instance rows, both live, both `occurrence_date = 2026-03-09T14:00` (mode 1 rolls both to the same lattice point), both `series_id = S`, both `next_action`. **I is `done` exactly once.** **No data loss, no lost tombstone** — A, B and the server agree row-for-row on all four rows. Each instance carries its own complete context-link set. Asserted as **the accepted outcome, not a bug** |
| `TestTwoDevicesCompleteSameCompletionModeInstance` | same shape but `rrule=AFTER=14;UNIT=DAY`, `occurrence_date=2026-03-09T08:00`; both complete offline on the **same local day** | two rows, and — because the time of day is **carried, not sampled** — their `occurrence_date` values are **byte-identical** (`2026-03-23T08:00`). A second run with the two completions on **different local days** yields twins exactly that many days apart. Both sub-cases: one series, two open instances, converged |
| `TestDuplicateInstancesAreUserResolvableInOneAction` | after either case above, A deletes one twin (tombstone + its links). Reconcile. | the twin is tombstoned on A, B **and** the server; the survivor is untouched (`updated_at`, `server_seq` byte-identical); one open instance remains. **The degraded state is one tap from correct** |
| `TestCompletingATwinDoesNotMintAThird` | with two open twins present, A completes one of them | **the soft guard fires** — the surviving twin is an open instance dated on or after today — so **no third instance is minted**. This is the case revision 2's guard could miss |
| `TestSyncedFirstDeviceProducesNoDuplicate` | the user's stated normal path: A completes I → `X`, syncs. B comes **online and pulls first**, sees I `done` and `X`, then completes `X` → `Z`. Reconcile. | a single chain I(done) → X(done) → Z(live); **exactly one open instance**; no duplicate anywhere |
| `TestReopenAndRecompleteDoesNotDoubleAdvance` | A completes I → `X`, syncs. A reopens I (`done -> next_action`) and completes it again. Run for **both** grammars. | the guard fires in both: no second mint; `X.updated_at` and `X.server_seq` byte-identical before and after; converges |
| `TestStaleOverdueInstanceDoesNotBlockTheMint` | series S has an open instance `W` whose `occurrence_date` is **in the past**, plus the current instance I. Complete I. | the mint **proceeds** — the guard filters on `>= today`, so a forgotten occurrence can never silently stall a series. Two open instances then exist and are both flagged, which is the honest state |
| `TestCalendarModeCatchUpSurvivesTheWire` | A, offline for 22 days, completes a `BYDAY=MO` instance anchored `2026-03-02T14:00` with local today `2026-03-24`. Reconnect. | the minted row's `occurrence_date == 2026-03-30T14:00` on A, B and the server — missed Mondays skipped, 14:00 intact after a round trip |
| `TestCompletionModeLateCompletionSurvivesTheWire` | A, offline, completes an `AFTER=14;UNIT=DAY` instance 5 days late (`occurrence_date=2026-03-09T08:00`, local today `2026-03-14`). Reconnect. | the minted row's `occurrence_date == 2026-03-28T08:00` everywhere — 14 days from the **late completion**, proving the mode reached the wire intact |
| `TestRecurringBatchOfflineAndRepushIsANoOp` | A offline completes 4 instances covering `BYMONTHDAY=-1`, `BYDAY=2TU`, `YEARLY`, and `AFTER=6;UNIT=WEEK`, one of them a catch-up. Reconnect, then both clients re-push their whole mirror. | one push batch, every completion and mint applied, **zero** `missing_parent`, the monthly/yearly ones on their clamped dates, A's outbox empty. On the re-push: every row `duplicate`, `counters.server_seq` unchanged, zero writes |

`TestLostTombstoneOnConcurrentSeriesDelete` from revision 2 is **folded into
`TestDuplicateInstancesAreUserResolvableInOneAction`**: with plain UUIDv7 mints,
resurrection is structurally impossible (an offline mint produces a different
id), so the remaining assertion — a deleted instance's tombstone and its link
tombstones survive on all three parties — is exactly what that case already
checks.

### 9.6 Frontend unit — `web/src/` (36)

**Domain ports** (`domain/dates.test.ts`, `domain/recurrence.test.ts`) — 9

| Name | Expected |
| --- | --- |
| `parseDateMatchesGoFixture` | the **same** accept and reject tables as the Go date tests |
| `dateArithmeticMatchesGoFixture` | `addDays`, **`addMonths` (with the day clamp)**, `weekday`, `diffDays`, `daysInMonth` — every Go fixture row identical |
| `dayOfMonthAndNthWeekdayMatchGoFixture` | `dayOfMonth` incl. `-1` and the clamp; `nthWeekdayOfMonth` incl. `-1` in 4-Friday and 5-Friday months — identical |
| `parseDateTimeMatchesGoFixture` | the same accept and reject tables, **including the bare-date rejection**; `.date()`, `.timeOfDay()`, `.withDate()` identical; the shuffle sorts chronologically |
| `parseRuleMatchesGoFixture` | **both** grammars: the same accept table (incl. the user's six examples), the same reject table (incl. `BYDAY=WE,MO` rejected not reordered, `BYMONTHDAY=-2`, `BYDAY=5TU`, weekly-with-ordinal, monthly-without-ordinal), and the same **mixed-grammar** rejections |
| `ruleStringAndModeMatchGoFixture` | `parseRule(rule.toString())` round-trips for every accepted rule in both grammars; the mode dispatches on the first token identically |
| `nextOccurrenceCalendarModeMatchesGoFixture` | **every** mode-1 row of §3.2.5 byte-identical — on-time, catch-up, month-end clamp, anchor preservation, `-1` day, `2TU`, `-1FR`, yearly, Feb 29, completed-early |
| `nextOccurrenceCompletionModeMatchesGoFixture` | **every** mode-2 row of §3.2.5 byte-identical — on-time, late, months-late, early-goes-backwards, week unit, month clamp, month ratchet, occurrence-date-ignored-except-time |
| `portFilesArePureAndSha1Free` | source-level: neither `dates.ts` nor `recurrence.ts` contains `new Date`, `Date.now`, `toISOString` or `getTimezoneOffset`; and **no `sha1`, no `uuidv5`, no namespace constant anywhere under `web/src`** — pins the revision-2 deletion |

**Schema / upgrade** (`db/schema.test.ts`) — 6

| Name | Scenario | Expected |
| --- | --- | --- |
| `v3UpgradeBackfillsDateDefaults` | a **real v2** DB with 4 items + 2 projects lacking the keys, close, open at v3 | every item has the five keys `=== null`; **projects untouched** |
| `v3UpgradeDoesNotTouchSyncColumns` | same fixture, recorded before/after | every row's `updated_at`, `created_at`, `deleted_at`, `live`, `server_seq` identical |
| `v3UpgradeDoesNotEnqueue` | v2 DB with 2 pre-existing outbox entries + 6 rows, open at v3 | outbox contains **exactly** the same 2 entries — same `seq`, `kind`, `id`, `updated_at`, `attempts`, `last_error`; `meta.hlc` unmoved |
| `v3UpgradePreservesUnknownKeys` | a v2 row carrying extra keys | keys survive verbatim |
| `v3CarriesForwardEveryV2Index` | after upgrading, query `[live+status]`, `[live+project_id]`, `[live+status+project_id]`, `[live+item_id]`, `[live+context_id]`, `[item_id+context_id]`, `[kind+id]` | all still work — removing a key from a version drops the index |
| `seriesIdIndexQueryableAndOmitsNonRecurring` | 3 recurring items across 2 series + 5 non-recurring | `where('series_id').equals(S)` returns exactly that series' rows, and the index contains **only** the 3 recurring rows — IndexedDB does not index `null`, and here that is desired. Pinned so nobody "fixes" it into a scan |

**Write path** (`db/mutate.test.ts`) — 18

| Name | Scenario | Expected |
| --- | --- | --- |
| `setItemDatesWritesOneRowAndClearsWithNull` | set defer + due, then `{ dueDate: null }` | one write each, one outbox entry each; `due_date === null` and `defer_date` untouched after the second |
| `setItemDatesRejectsMalformedDate` | `deferDate = '2026-02-30'` | throws; **zero** mirror writes, **zero** outbox entries, `meta.hlc` unmoved |
| `setRecurrenceSeedsSeriesIdToOwnId` | first `setRecurrence` on an item with `series_id === null`, each grammar | `series_id === item.id`, `rrule` canonical, `occurrence_date` in full `T` form |
| `setRecurrenceRejectsBareDateAnchor` | `occurrenceDate = '2026-03-09'` | throws; zero writes, zero outbox entries |
| `setRecurrenceRejectsMalformedOrMixedRule` | `'every monday'`; `'AFTER=0;UNIT=DAY'`; `'FREQ=DAILY;INTERVAL=1;UNIT=DAY'` | throws each; zero writes, zero outbox entries |
| `setRecurrenceSwitchesModeCleanly` | a `FREQ=MONTHLY;…;BYDAY=2TU` item set to `AFTER=14;UNIT=DAY` | `rrule` replaced wholesale; no residual qualifier; `series_id` and `occurrence_date` preserved |
| `setRecurrenceNullClearsRuleOnly` | clear a rule | `rrule === null`; **`series_id` and `occurrence_date` survive** |
| `completeCalendarModeMintsOneInstanceWithAFreshUuidV7` | complete a `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO` instance on time | 2 item rows, 2 outbox entries, **one** Dexie transaction; the minted id is a valid **v7** and is **not** derivable from `(series_id, occurrence_date)` |
| `completeCalendarModeRollsForwardPastMissedOccurrences` | occ `2026-03-02T14:00`, today `2026-03-24` | minted `occurrence_date === '2026-03-30T14:00'`; **no intermediate rows** for the skipped Mondays |
| `completeCalendarModeCompletedEarlyStepsOnce` | occ `2026-05-01T00:00`, today `2026-03-09` | minted `occurrence_date === '2026-05-02T00:00'` |
| `completeCompletionModeUsesTheCompletionDate` | `AFTER=14;UNIT=DAY`, occ `2026-03-09T08:00`, completed 2 days late (today `2026-03-11`) | minted `occurrence_date === '2026-03-25T08:00'` — **14 days from the late completion, not 12** |
| `completionModeDoesNotDeriveTheDateFromCompletedAt` | complete with the fake wall clock set so the **HLC's UTC day differs from the local day** (e.g. 23:30 local, UTC already tomorrow) | the minted date is `localToday() + interval`, **not** the HLC-derived day — pins the named wrong move |
| `timeOfDayCarriedVerbatimInBothModes` | complete a `T07:15` instance in each mode, on time and late | the minted `occurrence_date` ends `T07:15` every time; the wall-clock minute of completion never appears |
| `completeCarriesForwardFieldsAndOffsets` | instance with title, note, project_id, `sort_key 4.5`, `delegated_to 'Bob'`, due offset 0, defer offset 3 | all carried verbatim; `status === 'next_action'`, `completed_at === null`, `source_item_id === completedId`; the due/defer offsets preserved relative to the **new** occurrence, asserted for both an on-time and a catch-up jump. **`sort_key === 4.5`, not `maxKey + 1`** |
| `completeMintsContextLinksWithFreshIds` | instance with 2 live links and 1 tombstoned link | exactly **2** new link rows with fresh UUIDv7 ids on the new instance; the tombstoned link **not** carried forward |
| `mintGuardBehaviour` | table over: a later open sibling (`>= today`); a sibling that is `done`; one that is `trash`; one that is tombstoned; one whose occurrence is **in the past**; and the item itself | suppressed **only** for the first; the past-dated sibling and the done/trash/tombstoned ones all let the mint proceed. Run for **both** modes |
| `completeMintRollsBackAsOneAndIssuesZeroFetches` | force the mint's `put` to throw; separately run offline | on the throw: the completion is rolled back too — source still `next_action`, `completed_at` null, **zero** outbox entries, no minted row. Offline: `fetch` called **0** times |
| `undoCompleteTombstonesOnlyWhatItMinted` | (a) complete then undo; (b) guard-suppressed mint then undo | (a) minted row `live === 0` with a `deleted_at`, its links tombstoned, source restored to its prior status with `completed_at === null`, **one** transaction; (b) `mintedId` was `null`, `spawnedIds` empty, and the pre-existing instance is **untouched** |

Plus `everyDateMutationGoesThroughWriteOp` — module inspection: no new entry
point stamps an HLC, writes `meta.hlc` or touches `outbox` outside `writeOp`.

**Queries** (`db/queries.test.ts`) — 13, and **Routing / boot** — 8

| Name | Scenario | Expected |
| --- | --- | --- |
| `localTodayUsesLocalComponentsNotUtc` | a fixed `Date` at 23:30 local in a timezone where UTC is already the next day | the **local** `YYYY-MM-DD`, provably different from `toISOString().slice(0,10)` |
| `deferredAndOverdueBoundaries` | `defer_date` and `due_date` each = yesterday / today / tomorrow; plus a both-null row | deferred: `false`/**`false`**/`true`; overdue: `true`/**`false`**/`false`; both-null neither |
| `occurrenceTimeNeverMakesSomethingOverdue` | `occurrence_date = today + 'T09:00'`, `due_date = today`, evaluated "after 09:00", both modes | `isOverdue === false` — the time is display/sort only |
| `inboxQueueExcludesDeferredButShowsThemInTheGroup` | 2 live inbox items, one deferred a week out, one deferred to **today** | the queue has the non-deferred one **and the deferred-to-today one**; `inboxDeferred` has exactly the week-out one, ordered by `defer_date` |
| `engageNextExcludesDeferredIncludesOverdue` | 3 live next actions, one deferred, one overdue | 2 results, the overdue one present |
| `engageNextSortsOverdueFirstThenDueThenUndated` | rows due yesterday, today, next month, and two undated | overdue, due-today, due-next-month, then the two undated in `(created_at, id)` order |
| `engageNextSortsByOccurrenceTimeWithinADay` | three rows all `due_date === today`, occurrences `T14:00`, `T09:00`, `T18:30` | order `09:00, 14:00, 18:30` — **the one place the time changes behaviour** |
| `engageUndatedOrderIsUnchangedFromM4` | 4 next actions, no dates at all | byte-identical order to the M4 assertion |
| `engageWaitingExcludesDeferredSomedayShowsIt` | a deferred `waiting_for` and a deferred `someday` | absent; **present** — pins the someday decision |
| `engageScheduledListsDeferredDuedAndScheduled` | one deferred, one due-next-month, one with only an `occurrence_date`, one bare `next_action` | the first three, ordered by `(defer_date ?? due_date ?? occDate, occurrence_date)`; the bare one absent |
| `engageLeaderRulesUnchangedAndFilterComposes` | the M4 leader-scope case plus a dated + context filter | `engageLeaderIsProjectWideNotFilterScoped` still passes; AND across dimensions, OR within contexts intact |
| `deferredLeaderStillLeadsButIsFilteredFromEngage` | **key case.** Project P: leader `L` (`sort_key 1`, deferred a month out), `M` (`sort_key 2`, undated) | `leadingNextActionId(P) === L` (date-blind); `engageList(next)` contains **neither**; `projectSummaries()` reports P **not stalled** |
| `openInstancesAndDuplicateFlagUseDifferentPredicates` | series A: one open dated future + one open dated **past**. Series B: two open dated future. Series C: one open + two done. | `openInstancesOfSeries(A, today)` returns **only** the future one (the guard's question); `duplicateSeriesIds()` returns **`{A, B}`** — the flag is date-blind on purpose, so a missed occurrence beside a current one is also surfaced. Series C in neither |
| `parseEngageFiltersAcceptsScheduled` | `?list=scheduled`; `?list=zzz`; `?list=`; legacy `?time=15&energy=low` | the first parses; the rest fall back to `list: 'next'`, never throwing |
| `engageSearchRoundTripsIncludingScheduled` | `parseEngageFilters(engageSearch(f)) === f` for 6 fixtures | round-trips |
| `startupStepsStillZeroAtRender` | existing assertion | all four startup steps at **0** calls when `render()` returns, then in the exact order |
| `firstCommitIsCaptureAloneAtRoot` | existing assertion | unchanged |
| `screensAreLazyLoaded` | `App.tsx` static imports | no screen module, including nothing under `ui/dates/` |
| `recurrenceNotOnTheCapturePath` | `App.tsx` and `Capture.tsx` static imports | neither imports `domain/recurrence`, `domain/dates` or `ui/dates/` |
| `tabBarImportsNoDexieOrQueries` | `TabBar.tsx` imports | only `../../nav` and types — the guard against an overdue tab badge |

### 9.7 Frontend integration — `web/src/ui/` (17)

| Name | Scenario | Expected |
| --- | --- | --- |
| `clarifyOrganizePanelHasFiveControls` | open the organize panel on an `n` decision | exactly five controls: contexts, project, defer, due, repeat. **No minutes control, no energy control.** Every date input is `type="date"` with the 16 px class |
| `clarifyDeferBranchWritesDeferDate` | `a` → `n` → set defer `2026-04-01` → Enter | one item row: `status === 'next_action'`, `defer_date === '2026-04-01'`, `due_date === null`, `rrule === null`; one outbox entry |
| `repeatControlDefaultsToNoRepeat` | open the panel | neither mode is pre-selected as active; committing without touching Repeat writes `rrule === null` |
| `repeatModeToggleSwitchesEditors` | tap "On a schedule", then "After I complete it" | the frequency/day pickers are replaced by the number+unit pair; **no leftover control from the other mode is rendered** |
| `repeatModeToggleDiscardsOtherModeQualifiers` | configure `2nd Tuesday`, switch to completion mode, commit | the written `rrule` is `AFTER=…;UNIT=…` with **no** `BYDAY` residue; the anchor is kept |
| `calendarModeWritesCanonicalWeeklyRule` | Weekly / every 2 / Mon+Thu, anchor `2026-03-02`, no time | `rrule === 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'`, `series_id === item.id`, `occurrence_date === '2026-03-02T00:00'` — the UI hand-built neither string |
| `calendarModeWritesOrdinalWeekdayRule` | Monthly → "Day of week" → 2nd + Tuesday; and Monthly → "Day of week" → Last + Friday | `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU` and `…;BYDAY=-1FR` |
| `calendarModeWritesLastDayOfMonthRule` | Monthly → "Day of month" → the "Last day" chip | `FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1` |
| `calendarModeWritesYearlyRule` | Yearly / every 2 / October / 14 | `FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14` |
| `completionModeWritesCanonicalRuleAndSeedsAnchor` | "After I complete it" → 14 → days | `rrule === 'AFTER=14;UNIT=DAY'`; the "Next due" field is **pre-seeded to today + 14 days** and that value is what lands in `occurrence_date` |
| `repeatWithTimeWritesTheAnchorTimeAndNotTheRule` | any mode, "add a time" → 14:00 | `occurrence_date` ends `T14:00`; the `rrule` string is **unchanged** (the grammar carries no time) |
| `describeRuleRendersBothModes` | badges for `FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU` and `AFTER=14;UNIT=DAY` | "2nd Tuesday of every month" and "14 days after completion" (wording may change; the test asserts each mode renders a non-empty, mode-appropriate string) |
| `clarifyOrganizeKeysFocusDateControls` | press `d`, `u`, `r` in the panel | each focuses its control; a literal `d` typed **into a focused date input** changes nothing else |
| `inboxAndClarifySkipDeferredItems` | 2 inbox items, one deferred + 2 more deferred | the clarify queue shows only the undeferred one; the Inbox count reads "1 unprocessed item" and a collapsed "Deferred (N)" group expands to the rest |
| `engageBadgesOverdueDueTodayAndOccurrenceTime` | 2 overdue + 1 due today + 1 undated; plus one `T00:00` and one `T14:00` occurrence | 2 red "Overdue" badges, one "Due today", header "2 overdue", overdue rows first; the `T00:00` row renders date-only, the `T14:00` row renders "…, 2pm" |
| `engageDeferredRowAppearsAfterMidnight` | one item deferred to tomorrow; advance the fake clock past local midnight and fire `useToday`'s timer | the row appears with **zero** Dexie writes, **zero** outbox entries and **zero** fetch calls |
| `duplicateSeriesBadgeAppearsAndClearsOnDelete` | two open instances of one series | **both** rows carry the amber "Repeating: 2 open — keep one" badge; deleting one clears the badge on the survivor on the next liveQuery tick — the one-tap resolution asserted end to end |

Plus, carried from M4 and still asserted: `engageScheduledTabListsTickler`
(the fourth tab round-trips through the URL),
`projectDetailBadgesDeferredLeaderAndIsNotStalled`, and
`completingRecurringLeaderRederivesSlotToTheNewInstance` (exactly 2 rows written
— the completion and the mint — with **no** promote write).

### 9.8 Manual — the checks that decide the milestone (10)

Run on the real tunnel hostname, not localhost. Record results in `web/DOX.md`.

1. **Capture latency, unchanged budget.** Screen-record at 60 fps: cold start
   from the icon and from the Quick-capture shortcut, tap → caret visible.
   **< 500 ms.** A regression fails the milestone regardless of everything else.
2. **Offline recurrence, mode 1.** Airplane mode, kill from recents, relaunch.
   Complete a "2nd Tuesday of the month" task with a 2 pm anchor. Confirm the
   next instance is next month's 2nd Tuesday, **still at 2 pm**, with its
   contexts. Reconnect; confirm one instance on the desktop app.
3. **Offline recurrence, mode 2.** Same, with "every 14 days after I complete
   it", completed **3 days late**. Confirm the next instance is 14 days from
   **today**, not 11.
4. **Two-device double completion — the accepted degraded case.** Both devices
   offline holding the same instance; complete it on each. Reconnect both.
   **Two instances appear, both badged "Repeating: 2 open — keep one", on both
   devices.** Delete one; confirm the badge clears everywhere and no data was
   lost. Then complete the survivor and confirm **no third instance** appears.
5. **Mode-1 catch-up.** Set a `BYDAY=TU` series anchored three weeks in the past
   and complete it. Confirm it lands on the **next** Tuesday on or after today,
   and that **no intermediate instances** were created.
6. **Month-end, both modes.** Mode 1 "last day of the month" anchored 31 January,
   completed mid-March → **31 March**. Mode 2 "every 1 month after completion"
   completed 31 January → 28 February, then completed 28 February → **28 March**
   (the deliberate ratchet).
7. **Midnight rollover.** Leave the app open (foreground, then backgrounded) past
   local midnight with an item deferred to that day. It must appear with no
   reload and no manual sync.
8. **Android entry.** Native date and time pickers open on tap, no zoom on focus
   (16 px), every target ≥ 48 px, the mode toggle and the ordinal-weekday picker
   are reachable one-handed, and a repeat with no time shows date-only.
9. **Migration on a real M3/M4 database.** Copy the live DB, run the new binary:
   00004 applies, `counters.server_seq` unchanged, an existing installed client
   does **not** re-pull its entire mirror. Then open that client and confirm the
   Dexie v3 upgrade created **zero** outbox entries and the `series_id` index
   built without error.
10. **Lighthouse PWA audit** still passes (installable, offline `start_url` 200,
    no `Cache-Control` warning on `sw.js`), and **deploy twice** to confirm an
    installed client picks up the new service worker on the second launch.

