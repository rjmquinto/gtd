# M23: project templates

Status: **approved 2026-11-18** (plan mode; the user chose synced storage, a
title + kind + contexts per action, and a Templates screen in More).
`VERSION` 1.17.0. **Not client-only:** a new synced kind, a migration, a
seventh port pair, and a Dexie version.

## 1. Why

*"I want now to create project templates, which makes it easier for me to
start up projects of the same type."* A work reimbursement is always *Scan
receipts → Wait for transaction interface → File in system → Submit physical
documents*. Until now each one was retyped into the new-project form.

M20 built the write for this: `createProject(ProjectDraft)` takes an ordered
action list and writes it with `sort_key` 1…N. What was missing was a place
to keep templates, a screen to set them up, and a way to pick one.

## 2. Behaviour

| Scenario | Result |
| --- | --- |
| More | A **Project templates** section says how many are saved and opens `/templates`. |
| `/templates` | Templates by name, each with its action count and an **Edit** button. **New template** opens `/templates/new`. |
| The editor | Name, an optional outcome and description, and an ordered list of actions. Each action has a title, Next/Waiting (Waiting shows *who*), contexts, ↑ ↓ and ×. *Add an action…* takes one per Enter, or one per line of a paste. |
| Save | One write of the whole template, then back to the list. A blank name is an error, and nothing is written. Text left in the add field is kept as the last action. |
| Back with changes | `DiscardDialog` asks first. A tab switch, a g-chord or Android's back gesture asks too (the leave guard). |
| Delete template | A two-step confirm, then a tombstone. Projects already started from the template are not affected. |
| Opening a deleted template | "This template was deleted." |
| The new-project form, with templates | A **Start from template** row: *None* plus each template. All three doors show it: Clarify's `p`, `/projects/new` and Engage's *Make it a project…*. |
| No templates | No row. The form is as M22 left it. |
| Pick *Work reimbursement* on "Reimburse Logitech mouse" (note "₱2,450, Lazada") | The title stays. The first action becomes *Scan receipts*. The other actions are the rest, in order, and each row shows `waiting · Finance` or its context names. The description becomes the item's note, a blank line, then the template's description. |
| A template with an outcome | The outcome is copied (and stops following the title). |
| An empty title (`/projects/new`) | The template's name fills the title (and the outcome, while it follows). |
| Pick after editing the actions | *"Replace the actions you typed?"* asks first: **Replace** or **Keep mine**. |
| Switch templates, or pick *None*, without editing | No question. The previous template's title, outcome and note are undone, but only the fields the user has not edited since. *None* restores the seed actions. |
| Create | The actions are written in order, with their kind, who and contexts. A Waiting first action follows M7/M22: the first Next action leads. |
| A context the template names was deleted | It is dropped when the template is applied, so Create never fails on it. |
| Clarify's undo after Create | Removes the project, every action and every context link (the `spawned` list). |
| Apply, then edit the template | The project is unchanged. A template is copied when it is applied. |

## 3. Decisions

| # | Decision | Why |
| --- | --- | --- |
| D1 | Templates **sync** as a fifth kind, `project_template`. | The user chose it. A template set up on desktop is there on the phone, and it is in the server backup. |
| D2 | One row per template; its actions are a JSON array in `actions`. | The whole template is one LWW unit, so two devices editing it never half-merge a list. One kind, not two. |
| D3 | The server keeps `actions` verbatim and parses it **per row in `validateChange`**. The wire carries it as `json.RawMessage`. | A malformed list is that row's `invalid`. Decoding it into a struct would make a bad element a **400 for the whole batch** (stall mechanism 2). |
| D4 | No CHECK and no REFERENCES on the table. Context ids are soft references. | The `series_id` precedent: a dangling id must never be `missing_parent`. With no length CHECK on `name`, no `storableText` gate is needed. |
| D5 | Each action carries a title, Next/Waiting with who, and contexts. No dates. | The user chose it. M20 had already planned *"contexts but no dates"*. A template is a kind of project, not a particular one. |
| D6 | The picker lives inside `NewProjectForm`. | One form, three doors (M20 D4). |
| D7 | Applying replaces the actions only. The title stays, unless it is blank. | The inbox item already says which reimbursement this is. |
| D8 | The template's description goes **under** the project's own note. | Clarify seeds the note from the inbox item (M20), and it must not be lost. |
| D9 | The template port is `web/src/domain/template.ts`, not part of `validate.ts`. | `validate.ts` is on the capture path, with zero imports and a 150-line cap. Template checks are never on that path. |
| D10 | The client skips a kind it does not know on pull. | A pre-M23 client would throw on `project_template`, roll back the page and stall its cursor. From M23 on, a newer server's kind is skipped, not fatal. |

## 4. Accepted costs

- **A pre-M23 client stalls on its first pull of a template.** An installed
  PWA running the old shell would throw in `tableFor`. Server and client ship
  as one binary, and a relaunch picks up the new shell. The runbook's
  relaunch step covers it, as it did for M20.
- No *Save as template* from a project or from the form yet.
- No dates or relative defers in a template.
- The Down migration drops every template with the table.

## 5. Implementation

- **Server:** `internal/store/migrations/00008_project_templates.sql`,
  `internal/domain/template.go` (`ProjectTemplate`, `TemplateAction`,
  `ParseTemplateActions`, `ValidateProjectTemplate`),
  `internal/store/templates.go` (columns and scanner), and the new kind in
  `internal/store/sync.go` (the feed, `MaxHLC`, `kindOrder`) and
  `sync_apply.go` (`applyProjectTemplate`, `getForSync`, `validateChange`).
  `internal/api/sync.go` adds `syncProjectTemplateRow`. There is no REST
  endpoint.
- **Client data:** `sync/types.ts` (`WireProjectTemplate`,
  `WireTemplateAction`). `db/schema.ts` v7 adds `project_templates: 'id, live'`
  with no upgrade function, plus `knownKind`. `applyRemote.ts` skips unknown
  kinds. `mutate.ts` adds `saveTemplate` and `deleteTemplate`, and
  `assertStorable` learns a template's 500-scalar name and its `actions`.
  `queries.ts` adds `liveTemplates` and `liveTemplate`.
- **Port pair #7:** `domain/template.ts` ↔ `internal/domain/template.go`,
  against the 24-row `templateFixture` plus the two count bounds (50 actions,
  20 contexts per action).
- **UI:** `ui/templates/` (`TemplateList`, `TemplateEditor`, and the pure
  `applyTemplate.ts`), the template routes in `routes.ts`, `App.tsx`,
  `TabBar`, `keys.ts` and `ShortcutHelp`, the More entry, and the picker in
  `ui/project/NewProjectForm.tsx`.

## 6. Tests

Go:
- `internal/domain/template_test.go`: `TestTemplateFixtureServerAgrees`,
  `TestTemplateCountBounds`, `TestParseTemplateActionsKeepsOrder`,
  `TestValidateProjectTemplateBoundsOutcomeAndNote`.
- `internal/store/templates_test.go`:
  `TestMigration00008CreatesProjectTemplatesAndDownDropsOnlyIt`,
  `TestApplyProjectTemplateStoresActionsVerbatimAndFeedsThem`,
  `TestApplyProjectTemplateIsWholeRowLWW`,
  `TestApplyProjectTemplateTombstoneAndResurrect`,
  `TestApplyRejectsABadTemplatePerRow`,
  `TestApplyTemplateContextIDsAreNotParents`, `TestMaxHLCSeesProjectTemplates`.
- `internal/api/templates_test.go`:
  `TestSyncProjectTemplateRoundTripsWithActionsAsAnArray`,
  `TestPostSyncBadTemplateIsAPerRowInvalid`,
  `TestPostSyncTemplateWithoutActionsIsTheEmptyList`.
- The three index-set tests (`00004`, `00005`, `00006`) now measure at their
  own migration rather than at head, because `00008` adds an index.
  `headSchemaVersion` is 8.

Web:
- `domain/template.test.ts`: `templateFixtureClientAgrees`,
  `templateCountBoundsMatchGo`, `checkTemplateReturnsCanonicalValues`,
  `uuidCheckIsTheCanonicalFormOnly`.
- `db/schema.test.ts`: `v7CarriesV6ForwardAndAddsOnlyProjectTemplates`,
  `v7HasNoUpgradeFunction`, `v7OpenLeavesEveryExistingRowAndTheOutboxAlone`,
  `emptyRowForATemplateHasEveryWireKey`.
- `db/applyRemote.test.ts`: `pulledTemplateIsMirroredWithLive`,
  `pulledTemplateTombstoneIsKeptNotDeleted`,
  `unknownKindIsSkippedAndThePageStillCommits`.
- `ui/templates/Templates.test.tsx`:
  - The form: `pickerHiddenWithNoTemplates`,
    `pickerAppliesTheTemplateKeepingTheTitleAndNote`,
    `clarifyFromTemplateWritesActionsInOrderWithKindsAndContexts`,
    `pickingAfterEditingAsksBeforeReplacing`,
    `switchingTemplatesUntouchedDoesNotAskAndNoneRestoresTheSeed`,
    `emptyTitleTakesTheTemplateName`, `aTitleTypedAfterATemplateSurvivesNone`,
    `switchingTemplatesUndoesTheFirstOnesOutcome`, `templateOutcomeIsCopied`,
    `clarifyUndoRemovesATemplatedProjectAndAllActions`,
    `applyingATemplateNeverWritesTheTemplate`.
  - The screens: `routesParseTheTemplateScreens`,
    `listShowsTemplatesByNameWithCounts`,
    `newTemplateSavesNameActionsKindsAndOrder`,
    `editRemoveAndSaveReplacesTheList`, `blankNameIsAnErrorAndWritesNothing`,
    `backWithChangesAsksAndUntouchedDoesNot`,
    `deleteTemplateIsTwoStepAndTombstones`, `aDeletedTemplateShowsThatItIsGone`.
  - The writes: `saveTemplateAcceptsANameUpToFiveHundred`,
    `saveTemplateThrowsOnABadActionWithZeroWrites`,
    `deleteTemplateTombstonesAndEnqueues`.
