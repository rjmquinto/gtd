# M18 — A full-screen task editor on Engage

Status: **approved 2026-10-11** (plan mode; the user reviewed the design and the
named test list before implementation). `VERSION` 1.11.0. Client-only.

## 1. Why

On Engage, a task was edited through two small inline panels behind the row's
`⋯` menu: `Edit: title, note, contexts…` and `Dates: defer, when…`. Each panel
had its own Save. The list, the project and the waiting-for person were changed
elsewhere. The user asked for one place to edit a task:

- Tapping a task in Engage opens a screen that shows **all** of its fields. The
  screen scrolls.
- Every field is editable, but saving takes the **check button at the top
  right**.
- A **back button** at the top left returns to the list and discards changes.
- Save is **disabled** while nothing has changed.
- Back with unsaved changes **asks first**.

## 2. Decisions (the user's answers)

| # | Question | Answer |
| --- | --- | --- |
| D1 | Which fields? | **Everything**: title, note, contexts, defer, When (date, time, end, repeat), waiting-for, the list (Next / Waiting / Someday) and the project. |
| D2 | The row's `⋯` menu? | **Keep the quick moves** (Make it a next action, Waiting for…, Someday — they carry undo). Drop its Edit and Dates entries. |
| D3 | The phone's back gesture? | **Acts like the arrow**, warning included. So the editor has its own URL. |
| D4 | Project rows? | **Engage only** for now. Project rows keep their inline panels. |

## 3. Behaviour

### 3.1 Opening

The row's main column (the title line and the meta line) becomes one
`<button aria-label="Edit <title>">`. The checkbox and `⋯` stay separate
controls. Tapping the button only **navigates**; it writes nothing.

This reverses a recorded rejection in `web/src/ui/DOX.md` ("tap the title, open
an editor"). The row contract exists because a full-width title button once
completed tasks. A tap that opens a screen cannot complete or remove anything,
so the contract's danger does not come back. The title `<span>` inside the
button is still a plain span, and the project view's title stays inert (D4).

### 3.2 URL and history

The editor lives at `/engage/item/<id>?list=…&ctx=…&untagged=…`. It carries the
list's filters, so leaving lands on the same tab.

- The list opens the editor with `navigate(path, { state: { fromList: true } })`.
- Leaving **pops** that entry (`history.back()`), so no second list entry stacks
  up behind it.
- A cold deep link (a reload, a bookmark) has no `fromList` state. Leaving
  replaces it with the list (`navigate(list, { replace: true })`).
- The Go SPA fallback and the service worker's `navigateFallback` already serve
  `index.html` for any extensionless path, so no server change is needed.

### 3.3 Layout

- A sticky header has three parts:
  - Back on the left: a blue arrow, a 44 px target, labelled "Back to list".
  - "Edit task" in the middle.
  - Save on the right: a green check, a 44 px target, labelled "Save". While
    nothing has changed it is grey and `disabled`.
- Errors appear under the header in a `role="alert"`.
- The fields follow, in this order:
  1. **Title**, a text input.
  2. **Note**, a textarea.
  3. **List**, a three-way radio group (Next / Waiting / Someday) over
     `status`. Scheduled is not a choice: it follows from the When date (M14).
     When a date is set and the list is not Waiting, a hint says "It has a
     date, so it shows under Scheduled."
  4. **Waiting for**, shown only when the list is Waiting. It is prefilled from
     `delegated_to`, which is provenance and is never cleared.
  5. **Project**, a select: "No project" plus the active projects. If the task's
     current project is no longer active, it is offered too, so opening the
     editor never moves the task silently.
  6. **Contexts**, the shared `ContextPicker`.
  7. **Defer until**, the shared `DateField`.
  8. **When**, the shared `WhenFields`.
- The editor does not autofocus, so the phone's keyboard does not open by
  itself. It has no `<form>`, so **Enter never saves**: Enter in the note is a
  newline, and Enter in the context filter does nothing.

### 3.4 Dirty

The seeds are taken **once, at mount** (M11's E9 precedent). A pull that lands
mid-edit therefore cannot clobber what the user is typing.

- Dirty is a **comparison** against those seeds, not a "touched" flag. Editing a
  field back to its seed value makes the screen clean again.
- Contexts use `InlineItemEditor`'s touched-intent map. A chip counts as a
  change only where the intent differs from the **live** link.
- When is compared with `sameWhen`, because `WhenFields` re-emits its seeded
  value on mount.
- Waiting-for counts only while the list is Waiting.

### 3.5 Save

Save runs these steps in order:

1. The `deferError` guard. A defer date of today or earlier that the user
   changed gets an inline alert and is not written.
2. **One** `mutate.saveItem(id, changes)` with only the fields that differ from
   their seeds.
3. Release the leave guard and return to the list.

On any throw (a blank or over-long title, a failed transaction) the message
renders in the alert, and every field keeps its value.

There is **no undo**. Saving is an explicit, confirmed action, the same as the
inline panels' Save always was.

### 3.6 Leaving

All of these hit the same check: the Back arrow, `Esc` (when no field has
focus), Android's back gesture, a tab-bar tap and a `g`-chord.

- With no unsaved changes, leaving is immediate.
- With unsaved changes, the user gets `DiscardDialog`: "Discard your changes?",
  with **Keep editing** (focused by default, and what `Esc` picks) and
  **Discard**.
- A reload with unsaved changes gets the browser's own `beforeunload` prompt.

The mechanism is a **leave guard** in `web/src/nav.ts`:

- `useLeaveGuard(active, onBlocked)` holds a module-level guard while `active`.
  It returns `release()`, which drops the guard synchronously.
- While the guard is held, `navigate()` calls `onBlocked(proceed)` instead of
  navigating. `proceed` releases the guard and performs the original
  navigation.
- A `popstate` cannot be cancelled. `useRoute`'s handler therefore **undoes**
  it: it pushes the guarded URL and state back before re-parsing the location,
  then calls `onBlocked(proceed)`, where `proceed` releases the guard and calls
  `history.back()`. If several `useRoute` instances see the same event, only
  the first may push the URL back.

### 3.7 A task that is gone

If the row is tombstoned, completed, or moved to a status the editor does not
edit while the editor is open (from another device, say), the editor shows
"This task was changed elsewhere and can't be edited here." with Back only, and
Back does not ask. An unknown id in the URL shows the same thing.

### 3.8 Keys

The editor replaces the Engage screen, so Engage's `j`, `k`, `Enter`, `a` and
`1`–`9` are not mounted. `KEYMAP.screen.engageItem` has one entry, `Esc`
(back). While a field has focus the global layer's `Esc` blurs it first, so
leaving takes a second `Esc`.

### 3.9 The row menu

`⋯` keeps Make it a next action, Waiting for… and Someday, each with its undo.
The `'dates'` and `'edit'` panel kinds are gone from `ActionList`. So is M11's
checkbox-disabled-while-editing rule (§2.12): no Engage row holds unsaved text
any more.

## 4. Implementation

| Area | Change |
| --- | --- |
| `web/src/routes.ts` | Route `{ kind: 'engageItem'; id; filters }` and `engageItemPath(id, filters)`. |
| `web/src/nav.ts` | `navigate` gains `state`; `useLeaveGuard`; `useRoute`'s `popstate` handler runs `interceptPop` first. |
| `web/src/App.tsx` | A lazy `ItemEditScreen` for `engageItem`. |
| `web/src/ui/nav/TabBar.tsx`, `ui/keys.ts`, `ui/ShortcutHelp.tsx` | The Engage tab stays highlighted on `engageItem`; the editor's `Esc` entry; its help title. |
| `web/src/db/mutate.ts` | `saveItem(id, ItemSave)`, one `applyLocal`. `setWhen`'s rules are moved into the private `whenSet`, and `editItem`'s link logic into `checkContextChange` + `contextOps`. Both entry points now call those helpers, so `saveItem` shares the rules instead of copying them. |
| `web/src/db/queries.ts` | `liveItem(id)`, `activeProjects()`, `liveProject(id)`. |
| `web/src/ui/item/ItemEditScreen.tsx`, `DiscardDialog.tsx` | The screen and its confirm (new). |
| `web/src/ui/engage/ActionList.tsx` | The Edit button; the menu's Edit and Dates entries removed. |
| `web/src/test/engageHarness.tsx`, `EngageScreens.tsx` | The test harness: the list and the editor, routed the way App routes them. |

The `occurrence_date:` writer scan (`mutateExportsNoSetRecurrence`) now bounds
`whenSet` instead of `setWhen`. `saveItem` writes the When fields only by
merging `whenSet`'s result, so it adds no writer.

## 5. Tests (named)

**`web/src/ui/item/ItemEditScreen.test.tsx`**

- E1 `tappingATitleOpensTheEditorAtItsUrl`
- E2 `editorShowsEveryField`, plus `waitingRowShowsItsPerson`
- E3 `saveIsDisabledUntilSomethingChanges`
- E4 `revertingAnEditDisablesSaveAgain` (text, a context chip, When, the list)
- E5 `saveWritesOnceAndReturnsToTheList`
- E6 `saveWritesOnlyChangedFields`
- E7 `pullDoesNotClobberTyping`
- E8 `backWithNoChangesLeavesImmediately`
- E9 `backWithChangesAsksFirst`
- E10 `hardwareBackWithChangesAsksFirst`
- E11 `tabBarNavigationWithChangesAsksFirst`
- E12 `escapeActsAsBack`
- E13 `invalidSaveKeepsTheScreenOpen`
- E14 `itemGoneShowsNoticeAndBackDoesNotWarn`, plus `unknownIdShowsTheNotice`
- E15 `coldDeepLinkBackReplacesToTheList`
- E16 `waitingForFieldFollowsTheListChoice`
- E17 `settingAWhenDateMovesTheRowToScheduled`

**`web/src/db/mutate.test.ts`**

- S1 `saveItemIsOneTransaction`
- S2 `saveItemNoChangeWritesNothing`
- S3 `saveItemValidatesBeforeWriting`: a blank title, a bad rrule, minutes out
  of range, a bare-date occurrence, a bad defer, an id in both add and remove,
  an over-long who, an illegal transition and a missing item. Each one makes
  zero writes and opens no transaction.
- S4 `saveItemProjectChangeAppendsSortKey`
- S5 `saveItemRepeatDefaultsSeriesId`
- S6: the existing `setWhen` and `editItem` suites, unchanged and green after
  the helpers were extracted.

**`web/src/routes.test.ts` / `web/src/nav.test.ts` / `web/src/ui/keys.test.ts`**

- R1 `parsesEngageItemRoute`
- R2 `engageItemPathRoundTrips`
- G1 `guardBlocksNavigate`
- G2 `guardRestoresOnPopstate`
- G3 `proceedClearsGuardAndNavigates`
- G4 `inactiveGuardIsTransparent`
- `engageItemBindsOnlyEscape`

**Ported, not dropped.** Every Engage case that opened the Edit or Dates panel
now opens the editor, and keeps its assertion:

- `EngageEdit`
- `EngageDates`
- `EngageMembership`
- `EngageStatusMoves`
- `Engage`
- `EngageAddTask`
- `EngageRowMenu`

A few cases tested the inline panel's own mechanics, which a screen cannot have.
They were **retired**, each with a note in its file:

- one panel open at a time;
- the checkbox disabled while editing;
- a panel not reopening on a returning row;
- Enter in the title saving;
- the dates panel's sticky task-name heading. That heading stays on the project
  view's panel.

The project suites (`ProjectEdit`, `ProjectDates`) are untouched and green.

**Discrimination, checked by mutation.**

- With `interceptPop` disabled, E10 and G2 fail.
- With contexts removed from the dirty check, E4 fails.

**Repeat runs.**

- `ItemEditScreen.test.tsx` + `nav.test.ts`: 25/25 green.
- The five ported Engage suites: 15/15 green.

## 6. Manual checks

These are in `docs/operations.md`:

- **M-45**: the editor and Android back on the phone.
- **M-46**: the editor's geometry: sticky header, 44 px targets, 16 px fields
  and no sideways overflow at 360/390/412 px.

## 7. Cut

- Moving the project view's rows to the editor. This is a later milestone, D4.
- Undo for an editor save.
- Autosave, and Enter saving from a field.
- A complete or delete control inside the editor. Completion stays the row's
  checkbox.
- `window.confirm` for the discard prompt.
- Scheduled as a List choice.
- Any second way to refuse a navigation besides `useLeaveGuard`.
