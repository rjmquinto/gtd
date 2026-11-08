# M20: one new-project form, and a description on projects

Status: **approved 2026-11-08** (plan mode; the user reviewed the design and the
named test list before implementation). `VERSION` 1.13.0. **Not client-only:**
it adds migration `00007` and a wire field.

## 1. Why

The user reported that creating a project had so much friction that they
avoided it:

- **Clarify's Project form filled in the wrong field.** It copied the inbox
  title into *First next action* and used the title again if that was blanked.
  *Outcome* started empty. The user wants the outcome to take the title and to
  write the next action themselves.
- **The first action was a bare title.** It could have no context, description,
  date, defer or waiting-for.
- **The Projects tab created a stalled project from a title** and gave nowhere
  to enter an outcome or a first action.
- **The inbox item's note was lost.** Clarify trashed the source and copied the
  note nowhere. Asked where it should go, the user asked for a **project
  description**: *"I want the objective to be short and actionable, but the note
  can be guiding points for planning next actions."*

**Out of scope, but designed for:** project templates (a later milestone). A
template prefills the title and description and supplies an ordered list of
tasks with contexts but no dates.

## 2. Behaviour

| Scenario | Result |
| --- | --- |
| Clarify → `a` → `p` on "Plan Mom's 70th" with a note | Title = Outcome = the title. Description = the note. Next action is empty and focused. |
| Edit the title in the form | The outcome follows it until the user types in Outcome, then it is theirs. |
| Next action with `@phone` | The action leads the project and shows on Engage Next under `@phone`. |
| Next action, *On a date* next week | It shows on Scheduled on that date (M14). |
| Next action with a defer | It sits at the bottom of Next until then (M17). |
| Next action set to Waiting, who: DFA | It shows on Waiting. **The project is stalled** (M7, unchanged). |
| Next action left blank | The project is created stalled. |
| Projects tab: type a title, `+ New project` | `/projects/new?title=…` opens the full form. Create replaces the entry with `/projects/<id>`. Leaving with anything typed asks first. |
| `u` after a Clarify create | The project, its action and the action's links are tombstoned, and the item returns with its note. |
| Project page | A Description textarea under Outcome, saved on blur. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | The next action is **optional**. | It matches the Projects tab's old behaviour, and "I don't know yet" is real. The stalled section is the reminder. |
| D2 | The label stays **Outcome**. | The user chose to keep the GTD term. |
| D3 | The item's note goes to a **new project column**, `note`. | The user asked for it. The outcome stays short; the description holds planning notes. |
| D4 | One component, `NewProjectForm`, serves both entry points. | One set of rules, and the template milestone will seed one form. |
| D5 | `ProjectDraft.actions` is an **ordered list**, and the form edits `[0]` only. | Templates will add tasks without changing the write. `sort_key` 1…N puts the first task in the lead. |
| D6 | `taskOps` is **extracted** from `addTask` and used by both. | One copy of the title capture, status, who, When, defer and context rules. |
| D7 | `role="group"`, not `<form>`. Enter creates from the two title fields and the outcome only. | Enter in ContextPicker's filter must not submit (the AddTask precedent). |
| D8 | The project title, outcome and description use a visible caption, not a wrapping `<label>`. | A wrapping "Title" label would also name the input "Title" and collide with Clarify's own fields. Each input has its own `aria-label`. |
| D9 | Waiting stays stalled. | The user can redirect this; it would be a separate change to `IsStalled` on both sides. |
| D10 | Decompose's project piece and the project page's `AddAction` are unchanged. | Out of scope. |

## 4. Implementation notes

- **Migration `00007`** is `ADD COLUMN note TEXT NOT NULL DEFAULT ''`, with no
  CHECK and no index. `ValidateProject(title, outcome, note)` bounds it like an
  item note. `note` follows `outcome` in every hand-written column list.
- **Dexie `version(6)`** keeps `.stores()` byte-identical (pinned from the
  source) and backfills `note: ''` on projects only. Readers use
  `project.note ?? ''` for rows pulled from a pre-M20 server.
- **The cost of a stale client:** a pre-M20 client that pushes a project row
  omits the key, and the description is wiped. The fix is the runbook's
  relaunch step, and `TestConvergeAStaleClientWipesProjectNote` pins the cost.
- `createProject(d, { sourceItemId })` runs every validation before its single
  `applyLocal`. It returns `spawned` (project, actions, links) as the Clarify
  undo entry. The source is never in `spawned`. `clarifyToProject` is gone.
- `/projects/new` is matched before `/projects/<id>`. `TabBar` lights Projects
  for it, and `KEYMAP.screen.newProject` is `[]`.
- **A pre-existing flake was found during the repeat runs:**
  `organizeHeadingShowsTheFlushedTitle` fails in isolation, and fails
  occasionally in the full file, on the pre-M20 code as well. It is in M12's
  Organize heading, which M20 does not touch. It is recorded here and not fixed.

## 5. Tests

**Go:** `TestMigration00007AddsProjectNoteDefaultEmpty`,
`TestProjectStoreRoundTripsNote`, `TestApplyProjectCarriesNote`,
`TestApplyAcceptsAProjectRowWithNoNoteKey`,
`TestApplyRejectsAnOverlongProjectNote`, `TestProjectNoteRoundTripsThroughRest`,
`TestProjectNoteOverlongIs422`, `TestConvergeAStaleClientWipesProjectNote`, and
three `textFixture` rows (`projectNote*`, 40 → 43) on both sides.

**Client db:** `schemaV6BackfillsProjectNoteOnly`, `v6StoresIsByteIdenticalToV5`,
`createProjectWritesProjectAndActionsInOneTransaction`,
`createProjectOrdersActionsBySortKey`,
`createProjectSkipsBlankActionsAndLandsStalled`,
`createProjectCarriesContextsNoteWhenDeferAndWho`,
`createProjectRepeatingActionIsItsOwnSeriesRoot`,
`createProjectDropsTombstonedContext`,
`createProjectThrowsOnBadDateWithZeroWrites`,
`createProjectWithSourceTrashesSourceAndStampsProvenance`,
`undoClarifyTombstonesProjectActionAndLinks`,
`createProjectRejectsAnOverlongNoteWithZeroWrites`,
`addTaskStoresTheNoteAheadOfTheTitleOverflow`. The M4 `clarifyToProject…`
cases now run through a local shim over `createProject`.

**Client UI** (`ui/project/NewProject.test.tsx`):
`clarifyProjectPrefillsTitleAndOutcomeNotNextAction`,
`clarifyProjectSeedsDescriptionFromItemNote`,
`clarifyProjectUsesEditedTitleAndNote`, `outcomeFollowsTitleUntilEdited`,
`clarifyProjectFocusesNextActionField`,
`clarifyProjectWithContextLandsOnEngageNextUnderThatContext`,
`clarifyProjectWaitingShowsOnWaitingAndProjectIsStalled`,
`clarifyProjectDatedActionLandsOnScheduled`,
`clarifyProjectBlankNextActionCreatesStalledProject`,
`clarifyProjectBadDeferShowsErrorAndWritesNothing`,
`clarifyProjectBackReturnsToL2WritingNothing`,
`newProjectFormEnterInContextFilterDoesNotSubmit`,
`projectsNewRouteIsNotParsedAsAnId`, `projectListSubmitOpensNewProjectWithTitle`,
`newProjectScreenCreateNavigatesToProjectReplacing`,
`newProjectScreenLeaveWithChangesAsksToDiscard`,
`newProjectScreenCleanLeaveDoesNotAsk`. Also
`projectDetailEditsDescriptionOnBlur` in `ProjectEdit.test.tsx`. In
`Clarify.test.tsx`, the M4 and M19 project cases now type the next action, and
`projectFormSeedsFromAnL2Edit` asserts the outcome is seeded and the action is
empty.

**Manual:** `docs/operations.md` M-48.
