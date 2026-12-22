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

import {
  db,
  type ContextRow,
  type ItemRow,
  type ProjectRow,
  type ProjectTemplateRow,
} from './schema'
import type { EngageFilters, EngageList } from '../routes'
import { dateOf } from '../domain/dates'
import { ruleMode } from '../domain/recurrence'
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

// isChore — a repeat whose rule is completion-anchored ("14 days after I
// finish it"). Module scope, not exported: a chore is work, not a
// commitment (R3, §3.8), so it stays in Next while a schedule repeat
// (FREQ=…) stays in Scheduled. Goes through ruleMode — the ONE rule
// classifier — never a hand-rolled startsWith('AFTER='), which would be a
// second copy of a ported grammar. A positive test: ruleMode returning null
// (an unclassifiable rule) is NOT a chore, so it falls through to the
// general "a stated date means the calendar" rule (§3.1).
function isChore(r: ItemRow): boolean {
  return r.rrule !== null && ruleMode(r.rrule) === 'completion'
}

// nextStartDay — the day a NEXT row becomes actionable: its defer date if it
// has one, otherwise the day its (chore) occurrence falls on, otherwise
// null. Rescoped from M12: engageTab never calls it — it decides only Next's
// grey and order (§3.2).
export function nextStartDay(r: ItemRow): string | null {
  if (r.defer_date !== null) return r.defer_date
  if (r.occurrence_date !== null) return dateOf(r.occurrence_date)
  return null
}

// notYet — the ONE greying and ranking predicate for the Next list. Same
// strict boundary as isDeferred: a start day of today has arrived.
export function notYet(r: ItemRow, today: string): boolean {
  const day = nextStartDay(r)
  return day !== null && day > today
}

function sortNext(a: ItemRow, b: ItemRow, today: string): number {
  const rankA = notYet(a, today) ? 1 : 0
  const rankB = notYet(b, today) ? 1 : 0
  if (rankA !== rankB) return rankA - rankB
  if (rankA === 1) {
    const cmp = cmpStr(nextStartDay(a) ?? '', nextStartDay(b) ?? '')
    if (cmp !== 0) return cmp
  }
  return byCreatedThenId(a, b)
}

function sortScheduled(a: ItemRow, b: ItemRow): number {
  return (
    cmpStr(a.occurrence_date ?? NEXT_DT, b.occurrence_date ?? NEXT_DT) ||
    byCreatedThenId(a, b)
  )
}

// engageTab — the ONE membership predicate. Every list is "the rows whose tab
// is this one", so a row can never appear on more than one Engage tab. NO
// `today`: a row's tab is a pure function of the row and its project's
// derived leader, so it can never change with the clock (§3.1). leaderOf
// (projectId) is the project's derived next-action id (date-blind, M4's
// rule), or null when the project is stalled or has no next_action rows.
//
//   1. not live                                        -> null
//   2. someday                                         -> 'someday' (dates
//      ignored — parked beats every date)
//   3. waiting_for                                     -> 'waiting', ALWAYS
//      (R1: waiting always wins, whatever its dates)
//   4. not next_action                                 -> null (inbox,
//      reference, done, trash)
//   5. a project action with no occurrence that is not its project's leader
//      -> null (M4's rule; a dated action ESCAPES it)
//   6. has an occurrence and is not a chore                -> 'scheduled'
//      (R3: a chore is not a commitment, so it does NOT escape into
//      Scheduled — it stays eligible for 'next' below)
//   7. otherwise                                       -> 'next'
export function engageTab(
  r: ItemRow,
  leaderOf: (projectId: string) => string | null,
): EngageList | null {
  if (r.live !== 1) return null
  if (r.status === 'someday') return 'someday'
  if (r.status === 'waiting_for') return 'waiting'
  if (r.status !== 'next_action') return null
  if (
    r.project_id !== null &&
    r.occurrence_date === null &&
    leaderOf(r.project_id) !== r.id
  ) {
    return null
  }
  if (r.occurrence_date !== null && !isChore(r)) return 'scheduled'
  return 'next'
}

// EngageListOpts — pin: false leaves the M38 pin out (untaggedCount's case).
export interface EngageListOpts {
  pin?: boolean
}

// engageList composes list + contexts (AND across, OR within contexts), then
// keeps exactly the rows whose engageTab is f.list. Steps, in order:
//   1. status set for f.list via [live+status]  ('scheduled' and 'next' both
//      load next_action only — a waiting_for row can then not reach
//      Scheduled even if step 3 of engageTab were wrong)
//   2. leaders, for 'next' AND 'scheduled', over the FULL live next_action
//      set, BEFORE any narrowing (M4's rule, also feeding engageTab's step
//      5). 'waiting'/'someday' pass a leaderOf that is never consulted.
//   3. context OR-intersect via [live+context_id]. Unchanged.
//   4. keep engageTab(r, leaderOf) === f.list. This is the ONE membership
//      predicate — no separate date filter, no separate leader filter, and
//      no `today` (§3.1 — membership never reads the clock).
//   5. sort. 'next': (rank, startKey, created_at, id) via sortNext — actionable
//      rows first in M4's order, then not-yet rows by their start day (§3.2).
//      'scheduled': (occurrence_date, created_at, id) — a missed occurrence
//      sorts first, which is what replaces the overdue badge.
//      'waiting'/'someday': (created_at, id), unchanged.
//   6. 'next' only (M38): the pinned row, found in step 2's full set before
//      step 3, goes first — ahead of the not-yet rank, and even when the
//      chips would have filtered it out. untaggedCount passes pin: false, so
//      a tagged pin is never counted as untagged.
export async function engageList(
  f: EngageFilters,
  today: string,
  opts?: EngageListOpts,
): Promise<ItemRow[]> {
  let rows: ItemRow[]
  let naFull: ItemRow[] | null = null
  if (f.list === 'scheduled' || f.list === 'next') {
    naFull = await db.items
      .where('[live+status]')
      .equals([1, 'next_action'])
      .toArray()
    rows = naFull
  } else {
    rows = await db.items
      .where('[live+status]')
      .equals([1, statusForList(f.list)])
      .toArray()
  }

  // Project leaders — derived from the full next_action set, before context
  // narrowing. A no-op for 'waiting'/'someday': engageTab never calls leaderOf
  // for a waiting_for or someday row.
  const leaderOf: (projectId: string) => string | null =
    naFull !== null ? leaderLookup(naFull) : () => null

  // M38: the pin is found BEFORE context narrowing, so no chip can hide it.
  const pinned =
    f.list === 'next' && naFull !== null && opts?.pin !== false ? pinnedOf(naFull, leaderOf) : null

  // M13: the None chip. Untagged = no live link to a live context. OR-combined
  // with the context ids, like every other chip. Reads no date; adds no
  // membership predicate — engageTab below is still the only one.
  if (f.contextIds.length > 0 || f.untagged) {
    const keep = new Set<string>()
    if (f.contextIds.length > 0) {
      const links = await db.item_contexts
        .where('[live+context_id]')
        .anyOf(f.contextIds.map((id) => [1, id]))
        .toArray()
      const tagged = new Set(links.map((l) => l.item_id))
      for (const r of rows) if (tagged.has(r.id)) keep.add(r.id)
    }
    if (f.untagged && rows.length > 0) {
      const liveCtx = new Set(
        (await db.contexts.where('live').equals(1).toArray()).map((c) => c.id),
      )
      const links = await db.item_contexts
        .where('[live+item_id]')
        .anyOf(rows.map((r) => [1, r.id]))
        .toArray()
      const tagged = new Set(
        links.filter((l) => liveCtx.has(l.context_id)).map((l) => l.item_id),
      )
      for (const r of rows) if (!tagged.has(r.id)) keep.add(r.id)
    }
    rows = rows.filter((r) => keep.has(r.id))
  }

  rows = rows.filter((r) => engageTab(r, leaderOf) === f.list)

  if (f.list === 'next') {
    rows.sort((a, b) => sortNext(a, b, today))
    if (pinned === null) return rows
    return [pinned, ...rows.filter((r) => r.id !== pinned.id)]
  }
  if (f.list === 'scheduled') return rows.sort(sortScheduled)
  return rows.sort(byCreatedThenId)
}

// leaderLookup — each project's derived next-action id over the given live
// next_action rows (M4's date-blind rule), as the lookup engageTab takes.
function leaderLookup(naRows: ItemRow[]): (projectId: string) => string | null {
  const byProject = new Map<string, ItemRow[]>()
  for (const r of naRows) {
    if (r.project_id === null) continue
    const arr = byProject.get(r.project_id)
    if (arr) arr.push(r)
    else byProject.set(r.project_id, [r])
  }
  const leaders = new Map<string, string | null>()
  for (const [pid, arr] of byProject) {
    leaders.set(pid, leadingOf(arr as ActionItem[]))
  }
  return (pid) => leaders.get(pid) ?? null
}

// pinnedOf — M38's read-time pin rule: among the rows whose tab is 'next',
// the one with the greatest pinned_at (an HLC, so a byte compare is a time
// compare; ties, which two HLCs never make, fall to the higher id). A pinned
// row that is not in Next is never the pin, and two pins set offline on two
// devices resolve to the later one on every device with no repair write.
function pinnedOf(
  rows: ItemRow[],
  leaderOf: (projectId: string) => string | null,
): ItemRow | null {
  let best: ItemRow | null = null
  for (const r of rows) {
    if (r.pinned_at === null || r.pinned_at === undefined) continue
    if (engageTab(r, leaderOf) !== 'next') continue
    if (
      best === null ||
      r.pinned_at > (best.pinned_at as string) ||
      (r.pinned_at === best.pinned_at && r.id > best.id)
    ) {
      best = r
    }
  }
  return best
}

// pinnedNextId — the id of the task pinned to the top of Next, or null. The
// row menu and the 📌 marker read this, so a stale second pin (two devices,
// offline) never shows as pinned.
export async function pinnedNextId(): Promise<string | null> {
  const naFull = await db.items.where('[live+status]').equals([1, 'next_action']).toArray()
  return pinnedOf(naFull, leaderLookup(naFull))?.id ?? null
}

// pinnedRowsLeavingNext — the write path's question (M38): which pinned rows
// are no longer in Next? Reads the pinned_at index, which holds only pinned
// rows (IndexedDB does not index null), then each one's project's live
// next_action rows for the leader, the same rule engageList uses. Called by
// mutate.ts's applyLocal inside its transaction, so it only reads Dexie.
export async function pinnedRowsLeavingNext(): Promise<ItemRow[]> {
  const pinned = await db.items.orderBy('pinned_at').toArray()
  const out: ItemRow[] = []
  for (const r of pinned) {
    if ((await engageTabOf(r)) !== 'next') out.push(r)
  }
  return out
}

// engageTabOf — engageTab for one row, computing its project's leader from
// that project's live next_action rows.
export async function engageTabOf(r: ItemRow): Promise<EngageList | null> {
  if (r.project_id === null || r.live !== 1 || r.status !== 'next_action') {
    return engageTab(r, () => null)
  }
  const peers = await db.items
    .where('[live+status+project_id]')
    .equals([1, 'next_action', r.project_id])
    .toArray()
  const leader = leadingOf(peers as ActionItem[])
  return engageTab(r, () => leader)
}

// untaggedCount — the number of rows in `list` with no context. Per tab, and
// ignoring the context chips: it calls engageList with contextIds: [] so
// toggling a chip never changes it. Implemented via engageList, not a second
// predicate — there is one membership rule in this client.
export async function untaggedCount(
  list: EngageList,
  today: string,
): Promise<number> {
  return (
    await engageList({ list, contextIds: [], untagged: true }, today, { pin: false })
  ).length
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
    // A reference is not an action (M26), so it is not "open" work.
    const openCount = items.filter(
      (i) => i.status !== 'done' && i.status !== 'trash' && i.status !== 'reference',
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

// pendingItemIds — item ids with ANY unpushed change: an `item` outbox entry,
// or an `item_context` outbox entry whose mirror link row names the item (a
// pending tombstone included, since a removal is unpushed work too). An
// `item_context` entry whose link row is absent contributes nothing and does
// not throw. This exists because a context-only editItem() write (M11) writes
// no `item` outbox entry at all — the Engage `pending` badge must still see
// it, so it reads this instead of an inline `db.outbox` query.
export async function pendingItemIds(): Promise<Set<string>> {
  const out = new Set<string>()
  const itemEntries = await db.outbox.where('kind').equals('item').toArray()
  for (const e of itemEntries) out.add(e.id)
  const linkEntries = await db.outbox
    .where('kind')
    .equals('item_context')
    .toArray()
  for (const e of linkEntries) {
    const link = await db.item_contexts.get(e.id)
    if (link) out.add(link.item_id)
  }
  return out
}

// liveContexts — every live context, alphabetical by name.
export async function liveContexts(): Promise<ContextRow[]> {
  const rows = await db.contexts.where('live').equals(1).toArray()
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}

// liveTemplates — every live project template (M23), alphabetical by name,
// ties by id so two same-named templates keep a stable order.
export async function liveTemplates(): Promise<ProjectTemplateRow[]> {
  const rows = await db.project_templates.where('live').equals(1).toArray()
  return rows.sort((a, b) => a.name.localeCompare(b.name) || cmpStr(a.id, b.id))
}

// liveTemplate — one template for the editor: the row while it is live, null
// once it is tombstoned or unknown (another device deleted it).
export async function liveTemplate(id: string): Promise<ProjectTemplateRow | null> {
  const row = await db.project_templates.get(id)
  return row && row.live === 1 ? row : null
}

// liveReferenceCount — live references not yet handed off to the notes app
// (M26). The server's exporter tombstones each one once its page is written,
// so this is the client's view of what is still waiting to be sent.
export async function liveReferenceCount(): Promise<number> {
  return db.items.where('[live+status]').equals([1, 'reference']).count()
}

// referenceHandoffs — for each id, what Clarify's hand-off Undo rule needs:
// whether the row is live, its status (null when missing), whether it still
// has an `item` outbox entry (the filing is not yet acknowledged), that
// entry's version (`updated_at`), and the first push attempt of the row's
// current version: the entry's `first_push_at`, or after compare-and-clear
// has deleted the entry, the time kept in meta.reference_pushes (the earlier
// of the two when both exist). Order follows `ids`.
export async function referenceHandoffs(ids: readonly string[]): Promise<
  {
    id: string
    live: boolean
    status: string | null
    outboxPresent: boolean
    entryUpdatedAt: string | null
    firstPushAt: number | null
  }[]
> {
  const rows = await db.items.bulkGet([...ids])
  const pushes = ((await db.meta.get('reference_pushes'))?.value ?? {}) as Record<string, number>
  const out = []
  for (let i = 0; i < ids.length; i++) {
    const row = rows[i]
    const entry = await db.outbox.where('[kind+id]').equals(['item', ids[i]]).first()
    const kept = row ? pushes[`${ids[i]}@${row.updated_at}`] : undefined
    const stamp = entry?.first_push_at
    out.push({
      id: ids[i],
      live: row?.live === 1,
      status: row?.status ?? null,
      outboxPresent: entry !== undefined,
      entryUpdatedAt: entry?.updated_at ?? null,
      firstPushAt:
        stamp === undefined ? (kept ?? null) : kept === undefined ? stamp : Math.min(stamp, kept),
    })
  }
  return out
}

// liveItem — one item for the task editor (M18): the row while it is live, null
// once it is missing or tombstoned. useLiveQuery's own `undefined` is "still
// loading", so the three cases stay distinct.
export async function liveItem(id: string): Promise<ItemRow | null> {
  const row = await db.items.get(id)
  return row && row.live === 1 ? row : null
}

// activeProjects — the projects an item may be filed under, alphabetical. The
// same set Clarify's organize panel offers.
export async function activeProjects(): Promise<ProjectRow[]> {
  const rows = await db.projects.where('[live+status]').equals([1, 'active']).toArray()
  return rows.sort((a, b) => a.title.localeCompare(b.title))
}

// liveProject — one project, or null when it is missing or tombstoned.
export async function liveProject(id: string): Promise<ProjectRow | null> {
  const row = await db.projects.get(id)
  return row && row.live === 1 ? row : null
}
