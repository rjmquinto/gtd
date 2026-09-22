# M14 — Scheduled is a calendar, not a snooze (design + test plan)

Status: **built, test review PASS, DOX closeout done.** Approved at revision 2
with U1 approved and U2 resolved to its recommended option (§3.8); §12 is the
record of what was approved. Shipped as `VERSION` 1.8.0 on branch
`m14-engage-membership-model`: `ada8095` (membership + both sorts) · `efe3e6e`
(the grey) · `afb531b` (occurrence-first badges) · `6f50439` (VERSION) ·
`647d539` (the deep-link case the test review asked for). Three corrections the
review found in **this document's own X-list** are applied below and marked
**[corrected at review]**; the durable lesson behind them lives in
`web/DOX.md`'s Work Guidance, not here, because it is a testing-discipline rule
that outlives this milestone.

**What changed since the version you read (revision 1).** You approved the
model and U1, and rejected one consequence: *"recurring tasks will not show up
in Next but all end up under Scheduled. My use case is chores — it is a task,
not a commitment."* Revision 2 splits repeats by **kind** (§3.8): a
**schedule** repeat (`FREQ=…`, "the 1st of every month") is a commitment and
stays in Scheduled; a **completion** repeat (`AFTER=…`, "14 days after I
finish it") is a chore and lives in **Next**, greyed while it is not yet due.
Nothing else in the model moved, and the milestone is still client-only with
no new production module. Changed sections: the decisions below, §1, §2
(three new verified rows), §3.1, §3.2, §3.3, §3.4, §3.5, §3.6, **§3.8 (new)**,
§4 rows 1–3 and 10, §5.1, §5.2, §5.5, E8–E9 and E19, §7 (Q4, Q11, Q17, Q19,
new **Q24–Q28**, **C18–C21**, **B4**, **X25–X26**), §8, §10, §11 and §12 —
and there is **one new thing to decide, U2** (§3.8).

Branch: `m14-engage-membership-model`, off **`origin/main`**. Ships as
`VERSION` **1.8.0** — user-visible behaviour changes, none breaking.

**Branch basis — corrected after this design was drafted.** The draft warned
that v1.7.2 sat on an unmerged branch and that `main` was two commits behind at
v1.7.1. That reading came from a **stale local `main`**. PR #22 has since been
merged: `origin/main` is `bbd7fe2`, carrying `7a7dea8` and `VERSION` 1.7.2.
Branch M14 off `origin/main` after a `git fetch`; no special handling is
needed, and nothing is at risk of being dropped.

**On numbering.** `docs/m14-add-tasks-from-engage-design.md` is the *next*
milestone (the Engage add form). It will be renumbered **M15**, rebased onto
this model, and re-versioned **1.9.0**, and its manual checks move from
M-35…M-37 to **M-38…M-40**. This milestone takes **M-35…M-37**. That file is
**untracked in every ref**, so the renumbering is a plain `git mv` of a file
with no history to carry. Nothing in it is edited here.

**The decisions, up front.**

1. **A next action's date decides its tab.** An `occurrence_date` sends it to
   **Scheduled**, sorted by `occurrence_date`; no occurrence means **Next**.
   Scheduled becomes the list of *things that happen at a stated time* — a
   calendar — instead of a snooze list of *things not yet started*.
2. **A chore is work, not a commitment, so it stays in Next (§3.8).** The one
   exception to rule 1: a repeat whose rule is **completion-anchored**
   (`AFTER=14;UNIT=DAY` — "14 days after I finish it") is in **Next**, greyed
   until its due day. A **calendar-anchored** repeat
   (`FREQ=MONTHLY;BYMONTHDAY=1` — "the 1st of every month") is a commitment and
   stays in **Scheduled**. The classifier is the existing `ruleMode`, which
   reads no clock — so decision 6 survives intact.
3. **Defer no longer hides work in Engage.** A future-deferred next action with
   no occurrence is in **Next**, sorted below every immediately actionable row
   and rendered with a grey title. It is still on screen; it is just marked as
   not-yet.
4. **Waiting always wins.** A `waiting_for` row is in Waiting whatever its
   dates. The M12 snooze — a future defer moving a delegated task into
   Scheduled — is **retired**. Scheduled holds next actions only.
5. **The overdue signal moves to the top of Scheduled.** A past occurrence
   sorts first, because Scheduled sorts ascending by `occurrence_date` and
   Engage opens on Scheduled (1.6.1). Still no red, no amber, no "late", no
   badge and no count — M10's cut stands, and this is the same trick M12 used
   at the top of Next, applied to the list that now owns dated work. Chores are
   the carve-out, and where an overdue chore sits inside Next is **U2** (§3.8).
6. **Membership stops reading the clock.** `engageTab` loses its `today`
   parameter. A row's tab is a pure function of `(live, status,
   occurrence_date, rule mode, project leadership)`, so no row can change tab
   at midnight, in any timezone, ever. The clock now decides only Next's
   **order** and Next's **grey**.

Scope facts, stated so they are not re-derived:

- **Client-only — verified, not assumed (§2).** No Go production file, no
  migration, no `internal/domain` rule, no wire change, no Dexie
  `db.version()` bump, no endpoint, no index, no port pair, no `KEYMAP` entry,
  **zero lines of `mutate.ts`** and **zero lines of `routes.ts`**. The Go test
  list is **empty, deliberately** (§7.1).
- Three files change: `db/queries.ts` (the membership function and both
  sorts), `ui/engage/ActionList.tsx` (one conditional class) and
  `ui/dates/DateBadges.tsx` (which badge is primary).
- **No data migration and no repair sweep.** Membership is derived, so every
  existing row moves tab on first load with nothing written (§3.6).
- **M-7 is not re-run** (§5.5). **M-25/M-30/M-33 geometry is unchanged** and is
  re-measured only as a control (§8, M-36).

---

## 1. What the user asked for

Reviewing the add-form design (now M15), the user rejected one detail: the
Scheduled add form seeding a defer date of *tomorrow*. Their reason, verbatim
in substance: they often need to schedule something happening **today** — a
meeting called at short notice — which is more common for them than something
starting precisely tomorrow.

That request is unsatisfiable under M12's rules: a show-from day of today is
not `> today`, so a today-dated task cannot be in Scheduled. Working out why
exposed the real problem — **the code's "Scheduled" and the user's "Scheduled"
are different lists**:

| | The code (M12) | The user |
| --- | --- | --- |
| What Scheduled means | *not yet* — a snooze list | *when* — a calendar |
| What puts a row there | a show-from day after today | a stated date and time |
| Today's 14:00 meeting | in **Next** | in **Scheduled** |
| Yesterday's missed meeting | in **Next**, at the top | in **Scheduled**, at the top |
| A task deferred to next week | in **Scheduled**, invisible in Next | in **Next**, greyed, at the bottom |

**The model the user specified**, for a `next_action`:

1. `occurrence_date` not empty → **Scheduled**, sorted by `occurrence_date`.
2. `occurrence_date` empty, `defer_date` in the future → **Next**, sorted
   below the immediately actionable tasks, visually de-emphasised (grey).
3. `occurrence_date` empty, `defer_date` today, past or absent → **Next**,
   normal.

A task carrying **both** an occurrence and a defer ignores the defer for
placement.

**Three further rulings the user gave, R1 and R2 when the gaps were put to
them and R3 on reading revision 1 of this design:**

- **R1 — `waiting_for`: Waiting always wins.** A delegated task is in Waiting
  whatever dates it carries; Scheduled holds only next actions. Chosen over
  mirroring the next-action rule.
- **R2 — sequencing.** This is its own milestone, and it ships **before** the
  add-form work.
- **R3 — a chore is not a commitment.** Verbatim in substance: *"recurring
  tasks will not show up in Next but all end up under Scheduled. My use case
  is chores — it is a task, not a commitment."* The rule they gave: repeats
  that depend on a **schedule** (first day of the month) go under Scheduled;
  repeats that depend on **days-since-done** go under Next, with ones dated in
  the future *treated as deferred*. They explicitly accepted losing some edge
  cases — *"this should cover most cases relevant to me."* §3.8 implements
  exactly this and nothing more.

**So the model, restated with R3 folded in**, for a `next_action`:

| The row | Tab |
| --- | --- |
| an occurrence, no rule | **Scheduled** |
| an occurrence + a `FREQ=…` rule (a schedule repeat) | **Scheduled** |
| an occurrence + an `AFTER=…` rule (a chore) | **Next** — greyed until due |
| no occurrence, defer in the future | **Next** — greyed |
| no occurrence, defer today / past / absent | **Next** |

`someday` was not contested: parked still beats every date. Statuses with no
Engage read side (`inbox`, `reference`, `done`, `trash`) and non-live rows map
to no tab, unchanged.

**The user has said they intend to turn Scheduled into an actual calendar
view.** Nothing here forecloses it: a calendar is a different *rendering* of
the same membership rule and the same sort key, and after this milestone that
rule is "the rows with a date, in date order" — which is exactly what a
calendar needs and what M12's show-from key was not.

---

## 2. What is already true — verified at `7a7dea8` (v1.7.2), not re-derived

| Claim | Where | Verified |
| --- | --- | --- |
| **`engageTab` is the single membership predicate** | `db/queries.ts:150-168` | **Yes.** A first-match-wins cascade of seven steps returning one `EngageList \| null`; `engageList` keeps exactly `engageTab(r,…) === f.list` |
| **`isUpcoming` has exactly one consumer** | `queries.ts:120-123`, used at `queries.ts:166` | **Yes.** Only `engageTab` calls it |
| **`showFromDay` has exactly two consumers, both inside `queries.ts`** | `queries.ts:112-116`, used by `isUpcoming:121` and `sortScheduled:127` | **Yes.** No file outside `db/queries.ts` imports either name |
| `isDeferred` has three consumers that must keep working | `queries.ts:70` (`inboxQueue`), `:81` (`inboxDeferred`), `ui/dates/DateBadges.tsx:124` | **Yes.** None of the three is touched by this milestone |
| **`ruleMode(s)` already exists, is total, never throws and reads no clock** | `domain/recurrence.ts:256` | **Yes.** `startsWith('FREQ=')` → `'calendar'`, `startsWith('AFTER=')` → `'completion'`, else `null`. It is **called by nothing in production code** today — R3's classifier already exists and costs no new module (§3.8) |
| **Completion mode really is days-since-done** | `domain/recurrence.ts:292` (`nextOccurrence`) | **Yes.** In the completion branch `today` **is** the completion date and is the sole date input; `from`'s date is ignored and the result is `addDays(today, r.after)` (or weeks/months). The calendar branch instead walks its lattice from the previous occurrence |
| **Both modes mint with an occurrence, and the mint carries a lead-time defer** | `db/mutate.ts:398-433` (`mintOps`) | **Yes** — `status: 'next_action'`, `occurrence_date: next` in both modes, which is exactly why revision 1 swept chores into Scheduled. It also computes `deferOffset = diffDays(occDate, cur.defer_date)` and mints `defer_date: addDays(nextDate, -deferOffset)`, so a chore in Next can legitimately carry a defer (§3.2) |
| **A freshly minted chore is always dated strictly in the future** | `nextOccurrence`'s completion branch, invariant `dateOf(next) > today` | **Yes.** So a chore greys itself the moment you complete it and un-greys on its due day, with no new code and no write |
| **`queries.ts` is off the capture path entirely** | `grep` of every `db/queries` importer | **Yes.** Only lazy screens import it — `App.tsx`, `Capture.tsx` and `ItemList.tsx` import it **nowhere**. And `db/mutate.ts` (which *is* on the capture path) already statically imports `../domain/recurrence`, so adding `ruleMode` to `queries.ts` adds no entry-chunk edge at all |
| `recurrenceNotOnTheCapturePath` scans only `App.tsx` and `Capture.tsx` source text | `App.test.tsx` | Yes — neither file is touched, so it passes unmodified |
| **Nothing on the server knows what an Engage tab is** | `grep -rl engage internal/ cmd/` | **Yes.** Only `internal/api/DOX.md` (prose) and two `_test.go` files mention the word. No production Go file does |
| **The server never interprets a date for placement** | `internal/domain/validate.go:54-81` | **Yes.** `ValidateItemDates` checks *shape* only: a parseable `defer_date`, a parseable `occurrence_date`, and the one-directional `rrule ⇒ occurrence_date + series_id`. `defer_date` + `occurrence_date` together is explicitly legal, in any order |
| `store.Apply` copies a client item row verbatim | `internal/store/sync_apply.go` | Yes (M7's finding, pinned since) |
| `EngageList` has four values and `scheduled` is not a status | `routes.ts:19`, `queries.ts:90-99` | Yes. `statusForList` is typed `Exclude<EngageList,'scheduled'>` |
| Engage opens on Scheduled | `routes.ts:50-53`, `Engage.tsx:38` | Yes, since 1.6.1 |
| `ActionList` already has `today` and the row | `engage/ActionList.tsx:58-60` | Yes — `filters`, `today`, and `engageList(filters, today)` in one live query |
| `DateBadges` already picks a **primary** (head) badge | `dates/DateBadges.tsx:124-165` | Yes: the defer badge if `isDeferred`, else the occurrence; `part="head"` renders the marker plus `badges[0]` |
| `ROW_TITLE` is `'block truncate text-base'` and carries **no colour** | `item/rowLayout.ts:13` | Yes — so a colour class appended to the title span inherits nothing and overrides nothing |
| The M11 title pin uses `toContain`, not `toBe` | `engage/EngageEdit.test.tsx` (`engageRowTitleTruncatesAndMetaLineNeverWraps`) | **Yes:** `expect(titleSpan.className).toContain(ROW_TITLE)` — appending a class keeps it green |
| `bothRowsUseTheSharedRowLayout` pins the eight `rowLayout` literals and two imports | `App.test.tsx` | Yes — it never enumerates the row's own classes, so it passes unmodified |
| `text-gray-400` is banned; `#6b7280` (`gray-500`) is the darkest-permitted muted tone | `web/DOX.md`, "Colour scheme and contrast" | Yes: 4.8:1 on white, above the 4.5:1 floor. A source scan fails on `text-gray-400` |
| Context chips are `bg-gray-200` with no text colour | `item/ContextChips.tsx` (`CHIP_CLASS`) | **Yes — this is why the grey is title-only (§3.5):** `#6b7280` on `#e5e7eb` is ≈3.9:1, under the floor |
| `useToday()` bumps on local midnight and on `visibilitychange`, and writes nothing | `dates/useToday.ts` | Yes |
| `engageList`'s two source scans forbid `isDeferred(` and `occurrence_date !== null` **in its own body** | `queries.test.ts` (`engageListUsesOnlyTheMembershipFunction`, `engageListStillUsesOnlyTheMembershipFunction`) | Yes — they brace-match `engageList`'s body only, so a module-scope comparator may use either (§5.1) |
| The Inbox holds deferred items back but still shows them | `queries.ts:65-83`, `ui/inbox/Inbox.tsx:43` | Yes — a collapsed `Deferred (N)` group. Nothing is invisible |
| M-34 is the last manual check | `docs/operations.md:412` | Yes — M-35 is free (see the numbering note at the top) |

**The conclusion, stated plainly because it decides the milestone's scope:**
Engage membership is computed in one client-side function over rows the server
stores but never interprets. **M14 is client-only**, on the
M7/M8/M11/M12/M13 terms.

---

## 3. Decisions

### 3.1 The membership function

```ts
// engageTab — the ONE membership predicate. NO `today`: a row's tab is a pure
// function of the row and its project's derived leader, so it can never change
// with the clock.
export function engageTab(
  r: ItemRow,
  leaderOf: (projectId: string) => string | null,
): EngageList | null

// isChore — module scope, not exported. "Provably a chore", never "probably".
function isChore(r: ItemRow): boolean {
  return r.rrule !== null && ruleMode(r.rrule) === 'completion'
}
```

```
1. r.live !== 1                                   -> null
2. r.status === 'someday'                         -> 'someday'   (dates ignored)
3. r.status === 'waiting_for'                     -> 'waiting'   (ALWAYS — R1)
4. r.status !== 'next_action'                     -> null        (inbox, reference, done, trash)
5. r.project_id !== null
     && r.occurrence_date === null
     && leaderOf(r.project_id) !== r.id           -> null        (M4's rule; a dated action escapes)
6. r.occurrence_date !== null && !isChore(r)      -> 'scheduled'  (R3: a chore is not a commitment)
7.                                                -> 'next'
```

- **It stays total, and it stays clock-free.** `ruleMode` is total, never
  throws and reads no clock; `isChore` is false whenever `rrule` is `null`. So
  every input still yields exactly one of five values, and step 6 adds no
  `today` (§2 verified all three properties).
- **An unknown or malformed rule (`ruleMode` returns `null`) with an occurrence
  goes to Scheduled**, because `isChore` is false. That is the deliberate safe
  side, for four reasons: the row has a stated date and the model's general
  rule is *a stated date means the calendar*; the `FREQ=` family is the
  extensible one, so a future grammar is far likelier to be calendar-like;
  Scheduled is the default tab and sorts by date, so such a row is **more**
  visible there, not less; and the state is unreachable through every client
  write path anyway (`setWhen` serialises through the port, and the server's
  `ValidateItemDates` parses the rule), so it can only arrive from a newer
  client or a pre-validation legacy row. The classifier fails toward the rule,
  not toward the exception. Q26 pins it.
- **Steps 1, 2, 4 and 5 are byte-unchanged from M12.** Step 3 loses its defer
  test, step 6 becomes an occurrence-plus-mode test, and the `today` parameter
  goes with them.
- **Dropping `today` is the point, not a tidy-up.** It makes "a row never
  changes tab at midnight" a property of the *signature*, not of a 40-day
  sweep test. M12 needed `aRowsTabOnlyEverMovesFromScheduledToItsOwnTab` to
  bound the damage a clock-dependent membership could do; that class of bug is
  now unrepresentable.
- **Step 5 stays ahead of step 6, and keeps its `occurrence_date === null`
  guard.** The composition is §3.4.

### 3.2 The two sorts

**One start day, one grey, one order.** A Next row can now be not-yet for two
reasons — a future defer, or a chore whose due day is ahead — and a chore can
carry both at once, because `mintOps` propagates a lead-time defer across
instances (§2). One function reconciles them:

```ts
// nextStartDay — the day a NEXT row becomes actionable: its defer date if it
// has one, otherwise the day its (chore) occurrence falls on. This is M12's
// showFromDay computation, RESCOPED: it is no longer a membership key —
// engageTab never calls it — and now decides only Next's grey and order.
nextStartDay(r) = r.defer_date ?? dateOf(r.occurrence_date) ?? null

// notYet — the ONE greying and ranking predicate.
notYet(r, today) = nextStartDay(r) !== null && nextStartDay(r) > today

// Scheduled: every member has a non-null occurrence_date (step 6), so the key
// is total. Ascending, so MISSED work is first — the overdue signal (§3.3).
sortScheduled(a, b) = (occurrence_date, created_at, id)

// Next: actionable rows first, in M4's order; then not-yet rows by the day
// they start.
sortNext(a, b, today) = (rank, startKey, created_at, id)
  rank     = notYet(r, today) ? 1 : 0
  startKey = rank === 1 ? nextStartDay(r) : ''   // never compared across ranks
```

- **The defer keeps overriding the occurrence, exactly as M12 said it should.**
  On a chore, a defer earlier than the due day is a lead time that un-greys it
  early; a defer later holds it grey past its due day. That is the same
  sentence M12 wrote, now scoped to one tab and to emphasis rather than to
  membership — and it is what makes the mint's `deferOffset` carry meaningful
  rather than inert.
- **`showFromDay` and `isUpcoming` are gone as names and as membership
  inputs**; the computation survives as `nextStartDay` / `notYet` with the
  narrower job above. The point of revision 1 stands: there is exactly **one**
  definition of "when does this row start", and `engageTab` does not call it.
- `isDeferred` is unchanged and keeps its three consumers (the Inbox holdback
  twice, and the defer badge). `notYet` is **not** a replacement for it: an
  undated row's `notYet` and `isDeferred` agree, but a chore's do not, which is
  the whole point.
- `engageUndatedOrderIsUnchangedFromM4` passes unmodified: undated rows are all
  rank 0 and keep `(created_at, id)`.
- A defer of **today or earlier**, and a chore due **today or earlier**, are
  both rank 0. Neither demotes nor greys.
- **`sortNext` stays at module scope** and is called as
  `rows.sort((a, b) => sortNext(a, b, today))`, so `engageList`'s body still
  contains no `isDeferred(` and both source scans pass (§5.1).

### 3.3 Where the overdue signal lives now

**The top of Scheduled, by sort order alone.**

- M10 deleted `due_date` and put a past one-off at the top of Next as its
  replacement. M12 kept that. Under rule 1, dated rows are not in Next at all,
  so the job moves with them.
- Scheduled sorts ascending by `occurrence_date`, so missed work is
  automatically first, then today's by time, then the future. **This is a
  consequence of the sort, not a feature with code behind it.**
- **Engage opens on Scheduled** (1.6.1), so a missed meeting is at the top of
  the first screen the user sees. That is a stronger nag than M12's, which
  required opening Next.
- **Still no overdue styling of any kind** — no colour, no badge, no count, no
  divider, no "late". The root DOX's cut list from M10 stands verbatim, and a
  test pins that a past occurrence's badge class is byte-identical to a future
  one's.
- **Chores are the carve-out, and they are not "overdue" at all.** A chore's
  occurrence is a *derived* value (completion day + N), not a commitment the
  user made, so a chore that came due three days ago is simply due. It is
  ungreyed in Next; where exactly it sits there is **U2** (§3.8).

### 3.4 How the project-leader rule composes

Step 5 is unchanged, so the escape survives — but it can now only land a row in
**Scheduled**, never in Next.

| A project action | M12 | M14 |
| --- | --- | --- |
| undated, not the leader | no tab | **no tab** (unchanged) |
| defer-only, not the leader | no tab | **no tab** (unchanged) |
| occurrence-dated (one-off or schedule repeat), not the leader | Scheduled, then Next on its day | **Scheduled, always** |
| **a chore, not the leader** | Scheduled, then Next on its day | **Next** (greyed until due) |
| occurrence-dated (one-off or schedule repeat) leader | Scheduled, then Next on its day | **Scheduled, always** |
| **a chore leader** | Scheduled, then Next on its day | **Next** (greyed until due) |
| defer-only leader | Scheduled, then Next on its day | **Next, greyed, immediately** |
| undated leader | Next | **Next** (unchanged) |

The chore rows are the reason step 5 keeps its `occurrence_date === null`
guard: a chore carries an occurrence, so it **escapes** the leader rule and
reaches Next even when it is not its project's next action. That is not new —
under M12 the same row reached Next on its day by the same escape — and it is
what keeps a project's recurring chores doable without promoting each one.

Two consequences, named because they are the sharpest ones in the milestone:

- **C4a — a leader dated with a one-off or a schedule repeat holds its project
  out of Next for good.** Under M12 a dated leader was out of Next only until
  its day. Now, while the leader carries such an occurrence, that project
  contributes nothing to Next, and its next peer still does not step up (the
  leader is date-blind, M4's rule, unchanged). This is correct under the
  calendar model — the project's next action *is* an appointment, and
  appointments live on the calendar — and the three exits are: do it, clear its
  date, or promote a peer. The project is still **not** stalled and still shows
  its leader in the Next-action slot with its badge. **A chore leader does not
  do this**: it is in Next, so its project is represented there.
- **C4b — a defer-only leader now appears in Next immediately, greyed.** It
  used to vanish into Scheduled until its day. This is strictly more visible.

`leadingNextActionId`, `isStalled`, `projectSummaries`, the project view's four
groups and the "no Scheduled group in the project view" rule are all
**untouched**.

### 3.5 De-emphasis: the title span only, one class, no new element

**The rule, in one sentence:** *a Next row is greyed while its start day is
after today* — its defer date if it has one, otherwise the day its chore
occurrence falls on (§3.2's `notYet`). One predicate, so the two reasons to be
grey cannot disagree and cannot double-count.

```tsx
// ui/engage/ActionList.tsx, module scope
const ROW_MUTED = 'text-gray-500'   // #6b7280 — 4.8:1 on white, the floor is 4.5:1
…
const muted = filters.list === 'next' && notYet(r, today)
…
<span className={ROW_TITLE + (muted ? ' ' + ROW_MUTED : '')} title={r.title}>
```

- **Why the title and nothing else.** Greying the `<li>` would inherit into the
  context chips, whose `bg-gray-200` background puts `#6b7280` at ≈3.9:1 —
  under the contrast floor this repo already enforces by source scan. It would
  also grey the `⋯` button, making a live control read as disabled. The title
  is the row's identity and the only element that carries no colour of its own.
- **Zero geometry.** No element is added, removed, wrapped or resized; a colour
  utility changes no box. So M-25, M-30 and M-33's FAIL lines cannot move, and
  M-36 re-measures only as a control.
- **The pins hold.** `engageRowTitleTruncatesAndMetaLineNeverWraps` asserts
  `toContain(ROW_TITLE)`; `bothRowsUseTheSharedRowLayout` pins `rowLayout.ts`'s
  literals, which are untouched; `ROW_TITLE` itself is not edited, so the
  project row is unaffected.
- **Colour is never the only carrier.** The same row already renders the blue
  `From Tue 16 Jun` badge, which states the fact in text for a screen reader
  and for anyone who cannot see the grey. No `sr-only` node is added — inside
  `ROW_META`'s `overflow-hidden` that is the 468 px page bug M11 fixed.
- **Next only.** In Waiting and Someday nothing is immediately actionable, so a
  grey would distinguish nothing. The rule the user learns is one sentence:
  *grey means it is in Next but has not started yet.*
- **No divider, no "Later" heading, no collapsed group.** One list, one sort,
  one emphasis change (§11).

### 3.6 `defer` + `occurrence`: ignored, kept, demoted

The combination stays legal, stays writable and stays visible. Specifically:

- **Ignored for placement.** Step 6 never reads `defer_date`.
- **Kept in the data.** No migration, no repair sweep, no clearing on save —
  the same ruling M12 made about legacy past defers, for the same reason: a
  sweep rewrites a synced table to fix something that corrupts nothing.
- **Kept in the UI.** The dates panel keeps both controls, unconditionally.
  Hiding Defer whenever an occurrence is set would (a) add a second rule to the
  one panel M10 built to have exactly one, and (b) mean that clearing the date
  silently revives a defer the user can no longer see. A warning is not added
  either: a legal combination that loses nothing does not deserve an alert.
- **Demoted in the badges.** `DateBadges`' primary (head) badge becomes **the
  occurrence when present, the defer otherwise**. The head badge is the row's
  one protected element, and it must explain the row's placement: on a
  Scheduled row that is the occurrence. The defer badge moves into the
  droppable tail, where it drops first on a narrow phone — correct, because on
  that row it means nothing for placement.
  - Rows with a defer and no occurrence are **unchanged**: head is `From …`,
    same blue class string, same wording, same formatter.
  - The tail keeps its existing relative order: defer, repeat rule, duplicate
    count.
- **A chore in Next reads correctly with no further change, and this was
  checked rather than assumed.** `DateBadges` prefixes `On ` only when
  `rrule === null` — the one-off tell — so a chore's head is the ↻ marker plus
  a **bare** `Wed 24 Jun`, with `Repeats every 14 days after I finish it` in
  the tail. That is exactly the right reading for a chore: *this is when it is
  next due*, not *you have an appointment*. B4 pins it.
- **The head stays the occurrence even when a chore's defer is what greys it.**
  `DateBadges` is deliberately tab-blind — one badge rule, two screens, four
  lists — and teaching it which tab it is in would be a new prop and a second
  rule. The due day is the fact the user acts on; the defer is a personal
  override whose only effect is *when the row stops being grey*, and it is
  carried by the grey itself plus the tail's `From …`. Both facts are on the
  row; only their rank differs. **Tradeoff, stated:** on a 360 px phone the
  tail drops, so a chore carrying both dates shows its due day and not its
  defer. That is the right one to keep.

### 3.7 Two divergences, both deliberate, both documented

**Engage stops hiding deferred work; the Inbox keeps hiding it.** This is not
an inconsistency to be tidied away later:

| | Inbox | Engage |
| --- | --- | --- |
| What a defer postpones | a **decision** | a piece of **work** |
| Effect | held out of `inboxQueue` and out of Process inbox | sorted last and greyed in Next |
| Still visible? | yes — the collapsed `Deferred (N)` group | yes — on the list, greyed |
| Rule | `isDeferred`, unchanged since M5 | `notYet` (§3.2) decides rank and grey only — never membership |

Neither list ever makes a row invisible. The Someday tab is the existing
precedent: parked work is out of the way but never unfindable — *"an item
invisible everywhere is an item you will believe you lost"* (web/DOX.md). M14
applies that principle to defer.

**Waiting ignores dates; Next does not.** A delegated task's date is *when the
other person's thing happens*, which is information about the wait, not a
change of who should look at it. So it renders on the row and changes nothing
else (R1). A next action's date is *when you must be somewhere*, which is
exactly a change of which list it belongs on.

### 3.8 Chores: the mode split (R3)

**The distinction the user drew is already in the data**, which is why this is
a one-step change rather than a new field:

| | Schedule repeat (`FREQ=…`) | Chore (`AFTER=…`) |
| --- | --- | --- |
| Reads | "the 1st of every month" | "14 days after I finish it" |
| Anchored to | a calendar lattice | **the day you last did it** |
| Its date is | a commitment you made | a *derived* "due again" day |
| Missing it means | you missed a thing that happened | it is simply still due |
| Tab | **Scheduled** | **Next** |

- **The classifier already exists and is already the authority.** `ruleMode`
  dispatches on the rule's first token exactly as `parseRule` does, is total,
  never throws and reads no clock (§2). Using it means the grammar is defined
  in **one** place: writing `r.rrule.startsWith('AFTER=')` inside `queries.ts`
  would be a second copy of a ported grammar, which is precisely what this
  repo's port-pair rule forbids.
- **Membership stays clock-free**, so decision 6 and Q3 survive untouched: the
  mode is a property of the rule string, not of today.
- **A chore's greying and lifecycle fall out for free.** `nextOccurrence`'s
  completion branch guarantees `dateOf(next) > today`, so the instance minted
  when you finish a chore is *always* future-dated: it greys itself the moment
  you tick it, sits at the bottom of Next, and un-greys on its due day with no
  write and no midnight tab move. This is the behaviour the user asked for —
  *"ones dated in the future treated as deferred"* — and it needs no new code.
- **What is accepted as lost, per the user's own "this should cover most cases
  relevant to me":** a `FREQ=` repeat that is really a chore ("water the plants
  every Monday" expressed as a schedule) still lives in Scheduled. The fix is
  to express it as a chore in the When control — the two modes are one tap
  apart — and switching modes moves the row between tabs with no other write
  (C21).

#### U2 — where does an overdue chore sit inside Next? *(DECIDED)*

> **Resolved: its ordinary `(created_at, id)` position** — the recommended
> option below. The alternative (floating due and overdue chores to the top of
> Next) was put to the user and **declined**. Build the recommended option;
> the alternative's rank-0 comparator change is **not** in scope.

A chore whose due day is today or past is not "not yet", so it is ungreyed.
The question is only its **order** within Next's actionable block.

- **Recommended: its ordinary `(created_at, id)` position.** Reasons: M12
  lifted past one-offs to the top of Next as a stand-in for the deleted overdue
  badge, and §3.3 has already moved that job to the top of Scheduled, where
  commitments now live. A chore is not a missed commitment — "water the plants,
  14 days after I last did" is equally due today and next Tuesday — so lifting
  it would re-import "overdue" through a side door, for the one kind of task
  where it means least. And because chores recur forever, lifting them would
  permanently occupy the top of Next with housework, pushing one-off work down:
  the mirror image of the complaint that produced this milestone.
  **Accepted cost:** a chore three weeks past due looks no more urgent than one
  due today. Its date badge is the only signal, and it is in the protected
  head, so it does show at every phone width.
- **The alternative, if you want overdue chores to nag:** rank 0 sorts by
  `(occurrence_date ?? '9999-12-31T00:00', created_at, id)`, which floats
  due-and-overdue chores above undated work in due order. It is a one-line
  change to `sortNext`'s rank-0 comparator and it changes exactly one named
  test (Q25's expected order); say the word and it is swapped.

---

## 4. Every M12 guarantee this milestone retires

M12 froze these. M14 deliberately reopens them. The user is approving this
list.

| # | M12 guarantee | Status |
| --- | --- | --- |
| 1 | **The show-from day** (`showFromDay = defer ?? dateOf(occurrence)`) is the membership key and the Scheduled sort key | **Retired as the membership key** — membership now reads `occurrence_date` **and the rule's mode** (§3.1), and Scheduled sorts on `occurrence_date`. The *computation* survives, rescoped and renamed `nextStartDay`, deciding only Next's grey and order (§3.2) |
| 2 | `isUpcoming(r, today)` — "its show-from day is still ahead" — decides Scheduled | **Retired as a membership test.** The same shape returns as `notYet`, which decides only whether a Next row is greyed and ranked last |
| 3 | **A lead-time defer brings a dated row into Next before its day** ("dentist on the 25th, show it from the 20th") | **Retired for commitments; survives for chores.** A one-off or schedule repeat is in Scheduled whatever its defer. On a **chore**, a defer still overrides the due day — earlier un-greys it early, later holds it grey — which is what makes `mintOps`' `deferOffset` carry meaningful (§3.2) |
| 4 | **A defer later than the occurrence holds the row past its day** | **Retired.** The occurrence decides; the defer is inert for placement |
| 5 | **U2, "keep the snooze":** a future defer puts a `waiting_for` row in Scheduled until that day | **Retired by the user's R1.** Waiting always wins |
| 6 | **A next action waits in Scheduled until its show-from day and lands in Next at local midnight with no write** | **Retired.** Nothing lands in Next at midnight any more. Replaced by something stronger: **no row ever changes tab with the clock** |
| 7 | `aRowsTabOnlyEverMovesFromScheduledToItsOwnTab` | **Retired**, and replaced by `aRowsTabNeverChangesWithTheClock` (Q3) |
| 8 | **Scheduled is strictly the future** | **Retired.** Scheduled holds past occurrences too — that is where overdue work now lives |
| 9 | **A past one-off sorts to the top of Next** (M10's replacement for the overdue badge, re-affirmed by M12) | **Retired.** It sorts to the top of *Scheduled* |
| 10 | **The calendar escape lands a dated non-leader in Next on its day** | **Split by mode.** The escape survives in both cases: a one-off or schedule-repeat non-leader lands in **Scheduled**; a **chore** non-leader lands in **Next**, which is the one place a dated row still reaches Next (§3.4) |
| 11 | **A future-dated leader holds its project out of Next *until its day*** | **Widened.** Now permanent, while the date is set (C4a) |
| 12 | **The primary row badge is the defer when the row is deferred** | **Retired.** Occurrence first when present (§3.6) |

**What M12 guaranteed and this milestone keeps, unchanged:**

- **One membership function; each task is in at most one tab.** Stronger now:
  the function is clock-free.
- **Someday ignores dates** — parked beats every date.
- **The leader is derived and date-blind**; `isStalled` unchanged; no Scheduled
  group in the project view; the project view is untouched entirely.
- **Defer picks start tomorrow** — a picker rule, device-side only, unchanged
  (`deferChoice.ts`, `deferError`, the `min` attribute, both hosts).
- **`From <date>`, one formatter**, on rows and in the Inbox's Deferred group.
- **The who on the title line**; `WhoChip`; `StatusBadge` shows `someday` only.
- **The task-name heading**, `/` focuses the selected tab, the tab order
  Scheduled · Next · Waiting · Someday, and Scheduled as the default.
- **The Inbox holdback** and its `Deferred (N)` group.
- **`isDeferred`'s strict day boundary** — `defer_date === today` has arrived.
- **No overdue badge, colour or count; no scheduler, cron or server job; no
  minute resolution.**

---

## 5. File by file — signatures, not code

All paths under `web/src/` unless stated.

### 5.1 `db/queries.ts`

```ts
import { ruleMode } from '../domain/recurrence'   // NEW — the one rule classifier (§3.8)

export function isDeferred(row: ItemRow, today: string): boolean   // UNCHANGED
export function engageTab(                                          // CHANGED: no `today`
  r: ItemRow,
  leaderOf: (projectId: string) => string | null,
): EngageList | null
export function nextStartDay(r: ItemRow): string | null            // NEW (M12's showFromDay, rescoped)
export function notYet(r: ItemRow, today: string): boolean         // NEW (the grey + rank predicate)
export async function engageList(f: EngageFilters, today: string): Promise<ItemRow[]>  // signature unchanged
export async function untaggedCount(list: EngageList, today: string): Promise<number>  // UNCHANGED

// GONE as names and as membership inputs: showFromDay, isUpcoming
// module scope, not exported, not inside engageList:
function isChore(r: ItemRow): boolean                               // NEW
function sortNext(a: ItemRow, b: ItemRow, today: string): number    // CHANGED
function sortScheduled(a: ItemRow, b: ItemRow): number              // CHANGED
```

`nextStartDay` and `notYet` are **exported** only because `ActionList` needs
`notYet` for the muted flag (§5.2) — the same shape as `DateBadges` importing
`isDeferred`. `engageTab` must call neither (Q3).

Inside `engageList`, three changes and nothing else:

1. The `scheduled` branch loads **`next_action` only** (it was
   `next_action ∪ waiting_for`), so `scheduled` and `next` share one read and
   one leader computation. A `waiting_for` row can then not reach Scheduled
   even if step 3 were wrong.
2. `engageTab(r, leaderOf)` — one argument fewer.
3. `rows.sort((a, b) => sortNext(a, b, today))` for `next`;
   `rows.sort(sortScheduled)` for `scheduled`; `byCreatedThenId` for the other
   two, unchanged.

**The source-scan constraint, restated for the implementer:** both
`engageListUsesOnlyTheMembershipFunction` and
`engageListStillUsesOnlyTheMembershipFunction` brace-match `engageList`'s own
body and require it to contain `engageTab(` and to contain neither
`isDeferred(` nor `occurrence_date !== null`. **Do not inline the comparator.**

The leader computation, the context/untagged filter step, the null-index trap
comment and every other export are untouched.

### 5.2 `ui/engage/ActionList.tsx`

- One module-scope constant, `ROW_MUTED = 'text-gray-500'`.
- One derived boolean per row, `muted = filters.list === 'next' && notYet(r, today)`.
- One class concatenation on the title `<span>` (§3.5).
- `notYet` is added to the existing `../../db/queries` import — the same edge
  `DateBadges` already has for `isDeferred`, so no new module dependency and no
  chunk change. **`ActionList` must not re-derive the flag** from `isDeferred`
  plus an occurrence test: that would be a second copy of §3.2's rule and would
  get chores wrong.
- **Everything else is byte-unchanged**: the row line's children and their
  order, the checkbox, the meta line, `pending`, the `⋯` button, the menu, the
  four panels, `completeRow`, `moveRow`, the undo wiring and the key handler.

### 5.3 `ui/dates/DateBadges.tsx`

- The badge array is built **occurrence first, then defer**, then the repeat
  rule, then the duplicate count (§3.6). The marker, the classes, the wording,
  `part`'s semantics, the `T00:00` date-only rule and the `formatOccurrence` /
  `deferLabel` calls are untouched.
- Both consumers (`engage/ActionList.tsx`, `project/ActionRow.tsx`) are
  unchanged — the reorder is inside the component, and the project row gets it
  for free, which is correct: one badge rule, both lists.

### 5.4 Untouched, and must stay so

`routes.ts`, `mutate.ts`, `schema.ts`, `applyRemote.ts`, `sync/*`, `domain/*`,
`Engage.tsx`, `FilterBar.tsx`, `useEngageFilters.ts`, `keys.ts`,
`GlobalKeys.tsx`, `useUndo.ts`, `UndoBar.tsx`, `rowLayout.ts`,
`ContextChips.tsx`, `ContextPicker.tsx`, `WhoChip.tsx`, `WhoPanel.tsx`,
`StatusBadge.tsx`, `InlineItemEditor.tsx`, `InlineDateEditor.tsx`,
`DateFields.tsx`, `WhenFields.tsx`, `deferChoice.ts`, `dateLabel.ts`,
`whenSeed.ts`, `useToday.ts`, `TaskHeading.tsx`, `clarify/*`, `project/*`,
`inbox/*`, `App.tsx`, `Capture.tsx`, `ItemList.tsx`, and **every Go production
file**.

### 5.5 Capture-latency budget — M-7 is not re-run

`App.tsx`, `Capture.tsx`, `main.tsx`, `ItemList.tsx`, `TabBar`, `GlobalKeys`,
`routes.ts` and `mutate.ts` are untouched.

The one new import edge — `queries.ts` → `domain/recurrence` for `ruleMode` —
is free **twice over**, and this was checked rather than assumed (§2):
`queries.ts` is imported by lazy screens only (`App.tsx`, `Capture.tsx` and
`ItemList.tsx` import it nowhere), and `db/mutate.ts` — which *is* on the
capture path — already statically imports `../domain/recurrence` for the mint,
so that module is in the entry chunk either way.
`recurrenceNotOnTheCapturePath` scans only `App.tsx` and `Capture.tsx` source
text and passes unmodified.

---

## 6. Edge cases, named

### Membership

- **E1. A one-off today, at any time.** `TODAY T00:00` and `TODAY T23:59` are
  both in **Scheduled** — this is the case the user could not express before,
  and the one that started the milestone.
- **E2. A missed occurrence.** In **Scheduled**, first, with the same gray
  badge class as a future one. It never leaves until it is done, retitled or
  un-dated.
- **E3. A far-future occurrence.** In Scheduled, last. No cap, no horizon, no
  "later" bucket.
- **E4. An occurrence plus any defer** — before it, after it, today, past. In
  Scheduled, sorted by the occurrence, badged with the occurrence, defer in the
  tail. The defer never moves it.
- **E5. A defer with no occurrence, in the future.** In **Next**, greyed, below
  every ungreyed row, sorted among the greyed rows by defer date.
- **E6. A defer of exactly today.** Not deferred (strict boundary), so
  ungreyed and in M4's undated position. The `From …` badge does not render
  either: on an **undated** row `notYet` and `isDeferred` are the same
  question, so the grey and the badge agree by construction. (They diverge only
  on a chore — E19.)
- **E7. A defer in the past** (legacy, or the recurrence mint's lead-time
  carry). Identical to E6: ungreyed, normal position, no badge. No throw, no
  repair.
- **E8. A schedule repeat (`FREQ=…`).** Its instance always has an occurrence
  and is not a chore, so it is **always in Scheduled** — before its day, on its
  day and after it. Completing one mints the next, also in Scheduled.
- **E8b. A chore (`AFTER=…`).** Always in **Next**, never in Scheduled.
  Greyed while its due day is ahead, ungreyed from its due day on. Completing
  it mints the next instance, which `nextOccurrence` guarantees is dated
  strictly after today — so the successor appears immediately, greyed, at the
  bottom of Next, and un-greys on its due day with no write.
- **E8c. A chore with a lead-time defer.** The defer decides the grey (§3.2):
  a defer of today or earlier makes it ungreyed even though its due day is
  ahead; a defer later than the due day keeps it grey past it. The mint carries
  the offset, so the behaviour repeats every cycle.
- **E8d. A rule whose grammar is unknown** (`ruleMode` → `null`) on a row with
  an occurrence is **Scheduled** — the safe side, reasoned in §3.1. It is
  unreachable through every client write path; it also cannot mint, because
  `mintOps` would fail to parse the same string, which is pre-existing and
  unchanged by M14.
- **E9. A row whose rule was cleared** (`rrule === null`, `series_id` kept) is
  **not** a chore, whatever its rule used to be: with an occurrence it is in
  Scheduled, without one it is in Next. So clearing the rule on a chore moves
  it to Scheduled — correct, because what is left is a single dated task.
- **E9b. A row with `series_id` and neither rule nor occurrence** is in Next,
  ungreyed. Unchanged.
- **E10. A `waiting_for` row with any dates** — occurrence, repeat, future
  defer, both — is in **Waiting**, in `(created_at, id)` order, with its badges
  rendered. Never in Scheduled (R1).
- **E11. A `someday` row with any dates**, including a past occurrence, is in
  **Someday**. Parked beats every date, unchanged.
- **E12. `inbox`, `reference`, `done`, `trash` and tombstoned rows** are in no
  tab, whatever their dates. Restoring a tombstone puts the row in the tab its
  dates say, with no extra write.
- **E13. A project's dated non-leader** is in Scheduled permanently; its
  undated and defer-only siblings remain in the project view only (§3.4).
- **E14. A project's dated leader** keeps its project out of Next while the
  date is set, and the project is still not stalled (C4a).
- **E15. A project's defer-only leader** is in Next, greyed, and its peer still
  does not step up.

### The clock

- **E16. Midnight.** No row changes tab. A greyed row un-greys and moves up
  within Next; Scheduled's order is unchanged (its key has no `today` in it).
  Zero writes, zero outbox entries, zero fetches — `useToday` re-renders and
  the live query re-runs.
- **E17. Timezones.** Two devices in different zones can disagree about which
  Next rows are grey, and therefore about Next's order, for up to the offset.
  They can **no longer disagree about which tab a row is in** — a real
  improvement over M12, which had the same disagreement about membership.
- **E18. A device with a wrong clock** mis-greys and mis-orders Next and
  nothing else. Membership, and therefore what is findable, is immune.

### The UI

- **E19. Every greyed row carries a date badge that explains the grey.** Which
  badge depends on the reason: `From <defer>` when a defer causes it, the bare
  occurrence chip when a chore's due day does. The grey reads `notYet` and the
  defer badge reads `isDeferred`, from the same `today`, so a defer-greyed row
  always shows `From …`; a chore greyed by its own due day shows that day
  instead. Colour is never the only carrier in either case (C14, C18).
- **E20. An open panel on a greyed row** is unaffected: the grey is on the
  title span, outside every panel.
- **E21. A row that becomes greyed by a Save** (the dates panel writes a future
  defer on a Next row) stays in the list and re-sorts downward. It does not
  vanish — which is exactly what M12 did, and the behaviour the user was losing
  work to.
- **E22. A row that leaves Next by a Save** (the dates panel writes an
  occurrence) moves to Scheduled in the same commit and takes its panel with
  it, through the existing "a row that leaves takes its panel" effect. A date
  edit still records no undo.
- **E23. A pull that adds or clears an occurrence** moves the row between tabs
  with zero local writes — membership is derived, and `applyRemote` is the only
  writer.
- **E24. The `⋯` menu on a greyed row** is identical: same five entries by
  status, same labels, the button is not greyed, and every landing tab follows
  §3.1 (the M13 matrix, recomputed in §7.3).
- **E25. A greyed row's checkbox** completes normally, raises the undo bar
  normally, and undo restores it — greyed — to Next.
- **E26. The None chip and its count** are unaffected in mechanism and change
  in value: an untagged dated task now counts toward Scheduled's count rather
  than Next's. `untaggedCount` still calls `engageList`, so the count and the
  filter cannot disagree.

### Sync and two devices

- **E27. Offline.** Nothing in this milestone writes anything. Zero fetches on
  every path.
- **E28. Two devices complete the same recurring instance offline.** Both
  minted instances are dated, so both are in Scheduled, in occurrence order,
  each with the amber ↻ marker. Under M12 they shared a tab only while their
  day was ahead; now they share it permanently, so the duplicate is visible
  until it is resolved.
- **E29. A lost or late tombstone.** A tombstoned row is in no tab (step 1),
  and an un-tombstoned one returns to the tab its dates name. No membership
  rule reads `deleted_at` directly, so M8's un-tombstoning path is unaffected.
- **E30. A stale client** (pre-M14) pulling the same rows will still show M12's
  tabs. Nothing on the wire changes, so the two clients disagree about
  *display* and about nothing else; the next cold start fixes it. No row is
  written differently by either.

---

## 7. Test-case list

The implementer writes these; the architect reviews them against this list.

**Test idioms for M14.**

1. **Assert on the DOM, re-resolving the row each poll.** For every case that
   writes and then checks a row, wait on the DOM condition itself —
   `await waitFor(() => { const row = screen.getByText(title).closest('li')!;
   expect(within(row)…) })` — never `waitFor(db read)` followed by a
   synchronous `getBy`. Dexie's `liveQuery` and React state are independent
   async sources; two races have reddened `main` already.
2. **Assert the tab a row landed in**, with `EngageStatusMoves.test.tsx`'s
   existing `tabOf(view, title)` helper (re-render the same `<Engage>` across
   all four tabs). Never "it is not in the one other list I checked".
3. **Pin every date-dependent case to its own day** —
   `vi.useFakeTimers({ toFake: ['Date'] })` + `setSystemTime`.
   `TODAY = 2026-06-15` (Mon), `Y = 2026-06-14`, `T = 2026-06-16`,
   `F = 2026-07-15`.
4. **Assert the grey by class on the title span**, resolved through
   `screen.getByTitle(title)` (the `title` attribute is on the span itself),
   and always assert an **ungreyed control row in the same test** — a test that
   only checks "greyed" passes against a component that greys everything.
5. **Cross midnight** with `setSystemTime` + `document.dispatchEvent(new
   Event('visibilitychange'))`, then assert zero outbox entries, an unmoved
   `updated_at` and zero fetches.

### 7.1 Go — empty, deliberately

M14 changes no Go file, no wire field and no tombstone path. Tab membership is
a pure function of the converged row, the project's derived leader and — since
§3.1 — nothing else; the existing suites already prove the rows converge.

**Must pass unmodified:**

- `internal/api/sync_convergence_test.go` **in full**, including the M8
  un-tombstoning / lost-tombstone block
  (`TestSyncRejectsATombstoneForAnInvalidRow`,
  `TestRepairingTheTitleUnblocksTheTombstone`) and the M13 park/retag/delegate
  block;
- `internal/api/recurrence_convergence_test.go` **in full**, including
  **two devices completing the same recurring instance**;
- `internal/api/retire_due_date_convergence_test.go`, `go test ./...`.

The three mandatory sync shapes are covered on the client side, where this
milestone's behaviour lives: **two devices complete the same recurring
instance** → Q19; **a lost/late tombstone** → Q21; **a pull that moves a row
between tabs** → C13.

### 7.2 The membership fixture — `web/src/db/queries.test.ts`

`TODAY = 2026-06-15` (Mon), `Y = 2026-06-14`, `T = 2026-06-16`,
`F = 2026-07-15`. Project `P` has undated leader `PL`; project `Q` has
defer-only leader `QL`. `muted` is the Next-tab grey (§3.5) and is asserted by
the component cases, not by `engageTab`.

| # | id | status | project role | defer | occurrence | rrule | M12 tab | **M14 tab** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `n-plain` | next_action | standalone | — | — | — | next | **next** |
| 2 | `n-defer-t` | next_action | standalone | T | — | — | scheduled | **next** (muted) |
| 3 | `n-defer-today` | next_action | standalone | TODAY | — | — | next | **next** |
| 4 | `n-defer-y` | next_action | standalone | Y | — | — | next | **next** |
| 5 | `n-defer-f` | next_action | standalone | F | — | — | (new) | **next** (muted) |
| 6 | `n-occ-t` | next_action | standalone | — | T 09:00 | — | scheduled | **scheduled** |
| 7 | `n-occ-today-late` | next_action | standalone | — | TODAY 23:30 | — | next | **scheduled** |
| 8 | `n-occ-y` | next_action | standalone | — | Y 00:00 | — | next | **scheduled** |
| 9 | `n-lead-elapsed` | next_action | standalone | Y | F 10:00 | — | next | **scheduled** |
| 10 | `n-lead-pending` | next_action | standalone | T | F 10:00 | — | scheduled | **scheduled** |
| 11 | `n-defer-after-occ` | next_action | standalone | T | Y 00:00 | — | scheduled | **scheduled** |
| 12 | `n-repeat-f` | next_action | standalone | — | F 00:00 | weekly MO | scheduled | **scheduled** |
| 13 | `n-repeat-y` | next_action | standalone | — | Y 00:00 | weekly MO | next | **scheduled** |
| 14 | `PL` | next_action | leader of P | — | — | — | next | **next** |
| 15 | `p-undated` | next_action | non-leader of P | — | — | — | none | **none** |
| 16 | `p-defer-t` | next_action | non-leader of P | T | — | — | none | **none** |
| 17 | `p-occ-y` | next_action | non-leader of P | — | Y 00:00 | — | next | **scheduled** |
| 18 | `p-occ-t` | next_action | non-leader of P | — | T 00:00 | — | scheduled | **scheduled** |
| 19 | `p-repeat-f` | next_action | non-leader of P | — | F 00:00 | weekly MO | scheduled | **scheduled** |
| 20 | `QL` | next_action | leader of Q | T | — | — | scheduled | **next** (muted) |
| 21 | `q-undated` | next_action | non-leader of Q | — | — | — | none | **none** |
| 22 | `w-plain` | waiting_for | standalone | — | — | — | waiting | **waiting** |
| 23 | `w-defer-t` | waiting_for | standalone | T | — | — | scheduled | **waiting** |
| 24 | `w-occ-t` | waiting_for | standalone | — | T 00:00 | — | waiting | **waiting** |
| 25 | `w-occ-y` | waiting_for | standalone | — | Y 00:00 | — | waiting | **waiting** |
| 26 | `w-in-p` | waiting_for | in P (sort 0) | — | — | — | waiting | **waiting** |
| 27 | `w-lead` | waiting_for | standalone | T | F 10:00 | — | scheduled | **waiting** |
| 28 | `w-repeat-f` | waiting_for | in P | — | F 00:00 | weekly MO | waiting | **waiting** |
| 29 | `w-defer-today` | waiting_for | standalone | TODAY | — | — | waiting | **waiting** |
| 30 | `w-defer-y-occ-f` | waiting_for | standalone | Y | F 00:00 | — | waiting | **waiting** |
| 31 | `s-plain` | someday | standalone | — | — | — | someday | **someday** |
| 32 | `s-defer-t` | someday | standalone | T | — | — | someday | **someday** |
| 33 | `s-occ-t` | someday | in P | — | T 00:00 | — | someday | **someday** |
| 34 | `s-occ-y` | someday | standalone | — | Y 00:00 | — | (new) | **someday** |
| 35 | `i-plain` | inbox | — | — | — | — | none | **none** |
| 36 | `i-defer-t` | inbox | — | T | — | — | none | **none** |
| 37 | `r-ref` | reference | — | — | — | — | none | **none** |
| 38 | `d-done` | done | — | — | F 00:00 | weekly MO | none | **none** |
| 39 | `t-trash` | trash | — | — | — | — | none | **none** |
| 40 | `x-gone` | next_action (tombstoned) | standalone | — | — | — | none | **none** |
| 41 | `n-chore-t` | next_action | standalone | — | T 09:00 | `AFTER=14;UNIT=DAY` | (new) | **next** (muted) |
| 42 | `n-chore-today` | next_action | standalone | — | TODAY 09:00 | `AFTER=14;UNIT=DAY` | (new) | **next** |
| 43 | `n-chore-y` | next_action | standalone | — | Y 09:00 | `AFTER=14;UNIT=DAY` | (new) | **next** |
| 44 | `n-chore-lead` | next_action | standalone | TODAY | F 09:00 | `AFTER=1;UNIT=WEEK` | (new) | **next** (the defer has arrived — **not** muted) |
| 45 | `p-chore-y` | next_action | non-leader of P | — | Y 09:00 | `AFTER=14;UNIT=DAY` | (new) | **next** (the escape, §3.4) |
| 46 | `n-rule-weird` | next_action | standalone | — | T 09:00 | `WEIRD=1` | (new) | **scheduled** (unknown grammar → the general rule) |

Every row with an `rrule` carries `series_id` equal to its own id. Rows 5 and
34 are revision 1's additions; rows **41–46 are revision 2's**, and every other
id and shape is M12's, so the table stays a readable diff. Row 46 is
unreachable through any client write path (§3.1) and exists only to pin that
`engageTab` is total over a rule string it cannot classify.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| Q1 | `engageTabTable` | Pure `engageTab(row, leaderOf)` over all 46 rows; `leaderOf` returns `PL` for `P`, `QL` for `Q` | The full `id → tab` map equals the table's M14 column exactly (`null` for "none"). Asserted as one object comparison, never a count |
| Q2 | `engageListsPartitionTheMirror` | Seed all 46 into Dexie; call `engageList` for all four lists at TODAY | Each id appears in **exactly** its table list and in no other; every "none" id in none; the union size equals the non-null count. `leadingNextActionId('P') === 'PL'` and `('Q') === 'QL'` |
| Q3 | `aRowsTabNeverChangesWithTheClock` | (a) `expect(engageTab.length).toBe(2)`; (b) a source scan of `engageTab`'s body (comments stripped): it contains none of `today`, `isDeferred(`, `notYet(`, `nextStartDay(`, `isUpcoming(` or `showFromDay(` — the first four are the live ways to reintroduce a clock, the last two that the old names have not come back; (c) seed all 46 and call `engageList` for each list on every day from `2026-06-10` to `2026-08-01` | (c) For each list, the returned **id set** is identical on every one of the 53 days — chores included, which is the property the mode split had to preserve. Order may differ only for `next` |
| Q4 | `anyCalendarDatedNextActionIsInScheduledWhateverItsDefer` | Rows 6, 7, 8, 9, 10, 11, 12, 13 and 46 (the unknown grammar), plus the chore rows 41–45 as controls | The nine are in `scheduled` and **none** in `next`, at TODAY, at T, at F and at `2026-08-01`. The five chore rows are in `next` and in `scheduled` on **none** of those days |
| Q5 | `anUndatedNextActionIsInNextWhateverItsDefer` | Rows 1, 2, 3, 4, 5 | All five in `next`, none in `scheduled`, at TODAY and at `2026-08-01` |
| Q6 | `waitingAlwaysWins` | Rows 22–30 | All nine in `waiting` at TODAY, at T, at `2026-07-14` and at F; **none** ever in `scheduled` or `next`. **Replaces** `aWaitingRowIsSnoozedOnlyByAFutureDefer` |
| Q7 | `somedayIgnoresEveryDateIncludingAPastOne` | Rows 31–34 | All four in `someday` at TODAY and at F; none in any other list. **Extends** `somedayIgnoresDates` with row 34 |
| Q8 | `scheduledSortsByOccurrenceWithMissedWorkFirst` | `old` 2026-06-10T09:00, `yest` Y T16:00, `todayEarly` TODAY T09:00, `todayLate` TODAY T16:00, `soon` T T09:00, `far` F T00:00 — all `next_action`, created in reverse order | `scheduled` is exactly `[old, yest, todayEarly, todayLate, soon, far]`. **Replaces** `scheduledSortsByShowFromDay` |
| Q9 | `scheduledTiesBreakOnCreatedThenId` | Two rows with the identical `occurrence_date`, `created_at` ts1 and ts2 | ts1 first. With equal `created_at`, the lower id first |
| Q10 | `nextSortsActionableFirstThenDeferredByDay` | `u1` (undated, ts1), `u2` (undated, ts2), `past` (defer Y, ts3), `today` (defer TODAY, ts4), `dF` (defer F, ts5), `dT` (defer T, ts6) | `next` is exactly `[u1, u2, past, today, dT, dF]` — the two future-deferred rows last, in **defer-date** order, not creation order. **Replaces** `nextSortPutsMissedThenTodaysDatedWorkAboveUndated` and `sortNextKeysOnOccurrenceThenCreated` |
| Q11 | `nextHoldsOnlyUndatedWorkAndChoresAndScheduledOnlyCommitments` | The 46-row fixture | Every row `engageList('next')` returns is `next_action` and **either** has `occurrence_date === null` **or** has an `AFTER=` rule; every row `scheduled` returns is `next_action`, has a non-null `occurrence_date` and does **not** have an `AFTER=` rule; every row `waiting` returns is `waiting_for`. (The invariant that replaces revision 1's "Next holds no dated row") |
| Q12 | `aDatedProjectActionEscapesTheLeaderRuleIntoScheduledOnly` | P: `L` undated (sort 1), `M` one-off Y (sort 2), `N` one-off T (sort 3) | `next` is `[L]`; `scheduled` is `[M, N]` in that order; at T and at F the lists are identical. `leadingNextActionId('P') === 'L'`, `stalled === false`. **Changes** `aDatedProjectActionEscapesTheLeaderRule` |
| Q13 | `anUndatedOrDeferOnlyNonLeaderIsStillInNoTab` | P: `L` undated leader, `U` undated (sort 2), `D` defer T (sort 3) | `U` and `D` are in none of the four lists at TODAY, at T and at F; `L` is in `next`. (M12's `anUndatedOrDeferredNonLeaderIsInNoTab`, extended by one day) |
| Q14 | `aDatedLeaderHoldsItsProjectOutOfNextPermanently` | P: `L` occurrence F (sort 1), `M` undated (sort 2) | At TODAY, at F **and at 2026-08-01**: `L` in `scheduled`, `M` in no list, `next` empty, `leadingNextActionId('P') === 'L'`, `stalled === false`. **Changes** `aFutureDatedLeaderHoldsItsProjectOutOfNext` |
| Q15 | `aDeferOnlyLeaderIsInNextAndItsPeerStillDoesNotStepUp` | Q: `QL` defer T (sort 1), `q-undated` (sort 2) | `QL` is in `next` at TODAY (and `isDeferred(QL, TODAY)` is true — the muted flag); `q-undated` is in no list; `scheduled` is empty. **Replaces** `deferredLeaderStillLeadsButIsFilteredFromEngage` |
| Q16 | `theLeaderIsStillComputedProjectWideBeforeTheFilters` | P: `L` undated `@home` (leader), `D` defer T `@errands`, `E` one-off T `@errands` | `scheduled` + `ctx=[errands]` is `[E]`; `scheduled` + `ctx=[home]` is `[]`; `next` + `ctx=[errands]` is `[]`; `next` + `ctx=[home]` is `[L]`. (`scheduledLeaderIsProjectWideNotFilterScoped` passes unmodified; this adds the fourth assertion) |
| Q17 | `aCalendarRecurringInstanceStaysInScheduledBeforeAndAfterItsDay` | Fake clock Mon 2026-06-15 10:00. Weekly `BYDAY=MO`, occurrence `2026-06-15T09:00`, `series_id` set. `setItemStatus(id,'done')` | The minted occurrence is `2026-06-22T09:00`; the minted row is in `scheduled` at TODAY, at `2026-06-22` and at `2026-06-29`, and in `next` on **none** of them. At `2026-06-29` it is `scheduled`'s first row. **Replaces** `aRecurringInstanceWaitsInScheduledAndLandsInNextOnItsDay` |
| Q18 | `aMintedPastLeadTimeDeferIsNotAnErrorAndStaysInScheduled` | Weekly `MO`, occurrence `2026-06-15T00:00`, defer `2026-06-05`; complete it | No throw. The minted row has occurrence `2026-06-22T00:00` and defer `2026-06-12`; `isDeferred(minted, TODAY)` is false; it is in `scheduled` and not in `next`. **Changes** `aMintedPastLeadTimeDeferIsNotAnErrorAndLandsInNext` |
| Q19 | `twoInstancesOfOneSeriesShareOneTabInBothModes` | Two series, each with two open instances at `2026-06-22T00:00` and `2026-06-23T00:00` — what two devices' offline mints leave. `S` carries `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO`; `Cch` carries `AFTER=14;UNIT=DAY` (the mandatory two-devices-complete-the-same-recurring case, client half, now over **both** modes) | `S`'s pair: both in `scheduled`, in occurrence order, at TODAY, at `2026-06-23` **and at `2026-07-01`**, never in `next`. `Cch`'s pair: both in `next`, never in `scheduled`, on the same three days — both greyed at TODAY and both ungreyed at `2026-07-01`, in `(created_at, id)` order under U2's recommendation. `duplicateSeriesIds()` contains **both** series. **Changes** `twoInstancesOfOneSeriesShareOneTab` |
| Q20 | `aTombstonedRowIsInNoTabAndComesBackToTheTabItsDatesName` | Three live rows — a dated `next_action`, a `waiting_for` with a future defer, a `someday` with a past occurrence — each then `deleteItem`d; then `undoDelete` on all three (the mandatory lost-tombstone case, client half) | While tombstoned: none appears in any of the four lists, and `engageTab` returns `null` for each. After the restore: `scheduled`, `waiting`, `someday` respectively, with `defer_date`, `occurrence_date` and `rrule` byte-identical to the seed |
| Q21 | `queriesNoLongerExportsShowFromDayOrIsUpcoming` | Source scan of `queries.ts`, comments **not** stripped (the names must not survive even as prose claiming they exist) | The source contains neither `showFromDay` nor `isUpcoming`; it still contains `export function isDeferred`; `inboxQueue` and `inboxDeferred` still call `isDeferred(`. The existing `queriesExportsNoOverduePredicate` assertions (`isOverdue`, `isDueToday`, `overdueCount`, `due_date`) still hold |
| Q22 | `theInboxHoldbackIsUnchangedAndIsDeliberatelyDifferentFromNext` | `plain`, `today` (defer TODAY) and `weekout` (defer F) inbox items; plus a `next_action` with defer F | `inboxQueue(TODAY)` is `[plain, today]` and `inboxDeferred(TODAY)` is `[weekout]` — unchanged; **and** the deferred next action **is** in `engageList('next')`. The two rules are asserted side by side, so the divergence is pinned as intended, not inferred |
| Q23 | `untaggedAndItsCountFollowTheNewMembership` | Untagged rows: `nu` undated `next_action`; `ns` `next_action` with occurrence T; `nd` `next_action` with defer T; `nc` a chore due T; plus one tagged row in each tab | `untaggedCount('next')` is 3 (`nu`, `nd`, `nc`) and `untaggedCount('scheduled')` is 1 (`ns`); `engageList({list:'next', untagged:true})` is `[nu, nd, nc]` in Q10/Q25's order; `untaggedCount(list) === engageList({list, contextIds: [], untagged: true}).length` for all four lists |
| Q24 | `aChoreIsInNextAndNeverInScheduled` | Rows 41–45, at TODAY, at T, at F and at `2026-08-01` | All five in `next` on every day, in `scheduled` on none, and in no other list. A control row with the **same occurrence** but a `FREQ=WEEKLY` rule is in `scheduled` on every one of those days — the only difference between the two rows is the rule's first token |
| Q25 | `nextStartDayAndNotYetTable` | Pure table over `(defer, occurrence, rule)` at TODAY: (—, —, —); (T, —, —); (TODAY, —, —); (Y, —, —); (—, T 09:00, `AFTER=`); (—, TODAY 09:00, `AFTER=`); (—, Y 09:00, `AFTER=`); (TODAY, F 09:00, `AFTER=`); (F, T 09:00, `AFTER=`); (—, T 09:00, `FREQ=`) | `nextStartDay` returns: null, T, TODAY, Y, T, TODAY, Y, TODAY, F, T. `notYet` returns: false, **true**, false, false, **true**, false, false, false, **true**, true. The eighth row is the lead-time case (an arrived defer un-greys a chore that is not yet due) and the ninth is its inverse (a later defer holds it grey past its due day) |
| Q26 | `anUnknownRuleGrammarWithAnOccurrenceIsScheduled` | Row 46 (`WEIRD=1`), plus rows with `rrule: ''` and `rrule: 'after=14;unit=day'` (lower case — `ruleMode` is case-sensitive), each with an occurrence at T | `ruleMode` returns `null` for all three; `engageTab` returns `'scheduled'` for all three and never throws. A control with the exact string `AFTER=14;UNIT=DAY` returns `'next'` |
| Q27 | `completingAChoreMintsTheNextOneIntoNextGreyed` | Fake clock Mon 2026-06-15 10:00. `AFTER=14;UNIT=DAY`, occurrence `2026-06-15T09:00`, `series_id` set. `setItemStatus(id,'done')` | The minted occurrence is `2026-06-29T09:00` (completion day + 14, the time carried). The minted row is in `next` at TODAY, at `2026-06-28` and at `2026-06-29`, and in `scheduled` on **none** of them. `notYet(minted, TODAY)` is **true** and `notYet(minted, '2026-06-29')` is **false** |
| Q28 | `aChoreThatIsNotItsProjectsLeaderIsInNext` | P: `L` undated leader (sort 1), `ch` a chore due Y (sort 2), `u` undated non-leader (sort 3) | `next` contains `L` **and** `ch`, and not `u`; `scheduled` is empty; `leadingNextActionId('P') === 'L'` and the project is not stalled. Pins §3.4's chore escape |

### 7.3 The screen — `web/src/ui/engage/EngageMembership.test.tsx` (new file)

Every case fakes the clock at Mon 2026-06-15 10:00 unless stated.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C1 | `aFutureDeferredRowIsListedInNextGreyedAndLast` | Next: `now` (undated, ts1), `later` (defer T, ts2), `alsoNow` (undated, ts3) | All three listed. DOM order is `[now, alsoNow, later]`. `getByTitle('later')`'s class contains `text-gray-500`; `getByTitle('now')`'s and `getByTitle('alsoNow')`'s do **not**. `later`'s row shows `From Tue 16 Jun` |
| C2 | `aDeferOfTodayOrEarlierIsNeitherGreyedNorDemoted` | Next: `u` (undated, ts1), `dToday` (defer TODAY, ts2), `dPast` (defer Y, ts3) | DOM order `[u, dToday, dPast]`; no title span carries `text-gray-500`; no `From …` badge renders on any of the three |
| C3 | `theGreyAndTheOrderClearAtMidnightWithNoWrite` | Clock 2026-06-15 23:55. Next: `u` (undated, ts1), `later` (defer 2026-06-16, ts2). Assert greyed and last; set the clock to 2026-06-16 00:00:30; dispatch `visibilitychange` | Polling the DOM and re-resolving the row each time: `later`'s title span loses `text-gray-500` and the DOM order becomes `[u, later]` by `(created_at)`. Then: `db.outbox.count()` is 0, the row's `updated_at` is unchanged, `fetch` was never called. **Replaces** `engageDeferredRowAppearsAfterMidnight` |
| C4 | `aDeferredRowIsNeverInScheduled` | The C1 fixture, Scheduled tab | `Nothing matches. Loosen a filter.` — and the Clear-all button is present |
| C5 | `everyDatedRowIsInScheduledIncludingTodaysAndYesterdays` | `past` (occ Y T09:00), `todayEarly` (occ TODAY T09:00), `todayLate` (occ TODAY T14:00), `soon` (occ T T09:00), `u` (undated) | Scheduled lists exactly `[past, todayEarly, todayLate, soon]` in that DOM order; Next lists exactly `[u]`. `todayLate`'s badge reads `On Mon 15 Jun, 2pm` |
| C6 | `missedWorkIsAtTheTopOfScheduledWithNoOverdueStyling` | The C5 fixture | `past` is the first `listitem`. No text matching `/overdue|due |late/i` anywhere in the list, in either header. `past`'s primary badge `className` is **byte-identical** to `soon`'s |
| C7 | `aDatedRowDoesNotLeaveScheduledAtMidnight` | Clock 2026-06-15 23:55, one row with occurrence `2026-06-16T09:00`, rendered in Scheduled. Cross midnight and dispatch `visibilitychange` | The row is **still** in Scheduled (poll the DOM, re-resolving); `tabOf` returns `scheduled`; zero outbox entries, unmoved `updated_at`, zero fetches. **Replaces** `aDatedRowMovesFromScheduledToNextAtMidnight` |
| C8 | `aWaitingRowWithAnyDatesStaysInWaiting` | Waiting: `A` (who Alex, occ T T00:00), `B` (who Bea, defer 2026-06-20), `C` (who Cam, weekly, occ 2026-06-22) | All three are in the Waiting tab, each with its who chip; the Scheduled tab shows `Nothing matches.`; `tabOf` is `waiting` for all three. `B` shows `From Sat 20 Jun`. **Replaces** `aDatedWaitingRowStaysInWaitingASnoozedOneIsInScheduled` |
| C9 | `deferringAWaitingRowFromTheRowMenuKeepsItInWaiting` | Waiting row `w` (who Alex, no dates). `⋯` → `Dates: defer, when…` → `Tomorrow` → Save | Polling the DOM and re-resolving the row: `w` is **still in the Waiting list** and now shows `From Tue 16 Jun`, with its who chip; the panel has closed; `tabOf` is `waiting`; `db.items.get('w').defer_date === '2026-06-16'`. **Replaces** `deferringAWaitingRowSnoozesItIntoScheduled` |
| C10 | `datingATaskFromTheRowMenuMovesItFromNextToScheduled` | Next row `x`. `⋯` → Dates → `On a date` → 2026-06-16, add a time 14:00 → Save | Poll until `x` is gone from the Next list, then `tabOf(view,'x')` is `scheduled` and the row reads `On Tue 16 Jun, 2pm`. Exactly one item outbox entry; zero fetches |
| C11 | `clearingTheDateReturnsARowToNext` | Scheduled row `x` (occ T T14:00, no defer). `⋯` → Dates → `No date` → Save | Poll until `x` is gone from Scheduled; `tabOf` is `next`; its title span has **no** `text-gray-500` and it carries no date badge |
| C12 | `clearingTheDateOfADeferredRowReturnsItToNextGreyed` | Scheduled row `x`: occ T T14:00 **and** defer F. Assert first that its head badge is `On Tue 16 Jun, 2pm` (not `From …`). Then Dates → `No date` → Save | Poll until gone from Scheduled; `tabOf` is `next`; the title span now has `text-gray-500` and the row reads `From Wed 15 Jul`. `defer_date` is byte-identical to the seed throughout |
| C13 | `aPullThatDatesARowMovesItBetweenTabsWithNoLocalWrite` | Render Next with undated row `x`; then apply a remote version of `x` carrying `occurrence_date: '2026-06-16T09:00'` at a higher HLC through the existing remote-apply path | Poll until `x` leaves the Next list; `tabOf` is `scheduled`. `db.outbox.count()` is 0 and `fetch` was never called — membership moved with no local write |
| C14 | `theGreyIsNotTheOnlySignalAndDoesNotReachTheControls` | The C1 fixture | On the greyed row: the `From Tue 16 Jun` badge is present (the text carrier); the `⋯` button's `className` does **not** contain `text-gray-500`; the checkbox is named `Complete later`, is enabled, and clicking it completes the row and raises the undo bar |
| C15 | `undoOfACompletionRestoresAGreyedRowToNextStillGreyed` | Complete the greyed row from C14, then Undo | Poll the DOM: the row is back in the Next list, last, with `text-gray-500` on its title; status `next_action`, `completed_at` null, `defer_date` unchanged |
| C16 | `theRowMenuVerbsLandWhereTheNewModelSays` | One row per start state, each verb once: (a) Next greyed (defer T) → `Waiting for…` → **waiting**; (b) Next greyed → `Someday` → **someday**; (c) Scheduled (occ T) → `Waiting for…` → **waiting**; (d) Someday with defer T → `Make it a next action` → **next**, greyed; (e) Someday with occ Y → `Make it a next action` → **scheduled**, first; (f) Waiting with defer T → `Make it a next action` → **next**, greyed | Each landing tab asserted with `tabOf`, each grey asserted on the title span. Every move raises the undo bar and Undo returns the row to its start tab |
| C17 | `engageMembershipIssuesZeroFetches` | Render each of the four tabs with the C1/C5/C8 fixtures; run one verb | `fetch` called zero times throughout |
| C18 | `aChoreIsInNextGreyedUntilItsDueDay` | Clock TODAY. Next: `u` (undated, ts1), `chore` (`AFTER=14;UNIT=DAY`, occurrence T 09:00, ts2) | `chore` is listed in Next, **after** `u`, its title span carrying `text-gray-500` while `u`'s does not, and its head shows the ↻ marker and a **bare** `Tue 16 Jun, 9am` (no `On ` prefix). The Scheduled tab reads `Nothing matches.` Re-rendered at `today = T`: same tab, no grey, and it sorts back among the ungreyed rows |
| C19 | `completingAChoreKeepsTheSeriesInNext` | Clock TODAY. A chore due today in Next; tick its checkbox | Poll the DOM, re-resolving: the completed row leaves, and the minted successor appears **in the Next list**, greyed, with the ↻ marker and its new due date. `tabOf` is `next`; the Scheduled tab never shows it. Undo removes the successor and restores the original (the M8 path, unchanged) |
| C20 | `aScheduleRepeatAndAChoreWithTheSameDateLandInDifferentTabs` | Two rows with the **identical** occurrence `2026-06-19T09:00`: `bill` (`FREQ=MONTHLY;BYMONTHDAY=1`) and `plants` (`AFTER=14;UNIT=DAY`) | `bill` is in Scheduled and not in Next; `plants` is in Next (greyed) and not in Scheduled. The only difference between the two seeded rows is the rule string — this is R3, end to end |
| C21 | `switchingARepeatBetweenModesMovesItBetweenTabs` | The `plants` row from C20, in Next. `⋯` → `Dates: defer, when…` → `On a schedule` → weekly → Save. Then reopen and switch back to `After I complete it` → Save | After the first Save, poll until it leaves Next; `tabOf` is `scheduled`. After the second, poll until it leaves Scheduled; `tabOf` is `next`. Each Save writes exactly one item outbox entry and zero fetches; `occurrence_date` and `series_id` survive both switches |

### 7.4 The badges — `web/src/ui/dates/DateBadges.test.tsx`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| B1 | `theOccurrenceIsThePrimaryBadgeWhenARowHasBoth` | `defer 2099-01-01`, `occurrence 2026-03-09T14:00`, weekly rule, `duplicateCount 2` | `part="head"` renders `[marker, 'Mon 9 Mar, 2pm']`, the badge carrying the gray occurrence class plus ` min-w-0 shrink truncate`. `part="tail"` renders exactly `['From Thu 1 Jan', 'Repeats every week on Monday', 'Repeating: 2 open — keep one']`, each `shrink-0` and neither `truncate` nor `min-w-0`. `part="all"` renders marker + those four in that order. **Replaces the order in** `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges` |
| B2 | `theDeferIsThePrimaryBadgeWhenThereIsNoOccurrence` | (a) defer-only row; (b) defer + rule, no occurrence | Head is `From Thu 1 Jan` with the class string `'rounded px-1 text-xs bg-blue-100 text-blue-800 min-w-0 shrink truncate'`, byte-identical to today's; (b) head is `[marker, 'From Thu 1 Jan']`. (`deferBadgeReadsFromAndTheHouseDate` and `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` pass unmodified) |
| B3 | `aPastOccurrenceIsStyledExactlyLikeAFutureOne` | Two one-offs, one before `today` and one after | Both head badges have identical `className`; neither text matches `/overdue|due today|late/i`. (`noOverdueOrDueBadgeAnywhere` passes unmodified) |
| B4 | `aChoreShowsItsDueDayBareWithTheRepeatInTheTail` | (a) `AFTER=14;UNIT=DAY` with occurrence `2026-06-24T09:00`, no defer; (b) the same plus a future defer | (a) `part="head"` is `[marker, 'Wed 24 Jun, 9am']` — **bare**, with no `On ` prefix, which is the one-off tell — and `part="tail"` contains `Repeats every 14 days after I finish it`. (b) the head is **still** the occurrence and the tail now also contains `From …`, in the tail's existing order (§3.6). The marker's accessible name is `describeRule`'s completion wording in both |

### 7.5 Existing tests that change

Each change is scoped exactly as stated. **Anything else that fails is a defect
to report, not a test to edit.**

| # | Test(s) | File | Change |
| --- | --- | --- | --- |
| X1 | `showFromDayIsDeferElseOccurrenceDay`, `isUpcomingBoundaryIsStrict` | `db/queries.test.ts` | **Deleted** with the old names, and their imports replaced. Their subject matter is not lost: **Q25** re-asserts the same computation under `nextStartDay` / `notYet`, with the chore rows the old pair could not express |
| X2 | `engageTabTable`, `engageListsPartitionTheMirror` | same | Fixture grows to 46 rows and the expected column becomes §7.2's; `engageTab(row, leaderOf)` loses its `today` argument (Q1, Q2) |
| X3 | `aRowsTabOnlyEverMovesFromScheduledToItsOwnTab` | same | **Deleted**, replaced by Q3 |
| X4 | `aPastOneOffIsInNextNotScheduled`, `aOneOffTodayIsInNextWhateverItsTime`, `aLeadTimeDeferBringsADatedRowIntoNextBeforeItsDay`, `aDeferLaterThanTheOccurrenceHoldsTheRow` | same | **Deleted**, replaced by Q4 (all four shapes are fixture rows 8, 7, 9, 11) |
| X5 | `aWaitingRowIsSnoozedOnlyByAFutureDefer` | same | **Deleted**, replaced by Q6 |
| X6 | `nextSortPutsMissedThenTodaysDatedWorkAboveUndated`, `sortNextKeysOnOccurrenceThenCreated`, `scheduledSortsByShowFromDay` | same | **Deleted**, replaced by Q8 and Q10 |
| X7 | `scheduledHoldsNextActionsAndSnoozedWaitingRows` | same | **Replaced** by `scheduledHoldsOnlyDatedCommitments`: over the 46-row fixture, every row `scheduled` returns has `status === 'next_action'`, a non-null `occurrence_date` and **no `AFTER=` rule** |
| X8 | `engageNextExcludesDeferredIncludesAPastOccurrence`, `engageWaitingExcludesDeferredSomedayShowsIt`, `engageScheduledListsDeferredAndScheduled`, `aPastOneOffSortsToTheTopOfNext`, `deferredLeaderStillLeadsButIsFilteredFromEngage`, `deferredWaitingRowIsInScheduledNotWaiting` | same (M5/M7 blocks) | **Deleted**, each superseded by a named Q case (Q5/Q4, Q6, Q4, Q8, Q15, Q6). Do not "fix" them in place — their names assert the retired model |
| X9 | `aDatedProjectActionEscapesTheLeaderRule`, `aFutureDatedLeaderHoldsItsProjectOutOfNext`, `twoInstancesOfOneSeriesShareOneTab`, `aRecurringInstanceWaitsInScheduledAndLandsInNextOnItsDay`, `aMintedPastLeadTimeDeferIsNotAnErrorAndLandsInNext`, `somedayIgnoresDates` | same | **Renamed and retargeted** to Q12, Q14, Q19, Q17, Q18, Q7 |
| X10 | `untaggedAppliesOnEveryTab`, `untaggedStillObeysTheMembershipFunction`, `untaggedCountEqualsTheFilteredListLength`, `untaggedKeepsEachListsSort` | same (M13 block) | **Fixture only.** Rows meant to be *Scheduled* must carry an `occurrence_date`, not a `defer_date`; `untaggedKeepsEachListsSort`'s dated rows become deferred rows and its expected order becomes Q10's. Every assertion shape is unchanged |
| X11 | `queriesExportsNoOverduePredicate` | same | Unchanged; Q21 is added beside it |
| X12 | `engageDeferredItemAbsentFromNextPresentInScheduled`, `engageScheduledTabListsTickler`, `engagePastOccurrenceSortsFirstAndRendersOccurrenceTime`, `engageDeferredRowAppearsAfterMidnight`, `aDatedRowMovesFromScheduledToNextAtMidnight`, `aDatedWaitingRowStaysInWaitingASnoozedOneIsInScheduled`, `deferringAWaitingRowSnoozesItIntoScheduled`, `aSnoozedWaitingRowReturnsToWaitingOnItsDeferDay` | `engage/EngageDates.test.tsx` | **Deleted**, each replaced by a named C case (C1/C4, C5, C5/C6, C3, C7, C8, C9, and — for the last — nothing, because the snooze no longer exists). **[corrected at review]** The claim that `engageScheduledTabListsTickler`'s *reload* half moves into C5 was wrong — C5 renders `<Engage filters={…}>` directly and never touches the URL. That half was restored as its own case in `engage/Engage.test.tsx`: **`aScheduledDeepLinkSelectsTheTabAndListsDatedWork`** (seed a dated row, `renderAppAt('/engage?list=scheduled')`, assert the row is listed and the tab is `aria-selected="true"`) |
| X12b | `engageHeaderShowsNoOverdueCount` | same | **[corrected at review]** Omitted from this document's X-list. Its two seeded rows carry occurrences, so it renders from **Scheduled** now. Assertions unchanged |
| X13 | `engageInlineEditorSetsAOneOff`, `engageInlineEditorClearsAOneOff`, `anUntouchedPanelDoesNotClearAnExistingSchedule`, `anUntouchedPanelDoesNotClearAOneOff` | same | **Mechanical only:** a row that carries an occurrence must be rendered from the **Scheduled** list, and a case that dates a Next row must follow the row into Scheduled (C10's idiom). Every write count, outbox count and fetch count is unchanged |
| X14 | `nextMondayChipSavesNextMondayFromTheDatesPanel`, `aTypedTodayDeferIsRejectedAndWritesNothing`, `theDeferAlertClearsWhenTheFieldChanges`, `aLegacyPastDeferSurvivesAnUntouchedDatesPanel`, `clearingALegacyPastDeferStillWorks`, `anUntouchedDatesPanelSaveWritesNothing`, `aDeferPickedBeforeMidnightIsRejectedAfterIt` | same | **Verify, do not pre-emptively edit.** These are defer-picker cases on undated rows; the row now *stays* in Next after a successful save instead of leaving it. Only a case that asserted the row left the list changes, and only that assertion |
| X15 | `aRepeatCompletedInNextReappearsOnlyInScheduled` | `engage/Engage.test.tsx` | **Renamed** `aRepeatCompletedInScheduledReappearsInScheduled`: the source instance now starts in Scheduled, so the setup renders `?list=scheduled`; the minted instance is still in Scheduled and still absent from Next |
| X16 | `completingFromScheduledUndoesBackIntoScheduled` | same | **Unmodified** — its row is dated, so it starts and returns to Scheduled. Verify |
| X17 | `somedayFromNextLandsInSomedayAndKeepsItsDates` (T1), `somedayFromScheduledKeepsItsFutureDefer` (T2) | `engage/EngageStatusMoves.test.tsx` | **Setup only.** T1's seeded row carries an occurrence, so it starts in **Scheduled** — rename to `somedayFromScheduledLandsInSomedayAndKeepsItsDates` and render Scheduled. T2's defer-only row starts in **Next** — rename to `somedayFromAGreyedNextRowKeepsItsFutureDefer`. Both keep their field-by-field date assertions verbatim |
| X18 | `makeItANextActionFromSomedayWithAFutureDeferLandsInScheduled` (T5), `makeItANextActionFromSomedayWithAPastOccurrenceLandsAtTheTopOfNext` (T6), `makeItANextActionFromASnoozedWaitingRowStaysInScheduled` (T8), `delegateFromScheduledWithAFutureDeferStaysInScheduled` (T12) | same | **Landing tab changes.** T5 → `…LandsInNextGreyed`; T6 → `…LandsAtTheTopOfScheduled`; T8 → `makeItANextActionFromADeferredWaitingRowLandsInNextGreyed`; T12 → `delegateFromAGreyedNextRowLandsInWaiting`. C16 is the authority for each |
| X19 | `makeItANextActionFromAWaitingRowWithAFutureOccurrenceLandsInScheduled` (T9), `delegateFromScheduledWithAFutureOccurrenceLandsInWaiting` (T11), `aStatusMoveWritesOnlyStatusAndCompletedAt` (T15) | same | **Unmodified** — each already expects the tab the new model gives. T15 qualifies because its seed carries a defer **and** an occurrence, which was Scheduled under M12's `showFromDay` too, so it never moved. Verify; a failure here is a defect |
| X19b | `parkAndUnparkIsALosslessRoundTripForARepeat` (T16), `completingAParkedRepeatStillMintsTheNextInstance` (T17) | same | **[corrected at review]** Both seed a `FREQ=WEEKLY` row with an occurrence, so both start in **Scheduled**, not Next. This document originally listed them as "must pass unmodified" — wrong. Both need the render-list swap; every assertion is unchanged |
| X20 | `theWhoFollowsTheRowIntoScheduledAndTheProjectView` | `engage/EngageEdit.test.tsx` | **Renamed** `theWhoFollowsTheRowIntoWaitingAndTheProjectView`: its deferred waiting row is now in Waiting. The who-chip and head-badge assertions are unchanged (its head is still `From Tue 16 Jun` — no occurrence) |
| X21 | `engageRowTitleTruncatesAndMetaLineNeverWraps`, `engageMetaLineIsAProtectedHeadAndADroppableTail`, `engageRepeatingRowShowsTheMarkerBeforeTheDate`, `engageSyncedRowLineIsCheckboxMainAndTheMenu`, `engageStatusWrapperIsEmptyWithoutAStatus` | same | **Verify, do not pre-emptively edit.** The first two seed `waiting_for` rows, which are unaffected; the others are structural. If one seeds a dated `next_action` into the `next` list, change **only** the list it renders |
| X22 | `dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges` | `dates/DateBadges.test.tsx` | Head/tail order updated per B1. Class strings, counts and the single-badge-tail-is-null case are unchanged |
| X23 | `delegateRouteSnoozesIntoScheduled` | `clarify/OrganizeDates.test.tsx` | **Renamed** `delegateRouteWithADeferStaysInWaiting`: the clarify delegate branch with a future defer now lands in **Waiting**, showing `From Thu 18 Jun` and `Waiting for Sam`. The write assertions (status, `delegated_to`, `defer_date`, one link) are unchanged |
| X24 | Every other `clarify/`, `project/`, `inbox/`, `item/`, `App.test.tsx` and `keys.test.ts` case | — | **Unmodified.** The project view, the Inbox, the clarify flow, the row layout constants and `KEYMAP` are untouched by this milestone |
| X25 | `completionModeWritesCanonicalRuleAndSeedsAnchor`, `describeRuleRendersBothModes`, `repeatControlStillEmitsCanonicalStrings`, `repeatMarkerLeadsTheHeadOnEveryRepeatingRow` (its completion-mode case), `switchingRepeatToOnceKeepsTheAnchorAndDropsTheRule` | `clarify/OrganizeDates.test.tsx`, `dates/WhenFields.test.tsx`, `dates/DateBadges.test.tsx` | **Verify unmodified.** They assert rule serialisation, wording and badge structure — never membership — and `domain/recurrence.ts` changes by zero lines. A failure here means the mode split leaked into the grammar, which is a defect |
| X26 | Any case that seeds an `AFTER=…` row and renders it from a list | all web tests | **Sweep by grep, not by memory.** `grep -rn "AFTER=" web/src --include=*.test.tsx` and check each hit: a case that renders such a row from `scheduled` must render it from `next`. The X-list under-enumerated at the M13 review because it was built from names already read; this entry exists so that does not repeat |

### 7.6 Must pass unmodified

- **Go:** `go test ./...`, including both convergence suites in full (§7.1).
- **`db/queries.test.ts`:** `engageUndatedOrderIsUnchangedFromM4`,
  `waitingKeepsItsCreatedOrderWhateverItsDates`,
  `scheduledLeaderIsProjectWideNotFilterScoped`,
  `anUndatedOrDeferredNonLeaderIsInNoTab`,
  `scheduledNoLongerAdmitsARowOnADueDateAlone`,
  `somedayProjectRowKeepsShowingWhenDeferred`,
  `waitingProjectRowAppearsInEngageWaiting`, `deferredBoundaryIsUnchanged`,
  `inboxQueueExcludesDeferredButShowsThemInTheGroup`,
  `engageListUsesOnlyTheMembershipFunction`,
  `engageListStillUsesOnlyTheMembershipFunction`,
  `openInstancesAndDuplicateFlagUseDifferentPredicates`, every M4 leader and
  project case, and the whole M13 untagged block bar X10's fixtures.
- **`db/mutate.test.ts`:** entire — `mutate.ts` changes by zero lines,
  including `everyDateMutationGoesThroughWriteOp`'s 1 / 2 / 1 counts and
  `mutateExportsNoSetRecurrence`.
- **`routes.test.ts`:** entire — `routes.ts` changes by zero lines.
- **`engage/EngageRowMenu.test.tsx`** and **`engage/Engage.test.tsx`** (bar
  X15): the row-menu set, the None-chip set, `undoBarSurvivesAFilterChange`,
  `engageIssuesZeroFetches`.
- **`engage/EngageSafeCompletion.test.tsx` — [corrected at review].** This
  document listed the file as must-pass-unmodified. **Three of its cases are
  render-list swaps**: `undoOfARecurringCompletionRemovesTheMintedInstance`,
  `undoOfAGuardSuppressedCompletionTombstonesNothing` and
  `undoLeavesNoOrphanOutboxEntries` each seed a `FREQ=WEEKLY` "weekly chore"
  with an occurrence, which is a Scheduled row under M14. Assertions, spies and
  counts are unchanged. **The rest of the file is genuinely unmodified** — the
  whole undo set, `engageTitleIsNotAButton`, `engageRowHasACompletionCheckbox`,
  `undoBarUsesNoTimer`, `useUndoImportsOnlyMutate`.
- **`project/`** entire, **`clarify/`** bar X23, **`inbox/`** entire,
  **`item/`** entire, **`dates/`** bar X22, **`keys.test.ts`** entire.
- **`App.test.tsx`:** `bothRowsUseTheSharedRowLayout`,
  `itemEditorIsNotOnTheCapturePath`, `recurrenceNotOnTheCapturePath`,
  `screensAreLazyLoaded`, `captureFirstCommitIsUnchanged`.
- **`theme.test.ts`** — the contrast scan, including the `text-gray-400` ban
  (§3.5 uses `text-gray-500` precisely because of it).

**Count:** 28 Q + 21 C + 4 B = **53 new cases**; **26 existing entries change
(X1–X26)**, of which X14, X16, X19, X21, X25 and X26 are "verify unmodified"
or sweeps; **3 new manual checks** (M-35…M-37); **0 new Go cases**.

Revision 2 added Q24–Q28, C18–C21, B4, X25–X26 and fixture rows 41–46, and
revised Q4, Q11, Q17, Q19 and Q23.

---

## 8. Manual / not automated

Entries for `docs/operations.md`, numbered from **M-35** (see the numbering
note at the top of this document).

- **M-35 — The calendar model on the phone (M14), offline.**
  - Airplane mode, installed PWA. Engage opens on **Scheduled**.
  - Create a one-off for **today** at a time an hour from now: it is in
    Scheduled, and it is **not** in Next. (This is the case that could not be
    expressed before.)
  - A task dated yesterday sits at the **top** of Scheduled, above today's,
    with no red, amber or "late" anywhere.
  - Defer a task to next week: it stays in **Next**, at the bottom, with a grey
    title and a `From <date>` badge. It is **not** in Scheduled.
  - Delegate a task and defer it: it is in **Waiting**, not Scheduled, with its
    who chip and its `From <date>`.
  - **A schedule repeat** ("the 1st of every month") is in Scheduled before, on
    and after its day; completing it mints the next instance into Scheduled.
  - **A chore** ("14 days after I finish it") is in **Next**, never in
    Scheduled. Complete it: the next instance appears in Next straight away,
    greyed, showing its new due date. It un-greys on that day.
  - Take a chore and switch it, in the dates panel, to `On a schedule`: it
    moves to Scheduled. Switch it back: it returns to Next.
  - Park a dated task: Someday, with its badges. Un-park it: back to Scheduled.
- **M-36 — The grey, and that nothing moved (M14): headless Chromium, then the
  phone by eye.**
  - M-25 / M-30 / M-33's harness, font, viewports (360 / 390 / 412 px) and
    definitions, on the same row set, synced **and** pending.
  - **Record** the computed colour of a greyed title and its contrast against
    the row background. **FAIL** below **4.5:1**, and **FAIL** if the class is
    anything but `text-gray-500`.
  - **FAIL** if the grey reaches any context chip, the `+N`, any date badge,
    the `pending` word, the `⋯` button or the checkbox.
  - **FAIL** on any M-25, M-30 or M-33 FAIL line, on any row, greyed or not —
    no element changes size in this milestone, so no margin may move. **Record**
    the Engage meta-line widths and confirm they still read 236/266/288 px
    synced and ~187/217/239 px pending.
  - **Record** the both-dates row (`defer` + `occurrence`): its head badge is
    now the occurrence and the `From …` badge drops to the tail. Confirm the
    occurrence renders in full at 390 and 412 px.
  - **Harness note:** M-25's row set includes a completion-mode repeating row.
    It now renders from **Next**, not Scheduled — update the harness's
    navigation for that one row, and record its meta-line width beside the
    others. The row itself is unchanged, so its FAIL lines are unchanged.
  - The project row is unchanged except for the same badge reorder; measure it
    as a control.
- **M-37 — Across midnight, offline (M14), phone.**
  - Airplane mode, a task deferred to tomorrow (greyed, last in Next) and a
    task dated tomorrow (in Scheduled).
  - Leave the app open across local midnight, or background it and reopen it
    after midnight.
  - The deferred task's title turns black and it moves up Next; the dated task
    is **still in Scheduled**, now at the top of the day.
  - Nothing else changes: the pending count does not move, no row appears or
    disappears from any tab, and reconnecting pushes nothing.
- **Capture latency (M-7) is not re-run** (§5.5).

---

## 9. Build, commits and the DOX closeout

**Build:** `make build-web`, then `git add web/dist` (never `git add -u`), in
every commit that touches `web/src`. `VERSION` becomes **1.8.0**. `make test`
is the gate.

**Commit plan** — one logical unit each, GPG-signed, each green on its own:

1. `feat(db): a task's date decides its Engage tab, unless it is a chore` —
   `queries.ts`'s `engageTab` (including `isChore` and the `ruleMode` import),
   both sorts, `nextStartDay` / `notYet` replacing `showFromDay` / `isUpcoming`;
   Q1–Q28, X1–X11, X25–X26. **The mode split ships in this commit, not a
   later one** — a commit that sweeps chores into Scheduled and a follow-up
   that pulls them back out would each be green while the first is a
   user-visible regression.
2. `feat(ui): show deferred work in Next, greyed and last` — `ActionList.tsx`;
   C1–C4, C14–C15, X21.
3. `feat(ui): the occurrence is a row's primary date badge` —
   `DateBadges.tsx`; B1–B3, X22.
4. `test(ui): the new membership model on screen` — C5–C13, C16, C17, and the
   X12–X20, X23 retargets.
5. `chore: VERSION 1.8.0`, plus M-35…M-37 in `docs/operations.md`.

Commit 1 will leave some component tests red until commit 2 lands only if the
implementer splits them wrongly: the rule stands that **every commit is green
on its own**, so the X12–X20 retargets that depend on commit 1's behaviour move
into commit 1, and only the grey-specific assertions wait for commit 2.

**DOX delta** — the architect's closeout, after `make test` is green:

- **root `DOX.md`:**
  - an M14 status paragraph: client-only on the M7/M8/M11/M12/M13 terms, three
    files, zero Go, zero `mutate.ts`, zero `routes.ts`, no migration;
  - the **"Dates, one-offs & recurrence"** Feature Map entry: replace M12's
    "a next action waits in Scheduled until its show-from day and lands in Next
    at local midnight" and "a waiting-for task is snoozed into Scheduled only
    by a future defer" with the M14 rule and the clock-free property;
  - the **"The GTD loop (client)"** entry: Engage's Next list now shows
    deferred work, greyed;
  - **"Manual verification"**: the M-35…M-37 range;
  - the **M12 paragraph** keeps its history but loses the two retired claims —
    delete them rather than explaining what they used to be (DOX Style);
  - the cut list gains §11.
- **`web/DOX.md`:**
  - "Screen reads": rewrite the "One membership function" block to §3.1's seven
    steps **including the chore exception and `ruleMode` as its one
    classifier**; swap `showFromDay` / `isUpcoming` for `nextStartDay` /
    `notYet` in the exported surface, with their narrower job (Next's grey and
    order, never membership); state that `engageTab` takes no `today`; and
    rewrite "The sort is the surfacing" for the two new keys and the
    top-of-Scheduled overdue rule;
  - the Go-ports section: `ruleMode` gains its **first production caller**,
    which is a use of an existing port, not a new pair — the six pairs and
    their fixtures are untouched;
  - add the §3.7 divergence table (Inbox hides a decision, Engage de-emphasises
    work) so it reads as deliberate;
  - "Current scope": M14's paragraph.
- **`web/src/ui/DOX.md`:**
  - **"Engage"**: the four tabs' meanings, and the Next list's muted state;
  - **"The one-line row"**: the title span's one conditional class, why it is
    title-only (contrast), and that it changes no geometry;
  - **"Date and When controls"**: `DateBadges`' primary-badge rule is now
    occurrence-first, and defer + occurrence is a legal, inert combination that
    is kept and demoted, not blocked;
  - Verification: the new file `engage/EngageMembership.test.tsx` and the
    changed pins (X1–X26).
- **Left unchanged, and why:** every Go-side DOX (`internal/*`, `cmd/gtdd`) —
  no production file under them changes and no Go test is added; `.gitea/` and
  `.claude/agents/` — no file under them changes.

---

## 10. What the implementer must not do

- **Do not keep `showFromDay` or `isUpcoming` under their old names or their
  old scope.** The computation survives exactly once, as `nextStartDay` /
  `notYet`, and only `sortNext` and `ActionList`'s muted flag may read it.
- **Do not call `nextStartDay` or `notYet` from `engageTab`**, and do not give
  `engageTab` a `today` parameter back. Q3 asserts the arity and the body.
- **Do not hand-roll the rule grammar.** `isChore` must go through `ruleMode`;
  a `startsWith('AFTER=')` inside `queries.ts` is a second copy of a ported
  grammar and is exactly what the port-pair rule forbids.
- **Do not treat an unclassifiable rule as a chore.** `ruleMode` returning
  `null` means Scheduled (§3.1), so `isChore` is a positive test, never a
  negated one.
- **Do not inline `sortNext` into `engageList`** — the two source scans forbid
  `isDeferred(` in that body.
- **Do not add a second membership predicate anywhere**, including in
  `ActionList` (the muted flag is presentation of a row already in Next) or in
  `untaggedCount`.
- **Do not touch `mutate.ts`, `routes.ts`, `rowLayout.ts` or `useToday.ts`.**
  Not one line.
- **Do not write anything to fix an existing row** — no migration, no repair
  sweep, no clearing of a now-inert defer on save.
- **Do not grey anything but the title span**, and do not use `text-gray-400`
  (banned) or a `dark:` variant (the theme scan fails on it).
- **Do not add an overdue badge, colour, count, divider or "Later" heading.**
- **Do not remove the Defer control when an occurrence is set**, and do not add
  a warning for the combination.
- **Do not change the tab order, the labels, the default tab, the URL format,
  `KEYMAP`, the undo scope, the row menu's entries or the project view.**
- **Do not edit an existing test beyond §7.5.** A failure outside that list is
  a defect to report.

---

## 11. Explicitly cut — not deferred by accident

- **A calendar view.** This milestone makes one possible (Scheduled is now
  "rows with a date, in date order"); it does not build one.
- **A "Later" heading, a divider, a collapsed group or a separate list for
  deferred rows in Next.** One list, one sort, one emphasis change.
- **Greying in Waiting or Someday**, and greying anything but the title.
- **Any form of overdue** — colour, badge, count, sound, sort weight beyond the
  plain ascending key. M10's cut list stands.
- **A horizon on Scheduled** ("the next 14 days"), a day-grouped Scheduled list
  with date headers, and any "Today / This week" split.
- **A third tab, a "Chores" list, or a filter by rule mode.** The split is a
  membership rule, not a new surface.
- **Any new field to mark a task a chore.** The rule's mode already says it,
  and adding a flag would create two sources of truth for one fact.
- **Teaching `mintOps`, `setWhen` or the When control anything about tabs.**
  The mode split is read-side only; the write path is unchanged.
- **Minute-resolution anything.** A 14:00 task is in Scheduled from 00:00 and
  stays there; there is still no ticker, reminder, notification, cron or
  server job.
- **Blocking or warning on `defer` + `occurrence`**, hiding the Defer control,
  and any sweep that clears one of them.
- **A domain or server rule about dates and placement.** The server has no
  local "today" and must never acquire one; this is M12's reasoning, unchanged.
- **Changing the Inbox's deferral behaviour** to match Engage's (§3.7).
- **Mirroring the next-action rule for `waiting_for`** — the user chose
  "Waiting always wins" (R1).
- **Re-deriving the project leader with dates** (`leadingNextActionId` and
  `isStalled` stay date-blind), and a Scheduled group in the project view.
- **A defer time of day**, a year on date labels, and chip date hints — M12's
  cuts, still cut.
- **Anything from the add-form milestone**: no add field, no `addTask`, no `a`
  key, no `KEYMAP` change. That is M15.

---

## 12. Summary for the approval gate

**What M14 does.**

1. **Scheduled becomes your calendar.** Anything with a date and time is in
   Scheduled — including something happening **today**, which is the thing you
   could not do before — sorted by when it happens.
2. **Anything you missed is at the top of Scheduled**, which is the tab Engage
   opens on. No red, no "overdue" word; it is simply first.
3. **Next becomes the list of things you can just do** — undated work, plus
   your chores.
4. **Repeats split by kind, which is the change you asked for.** A repeat on a
   *schedule* ("the 1st of every month") is a commitment and lives in
   Scheduled. A repeat counted from when you last did it ("14 days after I
   finish it") is a chore and lives in **Next**, greyed until it is due. You
   already choose between these two in the dates panel; nothing new to learn,
   and switching a task from one to the other moves it between the tabs.
5. **Deferring no longer hides a task.** A task you deferred to next week stays
   in Next, at the bottom, with a grey title and a `From Mon 22 Jun` badge. It
   turns black and moves up on its day, by itself, with nothing written.
6. **A delegated task is always in Waiting**, whatever dates it carries.
7. **Nothing moves between tabs at midnight any more**, in any timezone. The
   only thing the clock changes is the order and the grey inside Next.

**Limits to know about, named rather than hidden:**

- **A missed meeting stops nagging from Next.** It nags from the top of
  Scheduled instead — which is the first screen you see, but it is a change.
- **A project whose next action carries a date contributes nothing to Next**
  for as long as that date is set, and the action below it still does not step
  up. The project is not marked stalled, and the action is in Scheduled. To get
  the project back into Next: do it, clear its date, or promote another action.
- **A schedule repeat is never in Next.** Its instances live in Scheduled,
  before and after their day. If one of yours is really a chore, say so in the
  dates panel — switch it to *After I complete it* — and it moves to Next.
- **A chore is never in Scheduled**, even the moment it becomes due. It sits
  in Next, greyed until its day.
- **A defer date on a dated task does nothing at all** for where the task
  appears. It is kept, it still shows (in the row's second rank of badges), and
  it comes back into force if you clear the date.
- **Existing tasks will move tabs the first time you open the app** after the
  deploy, with nothing written: dated tasks that had passed their day move from
  Next to Scheduled; deferred tasks move from Scheduled into Next (greyed);
  deferred delegated tasks move from Scheduled into Waiting.

**What it does not do.**

- No server, database or sync-format change; no migration; nothing written to
  any existing row.
- No change to Capture, the Inbox, Clarify, Projects, the row menu, undo, the
  keyboard, the tab order, the default tab or the URL format.
- No calendar view yet — this is the milestone that makes one buildable.
- No overdue badge, colour or count; no reminders; still no scheduler.

**Already decided, and carried into this revision:**

- **U1 — approved.** A task carrying both a defer and a date keeps both, and
  the date is the badge you see first (§3.6). On a chore this now matters a
  little more: the defer is what decides when it stops being grey, while the
  due date is what the row shows first. Both are on the row.

**U2 — decided: an overdue chore keeps its ordinary position (§3.8).** Your rule placed
chores in Next and said future-dated ones are treated as deferred; both are
implemented exactly as you stated. What your rule does not settle is where a
chore that is **already due, or overdue**, sits *within* Next.

- **Recommended: its ordinary position**, by age, among your other actionable
  tasks. A chore is not a missed appointment — it is simply due — and because
  chores come back forever, floating them would permanently park housework
  above one-off work. Its date badge still says when it came due.
- **The alternative:** due and overdue chores float to the top of Next, in due
  order, above undated work — the same treatment missed commitments get at the
  top of Scheduled. Choose this if you want a neglected chore to nag.

**Resolved: the recommended option.** An overdue chore keeps its ordinary
position by age; the alternative was declined.

**Ships as `VERSION` 1.8.0** on branch `m14-engage-membership-model`, off
`7a7dea8` (v1.7.2) — see the branch-basis note at the top.
