# internal/domain

## Purpose
The GTD rules and entities: `Item`, `Project`, `Context`, `ItemContext`, the item
status state machine, the derived single-next-action rule, ID generation, the
hybrid logical clock, and input validation. This is the part worth unit-testing
hard — everything here is pure and deterministic.

## Ownership
- `item.go`, `project.go`, `context.go`, `item_context.go` — the entity structs
  and their status enums (`Status`, `ProjectStatus`) with `Valid()`.
- `transitions.go` — `(Status).CanTransitionTo(Status) bool`, the whole state
  machine. **It governs *moves*, not creation: an item's first status may be
  any valid status**, and no code path feeds an initial status through it.
  `store.Apply` shape-validates a created row (`Status.Valid()`) and checks
  nothing else about its status. That is why the client has been able to create
  `next_action` rows since M4 (`addProjectAction`) and any of
  `next_action` / `waiting_for` / `someday` since M15 (`addTask`) with **no
  change in this package** — the finding that decided M15's scope.
- `actions.go` — `ActionLess`, `LeadingNextAction`, `IsStalled`: the derived
  "single next action per project" and "stalled project" rules.
- `validate.go` — `ValidateItem`, `ValidateProject`, `ValidateContext`,
  `ValidateItemDetail`, `ValidateItemDates`.
- `template.go` (M23) — `ProjectTemplate` (one synced row whose `Actions` is
  the stored JSON text, verbatim), `TemplateAction`, `ParseTemplateActions`
  and `ValidateProjectTemplate`, plus the two bounds `MaxTemplateActions` (50)
  and `MaxTemplateActionCtxs` (20). The parser is strict about shape (an
  array of objects with string fields; a `null` or array element is an
  error) and **ignores unknown keys**, so a later client may add a field
  without a stale server rejecting it. An action's status is `next_action`
  or `waiting_for` only. Context ids must be UUID text, but they are soft
  references: nothing here or in `../store` treats them as parents.
- `dates.go` — the civil `Date` (`YYYY-MM-DD`) and `DateTime`
  (`YYYY-MM-DDTHH:MM`) types, `Weekday`, and all of their hand-rolled
  arithmetic: `ParseDate`, `ParseDateTime`, `AddDays`, `AddMonths`, `Weekday`,
  `DiffDays`, `DaysInMonth`, `DayOfMonth`, `NthWeekdayOfMonth`, `MakeDate`,
  `MakeDateTime`, `WithDate`, `TimeOfDay`. Plus the occurrence-length bound,
  `MaxOccurrenceMinutes` (1439) and `ValidOccurrenceMinutes(n int) bool` — the
  **only** end-time surface Go has. All end-time *arithmetic* (the wrap, the
  range wording) is client-only; see the port rule below.
- `recurrence.go` — the two recurrence grammars and the mode-branching
  `NextOccurrence`: `Mode`, `Freq`, `Unit`, `Rule`, `ParseRule`,
  `(Rule).String`.
- `ids.go` — `NewID() string` (UUIDv7).
- `hlc.go` — the `HLC` type and its fixed-width string codec, `NewNodeID`, and
  `Clock` (the process-owned hybrid logical clock the store stamps from).
- `errors.go` — the sentinels `ErrValidation`, `ErrInvalidTransition`,
  `ErrNotFound`, `ErrMalformedHLC` (wraps `ErrValidation`), and `ErrClockDrift`
  (standalone — a protocol condition, never a per-request 422).
- Not owned: persistence (`../store`), HTTP and status-code mapping (`../api`),
  clock construction and seeding (`../store` builds the process `Clock`).

## Local Contracts
- **No database and no HTTP imports.** This package may import only the stdlib
  and `github.com/google/uuid`. Anything that needs `database/sql`,
  `net/http`, or `../store` belongs in a caller, not here. This is a hard rule
  from the root DOX.
- Entity structs carry the four sync columns — `Id`, `CreatedAt`, `UpdatedAt`,
  `DeletedAt *string`, `ServerSeq` — but this package never assigns
  `ServerSeq` or `UpdatedAt`; the store does, inside a transaction.
- `Item` also carries the M4 fields `DelegatedTo string`, `SortKey float64` and
  `SourceItemID *string`; `Project` carries `SourceItemID *string`. There is no
  energy or time-available field and none is wanted — see `../store/DOX.md`.
  `SourceItemID` is a **soft provenance breadcrumb**, not a foreign key: it
  records which inbox item a clarify decomposition spawned this row from, may
  point at a row that does not exist, and nothing may reject a write because of
  it.
- `Item` carries **five** scheduling fields, all nullable: `DeferDate`, `Rrule`,
  `SeriesID`, `OccurrenceDate` (all `*string`) and `OccurrenceMinutes` (`*int`).
  **`Project` carries none
  of them** — dates are items only. There is **no `DueDate`** and no deadline
  concept anywhere: M10 removed it, and nothing in this product can make a row
  "overdue" (`TestItemHasNoDueDateField` pins the struct, and
  `TestItemHasTheOccurrenceMinutesField` pins the fifth field's type).
  - `DeferDate` is a civil `YYYY-MM-DD` local day, **no time**. It is compared
    against the device's local today, and a time on it would demand a
    minute-resolution ticker to keep the defer filter honest.
  - `OccurrenceDate` is a civil `YYYY-MM-DDTHH:MM` local **wall-clock** datetime
    — no zone offset, no seconds, and **no bare-date form** (a date-only chore
    or appointment stores `T00:00`). One canonical form, because `"2026-03-09"`
    sorts *before* `"2026-03-09T00:00"` under byte comparison and two accepted
    forms would interleave correctly only by accident.
  - **`OccurrenceDate` without an `Rrule` is a one-off** — "this happens on
    Tuesday at 14:00", as distinct from "defer until Tuesday". It needs no field
    and no rule of its own: the rule ⇒ anchor implication below is
    one-directional, so a lone anchor was always legal. With an `Rrule` it is
    the anchor of a series.
  - **`OccurrenceMinutes` is the occurrence's LENGTH in whole minutes
    (`0 < n < 1440`), not an end datetime, and the distinction is the whole
    design.** An end datetime would have to be *after* `OccurrenceDate` and less
    than a day later — a **cross-field** invariant, in an engine whose merge is
    whole-row last-writer-wins with no cross-field awareness. Four separate
    client writers touch `OccurrenceDate`; any one that moved the start without
    recomputing the end would store `end < start`, which `ValidateItemDates`
    rejects `invalid` — and because `../store`'s `validateChange` runs *before*
    `deleted_at` is read, that row would also become **undeletable**. A length
    cannot be broken that way: moving a start leaves a still-valid row meaning
    "the same length, moved". It also makes the client's recurrence mint carry
    the field **verbatim**, with no offset arithmetic and **no month-end case at
    all** — contrast the defer date, which must be carried as an offset. Do not
    "improve" this into an `OccurrenceEnd` column; the analysis is in
    `../../docs/m17-end-times-chores-and-defers-design.md` §3.1.
  - **`OccurrenceMinutes` with no `OccurrenceDate` is legal and inert**, on the
    `SeriesID` precedent rather than the `Rrule` one. A rule *needs* an anchor to
    mint, so a rule without one is rejected; a length is an **attribute of** an
    occurrence, like its time of day, so an orphan is merely meaningless and
    every read guards on `OccurrenceDate != nil` first. Rejecting it would buy
    nothing and create the undeletable-row class above
    (`TestValidateItemDatesAcceptsMinutesWithNoOccurrence`). The client clears
    both together anyway — client stricter than server, the direction M9's
    one-way invariant permits.
  - `SeriesID` is a **soft grouping key**, not a foreign key, on the same terms
    as `SourceItemID`: it may dangle, nothing cascades on it, and `../store`
    excludes it from `checkParents`.
  - The four string fields are nullable, never empty-string: `''` sorts below
    every real date, so an undated row would sort as the earliest-dated one.
- **The recurrence mode is the rule string's first token, never a stored
  column.** `FREQ=…` is calendar-anchored, `AFTER=…` is completion-anchored, and
  `ParseRule` dispatches on that prefix before reading anything else. A
  `recurrence_mode` column would duplicate a fact already in `Rrule` with no
  rule for resolving a disagreement.
- `Status` values: `inbox`, `next_action`, `waiting_for`, `someday`,
  `reference`, `done`, `trash`. `project` is **not** an item status — a project
  is its own entity, and an item joins one via `Item.ProjectID`.
- **Adding a value to `Status` or `ProjectStatus` obliges three other edits**,
  and only two of them are test-enforced: a migration widening the
  `items.status` / `projects.status` CHECK (**not** enforced — see the residual
  recorded in `../store/DOX.md`), the `itemStatusMirror` /
  `projectStatusMirror` in `../store/sync_apply_test.go`, and the TypeScript
  port plus its shared fixture. A value `Valid()` accepts that the CHECK omits
  is a whole-batch HTTP 500 on the sync push, not a per-row rejection.
  `Valid()` stays a plain `switch`: an exported slice for it to read would be
  production code bought for a test's benefit.
- State machine, exactly:
  - `s -> s` is always allowed (no-op patch).
  - any active state (`inbox`, `next_action`, `waiting_for`, `someday`,
    `reference`) -> any other active state, or -> `done`.
  - any state -> `trash`.
  - `trash -> inbox` only (restore). `trash` -> anything else is rejected.
  - `done -> next_action` only (reopen). `done` -> anything else is rejected.
  - A transition involving an unrecognised status is always rejected.
- `ProjectStatus` (`active`, `someday`, `done`, `dropped`) has **no** transition
  machine — any value may move to any other.
- **The single next action is derived, never stored** (`actions.go`). A
  project's next action is the live `next_action` item with the lowest
  `(SortKey, CreatedAt, Id)` under `ActionLess`; `LeadingNextAction` returns `""`
  when there is none, and `IsStalled` reports that case for an **active**
  project only. `ActionLess` must stay a **total** order — `Id` is a unique
  UUIDv7, so it always breaks the final tie. This is why two devices that
  promote different actions offline converge with no repair write: the leader is
  a `min()` over a set, so every party computes the same answer. Promotion
  writes one row's `SortKey`; the incumbent is never touched.
  - **`IsStalled` is deliberately blind to `waiting_for` and `someday`**, so a
    project whose remaining actions are all delegated — or all parked — **is
    stalled** and gets pinned in the client's "Needs a next action (N)" section.
    That is correct GTD: a project blocked on someone else still needs a next
    action *from you*, usually a deferred "follow up" action. Do not "fix" it —
    the change would touch this file, its TypeScript port and **both** fixture
    tables, in order to weaken the one signal that pinned section carries. The
    client softens the wording in the project detail view only; see
    `../../web/src/ui/DOX.md`.
- Validation: title/name required after `strings.TrimSpace`; title max 500
  runes, context name max 100 runes, free text (note, outcome) max 100k runes,
  `delegated_to` max 200 runes (empty allowed) — counted with
  `utf8.RuneCountInString`, which the client's guard must match
  scalar-for-scalar (`Array.from(...).length`), because a value the client
  accepts and the server rejects comes back `invalid` and **never clears that
  row's outbox entry**. That agreement is now a **port pair**
  (`web/src/domain/validate.ts`) against a shared fixture, not a convention.
  Two things the port must get right, both pinned by tests:
  - **`strings.TrimSpace` is not `String.prototype.trim`.** The two sets differ
    on exactly two code points: Go trims `U+0085` (NEL) and `U+00A0` (NBSP),
    JS does not; JS trims `U+FEFF`, Go does not. So `"x" + U+0085` is *blank
    enough* for Go to reject as over-length-after-trim and not for JS, and
    `U+FEFF` alone is blank to JS and a valid one-rune title to Go. The client
    carries Go's 25-member `unicode.IsSpace` set verbatim; nothing else is safe
    in both directions.
  - **The rune counts agree on astral scalars.** `utf8.RuneCountInString` and
    `Array.from(s).length` both count scalars, measured not assumed
    (`TestRuneCountAgreesOnAstralScalars` and its TypeScript twin).
- **`checkRequiredText` trims before counting, so it is not by itself
  sufficient to satisfy the storage CHECK.** SQLite's `length()` sees the
  untrimmed value and truncates it at the first `U+0000`, so a value this
  package accepts can still violate `length(col) BETWEEN 1 AND max`. The
  storage-shape gate is `storableText` in `../store`, **deliberately** — it is
  the exact arithmetic of a CHECK constraint, which is a SQL fact, and this
  package stays free of SQL facts. Do not move it here.
- `ValidateItemDetail` additionally rejects a **non-finite `SortKey`** (`NaN`,
  `±Inf`): a NaN makes `ActionLess` non-total and the derived next action
  nondeterministic across devices. Every failure wraps `ErrValidation` so
  callers use `errors.Is`.
- `ValidateItemDates(deferDate, rrule, seriesID, occurrenceDate *string, occurrenceMinutes *int)`
  checks the five fields: `defer_date` parses under `ParseDate`,
  `occurrence_date` under `ParseDateTime` (**a bare `YYYY-MM-DD` is rejected
  here** — the one place a stale client trips), `series_id` is UUID text,
  `occurrence_minutes` satisfies `ValidOccurrenceMinutes` **and nothing else**
  (no cross-field clause — see the orphan rule above), and a
  non-nil `rrule` parses under `ParseRule` **and requires both `series_id` and
  `occurrence_date`** (neither mode can mint without a series and an anchor).
  **The implication is one-directional**: an anchor never requires a rule, which
  is what makes the one-off legal.
  - **Arity history, because it is the safety mechanism and not trivia.** It went
    from five to four in M10 by *deleting* the `dueDate` slot, and back to five
    in M17 by *adding* `occurrenceMinutes`. **M17 did not restore M10's slot** —
    different name, different type, different meaning — and the still-standing
    rule is: never restore a removed slot as an ignored `_`. Both changes were
    safe for one reason only: the compiler breaks **every** call site on an arity
    change (`../store/sync_apply.go`, and `../api/items.go` twice). M17's commit
    plan learned this the hard way — a plan that promised per-commit greenness
    across the three packages could not hold, and the recorded rule is in that
    milestone's design §8.
  - `validate.go` imports `github.com/google/uuid` (within this package's allowed
    set) for the `series_id` check.
- **Recurrence has two modes and they are different functions, not one function
  with a flag** (`recurrence.go`). Both grammars are parsed **canonical-only**:
  lowercase, reordered keys, whitespace, leading zeros (`INTERVAL=01`), `+1`, a
  trailing `;`, a duplicate key and any mixing of the two grammars are all
  `ErrValidation`. A lenient parser plus a canonical serializer would let two
  devices store byte-different strings for the same semantics, and per-entity
  LWW would then flap between them forever. `ParseRule(r.String()) == r` always.
  - **Calendar** — `FREQ=<DAILY|WEEKLY|MONTHLY|YEARLY>;INTERVAL=<1..366>` plus a
    per-frequency qualifier, keys in the fixed order
    `FREQ, INTERVAL, BYMONTH, BYDAY, BYMONTHDAY`. Weekly `BYDAY` is 1–7 distinct
    plain codes in Monday-first order and **forbids** an ordinal prefix; monthly
    `BYDAY` is **exactly one** ordinal day (`2TU`, `-1FR`, ordinals `1..4` and
    `-1`). The two forms are therefore syntactically disjoint, so RFC 5545's
    overloading of `BYDAY` cannot become an ambiguity here. `BYMONTHDAY` is
    `1..31` or **`-1`** (last day) — `-1` is the only negative accepted.
    `BYMONTH` is required for `YEARLY` and forbidden elsewhere.
  - **Completion** — `AFTER=<1..366>;UNIT=<DAY|WEEK|MONTH>`, two tokens and
    nothing else. There is deliberately no `FROM=COMPLETION` token: it would be
    a constant on every rule of that shape and would invite a second canonical
    form that omits it.
  - **The grammar carries no time of day.** It describes the pattern; the clock
    lives in `occurrence_date` and is carried verbatim by the caller's mint.
- **`NextOccurrence(r, from, today)` branches on the mode, and its two arguments
  mean different things in each branch.**
  - *Calendar*: `from` is the lattice anchor and `today` is a **floor**. The
    result is the earliest lattice point **strictly after `from`** whose date is
    **on or after `today`** — missed occurrences are skipped, never replayed.
    Invariant: `next > from`. The month-end clamp applies to the **output only,
    afresh at every step**, so the anchor is never rewritten: `BYMONTHDAY=31`
    runs 31 Jan -> 28 Feb -> **31 Mar**.
  - *Completion*: `today` **is** the completion date and is the sole date input;
    `from`'s date is ignored and supplies only the time of day. The result is
    `today + interval`, with `UNIT=MONTH` clamping the day. Invariant:
    `next.Date() > today`. **`next` may be earlier than `from`** when something
    is completed long before it was due — that is correct, and it is why
    `next > from` is asserted for calendar mode only.
  - *Both*: the time of day is carried verbatim from `from`, never sampled from
    a clock and never derived from the rule.
  - **A completion-anchored rule says nothing about its FIRST occurrence, and
    that is a domain fact with a client consequence (M17).** This branch is the
    only thing in the system that computes "N after completion", and it runs only
    when something is *completed*. A chore that has never been completed
    therefore has no derived due date, so a freshly created one is legitimately
    anchored to **today** — "every 14 days after I do it" means *due now, and the
    countdown starts at the first completion*. The client's When control used to
    seed a new chore at `today + N`; that was a UI convention with no counterpart
    here, and M17 deleted it. Stated in this package because it is a property of
    the rule, not of a surface, so no caller may vary it.
  - **Mode 2 ratchets and mode 1 does not** (`AFTER=1;UNIT=MONTH` runs 31 Jan ->
    28 Feb -> 28 Mar). That is not an inconsistency: mode 2 re-anchors on the
    completion every cycle by definition, so there is no anchor to preserve.
    Both assertions live in `recurrence_test.go` so the asymmetry cannot be
    misread as a bug.
  - The monthly and yearly searches start at **k = 0** with the `cand > from`
    guard doing the rejection (weekly starts at j = 0 for the same reason); only
    daily starts at k = 1. For an on-lattice anchor this is identical to a k = 1
    search; for an anchor edited **off** the lattice it re-phases to the current
    period's lattice point instead of skipping a period. **The TypeScript port
    must use the identical form** — see the port rule below.
- **This package mints no recurrence ids and hashes nothing.** The next instance
  gets a plain `NewID()` UUIDv7 in the client; there is no `uuidv5`, no
  namespace constant and no SHA-1 anywhere in this milestone. A deliberately
  deleted instance therefore can never be resurrected by another device's
  offline mint, because that mint produces a different id.
- **`dates.go` and `recurrence.go` must not import `time`.** All civil-date
  arithmetic is hand-rolled over `(y, m, d)` integers so the TypeScript port can
  be behaviour-identical; `time.Date` on one side and JS `Date` on the other
  would smuggle a timezone into a timezone-free concept. Nothing here reads a
  clock: "today" is always an argument, supplied by the client at the moment of
  a completion tap.
- `NewID` returns a UUIDv7 string: time-ordered, so IDs generated in sequence
  sort lexically in creation order and an offline client can mint its own.
  Deterministic collision resolution in sync ("lower id wins") relies on this.
- **HLC** (`hlc.go`) is the ordering token on every synced row's `updated_at`.
  Its string form is `<12 hex physical ms>-<4 hex logical>-<16 hex node id>`,
  uppercase, always `HLCLen` (34) bytes. Fields are fixed-width and uppercase
  hex sorts under byte comparison, so **a byte-wise string comparison of two HLC
  strings is exactly field-wise comparison of (Physical, Logical, Node)** — the
  same rule in Go, TypeScript, and SQL, with no parsing. The node id is *inside*
  the string, so last-writer-wins is one string compare and ties break by node
  id for free; two byte-identical HLCs are the same event, which is what makes a
  re-pushed sync batch a provable no-op.
- `Clock` is stateful and process-owned; `../store` constructs it (`store.Open`),
  seeds it from the max HLC already on disk, and threads it to every stamping
  site. `Now()` issues a local (send) event; `Update(remote)` folds in a
  received HLC (Lamport-style: take the max physical, bump logical). A remote
  more than `maxDrift` (default 10 min) ahead of the wall clock is rejected with
  `ErrClockDrift` and `last` is **not** advanced — poisoning the clock with a
  far-future value is exactly the attack the guard prevents. Modest skew (a
  device a few minutes fast) is accepted and ordered correctly; that is the
  whole point of an HLC.
- `server_seq` remains the **only** sync cursor. `updated_at` may now be
  string-compared for LWW and clock seeding — and nothing else. Never `ORDER BY`
  it.
- The M1 RFC3339 `Now()` and `clock.go` are **deleted**. An M1-era database
  cannot be carried into M2 (its `updated_at` strings outsort every HLC); it
  must be discarded — see `../store/DOX.md`.

## Verification
- `go test ./internal/domain/` — table-driven, no database, no fixtures.
- The state machine is covered by the full 7x7 matrix, not sampled transitions,
  and `TestTransitionMatrixUnchanged` re-asserts the same 49 cells as a guard
  that a later milestone does not quietly loosen it. `done -> inbox` must stay
  rejected — the clarify undo path deliberately takes two hops through
  `next_action` rather than widening the machine for one UI affordance.
- `actions.go` coverage: `ActionLess` proved irreflexive and antisymmetric over
  the whole fixture, with **two different shuffles sorting to the identical
  sequence**; all three tiers of the tiebreak exercised (distinct keys; equal
  keys with different `CreatedAt`; equal keys *and* `CreatedAt` with different
  `Id`); `LeadingNextAction` skipping tombstones and non-`next_action` rows;
  `IsStalled` false for every non-active project status.
- HLC coverage: a shared golden-vector table (also used by the TypeScript port in
  `web/`), lexical order == causal order across mixed `Now()`/`Update()` runs,
  the drift-reject-does-not-advance guarantee, and the node-id tiebreak.
- `dates.go` coverage: `ParseDate`/`ParseDateTime` accept and reject tables
  (including the **bare-date rejection** that pins the single-form decision),
  month/year/leap crossings for `AddDays`, the day clamp for `AddMonths`, 14
  weekday golden vectors, `DiffDays` antisymmetry, the 48-value `DaysInMonth`
  leap table, `DayOfMonth` positive/clamp/`-1`, `NthWeekdayOfMonth` in
  4-weekday and 5-weekday months, and an 8-value shuffle proving byte order is
  chronological. Plus the **shared** 11-row `occurrenceMinutesFixture` through
  `ValidOccurrenceMinutes` (`TestOccurrenceMinutesFixtureServerAgrees`), whose
  rows include both edges in both directions — 0 rejected / 1 accepted, 1439
  accepted / 1440 rejected. It is **mechanically identical** to the table in
  `web/src/domain/dates.test.ts`: edit it on both sides or on neither.
- `recurrence.go` coverage: the accept/reject tables for **both** grammars
  (including the mixed-grammar rejections and the canonical-integer rejections
  `INTERVAL=01` / `BYMONTHDAY=+1` / `AFTER=014`), canonical round-tripping over
  every production, and two shared fixtures — `mode1Fixture` (29 rows) and
  `mode2Fixture` (7 rows) — driving both the per-behaviour named tests and the
  invariants. `TestNextOccurrenceMonthlyAnchorIsNotRewritten` and
  `TestCompletionModeMonthUnitRatchetsByDesign` are the pair that pins the
  month-end asymmetry; `TestNextOccurrenceIsStrictlyAfterFromModeOneOnly` is
  scoped to mode 1 on purpose. `TestNextOccurrenceIsPureGivenItsArguments`
  re-runs the same call across five `TZ` values and requires byte-identical
  results.
- `validate.go` coverage (`validate_test.go`, **test-only — M9 added zero
  production lines here**): `TestGoSpaceSetIsExactlyUnicodeIsSpace` scans all of
  U+0000–U+10FFFF and asserts `unicode.IsSpace` membership equals the same
  25-element literal the TypeScript port hard-codes — the one test only Go can
  write, and the thing that keeps the port durable across a Go Unicode update;
  `TestTrimSpaceStripsNextLineButNotBom` pins the two-code-point divergence;
  `TestRuneCountAgreesOnAstralScalars` retires the old "untested astral
  boundary" note by measuring it; `TestTextFixtureServerAgrees` drives the
  43-row shared `textFixture` (M20 added three project-note rows), feeding `raw` and asserting `stored`.
- `ValidateItemDates` coverage (`recurrence_test.go`): the accept/reject table
  (`TestValidateItemDatesTableAfterEndTimes` — the four string columns, with the
  fifth argument held at `nil` throughout so **every pre-M17 row's verdict is
  byte-identical**; a `nil` fifth argument must change nothing), plus five named
  pins: `TestValidateItemDatesAcceptsAnOccurrenceWithNoRule` (the one-off is
  legal), `TestValidateItemDatesStillRequiresAnAnchorForARule` (with and without
  a `series_id`), `TestValidateItemDatesRejectsABareDateOccurrence`,
  `TestValidateItemDatesBoundsOccurrenceMinutes` (the shared fixture, each
  rejection naming the field) and
  `TestValidateItemDatesAcceptsMinutesWithNoOccurrence` — the orphan rule, and
  the one whose inversion would make a row undeletable.
  `item_test.go`'s `TestItemHasNoDueDateField` and
  `TestItemHasTheOccurrenceMinutesField` reflect over `Item`.
- **Seven files here are ported to TypeScript and must not drift** (M23 added
  `template.go` -> `web/src/domain/template.ts`, against the 24-row
  `templateFixture` and the two count bounds): `hlc.go` ->
  `web/src/sync/hlc.ts`, `transitions.go` -> `web/src/domain/transitions.ts`,
  `actions.go` -> `web/src/domain/actions.ts`, `dates.go` ->
  `web/src/domain/dates.ts`, `recurrence.go` ->
  `web/src/domain/recurrence.ts`, `validate.go` ->
  `web/src/domain/validate.ts`. Each port asserts the **same fixture table**
  as the Go test (the HLC golden vectors, the 7x7 matrix, the action-order
  fixture, the date parse/arithmetic tables, `mode1Fixture` +
  `mode2Fixture` + both grammar tables, the 43-row `textFixture`, and M17's
  11-row `occurrenceMinutesFixture`). Change a
  fixture on both sides or on neither. **Removing `due_date` touched no pair:**
  no shared fixture ever contained a due date (the only Go table that did, the
  `ValidateItemDates` table, is Go-only), so there are six pairs before M10 and
  six after, with no fixture edited on either side.
  - **Adding the occurrence length touched no pair either — it added one shared
    fixture to the `dates` pair.** The *entire* shared semantic is the integer
    bound: `MaxOccurrenceMinutes` / `ValidOccurrenceMinutes` here,
    `MAX_OCCURRENCE_MINUTES` / `validOccurrenceMinutes` there. Every piece of
    end-time **arithmetic** — the midnight wrap, the shared-meridiem elision, the
    `+1` suffix, the duration wording — is TypeScript-only, in
    `web/src/ui/dates/dateLabel.ts`, on `describeRule.ts`'s standing precedent
    that Go never renders. So the port surface is one predicate, and **six pairs
    before M17, six after**. Do not add an `EndTimeOfDay` or `DurationLabel` here
    to "complete the pair"; there is nothing on this side to complete.
  - The validate pair is the one **one-directional** port: the client must never
    accept what the server would reject; the reverse (client stricter) is a
    spurious UI error, never a stuck row. The TypeScript side therefore also
    truncates, strips `U+0000` and returns the canonical value to store — none
    of which Go does. Only the accept/reject fixture is shared.
  - The recurrence port must also match the **k = 0 lattice-search form**, which
    the fixtures do not currently distinguish from k = 1 — that is a code-level
    obligation until a distinguishing row exists on both sides.
- `TestDatesPackageDoesNotImportTime` is an AST scan asserting that neither
  `dates.go` nor `recurrence.go` directly imports `time` or `crypto/sha1`. It
  is deliberately a direct-import scan and **not** a `go list -deps` transitive
  check: `crypto/sha1` is reachable through `github.com/google/uuid`, which has
  been a permitted dependency since M1, so a transitive ban is unimplementable
  and would not express the rule that matters.
- `go list -deps` must show no `database/sql`, `net/http`, or `internal/store`
  in this package's imports (`crypto/rand`, `time` and `math` are expected —
  `math` arrived with `ValidateItemDetail`'s finiteness guard, and `time`
  reaches the package through `hlc.go`, never through `dates.go`/
  `recurrence.go`).

## Feature Map
- **GTD state machine** — which item status changes are legal. Start:
  `transitions.go`. Files: `item.go`. Ported to `../../web/src/domain/transitions.ts`.
- **Derived single next action** — a project's one next action and its stalled
  flag, computed as a `min()` over a total order rather than stored, so
  concurrent offline promotions converge with no repair write. Start:
  `actions.go`. Files: `item.go`, `project.go`. Ported to
  `../../web/src/domain/actions.ts`.
- **Entity model** — the item / project / context / item_context structs and
  their sync columns, plus the M4 detail fields (`DelegatedTo`, `SortKey`,
  `SourceItemID`) and the five scheduling fields (`DeferDate`, `Rrule`,
  `SeriesID`, `OccurrenceDate`, `OccurrenceMinutes` — items only; an anchor with
  no rule is a one-off, and a length with no anchor is inert). Start: `item.go`.
  Files: `project.go`, `context.go`, `item_context.go`.
- **Civil dates** — the timezone-free `Date` / `DateTime` types and every piece
  of calendar arithmetic the scheduling rules need, hand-rolled so the client
  can be behaviour-identical, plus the occurrence-length bound
  (`ValidOccurrenceMinutes`, `0 < n < 1440`) — the only end-time surface on this
  side. Start: `dates.go`. Ported to `../../web/src/domain/dates.ts`.
- **Recurrence** — the two rule grammars (calendar `FREQ=…` and completion
  `AFTER=…`, disambiguated by the first token), their canonical-only parser and
  serializer, and the mode-branching next-occurrence rule: roll-forward with
  today as a floor for calendar, completion-date-plus-interval for completion.
  Start: `recurrence.go`. Files: `dates.go`. Ported to
  `../../web/src/domain/recurrence.ts`.
- **Validation** — trim-and-bound checks shared by every write path, including
  the `delegated_to` bound, the finite-`SortKey` guard, and the date /
  datetime / rule / occurrence-length shape checks with their one-directional
  rule-requires-an-anchor rule and the deliberately cross-field-free length
  bound. Start:
  `validate.go`. Files: `errors.go`, `dates.go`, `recurrence.go`. Ported to
  `../../web/src/domain/validate.ts`; the storage-shape half lives in
  `../store/sync_apply.go`.
- **Project template rules (M23)** — the shape and bounds of a template and
  its ordered actions, parsed from the stored JSON text. Start: `template.go`.
  Files: `validate.go`. Ported to `../../web/src/domain/template.ts`; enforced
  per row by `../store/sync_apply.go`'s `validateChange`.
- **Hybrid logical clock** — the fixed-width, lexically sortable `updated_at`
  token, its codec, and the send/receive/drift-guard rules. Start: `hlc.go`.
- **ID generation** — client-mintable, time-ordered UUIDv7. Start: `ids.go`.

## Child DOX Index
- (none)
