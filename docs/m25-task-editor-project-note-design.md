# M25: the task editor shows its project read-only and edits its description

Status: **approved 2026-11-19** (plan mode). `VERSION` 1.19.0. No migration, no
wire-format change, no Dexie version, no Go change, no port pair.

## 1. Why

The task editor (M18) had a **Project** picker that moved a task between
projects. The user didn't need it. What they wanted instead was the project's
description (`projects.note`, M20) in the task editor, so context carries from
one action to the next. In project "Make a shelf", the task "Record
measurements" writes the numbers into the project description, and "Cut wood
to dimension" then shows them.

## 2. Behaviour

| Scenario | Result |
| --- | --- |
| Task in a live project | The block after **Note** shows the project's title as plain text (live) and a **Project description** textarea, seeded with `project.note`. A hint reads "Shared by every task in this project." |
| Task with no project | The block shows "No project" and has no description field. You file a task with Clarify or *Make it a project…*. |
| Editing the description | Staged like any field. It counts toward dirty, reverting it by hand makes the screen clean, and leaving asks first. |
| Save | One `saveItem` and one transaction: the item op (if any), then `{ kind: 'project', set: { note } }`, then the link ops. A description equal to the stored value is dropped. |
| Pull mid-edit | Seeds are taken once at mount, so typing survives. The title text follows the live row. |
| Over-long description | `checkProjectText` throws, the alert shows, and nothing is written. |

## 3. Implementation

- **`web/src/db/mutate.ts`:** `ItemSave.projectNote`. `saveItem` validates it
  with `checkProjectText` before the transaction, needs the task's current
  project to be live, and pushes the project op into the same `ops`.
  `ItemSave.projectId` stays, although the editor no longer sends it.
- **`web/src/ui/item/ItemEditScreen.tsx`:** the wrapper loads the item and its
  live project in one `useLiveQuery`. `Editor` takes `project` and seeds
  `projectNote`. The `<select>`, `activeProjects` and the "keep the inactive
  project selectable" fallback are gone.

## 4. Tests

- `db/mutate.test.ts`: `saveItemWritesProjectNoteInTheSameTransaction`,
  `saveItemProjectNoteOnlyWritesNoItemOp`, `saveItemDropsAnUnchangedProjectNote`,
  `saveItemProjectNoteWithoutAProjectThrowsAndWritesNothing` (no project, and
  a tombstoned project), `saveItemOverlongProjectNoteThrowsAndWritesNothing`.
- `ui/item/ItemEditScreen.test.tsx`: `editorShowsEveryField` (updated),
  `saveWritesOnceAndReturnsToTheList` (it no longer picks a project),
  `projectIsReadOnly`, `noProjectShowsNoDescriptionField`,
  `editingProjectDescriptionEnablesSaveAndRevertingDisablesIt`,
  `saveWritesProjectDescriptionAndReturnsToTheList`,
  `projectDescriptionPullDoesNotClobberTyping`,
  `projectDescriptionChangeAsksBeforeLeaving`.
