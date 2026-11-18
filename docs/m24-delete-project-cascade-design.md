# M24: deleting a project deletes its actions

Status: **approved 2026-11-18** (plan mode). `VERSION` 1.18.0. No migration, no
wire-format change, no Dexie version, no domain rule, no port pair.

## 1. Why

Until M24, **Delete project** tombstoned the project and *detached* its
actions (`project_id: null`), and the confirm said *"Its actions stay, detached
from any project."* Testing M23 on a fresh instance, a project made from a
template and then deleted left four standalone copies of its actions on Engage,
which read as a bug. The user decided: *"deleting a project should delete its
associated tasks too."*

## 2. Behaviour

| Scenario | Result |
| --- | --- |
| Delete project → confirm | The project, every **live** action in it (any status, done and recurring included), and every live context link on those actions are tombstoned in one transaction. |
| The confirm | *"Delete this project and all of its actions? This can’t be undone."* |
| An already-deleted action in the project | Byte-identical afterwards: no resurrect, no re-broadcast. |
| Actions outside the project | Untouched, links included. |
| Afterwards | None of the project's actions is on any Engage list, the project list or a project page. A tombstoned action keeps its `project_id`. |
| Another device adds an action to the project offline, then syncs | It survives, live, pointing at the tombstoned project. The server never cascades on sync; this is the same accepted cost as before (`TestConcurrentProjectDeleteAndActionAdd`). |
| Undo | None, as before. The two-step confirm is the safeguard. |

## 3. Implementation

- **Client:** `deleteProject` in `web/src/db/mutate.ts` builds one `applyLocal`
  list: the project, then each child from `liveProjectItems` followed by its
  live links. The per-item part is `itemDeleteRefs`, which `deleteItem` now
  shares, so a project's actions are deleted exactly as one action is. It
  returns the `SpawnedRef[]` it tombstoned.
- **Server:** `ProjectStore.SoftDelete` (`internal/store/projects.go`)
  tombstones each live child with a fresh `server_seq`, then calls
  `tombstoneItemLinks`. REST `DELETE /api/projects/{id}` therefore writes the
  same set as the client.
- **UI:** only the confirm text in `ProjectDetail.tsx`.

## 4. Tests

- Go: `TestSoftDeleteProjectTombstonesChildItemsAndLinks` (replaces
  `TestSoftDeleteProjectNullsChildItems`);
  `TestConcurrentProjectDeleteAndActionAdd` (c1 and c2 tombstoned, c3 live);
  `TestApplyAcceptsTombstonedParent` unchanged.
- Web: `deleteProjectTombstonesLiveChildrenAndTheirLinks` (replaces
  `deleteProjectNullsLiveChildrenOnly`), `deleteProjectReturnsWhatItTombstoned`,
  `deletedProjectsActionsAreOffEveryEngageList`, and the confirm trio's
  `deleteProjectAsksFirst` (new text) and `…ConfirmDeletesAndNavigates` (the
  action is tombstoned, not detached).
