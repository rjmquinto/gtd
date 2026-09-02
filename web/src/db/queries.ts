// Read-only Dexie queries. Every screen reads through here. NO writes, ever —
// all writes go through mutate.ts.
//
// The compound-index null trap: IndexedDB does not index null, so
// [live+project_id] and [live+status+project_id] silently omit every row with
// project_id === null (every standalone next action). The "no project" case is
// therefore queried as [live+status] plus a JS `project_id === null` filter, and
// NEVER through a compound index containing project_id. The `series_id` index is
// the M5 counterpart: it holds ONLY recurring rows, and that is desired.
//
// `today` is always a REQUIRED PARAMETER — a "YYYY-MM-DD" string from
// localToday(), the ONE place the client reads the wall clock for date purposes.
// A query module that read the clock itself would be untestable. Screens thread
// it from useToday() (ui/dates/useToday.ts).

import { db, type ContextRow, type ItemRow } from './schema'
import type { EngageFilters, EngageList } from '../routes'
import { dateOf } from '../domain/dates'
import {
  actionLess,
  isStalled,
  leadingNextActionId as leadingOf,
  type ActionItem,
} from '../domain/actions'

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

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

// --- "now" and the date predicates --------------------------------------

// localToday derives "YYYY-MM-DD" from LOCAL date components. NEVER
// toISOString().slice(0, 10) — that is UTC and is off by a day for half the
// planet for part of every day. This is the ONE place the client reads "now"
// for date purposes; everything else takes `today` as an argument.
export function localToday(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, '0')
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

// isDeferred: defer_date is strictly AFTER today (defer_date === today has
// arrived and is NOT deferred).
export function isDeferred(row: ItemRow, today: string): boolean {
  return row.defer_date !== null && row.defer_date > today
}

// isOverdue: due_date is strictly BEFORE today (due_date === today is due today,
// NOT overdue). occurrence_date's time NEVER enters this — an occurrence at
// 14:00 is not overdue at 14:01.
export function isOverdue(row: ItemRow, today: string): boolean {
  return row.due_date !== null && row.due_date < today
}

export function isDueToday(row: ItemRow, today: string): boolean {
  return row.due_date !== null && row.due_date === today
}

// --- inbox --------------------------------------------------------------

// inboxQueue — live items with status 'inbox', oldest first. Deferred items are
// held back (they surface in inboxDeferred).
export async function inboxQueue(today: string): Promise<ItemRow[]> {
  const rows = await db.items
    .where('[live+status]')
    .equals([1, 'inbox'])
    .toArray()
  return rows.filter((r) => !isDeferred(r, today)).sort(byCreatedThenId)
}

// inboxDeferred — live inbox items whose defer_date is still in the future,
// ordered by defer_date then (created_at, id).
export async function inboxDeferred(today: string): Promise<ItemRow[]> {
  const rows = await db.items
    .where('[live+status]')
    .equals([1, 'inbox'])
    .toArray()
  return rows
    .filter((r) => isDeferred(r, today))
    .sort((a, b) => cmpStr(a.defer_date ?? '', b.defer_date ?? '') || byCreatedThenId(a, b))
}

// --- engage -----------------------------------------------------------

const NEXT = '9999-12-31'
const NEXT_DT = '9999-12-31T00:00'

function statusForList(list: Exclude<EngageList, 'scheduled'>): string {
  switch (list) {
    case 'next':
      return 'next_action'
    case 'waiting':
      return 'waiting_for'
    case 'someday':
      return 'someday'
  }
}

function sortNext(a: ItemRow, b: ItemRow): number {
  return (
    cmpStr(a.due_date ?? NEXT, b.due_date ?? NEXT) ||
    cmpStr(a.occurrence_date ?? NEXT_DT, b.occurrence_date ?? NEXT_DT) ||
    byCreatedThenId(a, b)
  )
}

function scheduledKey(r: ItemRow): string {
  if (r.defer_date !== null) return r.defer_date
  if (r.due_date !== null) return r.due_date
  if (r.occurrence_date !== null) return dateOf(r.occurrence_date)
  return NEXT
}

function sortScheduled(a: ItemRow, b: ItemRow): number {
  return (
    cmpStr(scheduledKey(a), scheduledKey(b)) ||
    cmpStr(a.occurrence_date ?? NEXT_DT, b.occurrence_date ?? NEXT_DT) ||
    byCreatedThenId(a, b)
  )
}

// engageList composes list + contexts (AND across, OR within contexts), then —
// only after the project leader is computed — applies the M5 date filter and
// sort. Steps, in order:
//   1. status set for f.list via [live+status]  ('scheduled' = next_action ∪
//      waiting_for)
//   2. f.list === 'next' only: each project's leading next action over its FULL
//      live next_action set, BEFORE any narrowing. Unchanged from M4.
//   3. context OR-intersect via [live+context_id]. Unchanged.
//   4. NEW date filter: drop isDeferred rows for 'next'/'waiting'; 'someday'
//      shows deferred (it is the review list); 'scheduled' KEEPS only rows with
//      a future defer_date, any due_date or any occurrence_date.
//   5. f.list === 'next' only: keep project_id === null OR the project's leader.
//   6. NEW sort. 'next': (due_date, occurrence_date, created_at, id).
//      'scheduled': (defer ?? due ?? dateOf(occ), occurrence_date, created, id).
//      'waiting'/'someday': (created_at, id), unchanged.
export async function engageList(
  f: EngageFilters,
  today: string,
): Promise<ItemRow[]> {
  let rows: ItemRow[]
  if (f.list === 'scheduled') {
    const [na, wf] = await Promise.all([
      db.items.where('[live+status]').equals([1, 'next_action']).toArray(),
      db.items.where('[live+status]').equals([1, 'waiting_for']).toArray(),
    ])
    rows = [...na, ...wf]
  } else {
    rows = await db.items
      .where('[live+status]')
      .equals([1, statusForList(f.list)])
      .toArray()
  }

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

  if (f.list === 'next' || f.list === 'waiting') {
    rows = rows.filter((r) => !isDeferred(r, today))
  } else if (f.list === 'scheduled') {
    rows = rows.filter(
      (r) =>
        isDeferred(r, today) ||
        r.due_date !== null ||
        r.occurrence_date !== null,
    )
  }
  // 'someday' shows deferred rows — never hidden.

  if (leaders !== null) {
    const byId = leaders
    rows = rows.filter(
      (r) => r.project_id === null || byId.get(r.project_id) === r.id,
    )
  }

  if (f.list === 'next') return rows.sort(sortNext)
  if (f.list === 'scheduled') return rows.sort(sortScheduled)
  return rows.sort(byCreatedThenId)
}

// overdueCount — live next_action / waiting_for items whose due_date is before
// today. Backs the Engage header count (there is deliberately no tab badge —
// TabBar may not import this module).
export async function overdueCount(today: string): Promise<number> {
  const [na, wf] = await Promise.all([
    db.items.where('[live+status]').equals([1, 'next_action']).toArray(),
    db.items.where('[live+status]').equals([1, 'waiting_for']).toArray(),
  ])
  return [...na, ...wf].filter((r) => isOverdue(r, today)).length
}

// --- recurrence: the guard predicate and the duplicate flag -------------

// openInstancesOfSeries — live rows in the series whose status is not
// done/trash. onOrAfterDate, when given, keeps only rows whose occurrence_date
// DATE PART is >= it. This is the write-path soft guard's question: "is there
// already a FUTURE open instance?" A stale overdue instance does NOT block.
export async function openInstancesOfSeries(
  seriesId: string,
  onOrAfterDate?: string,
): Promise<ItemRow[]> {
  const rows = await db.items.where('series_id').equals(seriesId).toArray()
  return rows.filter(
    (r) =>
      r.live === 1 &&
      r.status !== 'done' &&
      r.status !== 'trash' &&
      (onOrAfterDate === undefined ||
        (r.occurrence_date !== null &&
          r.occurrence_date.slice(0, 10) >= onOrAfterDate)),
  )
}

// seriesOpenCounts — number of open (live, not done/trash) instances per series.
// Backs both the duplicate flag and the "N open" count in its badge copy.
export async function seriesOpenCounts(): Promise<Map<string, number>> {
  const rows = await db.items.orderBy('series_id').toArray() // index => recurring only
  const open = new Map<string, number>()
  for (const r of rows) {
    if (r.live !== 1 || r.series_id === null) continue
    if (r.status === 'done' || r.status === 'trash') continue
    open.set(r.series_id, (open.get(r.series_id) ?? 0) + 1)
  }
  return open
}

// duplicateSeriesIds — series with MORE THAN ONE open instance, ANY date. The
// read-path flag's question: "does this series have more open work than it
// should?" Deliberately date-blind, so a missed occurrence beside a current one
// is also surfaced.
export async function duplicateSeriesIds(): Promise<Set<string>> {
  const out = new Set<string>()
  for (const [sid, n] of await seriesOpenCounts()) if (n > 1) out.add(sid)
  return out
}

// --- projects (UNCHANGED from M4) --------------------------------------

// projectActions — every live item in the project, ordered by actionLess.
export async function projectActions(projectId: string): Promise<ItemRow[]> {
  const rows = await db.items
    .where('[live+project_id]')
    .equals([1, projectId])
    .toArray()
  return rows.sort(actionCompare)
}

// leadingNextActionId — the id of the project's single derived next action, or
// null when the project is stalled. Date-blind: a deferred action still leads.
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
// and derived next-action id. IsStalled is date-blind and unchanged.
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
