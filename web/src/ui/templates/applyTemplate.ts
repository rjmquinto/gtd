// applyTemplate — the pure half of "start a project from a template" (M23).
// A template is COPIED into the new-project form: nothing links the project
// back to it, so a later edit or delete of the template touches no project.
//
// A context id the template names but that is no longer live (deleted on any
// device) is dropped here, before the form ever holds it — createProject's
// taskOps would otherwise throw on it and the user could not create.

import type { NewTask } from '../../db/mutate'
import type { ProjectTemplateRow } from '../../db/schema'
import { isBlank } from '../../domain/validate'

// templateTasks maps a template's actions to the form's ordered task list.
export function templateTasks(
  t: Pick<ProjectTemplateRow, 'actions'>,
  liveContextIds: ReadonlySet<string>,
): NewTask[] {
  return t.actions.map((a) => {
    const task: NewTask = {
      title: a.title,
      status: a.status,
      contextIds: a.context_ids.filter((id) => liveContextIds.has(id)),
    }
    if (a.status === 'waiting_for') task.delegatedTo = a.delegated_to
    return task
  })
}

// mergeNote puts the template's description UNDER the project's own note
// (Clarify seeds that from the inbox item's note, which must not be lost).
export function mergeNote(own: string, fromTemplate: string): string {
  if (isBlank(fromTemplate)) return own
  if (isBlank(own)) return fromTemplate
  return own + '\n\n' + fromTemplate
}
