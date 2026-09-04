// Behaviour-identical port of internal/domain/actions.go. The GTD "enforced
// single next action" and "stalled project" rules are both DERIVED here, never
// stored: a project's next action is a min() over its live next_action items
// under actionLess, so two devices that promote different actions offline still
// converge with no repair step. Asserted against the same fixture table as the
// Go suite. Pure — no Dexie, no DOM.

export interface ActionItem {
  id: string
  status: string
  sort_key: number
  created_at: string
  deleted_at?: string | null
}

export interface ProjectLike {
  status: string
}

// actionLess is the TOTAL order over a project's actions: sort_key ascending,
// then created_at ascending (HLC strings compare byte-wise), then id ascending.
// id is a unique UUIDv7, so the order is total and identical on every device.
// Callers must keep sort_key finite or the comparison is not a strict weak order.
export function actionLess(a: ActionItem, b: ActionItem): boolean {
  if (a.sort_key !== b.sort_key) return a.sort_key < b.sort_key
  if (a.created_at !== b.created_at) return a.created_at < b.created_at
  return a.id < b.id
}

// leadingNextActionId returns the id of the project's single next action: the
// first element, under actionLess, of the live items whose status is
// 'next_action'. Returns null when there is none.
//
// The caller has already scoped items to one project; this does no project_id
// filtering, but it DOES skip tombstoned rows and any status other than
// next_action.
export function leadingNextActionId(items: ActionItem[]): string | null {
  let lead = -1
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if ((it.deleted_at ?? null) !== null || it.status !== 'next_action') continue
    if (lead === -1 || actionLess(it, items[lead])) lead = i
  }
  return lead === -1 ? null : items[lead].id
}

// isStalled reports whether an active project has no next action. A project in
// any other status is never stalled.
export function isStalled(project: ProjectLike, items: ActionItem[]): boolean {
  if (project.status !== 'active') return false
  return leadingNextActionId(items) === null
}
