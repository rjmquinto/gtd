# M16 — The Engage add form is two rows on Scheduled (design + test plan)

Status: **APPROVED, cleared for implementation.** The chosen split (title alone
on row 1, date + submit on row 2, Scheduled only) is approved as designed; the
short-label alternative (§3.2) was offered and **declined**.

Branch: `m16-add-form-two-rows`, off `main` at **v1.9.0** (`1bed773`).
Ships as `VERSION` **1.9.1** — a layout fix to a form M15 shipped. No behaviour,
no validation, no write-path change.

Status: **built, test review PASS.** `db78cda` (the declared layout + Y1–Y9) ·
`48d1e6c` (`VERSION` 1.9.1 + M-40 rewritten).

**One case's literal wording was wrong in this document and was corrected at
review — recorded here rather than silently.** Y3's second assertion as first
written, `titleInput.parentElement.contains(dateInput) === false`, is
**unsatisfiable under §3.1's own DOM shape and discriminates nothing**: the
title input's parent is the controls container, which contains the date input
*transitively* (`Node.contains` walks all descendants), so the expression is
`true` after the fix — and it was `true` before the fix too, where the two
inputs were direct siblings. The implementer hit it, reported it instead of
weakening the case, and implemented the discriminating form, which §6.1 now
carries. The durable lesson, for any future structural pin: **`contains()`
is transitive, so it can only prove a *negative* about a subtree that excludes
the node — assert on the date input's own parent, never on an ancestor of
both.**

**The decision, up front.**

1. **On Scheduled the collapsed add form becomes two declared rows** — the title
   input alone on row 1 (full width), the date input and the submit button
   together on row 2. Next, Waiting and Someday stay **one** row; measurement
   says they do not need it (§2) and the most-used screen does not pay 52 px for
   a problem it does not have.
2. **The layout is declared, not emergent.** `flex-wrap` comes off the collapsed
   form. Today the same markup produces **three different layouts** across
   360 → 412 px, none of them chosen by anyone (§2.2). After this change there
   is exactly one layout per tab at every width from 320 px to 768 px.
3. **The title input gets `min-h-[2.75rem]`.** It is 42 px tall on every tab
   today — under the 44 px floor M-40 was written to enforce, on all four tabs,
   before this bug is even considered.
4. **Nothing else changes.** Every M15 contract holds byte-for-byte:
   one-value-two-editors, the today seed, the U6 mode restriction, no defer
   field, `role="group"` not a form, no autofocus, the accessible names, the
   `a` key, `addTask`. `web/src/ui/engage/AddTask.tsx` is the only production
   file touched.
5. **M-40 is rewritten in place** (§7). It never ran, and as written it could
   not be run: one reading makes it fail on every tab regardless of the bug (the
   42 px title input, the 16 px `More…` link), the other makes it miss this bug
   entirely (it has no title-**width** floor at all).

Scope facts, stated so they are not re-derived:

- **`AddTask.tsx` is the only production file.** Zero lines of `mutate.ts`,
  `queries.ts`, `routes.ts`, `ActionList.tsx`, `Engage.tsx`, `WhenFields.tsx`,
  `ContextPicker.tsx`, `keys.ts`, and **no Go file at all**.
- **No test is deleted or loosened.** The whole of
  `web/src/ui/engage/EngageAddTask.test.tsx` — 49 M15 cases — must pass
  **unmodified**; M16 adds a layout block to it (§6.1).
- **The rows are untouched**, so M-25 / M-30 / M-33 / M-36 are not re-measured
  except as M-40's no-regression line.

---

## 1. What the user reported

Verbatim: *"Under Scheduled, the feature for adding tasks looks too awkward. The
textbox is barely visible, not even wide enough to show a single character."*

And, on the fix: *"In this case, it's better to make it two rows."*

Reproduced in headless Chromium at 412 px: the title input renders **30.72 px
wide** (8.5 % of the form) and paints one clipped glyph of its placeholder. The
numbers are in §2.

---

## 2. What is true — measured, not assumed

**Method.** Headless Chromium (Chrome for Testing 153, `chrome-headless-shell`),
`--force-device-scale-factor=1`, one run per viewport, against the **shipped**
`web/dist/assets/index-*.css` and a class-level replica of `AddTask.tsx`'s
collapsed row inside the real container chain
(`<main class="mx-auto max-w-2xl space-y-4 p-4 pb-24">` →
`<section class="space-y-4">` → the group's `rounded border p-2`). So the form's
inner content width is **viewport − 50 px** for any viewport ≤ 704 px:
32 (main `p-4`) + 2 (group border) + 16 (group `p-2`).

**Font caveat, stated like M-25's.** The harness has only DejaVu Sans, which is
**wider** than the Roboto a phone uses — every text-derived width below is an
upper bound, so the phone has more margin than these numbers, never less. The
replica is not the running app; §7's M-40 re-measures in the real app.

### 2.1 The collapsed form as M15 shipped it — every tab, three widths

| tab | 360 px | 390 px | 412 px |
| --- | --- | --- | --- |
| Next | title **195.31** (63.0 %) · btn 106.69 · 1 line | 225.31 (66.3 %) · 1 line | 247.31 (68.3 %) · 1 line |
| Waiting | title **175.38** (56.6 %) · btn 126.63 · 1 line | 205.38 (60.4 %) · 1 line | 227.38 (62.8 %) · 1 line |
| Someday | title **162.48** (52.4 %) · btn 139.52 · 1 line | 192.48 (56.6 %) · 1 line | 214.48 (59.3 %) · 1 line |
| **Scheduled** | title **134.00** (43.2 %) · date 168 · btn 147.28 · **2 lines** | title **164.00** (48.2 %) · **2 lines** | title **30.72 (8.5 %)** · date 168 · btn 147.28 · **1 line** |

Control heights, every tab, every width: title input **42 px**, date input
44 px, submit button 44 px, `More…` link 16 px. Title `font-size` 16 px
everywhere. No sideways overflow at any width.

**So: only Scheduled is broken, and it is broken twice.** Next, Waiting and
Someday hold a title input of 162–247 px — above any floor worth setting — and
render on one line at every width. That is verified, not assumed.

### 2.2 Why — and why it is worse than a squeeze

`flex-1` is `flex: 1 1 0%`, and `min-w-0` removes the input's intrinsic
minimum, so the title contributes **nothing** to line-breaking. The wrap
decision is made by the two fixed items — the native `<input type="date">`
(168 px intrinsic) and the button, whose width is a function of **the tab's
name** (`Add to Next` 106.69 → `Add to Scheduled` 147.28). The result is three
layouts nobody chose:

| viewport | what actually renders on Scheduled |
| --- | --- |
| ≤ 391 px | `[title 134–164][date]` / `[Add to Scheduled]` — the button alone on row 2 |
| ≥ 392 px | `[title 18–99][date][Add to Scheduled]` — one line, the title collapsed |
| 480 px | one line, title 98.72 px |

Two further facts the fix should not lose:

- **The geometry depends on the tab label's length.** At 360 px the title input
  is 33 px narrower on Someday than on Next for no reason other than the word
  *Someday*. A longer tab name would re-break a "fixed" form.
- **`min-w-0` on a typed field is the defect, and it is unique in this
  codebase.** Every other `min-w-0 flex-1` in `web/src/ui/` is on a truncating
  `<span>` — `ItemList`, `UndoBar`, `ROW_TITLE_BOX`, `WhoChip`, `DateBadges`'s
  head suffix — i.e. on text that is *supposed* to give way. `AddTask.tsx:178`
  is the only one on an `<input>` the user must type into. The other add fields
  in the app (`AddAction`, `ProjectList`, `ContextManager`, `Capture`) use
  `flex-1` **without** `min-w-0`, so the input's own intrinsic minimum
  (measured: **218 px**) floors them.

### 2.3 What the disclosure does — verified, and unaffected

`More…`'s contents (`ContextPicker`, the who field, `WhenFields` with
`modes={['once','calendar']}`) contain **no `min-w-0` and no `flex-1` on any
input**; every row inside them is `flex flex-wrap` with natural-width children,
and `WhenFields`' only `flex-1` is on the mode tabs, which are `<button>`s whose
`min-width: auto` resolves to their own text. Nothing in there can be squeezed
to nothing — it degrades by wrapping onto another line. **The disclosure and its
contents change by zero lines.**

### 2.4 How narrow a date input may be before it lies

Rendered `<input type="date" value="2026-06-15">` at a range of widths and read
the result: the value is complete and legible at **137 px** and above; at 114 px
it renders `06/15/20` (the year clipped); at 100 px worse. **137 px is the
floor** M-40 will enforce. Its unconstrained intrinsic width (168 px) carries
~30 px of slack, which is why the fix can let it shrink.

---

## 3. The fix

### 3.1 One DOM shape, two declared layouts

```
<div role="group" aria-label="Add to <Tab>" class="space-y-2 rounded border p-2">
  <div class={scheduled ? 'space-y-2' : 'flex items-center gap-2'}>      ← CONTROLS
    <input  title   class={scheduled ? 'w-full …' : 'min-w-0 flex-1 …'}/>
    <div class="flex shrink-0 items-center justify-between gap-2">        ← SUBMIT ROW
      {scheduled && <input type="date" id="add-when-date" …/>}
      <button>Add to <Tab></button>
    </div>
  </div>
  … hint · alert · status · More… · the disclosure (all unchanged) …
</div>
```

- **Same elements, same order, same parents on every tab.** Only two class
  strings and the presence of the date input vary, so React never re-creates the
  title input or the submit button when you switch tabs — no lost value, no
  dropped IME composition (Y9).
- **On Scheduled** the controls container is a block stack (`space-y-2`), so the
  title is row 1 at 100 % width and the submit row is row 2, full width, with
  the button pushed right by `justify-between`.
- **On the other three tabs** the controls container is the single flex line it
  is today, minus `flex-wrap`; the submit row wrapper is a `shrink-0` flex item
  sized to the button, and `justify-between` is inert with one child.
- **No `flex-wrap` anywhere in the collapsed form.** With the title at
  `min-w-0 flex-1` (single-row tabs) or `w-full` (Scheduled) and the date at
  `min-w-0 flex-1`, nothing can overflow sideways — the flexible item absorbs
  the shortfall — so the wrap safety valve buys nothing and costs a layout
  nobody chose.

Exact class strings the implementer writes:

| element | class |
| --- | --- |
| controls container | `space-y-2` on Scheduled · `flex items-center gap-2` otherwise |
| title input | `min-h-[2.75rem] rounded border px-2 py-2 text-base` + `w-full` on Scheduled · `min-w-0 flex-1` otherwise |
| submit row | `flex shrink-0 items-center justify-between gap-2` |
| date input (Scheduled) | `min-h-[2.75rem] min-w-0 max-w-[14rem] flex-1 rounded border px-2 py-2 text-base` |
| submit button | unchanged: `min-h-[2.75rem] shrink-0 rounded bg-black px-3 py-2 text-sm text-white` |
| `More…` | unchanged: `text-xs underline` |

`max-w-[14rem]` (224 px) exists for the desktop only: the date is a secondary
field and should not become the widest control in the form at 768 px, where an
uncapped `flex-1` gives it 466 px. It is above the natural 168 px, so it never
binds on a phone.

### 3.2 Why this split, and not the other one

The alternative with the same row count is **`[title][Add to Scheduled]` / `[date]`**
(title and button on row 1, the date full-width on row 2). Measured, both work;
this one is better on the number the report is about:

| | 320 | 360 | 390 | 412 |
| --- | --- | --- | --- | --- |
| **chosen:** title alone on row 1 | **270 (100 %)** | **310 (100 %)** | **340 (100 %)** | **362 (100 %)** |
| alternative: title beside the button | 114.72 (42.5 %) | 154.72 (**49.9 %**) | 184.72 (54.3 %) | 206.72 (57.1 %) |

The alternative ships at its own floor at 360 px (49.9 % of the row, 4.7 px
above a 150 px floor **in the harness font**) and keeps the title's width
coupled to the tab label's length — the coupling that caused this bug. The
chosen split decouples them: on Scheduled the title is 100 % of the form at
every width, whatever the button says.

**Also rejected, with numbers:** merely deleting `min-w-0` (the one-token fix).
It restores the input's 218 px intrinsic floor, but keeps the layout emergent —
measured, Scheduled then renders **3 lines at 320/360 px, 2 at 390/412, and 3
again at 480 px**. A layout that changes shape three times across a phone-sized
range is the disease, not the cure.

**Not done, and recorded so it is not re-derived:** shortening the visible
button to `Add` with `aria-label="Add to <Tab>"`. It is the right lever *if* a
future tab name is longer than `Scheduled` (it would return 55–88 px to the
title on the single-row tabs and make the geometry label-independent), the
accessible name — the thing M15's design actually relies on — would be
unchanged, and `AddAction`'s button already reads `Add`. It is out of scope here
because it is a visible copy change on four tabs to fix a tab that this design
already fixes without it.

### 3.3 The result — measured at six widths

| viewport | inner | Next / Waiting / Someday | Scheduled |
| --- | --- | --- | --- |
| 320 | 270 | 1 line · title 155.31 / 135.38 / 122.48 | 2 lines · title **270** · date 114.72 ⚠ · btn 147.28 |
| **360** | 310 | 1 line · title **195.31 / 175.38 / 162.48** | 2 lines · title **310** · date **154.72** · btn 147.28 |
| **390** | 340 | 1 line · title 225.31 / 205.38 / 192.48 | 2 lines · title **340** · date 184.72 |
| **412** | 362 | 1 line · title 247.31 / 227.38 / 214.48 | 2 lines · title **362** · date 206.72 |
| 480 | 430 | 1 line · title 315.31 / 295.38 / 282.48 | 2 lines · title 430 · date 274.72 |
| 768 | 622 | 1 line · title 507.31 / 487.38 / 474.48 | 2 lines · title 622 · date **224** (capped) |

All controls 44 px tall at every width; title `font-size` 16 px; no sideways
overflow at any width.

- **Form height.** Single-row tabs: 89 px → **89 px** (unchanged; the title's
  +2 px is inside the 44 px line the button already set). Scheduled: 141 px at
  360/390 (it already wrapped) → **141 px**; 89 px → **141 px at 412 and
  above**. So the fix costs **52 px on Scheduled only, and only at ≥ 392 px** —
  about 0.87 of a 60 px row. At 360 px, the width the list is tightest, it costs
  nothing.
- **The one recorded limit (⚠).** At 320 px the Scheduled date input measures
  114.72 px and clips its year (§2.4). 320 px is below this project's
  established floor of 360 px, and in Roboto the threshold viewport is lower
  than the harness's 343 px. M-40 records it and does not block on it.

### 3.4 The 44 px floor, and what it does and does not cover

The title input is **42 px** today on every tab (`py-2` + `text-base`), so
M-40's "any control in the form under 44px" was already violated before
Scheduled's squeeze. `min-h-[2.75rem]` fixes it for the title and is asserted
for all three controls.

**`More…` is deliberately exempt, and M-40 says so.** It is a 16 px-tall
`text-xs underline` link — the app-wide micro-link pattern (`WhenFields`'
*add a time*, `ItemList`'s `delete`, `InlineDateEditor`'s clear links). Raising
only this one to 44 px makes the form inconsistent with the app and adds 28 px
to the most-used screen; raising all of them is an accessibility milestone with
its own gate, not a line inside a layout bug fix. Recorded as a candidate for
that milestone.

### 3.5 What does not change — enumerated

Accessible names (group `Add to <Tab>`, title `Add a task to <Tab>`, submit
`Add to <Tab>`, disclosure `More options for the new task`, who
`Waiting for who (new task)`, date `On date` with `id="add-when-date"`,
contexts `inputId="add-contexts"`); the hint line, the `role="alert"`, the
`role="status"` notice and their text; `inputRef` (so `a` still focuses the
title); Enter-to-add on the title only; the today seed; the one guard and its
message; `updateAnchorDate`'s one-value-two-editors rule and the `whenGen`
remount trick; the `modes={['once','calendar']}` restriction; the re-seed rules;
`expanded` surviving a successful add; and every line of `addTask`.

---

## 4. File by file

### 4.1 `web/src/ui/engage/AddTask.tsx` — the only production file

Changes, and nothing else:

1. The collapsed row's wrapper `div` becomes the **controls container** with the
   conditional class of §3.1, and loses `flex-wrap`.
2. The title input gains `min-h-[2.75rem]`, and swaps `min-w-0 flex-1` for
   `w-full` when `filters.list === 'scheduled'`.
3. A **submit row** `div` wraps the date input and the button.
4. The date input gains `min-h-[2.75rem] min-w-0 max-w-[14rem] flex-1`.
5. The module comment gains one paragraph: why the collapsed form declares its
   lines instead of wrapping, and the `min-w-0`-on-a-typed-field rule (§2.2).

Everything else in the file — state, effects, `doSubmit`, `updateAnchorDate`,
the disclosure block — is untouched.

### 4.2 Untouched, and must stay so

`Engage.tsx`, `ActionList.tsx`, `FilterBar.tsx`, `queries.ts`, `mutate.ts`,
`routes.ts`, `keys.ts`, `WhenFields.tsx`, `whenSeed.ts`, `ContextPicker.tsx`,
`rowLayout.ts`, `UndoBar.tsx`, `index.css`, `tailwind.config.js`, and **every Go
file**. No new module, no new export, no new constant file — the class strings
live at their one call site (unlike `rowLayout.ts`, which exists because **two**
screens share a row).

**Capture path:** unchanged. `AddTask.tsx` is inside the lazy Engage chunk and
gains no import.

---

## 5. Edge cases, named

- **E1. Switching tabs into and out of Scheduled keeps the typed title** and
  reuses the *same* title input element — the DOM shape is constant (§3.1), so
  React reconciles rather than remounts. A remount would drop an in-progress IME
  composition.
- **E2. Switching tabs changes the form's height** (89 ↔ 141 px at ≥ 392 px).
  The list below simply reflows; no row moves within itself, and the undo bar is
  still `ActionList`'s first child.
- **E3. `a` still lands in the title input** on every tab, including Scheduled,
  where that input is now on its own line.
- **E4. The date input's rendered width is locale- and font-dependent** —
  `dd/mm/yyyy`, a longer locale format, or Android font scaling all change it.
  Because it is `flex-1`, it takes what is left rather than pushing anything
  out; the worst case is its own value clipping, and the picker still shows the
  full date.
- **E5. Android font scaling.** On Scheduled the title cannot be squeezed at all
  (it is 100 % of the form). On the other tabs it keeps `min-w-0`, so it shrinks
  rather than overflowing the viewport — a narrow field beats a horizontally
  scrolling page.
- **E6. A cleared date still rejects** with M15's message, and the alert renders
  where it always did — below the controls, inside the group. Clearing the date
  does **not** change the number of rows: the date input stays on row 2 with an
  empty value.
- **E7. `More…` open on Scheduled** puts the `When` control below the two rows;
  the collapsed date and the control still edit one `WhenValue` (M15 §3.3),
  which this milestone does not touch.
- **E8. An open row panel and the add form on screen together** (M15's E12) is
  unaffected: no accessible name changes, so `within()`-scoped queries still
  disambiguate.
- **E9. 320 px.** Two rows still render, the title is 100 % wide, and the date
  input clips its year (§3.3 ⚠). Below the supported floor; recorded, not fixed.
- **E10. Desktop (≥ 704 px).** The form is capped by `max-w-2xl`; the date stops
  growing at 224 px and the button stays hard right.

---

## 6. Test-case list

The implementer writes these; the architect reviews them against this list.

**What can and cannot be asserted automatically — decided, not left open.**
jsdom performs no layout: `getBoundingClientRect()` returns zeros and
`getComputedStyle` knows nothing of the Tailwind stylesheet. **Any width,
height or "is it on one line" assertion in vitest would be vacuous — do not
write one.** The automated suite asserts the *declared* layout (element
structure and the class strings that produce it); the geometry is M-40's job, in
headless Chromium. That division is the same one `web/src/ui/DOX.md` records for
the 60 px row: "jsdom cannot measure this … It is M-25."

**Idioms carried from M15** (unchanged): render through `<App>` at a URL for
anything filter-dependent; scope with `within()`; pin dates with
`vi.useFakeTimers({ toFake: ['Date'] })`; and **after a write, wait on the DOM
condition itself**, never `waitFor(db)` then a synchronous read.

### 6.1 New — the layout block in `web/src/ui/engage/EngageAddTask.test.tsx`

Nine cases. All render the Engage screen at the relevant tab and scope to
`screen.getByRole('group', { name: 'Add to <Tab>' })`.

| # | Name | Scenario | Expected |
| --- | --- | --- | --- |
| Y1 | `theCollapsedFormIsOneDeclaredRowOnNextWaitingAndSomeday` | Table-driven over the three non-Scheduled tabs | The title input and the submit button have **the same** controls ancestor; that element's `className` contains `flex` and `items-center` and **does not** contain `flex-wrap` or `space-y-2`. No `input[type=date]` exists inside the group |
| Y2 | `theScheduledCollapsedFormIsTwoDeclaredRows` | Scheduled, collapsed | The controls container (the title input's `parentElement`) has `space-y-2` and **not** `flex`; the submit button's `parentElement` **contains** the date input and **does not** contain the title input; that submit row's `className` contains `flex` and not `flex-wrap` |
| Y3 | `theTitleInputIsNeverAFlexSiblingOfTheDateInput` | All four tabs | Wherever a collapsed `input[type=date]` exists: `dateInput.parentElement` is **not** `titleInput.parentElement`, **and** `dateInput.parentElement.contains(titleInput)` is `false`. **This is the direct regression pin for the reported bug** — under the M15 markup the two inputs are direct siblings of one flex row, so both assertions fail. *(Corrected at review — the originally-written second assertion was the inverse and was vacuous; see the note at the head of this document. Tabs with no date input assert nothing here and are covered by Y1's `querySelector('input[type=date]') === null`.)* |
| Y4 | `everyAddFormControlCarriesThe44pxFloor` | All four tabs | The title input, the submit button, and (Scheduled) the date input each carry `min-h-[2.75rem]`. Asserted per element, per tab — the title input is the one this milestone fixes |
| Y5 | `theTitleInputKeepsTheSixteenPixelFontFloor` | All four tabs | The title input's `className` contains `text-base` and contains neither `text-sm` nor `text-xs` (Android zooms below 16 px) |
| Y6 | `noPartOfTheCollapsedFormUsesFlexWrap` | All four tabs | Neither the controls container nor the submit row carries `flex-wrap`. Scoped to those two elements only — `More…`'s children legitimately wrap |
| Y7 | `theScheduledTitleIsFullWidthAndTheDateIsTheOneThatGivesWay` | Scheduled | The title input's `className` contains `w-full` and contains neither `flex-1` nor `min-w-0`; the date input's contains `min-w-0`, `flex-1` and `max-w-[14rem]`. On Next the title contains `min-w-0 flex-1` and not `w-full` |
| Y8 | `everyAccessibleNameInTheAddFormIsUnchanged` | All four tabs, collapsed and expanded | `getByRole` still resolves: group `Add to <Tab>`, textbox `Add a task to <Tab>`, button `Add to <Tab>`, button `More options for the new task`; on Scheduled a textbox named `On date` whose `id` is `add-when-date`; on Waiting (expanded) `Waiting for who (new task)`. The layout change renames nothing |
| Y9 | `switchingIntoAndOutOfScheduledReusesTheSameTitleInput` | Next: type `Buy milk`; click the Scheduled tab; click back to Next | The title input node captured before the first switch is `toBe` the node found after each switch (identity, not just presence), and its value still reads `Buy milk` at every step. Pins the single-DOM-shape decision (E1) |

### 6.2 Must pass **unmodified** — this is a deliverable, not a hope

- **`web/src/ui/engage/EngageAddTask.test.tsx`, all 49 existing cases**, in
  particular F1 (the group precedes the undo bar and the `<ul>`), F3 (the
  collapsed Next form is title + submit + `More…` and nothing else), F6 (a date
  input inside the collapsed group on Scheduled, seeded to today), F7 (the two
  restricted When modes), F8 (no defer field), F14, F18 (one value, two
  editors), F21 (the cleared-date rejection), F32/F33 (tab switching) and F36
  (Enter semantics). **If any of these needs an edit, the change went beyond
  layout — stop and report it.**
- **Every other web suite**, entire: `engage/` (the six other files),
  `dates/`, `item/`, `clarify/`, `project/`, `inbox/`, `more/`, `db/`,
  `sync/`, `keys.test.ts`, `GlobalKeys.test.tsx`, `App.test.tsx`,
  `theme.test.ts`.
- **`go test ./...`**, entire — including both convergence suites (the
  lost-tombstone block and two-devices-complete-the-same-recurring-task). M16
  touches no Go file and no wire field; they are listed because the gate runs
  them, not because anything here could move them.

### 6.3 Existing tests that change

| # | Test(s) | Change |
| --- | --- | --- |
| X1 | `theme.test.ts`'s class scans (`text-gray-400` ban, no `dark:` variant) | **Verify unmodified.** The new classes are `min-h-[2.75rem]`, `w-full`, `max-w-[14rem]`, `space-y-2`, `justify-between` — no colour, no variant |
| X2 | `bothRowsUseTheSharedRowLayout`, `undoBarImportsOnlyReact`, `screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`, `validateIsSmallEnoughForTheCapturePath` | **Verify unmodified.** No import moves and no row constant is touched |
| X3 | Any test asserting the submit button by **visible text** rather than role+name | **Verified: none exists.** Grepped `engage/*.test.tsx` — every submit query is `getByRole('button', { name: 'Add to <Tab>' })`. Recorded so the reviewer does not re-grep |

**Count.** Y1–Y9 (9 new cases, all in one existing file), X1–X3 (verify
unmodified), M-40 rewritten. No new test file, no Go case, no fixture.

---

## 7. Manual verification — **M-40, rewritten in place**

M-40 is M15's "add form's footprint" check. It **was never run**, and its FAIL
list cannot be run as written:

- *"any control in the form under 44px"* — the title input is 42 px on every
  tab and the `More…` link is 16 px, so one reading fails every tab for reasons
  unrelated to this bug, and another silently excuses everything;
- *"the title input under 16px (Android zooms)"* is a **font-size** rule, and
  M-40 has **no width floor for the title input at all** — which is exactly why
  a 30.72 px-wide field passed design review.

Because it has no recorded result, it is replaced in place rather than
superseded by a new number. **The rewritten M-40:**

> **M-40 — The add form's geometry (M16): headless Chromium, then the phone by
> eye.** M-25/M-30/M-33/M-36's harness and font, run against the real `gtdd`
> binary on a fresh database (M-33's method), at **360 / 390 / 412 px**, with
> **320 px and 768 px recorded, not blocking**. Each of the four Engage tabs,
> collapsed and with `More…` open.
>
> **Record** per tab and width: the number of rendered lines in the collapsed
> form; the title input's width and its share of the form's inner content width;
> the date input's width (Scheduled); the submit button's width; every control's
> height; the form's height collapsed and expanded; and how many rows remain
> visible at 360×640.
>
> **FAIL** on any of:
> 1. sideways overflow (`documentElement.scrollWidth > innerWidth`, or
>    `innerWidth` ≠ the device width);
> 2. the title input narrower than **50 % of the form's inner content width, or
>    narrower than 150 px**, on any tab at 360/390/412;
> 3. more than **one** rendered line in the collapsed form on Next, Waiting or
>    Someday, or more or fewer than **two** on Scheduled, at any width from 360
>    to 768 px;
> 4. the title input, the date input or the submit button measuring under
>    **44 px** tall;
> 5. the title input's computed `font-size` under **16 px**;
> 6. the Scheduled date input narrower than **137 px** at 360 px or wider (below
>    that its year clips — measured);
> 7. the date input or the submit button sharing a rendered line with the title
>    input on Scheduled;
> 8. the form rendering below the undo bar or below the list, or outside the
>    group's border;
> 9. **any M-25, M-30, M-33 or M-36 FAIL line on any row** — `ActionList.tsx` is
>    byte-unchanged, so no row element may move by more than 0.5 px.
>
> **WARN** (record, do not block): at 320 px the Scheduled date input measures
> about 115 px and clips its year — below this project's 360 px floor; the
> `More…` disclosure is a 16 px text link, the app-wide micro-link pattern,
> deliberately out of M16's scope.
>
> **Expected** (DejaVu Sans in the harness; Roboto is narrower, so the phone has
> **more** margin, never less): one line on Next/Waiting/Someday with the title
> at 195.3 / 175.4 / 162.5 px at 360, 225.3 / 205.4 / 192.5 at 390, 247.3 /
> 227.4 / 214.5 at 412; two lines on Scheduled with the title at the full
> 310 / 340 / 362 px and the date at 154.7 / 184.7 / 206.7 px; every control
> 44 px tall; form height 89 px on the single-row tabs and 141 px on Scheduled
> at every width.

**M-38 and M-39 stand unchanged** (they are behaviour checks and no behaviour
changes) with one addition to M-39's phone pass: *on Scheduled the title field
is a full-width row of its own, with the date and the Add button on the line
below.*

---

## 8. Build, commits, DOX closeout

**Build:** `make build-web`, then `git add web/dist` (never `git add -u`).
`VERSION` becomes **1.9.1**. `make test` is the gate.

**Commit plan** — GPG-signed, each green on its own:

1. `fix(ui): give the Engage add form a declared layout` — `AddTask.tsx`; Y1–Y9,
   X1–X3 verification, plus `web/dist`.
2. `chore: VERSION 1.9.1, and M-40 rewritten` — `VERSION`,
   `docs/operations.md`.

**DOX delta** — the architect's closeout, after `make test` is green:

- **`web/src/ui/DOX.md`** — the Engage add-field block: the *"Collapsed is
  `[title] [Add to <Tab>]` everywhere except Scheduled, which also carries the
  date"* line is now **stale** and is replaced by the two-layout rule (one
  declared line on Next/Waiting/Someday; two on Scheduled, title alone on row 1)
  with the reason (a native date input plus a label-sized button cannot share a
  line with a typed field at phone widths) and the numbers' home (this doc §3.3).
  The **row contract** section gains one durable line, because it generalises
  beyond this form: **`min-w-0` belongs on text that may truncate, never on a
  field that must be typed into; a `flex-1` input's floor is its own intrinsic
  width (218 px measured), and removing that floor beside a fixed-width sibling
  is what collapses it to nothing.** Verification lists M-40's new FAIL list.
- **root `DOX.md`** — the "Manual verification" bullet: M-40 is now M16's add-form
  geometry check (and is the check that would have caught this before merge);
  the Status section gains one M16 sentence. The Feature Map's
  *"The GTD loop (client)"* entry needs no file change — `AddTask.tsx` is
  already listed.
- **`web/DOX.md`** — reviewed and expected to be **left unchanged**: it owns the
  write path, the ports and the build, none of which move. State that
  explicitly in the closeout report.
- **Left unchanged, and why:** `internal/*/DOX.md`, `cmd/gtdd/DOX.md`,
  `.gitea/DOX.md`, `.claude/agents/DOX.md` — no file under them changes.

---

## 9. What the implementer must not do

- **Do not touch any file but `AddTask.tsx`**, its test file, `docs/operations.md`,
  `VERSION` and `web/dist`.
- **Do not change any accessible name, label, placeholder, message or id** —
  including the submit button's visible text (§3.2 records why the short-label
  option is deliberately not taken).
- **Do not touch `doSubmit`, `updateAnchorDate`, `whenGen`, the effects, the
  guard or `addTask`.** This milestone writes no data and changes no validation.
- **Do not re-add `flex-wrap`** to the collapsed form, and do not "fix" a width
  by adding a second wrap point.
- **Do not put the title input and the date input in the same flex line** on any
  tab, at any width, under any condition (Y3).
- **Do not assert a width, a height or a line count in vitest.** jsdom does no
  layout; such an assertion passes on the broken markup too (§6).
- **Do not edit an existing test.** Every M15 case must pass as written; a
  failure is a defect in the change, not a test to update.
- **Do not raise `More…` to 44 px** here (§3.4), and do not restyle the group,
  the hint line, the alert or the notice.
- **Do not introduce a breakpoint variant** (`sm:`, `md:`). The fix must hold at
  every width, not at two.

---

## 10. Explicitly cut

- A visible `Add` label with `aria-label="Add to <Tab>"` (§3.2) — the recorded
  remedy if a tab is ever renamed longer, not part of this fix.
- Two rows on Next, Waiting or Someday — measured unnecessary (§2.1), and 52 px
  on the most-used screen is not free.
- A 44 px `More…` target, and any app-wide micro-link sweep (§3.4).
- Responsive breakpoints, a container query, and any JS measurement in the
  component.
- Moving the date behind `More…` (it is what makes the row Scheduled — M15
  §3.3), replacing `input[type=date]`, or adding a visible label beside it.
- Extracting the form's class strings into a shared module — `rowLayout.ts`
  exists because two screens share a row; one call site does not need one.
- Any change to `addTask`, `queries.ts`, `engageTab`, the undo bar, the row, or
  the sync protocol.

---

## 11. Summary for the approval gate

**What M16 does.** On the Scheduled tab the add form becomes two rows: the task
name gets a full-width line of its own, and the date and the `Add to Scheduled`
button share the line below it. The title field goes from **30.72 px** (one
clipped character, at 412 px — your phone) or 134 px (at 360 px) to the **full
width of the form** at every size. Next, Waiting and Someday are unchanged: they
were measured and they are fine (162–247 px of title at 360 px). Every field
also gets a proper 44 px height — the title input was 42 px on all four tabs.

**What it costs.** On Scheduled the form is 52 px taller than it is today, and
only on screens wider than ~392 px; at 360 px it costs nothing, because the form
was already wrapping to two lines there — just into the awkward arrangement you
saw.

**What it does not do.** No behaviour, validation, data or sync change; no
renamed control; no copy change; no new file; no Go, schema or wire change. The
rows, the filters, the row menu and the undo bar are untouched.

**How it is verified.** Nine new structural tests pin the layout the component
*declares* (a title input can never again be a flex sibling of the date input),
and the rewritten **M-40** measures the real thing in headless Chromium at
360/390/412 px — with a title-width floor, a line-count rule and a date-width
floor that the old M-40 did not have, which is why this bug reached you.

**Ships as `VERSION` 1.9.1** on branch `m16-add-form-two-rows`, off `main` at
v1.9.0 (`1bed773`).
