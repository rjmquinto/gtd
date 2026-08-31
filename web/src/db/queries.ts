// Read-only Dexie queries. Every M4 screen reads through here. NO writes, ever —
// all writes go through mutate.ts.
//
// The compound-index null trap: IndexedDB does not index null, so
// [live+project_id] and [live+status+project_id] silently omit every row with
// project_id === null (every standalone next action). The "no project" case is
// therefore queried as [live+status] plus a JS `project_id === null` filter, and
// NEVER through a compound index containing project_id.

import { db, type ContextRow, type ItemRow } from './schema'
import type { EngageFilters, EngageList } from '../routes'
import {
  actionLess,
  isStalled,
  leadingNextActionId as leadingOf,
  type ActionItem,
} from '../domain/actions'

function byCreatedThenId(a: ItemRow, b: ItemRow): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

function actionCompare(a: ItemRow, b: ItemRow): number {
  if (actionLess(a, b)) return -1
  if (actionLess(b, a)) return 1
  return 0
}

function statusForList(list: EngageList): string {
  switch (list) {
    case 'next':
      return 'next_action'
    case 'waiting':
      return 'waiting_for'
    case 'someday':
      return 'someday'
  }
}

// inboxQueue — live items with status 'inbox', oldest first.
export async function inboxQueue(): Promise<ItemRow[]> {
  const rows = await db.items.where('[live+status]').equals([1, 'inbox']).toArray()
  return rows.sort(byCreatedThenId)
}

// engageList composes two filter dimensions — list and contexts — with AND
// across dimensions and OR within contexts. Steps, in order:
//   1. status set for f.list via [live+status]
//   2. if f.list === 'next': compute each project's leading next action over its
//      FULL live next_action set. This is a property of the PROJECT and is
//      computed BEFORE any context narrowing, so "the next action" never changes
//      with the filter. (If a later @errands action were doable now, it should
//      have been promoted — one keystroke in the project view.)
//   3. if f.contextIds: OR-intersect via [live+context_id] -> item-id set
//   4. if f.list === 'next': keep project_id === null OR the project's leader
//   5. sort (created_at, id) ascending
export async function engageList(f: EngageFilters): Promise<ItemRow[]> {
  const status = statusForList(f.list)
  let rows = await db.items.where('[live+status]').equals([1, status]).toArray()

  // Project leaders — derived from the full status set, before context narrowing.
  let leaders: Map<string, string | null> | null = null
  if (f.list === 'next') {
    const byProject = new Map<string, ItemRow[]>()
    for (const r of rows) {
      if (r.project_id === null) continue
      const arr = byProject.get(r.project_id)
      if (arr) arr.push(r)
      else byProject.set(r.project_id, [r])
    }
    leaders = new Map()
    for (const [pid, arr] of byProject) {
      leaders.set(pid, leadingOf(arr as ActionItem[]))
    }
  }

  if (f.contextIds.length > 0) {
    const links = await db.item_contexts
      .where('[live+context_id]')
      .anyOf(f.contextIds.map((id) => [1, id]))
      .toArray()
    const tagged = new Set(links.map((l) => l.item_id))
    rows = rows.filter((r) => tagged.has(r.id))
  }

  if (leaders !== null) {
    const byId = leaders
    rows = rows.filter(
      (r) => r.project_id === null || byId.get(r.project_id) === r.id,
    )
  }

  return rows.sort(byCreatedThenId)
}

// projectActions — every live item in the project, ordered by actionLess (the
// same total order as domain.ActionLess and store.ListItems).
export async function projectActions(projectId: string): Promise<ItemRow[]> {
  const rows = await db.items
    .where('[live+project_id]')
    .equals([1, projectId])
    .toArray()
  return rows.sort(actionCompare)
}

// leadingNextActionId — the id of the project's single derived next action, or
// null when the project is stalled. projectId is non-null here, so the
// [live+status+project_id] compound index is safe.
export async function leadingNextActionId(
  projectId: string,
): Promise<string | null> {
  const rows = await db.items
    .where('[live+status+project_id]')
    .equals([1, 'next_action', projectId])
    .toArray()
  return leadingOf(rows as ActionItem[])
}

export interface ProjectSummary {
  id: string
  title: string
  status: string
  outcome: string
  stalled: boolean
  openCount: number
  nextActionId: string | null
}

// projectSummaries — every live project with its stalled flag, open-action count
// and derived next-action id.
export async function projectSummaries(): Promise<ProjectSummary[]> {
  const projects = await db.projects.where('live').equals(1).toArray()
  const out: ProjectSummary[] = []
  for (const p of projects) {
    const items = await db.items
      .where('[live+project_id]')
      .equals([1, p.id])
      .toArray()
    const openCount = items.filter(
      (i) => i.status !== 'done' && i.status !== 'trash',
    ).length
    out.push({
      id: p.id,
      title: p.title,
      status: p.status,
      outcome: p.outcome,
      stalled: isStalled(p, items as ActionItem[]),
      openCount,
      nextActionId: leadingOf(items as ActionItem[]),
    })
  }
  return out
}

// contextsForItems maps each requested item id to its live context rows.
export async function contextsForItems(
  ids: string[],
): Promise<Map<string, ContextRow[]>> {
  const result = new Map<string, ContextRow[]>()
  for (const id of ids) result.set(id, [])
  if (ids.length === 0) return result

  const links = await db.item_contexts
    .where('[live+item_id]')
    .anyOf(ids.map((id) => [1, id]))
    .toArray()

  const ctxIds = [...new Set(links.map((l) => l.context_id))]
  const ctxById = new Map<string, ContextRow>()
  for (const c of await db.contexts.bulkGet(ctxIds)) {
    if (c && c.live === 1) ctxById.set(c.id, c)
  }

  for (const l of links) {
    const c = ctxById.get(l.context_id)
    const list = result.get(l.item_id)
    if (c && list) list.push(c)
  }
  return result
}

// liveContexts — every live context, alphabetical by name.
export async function liveContexts(): Promise<ContextRow[]> {
  const rows = await db.contexts.where('live').equals(1).toArray()
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
