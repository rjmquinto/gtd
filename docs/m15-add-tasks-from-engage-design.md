# M15 — Adding a task directly, from the list it belongs in (design + test plan)

Status: **built, test review PASS, DOX closeout done.** U1, U3, U4 and U5 were
carried forward from the previous review; U2 was superseded by M14; U6 resolved
to its recommended option — the Next tab's add form does **not** offer chore
creation (§3.5). §11 is the record of what was approved. Shipped as `VERSION`
1.9.0 on branch `m15-add-tasks-from-engage`: `1638757` (`addTask`) · `2b65130`
(the `modes` prop) · `a624c7a` (the form) · `960284d` (the `a` key) · `eab1ca3`
(the Go convergence cases) · `24ceca0` (VERSION and M-38…M-40).

**The test review found no gap, and one reported finding was withdrawn.** It
was reported that F20 and A7 omitted the `U+0085` blank-title case; both
cases do carry it, embedded as a literal `C2 85` byte rather than a `''`
escape, which made it invisible to two readers and was settled only by a byte
dump. Nothing was changed in response. The durable lesson — write a
non-printing discriminating input as an escape or a named constant — is
recorded in `web/DOX.md`'s Work Guidance, where it outlives this milestone,
along with the three latent query-shape hazards the review's sweep found.

Branch: `m15-add-tasks-from-engage`, off `main` at **v1.8.0** (`9a46911`).
Ships as `VERSION` **1.9.0** — user-visible behaviour changes, none breaking.

**What changed since the version you read.** You approved that design except
**U2**, and your objection to it is what produced M14 — so U2 and everything
derived from it is gone, and the milestone is **simpler** than the one you
read:

1. **Scheduled no longer means "starts later", so the add form no longer asks
   for a start date.** It asks for the **date the thing happens**, seeded to
   **today** — which is the case you raised (*a meeting called at short
   notice*) and could not express before.
2. **The defer field is gone from the add form entirely.** Under M14 a defer
   does not move a task between tabs; it only greys a Next row and sorts it
   last. Nobody adds a task in order to grey it, so a defer is an edit
   (`⋯` → *Dates*), not a create.
3. **`queries.ts` changes by zero lines.** The old design widened
   `showFromDay`; M14 deleted that function. The Scheduled guard now needs
   nothing from the read layer.
4. **One new question for you: U6** — whether the Next tab's add form should
   let you create a **chore** (§3.5). M14 made chores Next rows, so this is a
   real choice rather than a derivation.
5. **Everything else you approved is carried forward unchanged**: U1 (an add
   field per list, creating that tab's status, inheriting the filter), U3 (the
   `a` key), U4 (no undo for an add), U5 (several chips all inherited).

Renumbered throughout: **M15**, `VERSION` 1.9.0, manual checks **M-38…M-40**
(M14 took M-35…M-37).

**The decisions, up front.**

1. **One add field on every Engage list, at the top, above the rows.** It
   creates the item with *that tab's* status and inherits the active context
   chips. Same shape and position as the Projects tab's `New project…` form —
   the affordance you named as the model.
2. **Adding on Scheduled means setting the date the task happens**, seeded to
   **today**, because M14 made Scheduled the calendar: membership is
   `occurrence_date !== null && !isChore(r)`. An add with no date is rejected
   inline rather than landing silently in Next.
3. **Every add lands in the list you are looking at, under the filter you are
   looking at.** That is the binding invariant (§3.1), and after M14 it is
   satisfiable on every tab.
4. **Client-only**, on the M7/M8/M11/M12/M13/M14 terms, with one exception:
   `mutate.ts` gains **one** export (`addTask`) — its first change since M11.
   No Go production file, no migration, no `internal/domain` rule, no wire
   change, no Dexie `db.version()` bump, no endpoint, no index, no port pair,
   **zero lines of `routes.ts`, `queries.ts` and `ActionList.tsx`**. Three
   test-only Go convergence cases.
5. **An add raises no undo bar.** `useUndo` holds exactly one entry, so an
   add's entry would evict the undo for a mis-tapped completion (§3.7).
6. **Engage gains one keyboard key, `a`** (§3.8, **U3**), the one decision here
   with a real cost: it edits four `keymapIsUnchangedBy…` pins.

Scope facts, stated so they are not re-derived:

- **Nothing anywhere assumes an item starts in `inbox` — confirmed, not
  assumed** (§2). That is what makes this client-only.
- **`ActionList.tsx` changes by zero lines.** The form is `Engage.tsx`'s child,
  above `<ActionList>`. The row, the row menu, the undo bar, the M14 grey and
  the M-33 measurements are untouched, so **M-33 is not re-run**.
- **M-7 (capture latency) is not re-run.** §4.6.

---

## 1. What the user asked for

Verbatim: *"Right now, there's a way to add a new project under the projects
tab, but no way to add a new task under Next Actions, Someday, Scheduled, or
Waiting. I want a way to input tasks directly."*

And, rejecting the first design's U2: *"I often need to schedule something
happening today — a meeting called at short notice — which is more common for
me than something starting precisely tomorrow."* M14 made Scheduled a calendar
so that this is expressible; M15 is the form that expresses it.

**The rejected alternative, recorded so it is not re-proposed.** Cherry-picking
an inbox item for immediate processing was considered and **rejected by the
user**: it still routes every thought through a processing flow, which does not
serve the actual case — *"I already know what this is and where it goes"* — and
it adds a second processing mode to maintain.

---

## 2. What is already true — re-verified at `main` (v1.8.0, `9a46911`)

Every row below was re-checked against the post-M14 tree. Rows the old design
carried that M14 invalidated are marked **[changed by M14]**; two were deleted
outright and are named at the end so nobody looks for them.

| Claim | Where | Verified |
| --- | --- | --- |
| **Nothing in `internal/domain` requires an item to start in `inbox`** | `internal/domain/transitions.go` | **Yes.** `CanTransitionTo` governs *moves*. Creation is not a move; no code path feeds an initial status through it. `Status.Valid()` accepts all seven |
| **The server accepts a row whose first state is `next_action` / `waiting_for` / `someday`** | `internal/store/sync_apply.go` (`validateChange`) | **Yes.** It checks text, detail, date shape and `Status.Valid()` — nothing else about status. `Apply` copies the client row verbatim |
| The REST `POST /api/items` defaults to `inbox` but accepts any valid status | `internal/api/items.go` | Yes — and irrelevant: the offline client never writes through REST |
| **The client has created non-`inbox` items since M4** | `db/mutate.ts:885-901` (`addProjectAction`) | **Yes.** It writes `status: 'next_action'` on a fresh id, `captureText` for the title, overflow into the note |
| **`scheduled` is still a derived view, not a status** | `routes.ts:19`, `queries.ts` (`statusForList`, `engageTab`) | **Yes.** `EngageList` still has four values and `statusForList` is still typed `Exclude<EngageList,'scheduled'>` with no `scheduled` case |
| **[changed by M14] What puts a row in Scheduled** | `queries.ts:168-186` | `engageTab(r, leaderOf)` — **no `today`** — returns `'scheduled'` for a `next_action` with `occurrence_date !== null && !isChore(r)`. A defer does **not** put anything in Scheduled any more |
| **[changed by M14] A `waiting_for` row is in Waiting, always** | `queries.ts:172` | **Yes** — unconditional. The old row ("a `waiting_for` with no future defer is in Waiting") understated it |
| **[changed by M14] A chore is a Next row** | `queries.ts` (`isChore`, step 6) | **Yes.** `isChore(r)` is `r.rrule !== null && ruleMode(r.rrule) === 'completion'`. This is what makes §3.5 a real question |
| A live `someday` row is in Someday whatever its dates | `queries.ts:170` | Yes — step 2, dates ignored. Unchanged |
| An undated, project-less `next_action` is in Next | `queries.ts:176-186` | Yes: not a project action, no occurrence → `'next'`. Unchanged |
| **[changed by M14] `engageList`'s Scheduled branch reads `next_action` only** | `queries.ts:204-222` | Yes — `scheduled` and `next` share one table read and one leader computation |
| `Engage` owns `today` and the filters; `FilterBar` and `ActionList` are its children, and it already has a keydown effect and a ref | `engage/Engage.tsx` | **Yes.** A sibling inserted between the bar and the list touches neither, and the `a` branch goes in the effect that already handles `1`–`9` |
| The Projects tab's add form is a permanent one-line form at the top | `project/ProjectList.tsx:77-99` | Yes: an input named `New project title` + a `+ New project` submit, with an inline `role="alert"` on failure |
| `AddAction` truncates and offers no status control | `project/AddAction.tsx` | Yes — `isBlank` screen, `addProjectAction`, status hard-wired `next_action`, button text `Add` |
| `editItem` drops an add for a missing or tombstoned context rather than throwing | `db/mutate.ts` (the add step) | Yes. `addTask` inherits the rule |
| `setWhen` seeds `series_id` from the item's own id on first set | `db/mutate.ts:491+` | Yes. `addTask` does the same for a repeat |
| `WhenValue` is `{none} \| {once, occurrenceDate} \| {repeat, rrule, occurrenceDate}` | `db/mutate.ts:478-482` | Yes — and it is declared in `mutate.ts`, so the form imports it from there |
| `checkDelegatedTo` returns the canonical value to store and throws over 200 scalars | `domain/validate.ts` | Yes — storing the raw input after validating a copy was a real bug |
| `ContextPicker` is the shared picker and takes an `inputId` | `item/ContextPicker.tsx` | Yes — Clarify's organize panel and the row Edit panel already share it |
| **`WhenFields` takes `{value, today, onChange}` and has _no_ way to restrict its modes** | `dates/WhenFields.tsx:34-38, 216` | **Yes — and this is the cost centre of §3.5.** Offering a subset of the four modes needs one new optional prop |
| `WhenFields` re-emits its value from a mount-time effect | `dates/WhenFields.tsx`, `whenSeed.ts` | Yes — "onChange fired" never means "the user touched it" |
| `ui/dates/` is already inside the engage chunk | `engage/ActionList.tsx:14` imports `InlineDateEditor` | Yes — mounting `WhenFields` in the add form adds **no** chunk edge |
| `useUndo` holds exactly one entry; `record()` replaces it | `ui/useUndo.ts` | Yes, and **M14 did not touch it** — this still rules out an undo for an add |
| `KEYMAP.screen.engage` is `['/', '1–9', 'Enter', 'j', 'k']`, pinned **literally** by four tests | `ui/keys.ts:99-105`; `keys.test.ts:116,132,188,203` | **Yes.** Each of `keymapIsUnchangedByM8`/`M10`/`M11`/`M13` asserts `KEYMAP.screen.engage.map(e => e.keys).sort()` against that exact array |
| `documentedScreenKeysAllHaveAnEffect` fires every documented key at a mounted screen | `GlobalKeys.test.tsx` | Yes — a documented key that does nothing fails the suite |
| `everyDateMutationGoesThroughWriteOp` pins 1 `clock.now()`, 2 `key: 'hlc'`, 1 `upsertOutboxEntry(` | `mutate.test.ts` | Yes. A new entry point may add **none** of them |
| `mutateExportsNoSetRecurrence` brace-bounds **three** `occurrence_date:` writers | `mutate.test.ts` | Yes: `mintOps`, `clarifyToNextAction`, `setWhen`. `addTask` is the fourth (§6.7 X1) |
| **No Engage test queries a screen-level textbox**, and every unscoped `getAllByRole` in them asks for `listitem` (one asks for `checkbox`) | `grep` over `ui/engage/*.test.tsx` | **Yes** — 16 call sites, all `listitem` bar `EngageSafeCompletion.test.tsx:85`'s `checkbox`. The add form renders neither, so X5's blast radius is ~nil (§6.7) |

**Deleted by M14, so do not look for them:** `showFromDay` and `isUpcoming`.
The old design's §4.2 widened `showFromDay`'s parameter for the Scheduled
guard; that whole change is void (§3.4).

**The conclusion, unchanged and still decisive:** an item's *first* status is
not a transition. Creating a task directly as `next_action`, `waiting_for` or
`someday` needs **no Go change**. M15 is client-only.

---

## 3. Decisions

### 3.1 The invariant: an add lands where you added it

> **Every add produces a row that is in the currently selected tab, under the
> currently active filter, immediately.**

A task that disappears the moment you create it is indistinguishable from a
task that was not created — the one failure this product exists to prevent.
Every other rule here derives from it. Under M14's model:

| Tab | What is created | Why it lands there |
| --- | --- | --- |
| Next | `next_action`, no occurrence | `engageTab` step 7 |
| Waiting | `waiting_for`, `delegated_to` optional | step 3 — Waiting always wins |
| Someday | `someday` | step 2 — dates ignored |
| Scheduled | `next_action` **with an `occurrence_date`, and not a chore** | step 6 |

Contexts follow the same rule (§3.3): the new row must match the active context
filter, or it vanishes into a list you are not looking at.

### 3.2 The affordance: a permanent one-line form at the top of the list

```
<section Engage>
  <h1>Engage</h1>
  <FilterBar …/>                     ← unchanged
  <AddTask filters today />          ← NEW
  <ActionList …/>                    ← unchanged, zero lines
```

- **Permanent, not behind a `+`.** You named the Projects tab as the model, and
  that is a permanent one-line form. Accepted cost: ~40 px at the top of the
  most-used screen (M-40 records how many rows remain visible at 360×640).
- **Above the undo bar, not below it.** `ActionList` renders the undo bar as its
  own first child, directly above the `<ul>`, and the bar's 52 px height is a
  contract that depends on that adjacency. Putting `AddTask` outside
  `ActionList` preserves it exactly.
- **It renders on the empty state too** — "Nothing matches. Loosen a filter." is
  precisely when you want to add something.
- **It is `role="group"`, not a `<form>`.** The disclosure contains
  `ContextPicker`, whose filter input would submit a real form on Enter — the
  identical reason `InlineItemEditor` is not a form. Enter saves from the title
  field and from the who field; Enter in the context filter does nothing.
- **No `autoFocus`, ever.** Engage is a reading screen and a deep-link target;
  autofocus would raise the Android keyboard over the list on every visit.
- **The submit button is named `Add to <Tab>`, not bare `Add`**, so that no
  `<App>`-rendered test — and no screen reader — can confuse it with another
  `Add` on screen.

### 3.3 Per-tab fields — only what the tab's own rule requires

The collapsed form is `[title] [Add to <Tab>]` on every tab except Scheduled. A
`More…` disclosure (`aria-expanded`) holds the rest. **The form asks only for
what the tab's membership rule requires; every other field is an edit, and edits
already have a home** — the row's `⋯` menu, one tap from the row that just
appeared.

| | collapsed | inside `More…` |
| --- | --- | --- |
| Next | title | contexts |
| Waiting | title | contexts · `Waiting for who (new task)` |
| Someday | title | contexts |
| **Scheduled** | title · **`On date`** (seeded **today**) | contexts · the `When` control, **restricted to `On a date` and `On a schedule`** |

- **There is no defer field anywhere on this form.** Under M14 a defer neither
  changes a tab nor is required by one; it greys a Next row and sorts it last.
  Nobody adds a task in order to grey it. To defer an existing task: `⋯` →
  *Dates: defer, when…*. This is the single largest simplification the rebase
  buys — the old §3.5's seed, clear-on-When rule and two-guard ordering all go,
  along with the `DateField` / `deferError` / `earliestDefer` imports.
- **Scheduled's date is in the collapsed form**, not behind the disclosure: it
  is what makes the row Scheduled, so hiding it would hide the default.
- **One value, two editors, no second owner.** The collapsed `On date` input and
  the `More…` `When` control edit **one** `WhenValue` in component state: the
  collapsed input sets the anchor's date (keeping any time and rule already
  chosen), and the When control sets everything. `addTask` receives exactly one
  `when`, so M10's "one control owns the when fact" holds — there is one
  *value*, and one writer.
- **Waiting's who is optional** and is one plain input, not `WhoPanel`.
  `WhoPanel` is a submit-owning form over `delegateItem`; a create form cannot
  nest it, and at create time the who is one field of one transaction, not a
  second write. They cannot drift on *what they accept*, because the bound lives
  in `checkDelegatedTo`, which `addTask` calls. Its accessible name is
  deliberately distinct (`Waiting for who (new task)`) so it can coexist with an
  open row who panel (E12).
- **No note field, no project field, no status picker.** A status picker is
  already on the root DOX's cut list, and the tab *is* the status.

### 3.4 Adding to Scheduled — one seed, one guard

1. **Seed: today.** The `On date` input shows `today` on mount and after every
   successful add. This is the case you raised — *a meeting called at short
   notice* — and M14 makes it expressible: a today-dated row is in Scheduled,
   at the top of the day.
2. **Time is optional**, through the When control's existing `add a time`
   affordance. No time means `T00:00`, which `DateBadges` renders date-only.
3. **Guard, device-side only.** Before writing: if the resulting `when` is not
   a dated one (the date input was cleared), reject with
   `Scheduled holds work that happens on a date — pick one.` — an inline
   `role="alert"`, the typed text kept, **zero writes**.

- **The guard needs nothing from `queries.ts`.** The component already holds its
  own `when` state; "is there a date?" is `when.kind !== 'none'`. The old
  design's `showFromDay` widening is void, and `queries.ts` changes by **zero
  lines**.
- **There is no "must be in the future" rule**, because Scheduled is no longer
  about the future. Today is the seed; yesterday is allowed and sorts to the top
  as missed work, which is M14's overdue signal.
- **This rule never moves into `mutate.ts`, `validate.ts` or the server.** It is
  a device-side form rule, exactly like `deferError`.

### 3.5 Chores, and which "when" each tab offers — **U6, DECIDED**

> **Resolved: the recommended option.** The Next tab's add form does **not**
> offer chore creation — Next's `More…` holds contexts only. The alternative
> (U6b: Next offering `No date` / `After I complete it`) was put to the user and
> **declined**, so its extra `modes` value, its four form cases and its landing
> case are **out of scope**. Creating a chore stays two steps: add on Next, then
> `⋯` → *Dates* → *After I complete it*. The Scheduled half of this section is
> forced, not a choice, and stands as written.

M14 split repeats by kind: a **calendar** repeat (`FREQ=…`) is a Scheduled row;
a **chore** (`AFTER=…`, "14 days after I finish it") is a **Next** row. So
"which When modes does each tab offer?" is no longer a derivation.

Two halves, one of which is forced and one of which is a judgement call.

**Forced, by §3.1: Scheduled must not offer `After I complete it` or `No
date`.** Either would produce a row that is not in Scheduled — a chore lands in
Next, a dateless task lands in Next — so the tab you added from would not
contain what you added. Scheduled therefore offers exactly `On a date` and `On
a schedule`. This costs `WhenFields` one optional prop, `modes?: Mode[]`
(default: all four), used once.

**The judgement call: should the Next tab's form offer `After I complete it`,
so a chore can be created in one step?**

- **Recommended: no.** Next's membership rule requires *nothing* — an undated
  task is already a Next row — so by the principle this form is built on, Next
  asks for nothing but a title. Creating a chore is a two-part thought ("water
  the plants" + "every 14 days after I do it"), and the second part has a home
  one tap from the row that just appeared: `⋯` → *Dates* → *After I complete
  it*, the same control in the same place every other date edit uses.
  - **The decisive argument is the invariant's spirit.** `WhenFields` seeds a
    completion-mode anchor at *today + N*, so a chore created on Next would be
    dated in the future — which under M14 means it arrives **greyed, at the
    bottom of Next**. It satisfies §3.1's letter (it is in the tab) while
    producing exactly the "did that work?" feeling §3.1 exists to prevent.
  - **Accepted cost, stated:** creating a chore is two steps. Your chores use
    case — *reading* them in Next — is what M14 delivered; creating one is rarer
    than creating a plain task, and the second step is one tap.
- **The alternative, if you want chores in one step (U6b):** Next's `More…`
  offers the When control restricted to `No date` and `After I complete it`.
  The rule becomes pleasingly uniform — *each tab offers the whens that keep the
  row on that tab* — and no rejection is ever needed, because the illegal modes
  are simply absent. The costs are one more control inside `More…` on the
  most-used tab, a two-item tablist that reads oddly, and the greyed-arrival
  wrinkle above. Say the word and it is one prop value plus four test cases.

**Not on the table either way:** offering all four modes anywhere and rejecting
the mismatch afterwards. A control that is offered and then refused is worse
than one that is absent, and it would put two rejection messages on a form
whose whole point is that it cannot go wrong.

### 3.6 Inheriting the active filter — every edge decided (unchanged, **U5**)

The picker's selection is seeded from `filters.contextIds`, and `addTask` writes
one link per surviving id.

| Filter state | The new task gets | Why |
| --- | --- | --- |
| No filter | no contexts | nothing to inherit |
| One chip, `@home` | `@home` | the obvious case, and it keeps the row in view |
| Several chips, `@home` + `@work` | **both** | the chips are OR — a union *view*. Tagging with neither would drop the row out of the list it was added from; tagging with both is the only choice that satisfies §3.1. **U5** |
| `None` alone (`untagged=1`) | no contexts | correct by construction: an untagged row is what the None filter selects |
| `None` + `@home` | `@home` | the context chip wins. `None` means *show me what I have not tagged*, not *create untagged things* — and an `@home` row still matches the OR |
| A chip whose context was deleted elsewhere | dropped silently | `addTask` drops a missing or tombstoned id, exactly as `editItem`'s add step does |

- **Inheritance is never invisible.** When any context would be inherited, the
  collapsed form shows one muted line: `New tasks get @home, @work`. Opening
  `More…` shows the same set pre-selected in the shared picker.
- **Re-seeding rule:** the picker re-seeds from `filters.contextIds` on mount,
  on every change of `filters.contextIds`, and after every successful add. So
  toggling a filter chip while the form is half-filled **discards a manual
  context choice** (E9, accepted): one deterministic rule beats a "touched" map
  whose state the user cannot see.

### 3.7 Undo: an add raises no bar (unchanged, **U4**)

- **`useUndo` holds exactly one entry and `record()` replaces it** — M14 did not
  touch it. An add that recorded an entry would evict the undo for a completion
  you may have just mis-tapped, trading a *recoverable destructive* action for a
  *non-destructive* one. That is strictly worse than no undo at all.
- M8's scope is "completion and item deletion, from row-level sites"; M13
  extended it to an Engage status move because **the row leaves the list**.
  §3.1 guarantees an add does the opposite: the row arrives, visibly.
- **Known limitation, named not hidden (E13):** Engage has no Delete (M13's U4),
  so a task added here is removed by completing it — which *is* undoable.
- The add notice is not an undo and not a toast: a timer-free
  `<p role="status">Added “X”</p>` that clears when you type again, switch tab
  or add again. It exists because an undated add sorts to the **bottom** of
  Next, which on a long list is off screen.

### 3.8 Keyboard: one new key, `a` (unchanged, **U3**)

`KEYMAP.screen.engage` gains `{ keys: 'a', label: 'Add a task to this list',
action: 'add' }`, handled in `Engage.tsx`'s existing keydown effect (suppressed
by `isTyping`, like every screen verb), focusing the add input.

- **The precedent is exact:** the project screen's `a` is *Add an action* and
  focuses that screen's add field. Two working lists, one verb.
- **`/` is not retargeted.** It still focuses the selected tab.
- **The cost, stated:** this is the **first `KEYMAP` change since M6**, and four
  tests assert the engage key set literally (§2). All four legitimately gain
  `'a'` (§6.7 X2). Each keeps its own meaning — *that* milestone added no key —
  but the absolute set it compares against grows.
- **The alternative:** drop `a` entirely. The feature is complete without it,
  `KEYMAP` is untouched, and the four pins stay byte-identical. **U3.**

---

## 4. File by file — signatures, not code

All paths under `web/src/` unless stated.

### 4.1 `db/mutate.ts` — one new export (the first change since M11)

```ts
export interface NewTask {
  title: string
  status: 'next_action' | 'waiting_for' | 'someday'
  contextIds?: string[]
  delegatedTo?: string
  when?: WhenValue
}

// addTask creates one task and its context links in ONE applyLocal
// transaction. Returns the new id.
export async function addTask(t: NewTask): Promise<string>
```

**`NewTask` has no `deferDate`** — the form never sets one (§3.3), and an
unused parameter is surface with no caller.

Order of operations — every validation and every read **before** the
transaction opens:

1. `captureText('title', t.title, MAX_TITLE_LEN)` — **truncates** an over-long
   title and routes the overflow into the new row's own `note` via
   `mergeOverflow`, exactly as `addProjectAction` does. It throws only on a
   blank title.
2. Status must be one of the three. `inbox`, `reference`, `done` and `trash`
   throw: a write side with no read side loses the row (M7's standing rule).
3. `checkDelegatedTo(t.delegatedTo ?? '')` — **throws** over 200 scalars, and
   its **return value** is what is stored.
4. For `when`: `parseDateTime` on the anchor (throws on a bare date) and
   `parseRule` for a repeat — the same calls `setWhen` makes.
5. One item op: `{title, status, note?, delegated_to?, rrule?, series_id?,
   occurrence_date?}`. `series_id` is the **new item's own id** for a repeat
   (the first instance is the series root), and is not written otherwise.
   `project_id` and `sort_key` are never written — the row is standalone
   (`emptyRow`'s `null` / `0`).
6. One `item_context` op per requested id, each with a fresh `uuidv7()`,
   **skipping** an id whose context is missing or tombstoned (never throwing),
   deduped.
7. One `applyLocal([...])`. **No new transaction site, no new `clock.now()`, no
   new `meta.hlc` write, no new `upsertOutboxEntry` call** — the 1 / 2 / 1
   source-scan counts must hold unmodified.

`addProjectAction` is **not** refactored into it: it additionally owns
`project_id` and the `maxProjectSortKey + 1` rule, and it is working, tested
code on a different screen.

### 4.2 `db/queries.ts` — zero lines

Stated as a deliverable. The old design widened `showFromDay`; M14 deleted that
function, and §3.4's guard reads the component's own state. No new query, no new
read, no new index, no type change.

### 4.3 `ui/dates/WhenFields.tsx` — one optional prop

```ts
interface WhenFieldsProps {
  value: WhenValue
  today: string
  onChange: (v: WhenValue) => void
  modes?: Mode[]          // NEW — default: all four, in the existing order
}
```

- It filters the tablist it already renders; **no other behaviour changes**, and
  every existing mount passes nothing and is byte-identical.
- The Scheduled form passes `['once', 'calendar']`. Under U6b, Next passes
  `['none', 'completion']`.
- **Do not let `modes` change the emitted `WhenValue` shape**, the mount-time
  re-emit, or the seeding rules. It is a display filter over the existing
  tablist and nothing else.

### 4.4 `ui/engage/AddTask.tsx` — NEW

```tsx
export function AddTask({ filters, today, inputRef }: {
  filters: EngageFilters
  today: string
  inputRef?: React.RefObject<HTMLInputElement>
}): JSX.Element
```

- Local state: `title`, `expanded`, `selCtx: string[]`, `who`,
  `when: WhenValue`, `error: string | null`, `added: string | null`.
- One live query: `liveContexts()` — only to name the inherited contexts in the
  hint line. `ContextPicker` does its own read, as it already does everywhere.
- Effects: re-seed `selCtx` from `filters.contextIds` on mount and on change; on
  a change of `filters.list`, reset `who`, `when`, `error` and `added` — **and
  keep `title`** (E8). On Scheduled, `when` resets to
  `{kind:'once', occurrenceDate: today + 'T00:00'}`; on the other three tabs it
  resets to `{kind:'none'}`.
- `submit()` is `async`, `await`ed inside `try`/`catch`: on success clear
  `title` / `who` / `error`, reset the tab fields, re-seed the contexts, set
  `added`, and **leave `More…` open**; on a throw render the message in
  `role="alert"` and keep every field. It **never clears before the await** —
  this is a field-edit surface, not the 500 ms capture path.
- Accessible names, fixed by this design so the tests can be written from it:

  | Element | Name |
  | --- | --- |
  | the group | `Add to Next` / `Add to Waiting` / `Add to Someday` / `Add to Scheduled` |
  | title input | `Add a task to <Tab>` |
  | submit button | `Add to <Tab>` |
  | disclosure | text `More…`, `aria-label="More options for the new task"`, `aria-expanded` |
  | who input | `Waiting for who (new task)` |
  | Scheduled date input | `On date` (the When control's own label), `inputId="add-when-date"` |
  | contexts | the existing picker, `inputId="add-contexts"` |
  | hint line | text `New tasks get @home, @work` |
  | notice | `role="status"`, text `Added “X”` |

- Imports: React, `dexie-react-hooks`, `addTask` + `WhenValue` from
  `../../db/mutate`, `liveContexts` from `../../db/queries`, `isBlank` from
  `../../domain/validate`, `ContextPicker` from `../item/ContextPicker`,
  `WhenFields` from `../dates/WhenFields`. **No Dexie import, no `fetch`, no
  transaction, and no `DateField` / `deferChoice` import.**

### 4.5 `ui/engage/Engage.tsx` and `ui/keys.ts`

- `Engage` renders `<AddTask filters={filters} today={today} inputRef={addRef} />`
  between the filter bar and the list.
- Its existing keydown effect gains one branch: `a` → focus that input, after
  the `isTyping` early return.
- `clearAll`, the `1`–`9` handler, the `untaggedCount` query and
  `useRegisterPrimaryInput` are **unchanged**.
- `keys.ts` gains one entry in `KEYMAP.screen.engage`. `ShortcutHelp` renders it
  with no change; `GlobalKeys` needs none.

### 4.6 Untouched, and must stay so

`ActionList.tsx` (**zero lines**), `queries.ts` (**zero lines**), `routes.ts`,
`FilterBar.tsx`, `schema.ts`, `applyRemote.ts`, `sync/*`, `domain/*`,
`useUndo.ts`, `UndoBar.tsx`, `placeUndoRow.ts`, `rowLayout.ts`,
`ContextChips.tsx`, `WhoChip.tsx`, `WhoPanel.tsx`, `StatusBadge.tsx`,
`InlineItemEditor.tsx`, `InlineDateEditor.tsx`, `DateBadges.tsx`,
`DateFields.tsx`, `deferChoice.ts`, `ProjectDetail.tsx`, `ActionRow.tsx`,
`AddAction.tsx`, and **every Go production file**.

**Capture-latency budget — M-7 is not re-run.** `App.tsx`, `Capture.tsx`,
`main.tsx`, `ItemList.tsx`, `TabBar` and `GlobalKeys` are untouched.
`AddTask.tsx` sits under `ui/engage/`, reached only from the lazy Engage chunk;
`ui/item/ContextPicker` and `ui/dates/` are **already** in that chunk, so M15
adds no dependency edge to the entry chunk. `mutate.ts` is on the capture path
and gains one exported function `Capture.tsx` does not call; `keys.ts` gains one
array element and is still zero-import and pure.

---

## 5. Edge cases, named

### The invariant and the landing tab

- **E1. An undated add on Next sorts to the bottom.** `sortNext` puts
  not-yet rows last and undated rows in `(created_at, id)` order, so on a long
  list the new row is off screen. The `Added “X”` notice is the mitigation;
  scrolling to it is **cut** (§10).
- **E2. Adding on Scheduled with the date cleared** is **rejected** with §3.4's
  message, not silently landed in Next.
- **E3. A today-dated add on Scheduled is the normal case**, not an error. It
  lands in Scheduled and sorts among today's work by time. *(This inverts the
  old design's E3, which rejected it.)*
- **E4. A past-dated add on Scheduled is allowed** and sorts to the **top** as
  missed work — M14's overdue signal. There is no "must be in the future" rule
  to violate.
- **E5. A Scheduled add crosses local midnight and does not move.** M14 made
  membership clock-free: the row is in Scheduled before and after, with no
  write. *(This inverts the old design's E5.)*
- **E6. A repeat added on Scheduled is a valid series root**: `series_id` is its
  own id, so completing it mints the next instance exactly as a repeat created
  through `setWhen` does — into Scheduled, because it is calendar-anchored.
- **E7. A `waiting_for` added with a blank who** is legal (you wait for parts as
  well as people): `delegated_to: ''`, and `WhoChip` reads `waiting`.
- **E8. A chore cannot be created from the add form** under the recommended U6.
  The path is: add on Next, then `⋯` → *Dates* → *After I complete it*. Under
  U6b it can, and arrives greyed at the bottom of Next (§3.5).

### The form's own state

- **E9. Switching tabs keeps the typed title** and resets the tab-specific
  fields. The thought is the one thing that must never be lost; the fields are
  one tap each.
- **E10. Toggling a filter chip re-seeds the context picker**, discarding a
  manual context choice made in `More…`. Accepted (§3.6).
- **E11. `More…` stays open across a successful add**, because adding several
  waiting-for tasks in a row is the realistic case.
- **E12. The add form and a row's panel are open at once.** Two `Contexts`
  labels and, on Waiting, two who inputs can coexist — which is why the add
  form's who has a distinct accessible name and its picker a distinct
  `inputId`. Tests must scope with `within()`.
- **E13. A task added here cannot be deleted from Engage** (§3.7). Completing it
  is the only removal, and that is undoable.
- **E14. An over-long paste is truncated, not rejected** — `U+2026` at exactly
  500 scalars, the overflow in the new row's `note`. An over-long *who* is
  rejected. The repo's standing rule: capture truncates, field edits throw.
- **E15. A blank title does nothing at all** — screened by `isBlank` before the
  call, so the throw inside `addTask` is unreachable from the UI and no alert
  flashes.
- **E16. An inherited context deleted between the tap and the write** is
  dropped; the item is still created.
- **E17. Two adds with the same title create two rows.** There is no dedupe and
  none is wanted (G2 pins it across two devices).

### Offline and two devices

- **E18. Offline.** One `applyLocal`, `1 + N` outbox entries, **zero** fetches.
  Signed out is the same: the row lands in Dexie and pushes after the next
  login.
- **E19. A directly created task has `created_at === updated_at` and has never
  held `inbox`.** The server stores it verbatim; no other device can tell, and
  none needs to (G1).
- **E20. Both devices add offline.** UUIDv7 ids differ, so there is no collision
  and no merge — two rows, deliberately (G2).
- **E21. Adding with a context another device just deleted** leaves a live link
  to a tombstoned context: the documented "renders nothing" state, which M13's
  untagged rule already counts as untagged, so the chip and the filter agree
  (G3).
- **E22. A created row racing a completion or an edit** is ordinary whole-row
  LWW on a row the other device has only just heard of — no new case.

---

## 6. Test-case list

The implementer writes these; the architect reviews them against this list.

**Test idioms for M15.**

1. **Assert the row through the DOM, re-resolving each poll.** After an add,
   never `waitFor(db read)` followed by a synchronous `getBy…`. Dexie
   assertions come **after** the DOM condition holds. Three liveQuery→React
   races have reached `main`.
2. **Assert the tab a row landed in** with the `tabOf` idiom from
   `EngageMembership.test.tsx` — never "it is not in the one other list I
   checked".
3. **Render through `<App>` at a URL for anything filter-dependent.** A frozen
   `filters` prop makes an inheritance case vacuous (M13's F8 lesson).
4. **Pin every date-dependent case to its own day** with
   `vi.useFakeTimers({ toFake: ['Date'] })` + `setSystemTime`.
   `TODAY = 2026-06-15` (Mon), `T = 2026-06-16`, `Y = 2026-06-14`,
   `F = 2026-07-15`.
5. **Scope with `within()`** — the add form and an open row panel can both be on
   screen (E12).

### 6.1 Go — three test-only convergence cases

M15 changes no Go production file, no wire field and no tombstone path.

**New, at the end of `internal/api/sync_convergence_test.go`:**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| G1 | `TestConvergeDirectlyCreatedTasksRoundTripAtEveryEngageStatus` | A creates three items that were **never** `inbox` — `next_action`, `waiting_for` with `delegated_to: "Sam"`, and `someday` — one with a context link, then syncs; B pulls | The server stores all three with the status they were created at, `created_at == updated_at` on each, `delegated_to` intact, the link live. `assertMirrorsAgree`, both outboxes empty, **no rejection** |
| G2 | `TestConvergeTwoDevicesAddTheSameTitleOfflineKeepsBothRows` | A and B each create a task titled `Call Bob` offline, distinct UUIDv7 ids; both go online | Two live rows, both titled `Call Bob`, neither rejected, neither tombstoned; mirrors agree; outboxes empty. No dedupe, and none is wanted (E17) |
| G3 | `TestConvergeAddWithAContextAnotherDeviceJustDeleted` | A creates a task linked to `@home`; B (offline, concurrently) deletes `@home`; both sync | The context is tombstoned, A's link is **still live** (B's cascade never saw it), the item is live and unchanged. Mirrors agree, outboxes empty — the documented dangling-link state (E21) |

**Must pass unmodified**, carrying the mandatory sync cases, none of which M15
changes: the whole of `sync_convergence_test.go` (the M8 un-tombstoning /
lost-tombstone block and the M7 / M13 blocks included), the whole of
`recurrence_convergence_test.go` (**two devices completing the same recurring
instance**), and `go test ./...`.

### 6.2 The write path — `web/src/db/mutate.test.ts`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| A1 | `addTaskCreatesOneStandaloneItemInOneTransaction` | `{title:'X', status:'next_action'}` | One live item: `status next_action`, `created_at === updated_at`, `project_id null`, `sort_key 0`, `delegated_to ''`, `note ''`, all four date fields `null`. Transaction spy **1**, exactly one `[item+id]` outbox entry, `meta.hlc === row.updated_at`, **zero** fetches |
| A2 | `addTaskWritesItsContextLinksInTheSameTransaction` | Two live contexts passed | Item op plus **two** `item_context` rows (`live 1`, fresh ids ≠ the item id, `item_id` = the new id). Transaction spy **1**, three outbox entries |
| A3 | `addTaskDropsADeadContextAndStillWritesTheItem` | ids: one live, one tombstoned, one absent | The item plus **exactly one** link. No throw |
| A4 | `addTaskStoresTheWhoItValidated` | `{status:'waiting_for', delegatedTo:'  Sam  '}` | `delegated_to === 'Sam'` — the value `checkDelegatedTo` returned, not the raw input |
| A5 | `addTaskThrowsOnAnOverlongWhoWithZeroWrites` | 201 scalars | Throws. `db.items.count() === 0`, zero outbox entries, `meta.hlc` unmoved |
| A6 | `addTaskTruncatesAnOverlongTitleIntoTheNote` | a 600-scalar title | One item whose title is **exactly** 500 scalars ending `U+2026`, with the full overflow in its own `note`. No throw |
| A7 | `addTaskThrowsOnABlankTitleWithZeroWrites` | `'   '`, and a lone `U+0085` | Throws in both cases; nothing written anywhere |
| A8 | `addTaskRefusesAStatusItHasNoReadSideFor` | `inbox`, `reference`, `done`, `trash` | Each throws with zero writes and zero outbox entries |
| A9 | `addTaskWritesAOneOff` | `{when:{kind:'once', occurrenceDate:'2026-06-15T14:00'}}` | `occurrence_date` stored, `rrule null`, `series_id null`, `defer_date null`. One transaction |
| A10 | `addTaskSeedsSeriesIdFromTheNewItemIdForARepeat` | `{when:{kind:'repeat', rrule:'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', occurrenceDate:'2026-06-22T09:00'}}` | `series_id === the returned id`, `rrule` byte-identical, `occurrence_date` set |
| A11 | `addTaskThrowsOnABadDateOrRuleBeforeTheTransaction` | a bare-date occurrence `'2026-06-19'`; a malformed rule | Each throws. Zero items, zero outbox entries, `meta.hlc` unmoved, transaction spy **0** |
| A12 | `addTaskIsOneOpPlusOneOpPerLink` | `{contextIds:[a,b,c]}` all live | Exactly **4** outbox entries and **one** transaction |
| A13 | `addTaskNeverWritesADeferDate` | Source scan of `addTask`'s body, plus a call with every field set | The body contains no `defer_date`, and no created row ever has a non-null `defer_date`. The form cannot set one (§3.3) |
| A14 | `addTaskCanCreateAChoreEvenThoughTheFormDoesNot` | `{when:{kind:'repeat', rrule:'AFTER=14;UNIT=DAY', occurrenceDate:'2026-06-29T09:00'}}` | Stored with that rule and `series_id === the new id`. The *entry point* is mode-blind; only the **form** restricts modes (§3.5), so U6b needs no `mutate.ts` change |

### 6.3 The When control's new prop — `web/src/ui/dates/WhenFields.test.tsx`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| W1 | `whenFieldsShowsAllFourModesByDefault` | Mount with no `modes` prop | The tablist has exactly the four existing tabs in the existing order — **byte-identical to today**, which is what keeps every existing mount unchanged |
| W2 | `whenFieldsRestrictsItsTablistToTheModesGiven` | `modes={['once','calendar']}`; then `modes={['none','completion']}` | Exactly two tabs each, in the existing relative order, with the other two **absent from the DOM** (not hidden, not disabled) |
| W3 | `restrictingModesChangesNoEmittedValue` | Mount restricted and unrestricted with the same `value`; drive the same interactions | The `onChange` payloads are identical, including the mount-time re-emit. `modes` is a display filter and nothing else |

### 6.4 The form — `web/src/ui/engage/EngageAddTask.test.tsx` (new file)

Clock fixed at `TODAY`. Cases marked **(App)** render through `<App>` at a URL.

**Shape and placement**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F1 | `theAddFormSitsAboveTheListOnEveryTab` | Each of the four tabs | A `role="group"` named `Add to <Tab>` exists, contains an input named `Add a task to <Tab>` and a button `Add to <Tab>`, and **precedes** both the undo-bar slot and the `<ul>` in DOM order |
| F2 | `theAddFormShowsOnAnEmptyListToo` | Filters that match nothing | `Nothing matches. Loosen a filter.` **and** the add form are both present, the form first |
| F3 | `theCollapsedFormOnNextIsTitleAndAddOnly` | Next, untouched | Inside the group: exactly one textbox, one submit, one `More…`. No `Contexts`, no date input, no `When mode`, no who field |
| F4 | `moreOpensTheSharedContextPickerOnEveryTab` | Each tab: click `More…` | `aria-expanded` goes `false` → `true`, and a `Contexts` picker renders inside the group |
| F5 | `moreOnWaitingOffersTheWhoFieldAndNothingElse` | Waiting, expanded | An input named `Waiting for who (new task)`; no date input, no `When mode` |
| F6 | `scheduledShowsADateSeededToTodayWhileCollapsed` | Scheduled, untouched | A date input inside the group whose value is `2026-06-15`. Next, Waiting and Someday show **no** date input while collapsed |
| F7 | `moreOnScheduledOffersOnlyTheTwoDatedWhenModes` | Scheduled, expanded | The `When mode` tablist is present with exactly `On a date` and `On a schedule`; **`No date` and `After I complete it` are absent from the DOM**. Next / Waiting / Someday expanded show no tablist at all |
| F8 | `noDeferFieldExistsAnywhereInTheAddForm` | All four tabs, collapsed and expanded | No `Defer until` label, no `Tomorrow` / `Next Monday` chip, and no element whose id is `add-defer`, anywhere inside the group |
| F9 | `theAddFormIssuesZeroFetches` | Add one task on each tab, toggle `More…`, toggle a picker chip | `fetch` called **zero** times throughout |

**Creating**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F10 | `addingOnNextCreatesANextActionAndClearsTheField` | Next: type `Call Bob`, submit | The row appears in the list (idiom 1); the input is empty; `Added “Call Bob”` renders in a `role="status"`; Dexie holds one live item `{status:'next_action', occurrence_date:null, defer_date:null, rrule:null}` |
| F11 | `addingOnWaitingCreatesAWaitingForWithTheWho` | Waiting: title, `More…`, who `Sam`, submit | `{status:'waiting_for', delegated_to:'Sam'}`; the row renders `WhoChip` naming `Sam` |
| F12 | `addingOnWaitingWithNoWhoIsLegal` | Waiting collapsed: title, submit | `{status:'waiting_for', delegated_to:''}`; the row's chip reads `waiting` |
| F13 | `addingOnSomedayCreatesASomeday` | Someday: title, submit | `{status:'someday'}`; the row carries the `someday` badge |
| F14 | `addingOnScheduledWithTheSeededDateCreatesATodayDatedTask` | Scheduled collapsed: title, submit without touching the date | `{status:'next_action', occurrence_date:'2026-06-15T00:00', rrule:null, defer_date:null}`; the row is in Scheduled and its badge reads `On Mon 15 Jun`. **This is the case the milestone exists for** |
| F15 | `addingOnScheduledWithAChosenDateAndTime` | Scheduled: set the date to `2026-06-19`, `More…` → add a time `14:00`, submit | `{occurrence_date:'2026-06-19T14:00'}`; the badge reads `On Fri 19 Jun, 2pm` |
| F16 | `addingAPastDatedTaskOnScheduledIsAllowedAndSortsFirst` | Scheduled: set the date to `Y`, submit | The row is created and is **first** in Scheduled, above a today-dated row. No `role="alert"` (E4) |
| F17 | `addingARepeatOnScheduledSeedsTheSeriesFromTheNewRow` | Scheduled: `More…` → `On a schedule`, weekly Monday, anchor `2026-06-22T09:00`; submit | `{rrule:'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', occurrence_date:'2026-06-22T09:00', series_id: <the new row's id>}`; the row shows the ↻ marker and is in Scheduled |
| F18 | `theCollapsedDateAndTheWhenControlEditOneValue` | Scheduled: `More…` → `On a schedule` with anchor `2026-06-22`; then change the **collapsed** date input to `2026-06-23` | The When control's anchor now reads `2026-06-23`, the rule is **unchanged**, and the created row has `occurrence_date:'2026-06-23T…'` with that rule. One value, two editors (§3.3) |
| F19 | `anOverlongTitleIsTruncatedNotRejected` | Paste 600 chars, submit | One item, title exactly 500 scalars ending `U+2026`, the overflow in its note, **no** `role="alert"` |
| F20 | `aBlankTitleAddsNothingAndShowsNoAlert` | `'   '`, then a lone `U+0085` | `db.items.count() === 0`, zero outbox entries, no `role="alert"`, the field unchanged |

**Rejections — the alert keeps the text and writes nothing**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F21 | `addingOnScheduledWithTheDateClearedIsRejected` | Scheduled: title, clear the date input, submit | `role="alert"` reads `Scheduled holds work that happens on a date — pick one.`; the title text is still in the field; `db.items.count() === 0`; zero outbox entries |
| F22 | `anOverlongWhoShowsAnAlertAndWritesNothing` | Waiting: title, `More…`, 201-character who, submit | A `role="alert"` with the mutate message; the **title and the who text are both still there**; `db.items.count() === 0`; zero outbox entries |
| F23 | `theAlertClearsOnTheNextEdit` | After F21, set a date | The alert is gone before the next submit |

**Filter inheritance (App)**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F24 | `oneActiveChipIsInheritedByTheNewTask` | `/engage?list=next&ctx=home`; add `X` | The item has exactly one live link, to `home`; the row is **visible in the filtered list** without changing the filter |
| F25 | `severalActiveChipsAreAllInherited` | `?list=next&ctx=home,work` | Two live links; the hint line reads `New tasks get @home, @work`; the row is visible |
| F26 | `noFilterMeansNoContextsAndNoHint` | `?list=next` | Zero links; no hint line anywhere in the group |
| F27 | `theNoneChipAloneMeansNoContexts` | `?list=next&untagged=1` | Zero links, **and** the new row is visible under the None filter |
| F28 | `theNoneChipWithAContextChipInheritsTheContext` | `?list=next&ctx=home&untagged=1` | One link to `home`; the row is visible (it matches the `@home` half of the OR) |
| F29 | `togglingAFilterChipReSeedsThePicker` | `?list=next&ctx=home`: `More…`, untick `@home`, then tap the `@work` filter chip; add | The picker shows `@home` **and** `@work` pressed after the re-seed, and the new item has **two** links — the accepted discard (E10) |
| F30 | `aDeletedContextInTheFilterIsDroppedNotThrown` | `?ctx=gone` where `gone` is tombstoned; add | The item is created with **zero** links; no `role="alert"` |
| F31 | `theInheritedContextsAreResetAfterAnAdd` | `?ctx=home`: `More…`, untick `@home`, add (no link), then add a second task | The second item **does** carry `@home` — the seed returns after every successful add |

**Form state**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| F32 | `switchingTabsKeepsTheTitleAndResetsTheTabFields` | Waiting: type `Buy milk`, `More…`, who `Sam`; click the `Scheduled` tab | The title input still reads `Buy milk`; there is no who field; the date input shows `2026-06-15`. Submit → `{status:'next_action', delegated_to:'', occurrence_date:'2026-06-15T00:00'}` |
| F33 | `switchingFromScheduledResetsTheWhenValue` | Scheduled: set a weekly repeat; switch to Next; add | The created row has `rrule null` and `occurrence_date null` — the tab reset cleared it (§4.4) |
| F34 | `theAddedNoticeClearsWhenTypingResumes` | After F10, type one character | `Added “Call Bob”` is gone |
| F35 | `moreStaysOpenAcrossASuccessfulAdd` | Waiting: `More…`, add, then look | `aria-expanded` is still `true` and the who field is present and **empty** |
| F36 | `enterInTheTitleAddsAndEnterInTheContextFilterDoesNot` | Type a title, press Enter → added. Then `More…`, type `hom` in the context filter, press Enter | The first Enter creates the task; the second creates **nothing** and leaves the typed filter text. Also: Enter while `nativeEvent.isComposing` creates nothing |

### 6.5 The landing invariant — `web/src/ui/engage/EngageAddTask.test.tsx`

All use the `tabOf` idiom and the fixed clock.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| L1 | `aTaskAddedOnNextIsInNextAndInNoOtherTab` | Add on Next | `tabOf === 'next'`; absent from Scheduled, Waiting and Someday |
| L2 | `aTaskAddedOnWaitingIsInWaitingAndInNoOtherTab` | Add on Waiting (no who) | `tabOf === 'waiting'` |
| L3 | `aTaskAddedOnSomedayIsInSomedayAndInNoOtherTab` | Add on Someday | `tabOf === 'someday'` |
| L4 | `aTaskAddedOnScheduledStaysInScheduledAcrossMidnight` | Add on Scheduled dated `T`; then `setSystemTime` to `T` and dispatch `visibilitychange` | `tabOf === 'scheduled'` **both** times, with the row's `updated_at` unchanged and no new outbox entry — M14's clock-free membership, proven from the add path |
| L5 | `aTodayDatedAddIsInScheduledNotNext` | F14's row | `tabOf === 'scheduled'`; absent from Next |
| L6 | `everyAddLandsInTheListTheUserIsLookingAt` | Table-driven: the four tabs × three filter states (none, `ctx=home`, `untagged=1`), through `<App>` | In all twelve, the new title is found in the rendered list **without changing the filters**, polling the DOM (idiom 1) |
| L7 | `completingADirectlyAddedRepeatMintsItsNextInstance` | F17's row; advance to `2026-06-22`; tick its checkbox | The source is `done`; one minted `next_action` exists with the **same `series_id`** and the next Monday's anchor, in Scheduled; no promote write |
| L8 | `aNewlyAddedNextTaskIsNotGreyed` | F10's row | Its title span does **not** carry `text-gray-500` — the form sets no defer and no future occurrence, so an add can never arrive greyed (§3.3, and the reason U6b is only an alternative) |

### 6.6 Keyboard — `EngageAddTask.test.tsx` and `keys.test.ts`

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| K1 | `aFocusesTheAddFieldOnEngage` | Blur to `document.body`, press `a` | `document.activeElement` is the input named `Add a task to <selected tab>`; nothing is written |
| K2 | `aDoesNothingWhileTypingInAnotherField` | Open a row's Edit panel, focus its Title field, press `a` | The letter lands in the Title field; focus does not move; no task is created |
| K3 | `enterInTheAddFieldCompletesNoRow` | With row A focused (index 0), type in the add field and press Enter | The new task exists **and row A is byte-identical** — not completed, `updated_at` unmoved |
| K4 | `screenVerbsDoNothingWhileTypingInTheAddField` | Focused in the add field, press `j`, `k`, `1` | The field reads `jk1`; focus unchanged; no context toggled (the URL is unchanged); no row completed |
| K5 | `keymapEngageGainedOnlyTheAddKeyInM15` | `KEYMAP` | `KEYMAP.screen.engage` keys sort to `['/', '1–9', 'Enter', 'a', 'j', 'k']`; `KEYMAP.screen.project` unchanged; no other scope gains or loses a key; `a` appears exactly once in the engage scope |

### 6.7 Existing tests that change

**Built by grepping the data shape, not from the files I happened to open** —
the rule `web/DOX.md` records after M13 and M14 both under-enumerated. The
shapes that matter here are (a) anything asserting the engage `KEYMAP` set, (b)
anything mounting `WhenFields`, and (c) anything querying the Engage screen
without scoping to a row or panel.

| # | Test(s) | File | Change |
| --- | --- | --- | --- |
| X1 | `mutateExportsNoSetRecurrence` | `db/mutate.test.ts` | **Tightened, not loosened.** `addTask` becomes the **fourth** brace-bounded `occurrence_date:` writer beside `mintOps`, `clarifyToNextAction` and `setWhen`. Assert exactly those four and that no fifth exists. `web/DOX.md` already records this as the agreed response to a fourth writer |
| X2 | `keymapIsUnchangedByM8`, `keymapIsUnchangedByM10`, `keymapIsUnchangedByM11`, `keymapIsUnchangedByM13` | `ui/keys.test.ts` | Each asserts `KEYMAP.screen.engage.map(e => e.keys).sort()` against a literal array (§2); all four gain `'a'`, one literal per test, with a comment naming M15 as the only reason the set grew. Every other assertion in each — the project set, the `'u'`/`'0'`/`'e'` absences — is **unmodified**. *(Void if the user declines U3.)* |
| X3 | `documentedScreenKeysAllHaveAnEffect` | `ui/GlobalKeys.test.tsx` | **Unmodified.** It now also fires `a` at Engage and requires an observable effect (focus moves). A failure here means the key does nothing — a defect |
| X4 | Every existing `WhenFields` mount — `dates/WhenFields.test.tsx` entire, `clarify/OrganizeDates.test.tsx`, `engage/EngageDates.test.tsx`, `engage/EngageMembership.test.tsx` (C21), `project/ProjectDates.test.tsx` | — | **Verify unmodified.** `modes` is optional and defaults to all four (W1). If any of these breaks, the prop changed behaviour it must not — a defect, not a test to edit. Find them with `grep -rln "WhenFields\|When mode" web/src --include=*.test.tsx` |
| X5 | Engage screen-level queries | `engage/*.test.tsx` | **Verify, and the blast radius is now known to be ~nil.** Grepped: all 16 unscoped `screen.getAllByRole` calls in these files ask for `listitem`, except `EngageSafeCompletion.test.tsx:85`'s `checkbox`. The add form renders **no `<li>` and no checkbox**, so none should break. No Engage test queries a screen-level textbox. Where one does break, scope it with `within(row)` / `within(panel)` and change **nothing** else |
| X6 | `engageIssuesZeroFetches`, `theFilterBarIssuesZeroFetches`, `engageEditIssuesZeroFetches`, `engageRowMenuIssuesZeroFetches`, `engageMembershipIssuesZeroFetches` | `engage/*.test.tsx` | **Verify unmodified.** The add form issues none either |
| X7 | `slashFocusesTheSelectedTab`, `engageNumberKeysStillToggleContexts`, `everyRouteKindHasAHelpEntry`, `noKeymapScopeBindsAKeyTwice` | `keys.test.ts`, `GlobalKeys.test.tsx` | **Verify unmodified.** `/` is not retargeted and engage has no other `a` |

### 6.8 Must pass unmodified

- **Go:** `go test ./...`, including both convergence suites in full.
- **`db/queries.test.ts`:** **entire** — `queries.ts` changes by zero lines.
  In particular the M14 membership block (`engageTabTable`,
  `aRowsTabNeverChangesWithTheClock`, `waitingAlwaysWins`,
  `scheduledHoldsOnlyDatedCommitments`, `aChoreIsInNextAndNeverInScheduled`).
- **`routes.test.ts`:** entire — `routes.ts` changes by zero lines.
- **`db/mutate.test.ts`:** everything except X1 — in particular
  `everyDateMutationGoesThroughWriteOp` (**1 / 2 / 1**),
  `everyMutationGoesThroughWriteOp`, `genericMutateIsNotReachableFromTheUi`,
  `undoIsNeverARollback`, `restoreOpFlagIsTheOnlyWayToClearDeletedAt`. If the
  1/2/1 counts move, `addTask` opened its own transaction — a defect.
- **`engage/`:** `ActionList.tsx` is untouched, so `EngageRowMenu`,
  `EngageStatusMoves`, `EngageSafeCompletion`, `EngageEdit`, `EngageDates`,
  `EngageMembership` and `Engage` all pass as they are (subject to X5's
  verification only).
- **`project/`:** entire — including *"`AddAction` still creates a `next_action`
  with no status control"*.
- **`App.test.tsx`:** `itemEditorIsNotOnTheCapturePath`, `screensAreLazyLoaded`,
  `captureFirstCommitIsUnchanged`, `firstCommitIsCaptureAloneAtRoot`,
  `recurrenceNotOnTheCapturePath`, `statusBadgeIsNotOnTheCapturePath`,
  `bothRowsUseTheSharedRowLayout`, `validateIsSmallEnoughForTheCapturePath`,
  `noDueDateAnywhereInTheClient`.
- **`UndoBar.test.tsx`** and `useUndo`'s pins (`undoBarImportsOnlyReact`,
  `useUndoImportsOnlyMutate`) — M15 adds no undo variant.
- `item/`, `dates/` (bar X4's verification), `clarify/`, `inbox/`, `more/`,
  `StatusBadge.test.tsx` — entire.

**One new capture-path scan**

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| C1 | `theAddTaskFormIsNotOnTheCapturePath` | Source scan of `App.tsx`, `Capture.tsx`, `ItemList.tsx` | None imports `engage/AddTask`, and none gains an import of `ui/engage/` at all |

**Count.** G1–G3 (3), A1–A14 (14), W1–W3 (3), F1–F36 (36), L1–L8 (8), K1–K5
(5), C1 (1) = **70 new cases**, of which 3 are Go. Seven existing entries change
or are verified (X1–X7), five of them "verify unmodified". Three new manual
checks (M-38…M-40). Under U6b, add four form cases and one landing case.

---

## 7. Manual / not automated

Entries for `docs/operations.md`, numbered from **M-38**.

- **M-38 — Adding a task on each Engage tab (M15), phone, offline.**
  - Airplane mode, installed PWA, at least three contexts and a few tasks.
  - Engage → each tab: the add field is the first thing under the chips, one
    line, and the keyboard does **not** open by itself.
  - Type a title and add on each tab in turn. Each time: the row appears **in
    the tab you are on**, `Added “…”` shows, and the field clears.
  - With `@home` selected, add a task: it carries `@home` and stays visible.
    With `@home` **and** `@errands` selected, it carries both and the hint line
    says so. With only `None` selected, it carries none and is still listed.
  - Waiting → `More…` → a name → add: the row shows the who chip.
  - Reconnect: every task appears on the desktop client within one sync
    interval, with the pending count back to zero.
- **M-39 — Adding to Scheduled (M15), phone, offline.**
  - Scheduled: the date field shows **today** before you touch anything. Add a
    task: it is in Scheduled, reading `On <today>`, among today's work.
  - Change the date to yesterday and add: it lands at the **top** of Scheduled
    as missed work, with no error and no colour.
  - Clear the date and add: an inline error, nothing created, the title still in
    the field.
  - `More…`: the When control offers **only** `On a date` and `On a schedule`.
    Set a weekly repeat and add; the row shows ↻ and is in Scheduled. Complete
    it and confirm the next instance appears in Scheduled.
  - Leave the app open past local midnight with a task dated tomorrow: it is
    **still in Scheduled** afterwards, and the pending count does not move.
- **M-40 — The add form's footprint (M15): headless Chromium, then the phone by
  eye.**
  - M-25 / M-30 / M-33 / M-36's harness, font and viewports (360 / 390 /
    412 px).
  - **Record** the form's height collapsed and expanded on each tab, and how
    many rows remain visible at 360×640.
  - **FAIL** on: sideways overflow at any width; any control in the form under
    44 px; the title input under 16 px (Android zooms); the form rendering below
    the undo bar or below the list; **any M-25, M-30, M-33 or M-36 FAIL line on
    any row** — no row element may change at all.
  - The row measurements themselves are **not** re-taken: `ActionList.tsx` is
    byte-unchanged (§4.6).
- **Capture latency (M-7) is not re-run** (§4.6).

---

## 8. Build, commits and the DOX closeout

**Build:** `make build-web`, then `git add web/dist` (never `git add -u`), in
every commit that touches `web/src`. `VERSION` becomes **1.9.0**. `make test` is
the gate.

**Commit plan** — one logical unit each, GPG-signed, each green on its own:

1. `feat(db): one entry point for creating a task directly` — `addTask`;
   A1–A14, X1.
2. `feat(ui): let the When control offer a subset of its modes` —
   `WhenFields`'s `modes` prop; W1–W3, X4's verification.
3. `feat(ui): an add field on every Engage list` — `AddTask.tsx`, `Engage.tsx`;
   F1–F36, L1–L8, C1, X5/X6 verification.
4. `feat(ui): a focuses the Engage add field` — the `KEYMAP` entry and the
   handler; K1–K5, X2, X3. *(Dropped entirely if the user declines U3.)*
5. `test(api): converge directly created tasks` — G1–G3.
6. `chore: VERSION 1.9.0`, plus M-38…M-40 in `docs/operations.md`.

**DOX delta** — the architect's closeout, after `make test` is green:

- **root `DOX.md`:** an M15 status paragraph (client-only on the
  M7/M8/M11/M12/M13/M14 terms **except** one `mutate.ts` export and one
  `WhenFields` prop; the first `KEYMAP` change since M6; three test-only Go
  cases); **"The GTD loop (client)"** gains "add a task directly from any Engage
  list"; **"Manual verification"** gains M-38…M-40; the cut list gains §10. The
  cut-list line *"a status picker on the add-action field"* stays — M15 adds no
  picker; the tab is the status.
- **`internal/domain/DOX.md`:** one durable bullet, because it is the finding
  that decided this milestone's scope — *creation is not a transition:
  `CanTransitionTo` governs moves only, an item's first status may be any valid
  status, and `store.Apply` shape-validates it and nothing more.*
- **`internal/api/DOX.md`:** an M15 block naming the three test-only convergence
  cases and what each pins, in the M13 block's shape.
- **`web/DOX.md`:** "Local writes: one path only" gains the `addTask` bullet
  (one transaction, the three legal statuses and why, capture-truncates for the
  title, throw-and-keep for the who and the anchor, dead contexts dropped,
  `series_id` seeded from the new id, **no** `defer_date` ever, **no** new
  transaction site so 1/2/1 holds); "Screen reads" states that **`queries.ts`
  changed by zero lines**; "Current scope" gains M15's paragraph; the Feature
  Map's "Local mirror and the single write path" gains `addTask`.
- **`web/src/ui/DOX.md`:** the **Engage** section gains the add form (placement
  above the undo bar, the per-tab field table, the inheritance table, the
  today-seeded Scheduled date, the one-value-two-editors rule, the single guard,
  `role="group"` not a form, no autofocus, **and that there is no defer field
  and why**); the **Date and When controls** section gains the `modes` prop and
  which tab passes what; the **keyboard verb table** gains `a` on Engage; the
  **undo contract**'s Scope gains "an add is **out** of scope, with the eviction
  reason"; the Feature Map gains **Add a task from Engage**; Verification lists
  `engage/EngageAddTask.test.tsx` and the changed pins (X1–X7).
- **Left unchanged, and why:** `internal/store/DOX.md` and `cmd/gtdd/DOX.md` —
  no production file under them changes and the new convergence cases pin
  behaviour they already state; `.gitea/` and `.claude/agents/` — no file under
  them changes.

---

## 9. What the implementer must not do

- **Do not touch `ActionList.tsx`, `queries.ts`, `routes.ts` or
  `FilterBar.tsx`.** Not one line. The form is `Engage.tsx`'s child.
- **Do not add a defer field to the add form**, and do not import `DateField`,
  `deferChoice`, `deferError` or `earliestDefer` into it.
- **Do not reintroduce a "must start later" guard.** Scheduled is the calendar;
  today and the past are legal.
- **Do not let `modes` change anything but which tabs render** — not the emitted
  value, not the mount-time re-emit, not the seeding.
- **Do not open a second transaction** or stamp an HLC outside `writeOp`. The
  1 / 2 / 1 source-scan counts must hold unmodified.
- **Do not create `inbox`, `reference`, `done` or `trash` from here**, and do
  not add a status picker — the tab is the status.
- **Do not write `project_id` or `sort_key`.** Adding to a project is
  `AddAction`'s job, on the project screen.
- **Do not clear the field before the await.** Await inside `try`/`catch`,
  surface the failure in a `role="alert"`, and keep every field.
- **Do not `autoFocus` the add input**, and do not retarget `/`.
- **Do not raise the undo bar on an add**, and do not add a fourth `useUndo`
  variant.
- **Do not make the form a `<form>`** — Enter in the context filter would submit
  it.
- **Do not treat `WhenFields`' mount-time `onChange` as "the user touched it"**.
- **Do not dedupe titles**, and do not warn about a similar existing task.
- **Do not edit an existing test beyond §6.7.** A failure outside that list is a
  defect to report.

---

## 10. Explicitly cut — not deferred by accident

- **Cherry-picking inbox items for immediate processing** — the user's own
  rejected alternative.
- **A status picker, or a "where does this go?" dropdown, on the add form.**
- **A defer field on the add form**, and any "this will land greyed at the
  bottom" warning — the form cannot set a defer, so the case cannot arise.
- **Adding to a project from Engage** (`project_id`, `sort_key`).
- **`inbox` and `reference` as creatable statuses** — M7's rule.
- **A note field on the add form.** `⋯` → *Edit* is one tap away.
- **Offering a When mode that would move the row off the tab it was added
  from**, and rejecting such a choice after the fact instead of omitting it.
- **Undo for an add** (§3.7), and **Delete on Engage** (M13's U4 stands).
- **Scrolling to, flashing, or focusing the new row**; any toast or timer.
- **Autofocus on the add field**, a `+` FAB, a global "new task" button in the
  header or the tab bar, and collapsing the form behind a tap.
- **Title dedupe**, multi-line paste splitting, and bulk add.
- **Refactoring `addProjectAction` into `addTask`.**
- **Any change to `engageTab`, `isChore`, `nextStartDay`, `notYet`, `sortNext`
  or `sortScheduled`** — M14 froze them and M15 only reads their consequences.

---

## 11. Summary for the approval gate

**What M15 does.**

1. **Every Engage list gets an add field at the top** — the same one-line shape
   the Projects tab already has. Type a task, add it, and it is created as a
   next action / waiting-for / someday task **in the list you are looking at**,
   carrying whatever contexts you have filtered to.
2. **Scheduled asks for the date the task happens, prefilled with today.** This
   is the thing you asked for and could not have before: a meeting called at
   short notice, added to today, showing up on today's calendar. A date in the
   past is fine too — it sorts to the top as missed work.
3. **`More…` opens exactly what that tab needs** — contexts everywhere, a
   "waiting for who" on Waiting, the date and repeat controls on Scheduled —
   reusing the panels the app already has.
4. **Nothing else moves.** The rows, the row menu, the undo bar, the grey, the
   filters, the URL and the sync protocol are untouched.

**Limits to know about:**

- An undated task added on Next sorts to the **bottom** of Next, so on a long
  list you may not see it without scrolling. `Added “…”` is the confirmation.
- **There is no undo for an add** — and no Delete on Engage — so a task added by
  mistake is removed by ticking it off (which *is* undoable).
- With several context chips selected, the new task gets **all** of them.
  Toggling a filter chip re-seeds the form's contexts, discarding a manual
  choice made in `More…`.
- **Creating a chore takes two steps** under the recommendation: add it on Next,
  then `⋯` → *Dates* → *After I complete it*. U6b changes that.

**What it does not do.**

- No server, database or sync-format change; no new endpoint, index, route or
  URL parameter; no change to `queries.ts` at all.
- No change to which tab an existing task is in, to the sort, to the row, or to
  the project view.
- No defer field, and no cherry-picking of inbox items.

**Decisions.**

- **U1 — the affordance. Already approved.** An add field on each Engage list,
  creating that tab's status.
- **U2 — superseded.** The old "Scheduled means starts later, seeded to
  tomorrow" is gone; you rejected it and M14 replaced the model. Adding on
  Scheduled now means setting the date the task happens, seeded to **today**.
  Nothing to decide unless you dislike the seed.
- **U3 — the keyboard key. Already approved.** Engage gains `a`, at the cost of
  editing four `keymapIsUnchangedBy…` pins. Still droppable: say the word and
  commit 4 disappears.
- **U4 — no undo for an add. Already approved.**
- **U5 — inheriting several chips. Already approved.**
- **U6 — DECIDED: no.** The Next tab's add form does **not** let you create a
  chore in one step. The alternative (U6b) was put to the user and **declined**;
  build the recommended option below and treat U6b as out of scope.
  - *Recommended: no.* Next's rule requires nothing, so its form asks only for a
    title; a chore is created by adding the task and then setting
    *After I complete it* from the row's `⋯` menu. The deciding reason is that a
    chore created at add time is dated in the future, so it would arrive
    **greyed at the bottom of Next** — the "did that work?" feeling the whole
    design exists to avoid.
  - *The alternative (U6b):* Next's `More…` offers `No date` / `After I complete
    it`, making the rule uniform — each tab offers the whens that keep the row
    on that tab — at the cost of one more control on the most-used tab and that
    greyed arrival. It is one prop value plus five test cases.

**Ships as `VERSION` 1.9.0** on branch `m15-add-tasks-from-engage`, off `main`
at v1.8.0 (`9a46911`).
