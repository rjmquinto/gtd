# M22: several actions on a new project

Status: **approved 2026-11-14** (plan mode; the user reviewed the design and the
named test list before implementation). `VERSION` 1.15.0. **Client-only:** no
`mutate.ts` change, no schema change, no wire change.

## 1. Why

*"As I think of whether the item is actionable or not (and decide that it's a
project), I already get a gist of the tasks needed for it."* The new-project
form had room for one action. Every other task meant opening the project
afterwards and adding them one at a time, and by then the gist was gone.

The write already took a list: `createProject(ProjectDraft)` writes every
action in `actions`, in order, in one transaction, with `sort_key` 1…N, and it
skips blank titles (M20 built it that way for templates). Only the form was
missing.

## 2. Behaviour

`NewProjectForm` is shared, so all of this applies to Clarify's `p`,
`/projects/new` and Engage's *Make it a project…*.

| Scenario | Result |
| --- | --- |
| The form opens | Under **Next action (optional)**, which is unchanged, there is an **Other actions** section holding an *Add another action…* field. |
| Type "Draft guest list", Enter | The line joins the list above the field. The field clears and keeps the focus. |
| Enter on the empty *Add another action…* field | Creates the project. A typed list ends with one more Enter. |
| Paste text with several lines into it | One action per non-blank line. |
| Edit a listed action | It is an ordinary input. Enter in it moves the focus to *Add another action…*. |
| **Remove** on a listed action | Only that row goes. |
| Create with text still in *Add another action…* | That text is kept as the last action. |
| "Plan Sam's birthday" → `p`, first action "Call Ana about venue" @phone, others "Draft guest list" and "Book caterer" | Engage → Next shows *Call Ana* under @phone. The project page shows it as the next action, with the other two under **Other actions**, in order. They are Next actions with no context or dates. Clarify's undo removes all of it. |
| Only other actions, first action blank | The project is **not** stalled: the first of them leads (the next action is structural, M4). |
| First action Waiting, plus other actions | The first Next among the others leads, so the project is not stalled. |
| Clarify's Back, a tab switch or a g-chord after a change | `DiscardDialog` asks first. Keep returns to the form intact. Before M22, Clarify's Back dropped the draft silently. |
| Clarify's Back with nothing changed | Returns to level 2 at once, as before. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | One line at a time, with Enter to add, not a multi-line box. | The user chose it. Enter can then still create, and each row can be removed on its own. Paste still covers a brain dump. |
| D2 | The other actions are titles only, all `next_action`. | The user chose it: the form holds *a gist*. It matches the project page's *Add an action…*. The first action keeps every field. |
| D3 | Enter on the empty field creates the project. | It keeps M20's "Enter creates" for keyboard use without making Enter ambiguous while a list is being typed. |
| D4 | Pending text in the add field is kept on Create. | Typed text is never silently dropped. |
| D5 | Clarify's Project step gets the leave guard, and measures dirty from the seed (`dirtyFrom="initial"`). | The user chose it. A whole list is too much to lose to a stray Back. An untouched step still leaves at once, the same as M21's door. |

## 4. Accepted costs

- No reordering before Create. Promote on the project page does it afterwards.
- No context, dates or Waiting on the other actions until they are edited on
  the project page.

## 5. Implementation

- `ui/project/NewProjectForm.tsx`: the Other actions section (rows with stable
  keys, Remove, the add field's Enter and paste). `create()` appends the
  others. `dirty` counts them.
- `ui/clarify/Clarify.tsx`: `dirtyFrom="initial"` and `onDirty` on the Project
  step, plus `useLeaveGuard` and `DiscardDialog`, following M21's
  `TaskToProjectScreen`.

## 6. Tests

`ui/project/NewProject.test.tsx`, `describe('M22 …')`:

- `otherActionsEnterAddsAndKeepsFocus`
- `otherActionsEnterOnEmptyCreates`
- `otherActionsPasteSplitsLines`
- `otherActionsRemoveDropsTheRightRow`
- `otherActionsEditInPlace`
- `clarifyProjectWithOthersWritesThemInOrder`
- `pendingAddTextIsKeptOnCreate`
- `onlyOthersFilledFirstOneLeadsNotStalled`
- `waitingFirstPlusOthersIsNotStalled`
- `clarifyUndoRemovesProjectAndAllActions`
- `clarifyBackWithOthersAsksDiscard`
- `clarifyBackUntouchedDoesNotAsk`
- `clarifyTabSwitchWithChangesAsks`
- `projectsNewOthersMakeItDirty`

In `ui/engage/EngageToProject.test.tsx`:

- `engageMakeProjectWithOthersWritesThem`
