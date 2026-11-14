# M21: make an Engage task a project

Status: **approved 2026-11-14** (plan mode; the user reviewed the design and the
named test list before implementation). `VERSION` 1.14.0. **Client-only:** no
`mutate.ts` change, no schema change, no wire change.

## 1. Why

A task on Engage sometimes turns out to be bigger than one action. The only way
to turn it into a project was to retype it under Projects and delete the task.
Clarify already had the step (Actionable → Project, M20), but only for inbox
items. The user asked to run the task *"as if it's coming from the inbox"* and
pick Actionable → Project, with Back returning to the list unchanged and asking
first if anything would be discarded.

## 2. Behaviour

| Scenario | Result |
| --- | --- |
| `⋯` on any Engage row (any tab) | The menu ends with **Make it a project…**. |
| Make it a project… on "Renew passport" with a note | `/engage/project/<id>?<filters>` opens the M20 form. Title = Outcome = the task title, Description = the note. The first action is empty and focused. |
| The task had contexts, a defer, a When or a who | None of them are carried over (the same as Clarify). |
| Create | One `createProject(draft, { sourceItemId })`. The task goes to trash, the project and its action carry `source_item_id`, and the entry is replaced with `/projects/<id>`. Back from the project goes to Engage. |
| Create with a blank first action | The project is created stalled. |
| Back with nothing changed | Returns to the same Engage tab and filters, with no dialog and no write. |
| Back, Android back, the tab bar or a g-chord after an edit | `DiscardDialog` asks first (`useLeaveGuard`). Keep stays with the text intact; Discard leaves with no write. |
| Cold deep link, then Back | Replaces itself with `/engage?<filters>`. |
| The task is completed elsewhere while the step is open | "This task was changed elsewhere…" with a Back button. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | The entry point is the row's `⋯` menu, not the task editor. | The user chose it. It sits next to the other "this is really a different kind of thing" moves. |
| D2 | The seed matches Clarify's `p` exactly. | The user chose it: *"as if it's coming from the inbox"*. |
| D3 | A full-screen route under Engage, not a panel in the list. | The form is long, and the leave guard needs a route of its own (the M18 and M20 precedent). |
| D4 | Dirty means *differs from the seed* here (`NewProjectForm`'s `dirtyFrom: 'initial'`). `/projects/new` keeps `'empty'`. | Back discards nothing when nothing was changed. On `/projects/new`, a carried title is the user's typing; here, the seed is the task as it already is. |
| D5 | Create lands on the new project's page. | The user chose it. You just made a project, and the next thing to do is add its actions. |
| D6 | It is allowed for a task that is already in a project. | The user chose it. Projects don't nest, so the new project stands alone. |
| D7 | A `creating` flag suppresses the "changed elsewhere" view. | Our own Create trashes the task before the navigation happens. |

## 4. Accepted costs

- **No undo bar.** Engage's undo is local to the screen, and Create leaves the
  screen. Delete project on the project page removes the project, but it does
  not restore the trashed task.
- **A repeating task's series ends**, because the source is trashed. Clarify's
  trash does the same.
- **The old project loses the action**, and it may show as stalled.

## 5. Implementation

- `routes.ts`: Route kind `engageToProject`. `/engage/project/<id>` is parsed
  before `/engage/item/`. `engageProjectPath`.
- `ui/engage/TaskToProjectScreen.tsx`: hosts `NewProjectForm` and reuses
  `isEditable`, `Gone` and `leaveEditor` from `ui/item/ItemEditScreen.tsx`.
- `ui/project/NewProjectForm.tsx`: the `dirtyFrom` prop.
- `ui/engage/ActionList.tsx`: the menu entry.
- Wiring in `App.tsx`, `keys.ts` (`engageToProject: []`), `ShortcutHelp.tsx` and
  `nav/TabBar.tsx` (under Engage).

## 6. Tests

`ui/engage/EngageToProject.test.tsx`:

- `rowMenuOffersMakeItAProjectOnEveryTab`
- `makeItAProjectSeedsTitleOutcomeAndDescriptionActionBlank`
- `makeItAProjectDropsContextsDatesAndWho`
- `createTrashesTaskAndReplacesWithProjectPage`
- `createWithFirstActionShowsItUnderProjectOnEngage`
- `blankFirstActionCreatesStalledProject`
- `backUntouchedReturnsToSameTabWithoutDialogWritingNothing`
- `backAfterEditAsksToDiscard`
- `tabBarLeaveWithChangesAsks`
- `coldDeepLinkBackReplacesWithEngage`
- `projectActionBecomesStandaloneProjectOldProjectLosesIt`
- `taskChangedElsewhereShowsGone`
- `createDoesNotFlashGone`

Elsewhere:

- `engageProjectRouteParsesIdAndFiltersNotAsItem` (routes)
- `projectsNewStillCountsCarriedTitleAsTyped` (`NewProject.test.tsx`)
- the screen-key map case for `engageToProject` (`keys.test.ts`)
