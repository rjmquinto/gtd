import { describe, expect, it } from 'vitest'
import {
  db,
  type ContextRow,
  type ItemContextRow,
  type ItemRow,
  type ProjectRow,
} from './schema'
import {
  contextsForItems,
  duplicateSeriesIds,
  engageList,
  inboxDeferred,
  inboxQueue,
  isDeferred,
  isOverdue,
  leadingNextActionId,
  localToday,
  openInstancesOfSeries,
  overdueCount,
  projectActions,
  projectSummaries,
} from './queries'
import {
  delegateItem,
  deleteContext,
  deleteItem,
  setItemStatus,
  undoComplete,
  undoDelete,
} from './mutate'

let seq = 0

function ts(ms: number): string {
  // fixed-width, lexically sortable — good enough for (created_at, id) ordering
  return String(ms).padStart(14, '0') + '-0000-00000000000000AA'
}

async function addItem(over: Partial<ItemRow> & { id: string }): Promise<void> {
  seq++
  await db.items.add({
    title: 't',
    note: '',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    defer_date: null,
    due_date: null,
    rrule: null,
    series_id: null,
    occurrence_date: null,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: over.deleted_at ? 0 : 1,
    ...over,
  } as ItemRow)
}

async function addProject(over: Partial<ProjectRow> & { id: string }): Promise<void> {
  await db.projects.add({
    title: 't',
    outcome: '',
    status: 'active',
    source_item_id: null,
    completed_at: null,
    created_at: ts(++seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as ProjectRow)
}

async function addLink(id: string, itemId: string, contextId: string, live = 1): Promise<void> {
  await db.item_contexts.add({
    id,
    item_id: itemId,
    context_id: contextId,
    created_at: ts(++seq),
    updated_at: ts(seq),
    deleted_at: live ? null : ts(seq),
    server_seq: 0,
    live,
  } as ItemContextRow)
}

describe('db/queries', () => {
  it('inboxQueueExcludesTombstonesAndOtherStatuses', async () => {
    await addItem({ id: 'b', status: 'inbox', created_at: ts(20) })
    await addItem({ id: 'a', status: 'inbox', created_at: ts(10) })
    await addItem({ id: 'gone', status: 'inbox', deleted_at: ts(5) })
    await addItem({ id: 'na', status: 'next_action' })
    await addItem({ id: 'tr', status: 'trash' })

    const q = await inboxQueue(TODAY)
    expect(q.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('engageReturnsOnlyLiveRows', async () => {
    await addItem({ id: 'live1', status: 'next_action' })
    await addItem({ id: 'live2', status: 'next_action' })
    await addItem({ id: 'tomb', status: 'next_action', deleted_at: ts(99) })
    await addItem({ id: 'trashed', status: 'trash' })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    const ids = rows.map((r) => r.id).sort()
    expect(ids).toEqual(['live1', 'live2'])
    expect(ids).not.toContain('tomb') // tombstone excluded
    expect(ids).not.toContain('trashed') // wrong status excluded
  })

  it('engageIncludesStandaloneAndLeadingActions', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'p-a', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-b', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'p-c', status: 'next_action', project_id: 'P', sort_key: 3 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addItem({ id: 's2', status: 'next_action', project_id: null })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id).sort()).toEqual(['p-a', 's1', 's2'])
  })

  it('engageLeaderIsProjectWideNotFilterScoped', async () => {
    // P's leader is p-home (lowest sort_key), tagged @home. p-errand is tagged
    // @errands but is NOT P's leader. Filtering by @errands must still hide
    // p-errand — the leader is a project property, not a per-filter view.
    await addProject({ id: 'P' })
    await addItem({ id: 'p-home', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-errand', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addLink('lh', 'p-home', 'ctx-home')
    await addLink('le', 'p-errand', 'ctx-errands')
    await addLink('ls', 's1', 'ctx-errands')

    const rows = await engageList({ list: 'next', contextIds: ['ctx-errands'] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['s1'])
  })

  it('engageContextFilterIsOr', async () => {
    await addItem({ id: 'home', status: 'next_action' })
    await addItem({ id: 'work', status: 'next_action' })
    await addItem({ id: 'both', status: 'next_action' })
    await addItem({ id: 'none', status: 'next_action' })
    await addLink('l1', 'home', 'ctx-home')
    await addLink('l2', 'work', 'ctx-work')
    await addLink('l3', 'both', 'ctx-home')
    await addLink('l4', 'both', 'ctx-work')

    const rows = await engageList(
      { list: 'next', contextIds: ['ctx-home', 'ctx-work'] },
      TODAY,
    )
    expect(rows.map((r) => r.id).sort()).toEqual(['both', 'home', 'work'])
  })

  it('engageContextAndListCompose', async () => {
    for (const status of ['next_action', 'waiting_for'] as const) {
      for (const tag of ['home', 'work', 'both', 'none'] as const) {
        const id = `${status}-${tag}`
        await addItem({ id, status })
        if (tag === 'home' || tag === 'both') await addLink(`lh-${id}`, id, 'ctx-home')
        if (tag === 'work' || tag === 'both') await addLink(`lw-${id}`, id, 'ctx-work')
      }
    }

    const rows = await engageList({ list: 'waiting', contextIds: ['ctx-home'] }, TODAY)
    expect(rows.map((r) => r.id).sort()).toEqual(['waiting_for-both', 'waiting_for-home'])
  })

  it('engageWaitingAndSomedayLists', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'w1', status: 'waiting_for', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'w2', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'someday' })
    await addItem({ id: 's2', status: 'someday' })
    await addItem({ id: 'n1', status: 'next_action' })

    const waiting = await engageList({ list: 'waiting', contextIds: [] }, TODAY)
    // both waiting rows survive — the leading-action rule is NOT applied here
    expect(waiting.map((r) => r.id).sort()).toEqual(['w1', 'w2'])

    const someday = await engageList({ list: 'someday', contextIds: [] }, TODAY)
    expect(someday.map((r) => r.id).sort()).toEqual(['s1', 's2'])
  })

  it('engageContextFilterIgnoresTombstonedLinks', async () => {
    await addItem({ id: 'x', status: 'next_action' })
    await addItem({ id: 'y', status: 'next_action' })
    await addLink('live-link', 'y', 'ctx-a') // y is genuinely tagged
    await addLink('dead-link', 'x', 'ctx-a', 0) // x was tagged then untagged

    const rows = await engageList({ list: 'next', contextIds: ['ctx-a'] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['y'])
  })

  it('projectActionsUseActionLess', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'k3', status: 'next_action', project_id: 'P', sort_key: 3, created_at: ts(1) })
    await addItem({ id: 'k1-early', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(1) })
    await addItem({ id: 'k1-late', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(2) })

    const rows = await projectActions('P')
    expect(rows.map((r) => r.id)).toEqual(['k1-early', 'k1-late', 'k3'])
  })

  it('leadingNextActionIdNullWhenStalled', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'd1', status: 'done', project_id: 'P' })
    await addItem({ id: 'd2', status: 'done', project_id: 'P' })
    expect(await leadingNextActionId('P')).toBeNull()
  })

  it('projectSummariesFlagStalled', async () => {
    await addProject({ id: 'has-na', status: 'active' })
    await addProject({ id: 'stalled', status: 'active' })
    await addProject({ id: 'someday-no-na', status: 'someday' })
    await addItem({ id: 'na', status: 'next_action', project_id: 'has-na', sort_key: 1 })

    const summaries = await projectSummaries()
    const stalled = summaries.filter((s) => s.stalled).map((s) => s.id)
    expect(stalled).toEqual(['stalled'])
  })
})

// ===========================================================================
// M5 — date filtering, the scheduled list, and the recurrence predicates
// ===========================================================================

const TODAY = '2026-06-15'
const YESTERDAY = '2026-06-14'
const TOMORROW = '2026-06-16'
const NEXT_MONTH = '2026-07-15'

describe('db/queries — M5 dates', () => {
  it('localTodayUsesLocalComponentsNotUtc', () => {
    const fake = {
      getFullYear: () => 2026,
      getMonth: () => 2, // March (0-based)
      getDate: () => 11,
    } as Date
    expect(localToday(fake)).toBe('2026-03-11')

    // Near local midnight the UTC calendar day can differ; whenever the runner
    // is not itself on UTC, the two derivations provably disagree.
    for (const d of [new Date(2026, 2, 11, 0, 1), new Date(2026, 2, 11, 23, 59)]) {
      expect(localToday(d)).toBe('2026-03-11')
      if (d.getTimezoneOffset() !== 0) {
        const anyDiffers =
          new Date(2026, 2, 11, 0, 1).toISOString().slice(0, 10) !== '2026-03-11' ||
          new Date(2026, 2, 11, 23, 59).toISOString().slice(0, 10) !== '2026-03-11'
        expect(anyDiffers).toBe(true)
      }
    }
  })

  it('deferredAndOverdueBoundaries', () => {
    const mk = (defer: string | null, due: string | null): ItemRow =>
      ({ defer_date: defer, due_date: due }) as ItemRow
    // deferred: yesterday=false, today=false, tomorrow=true
    expect(isDeferred(mk(YESTERDAY, null), TODAY)).toBe(false)
    expect(isDeferred(mk(TODAY, null), TODAY)).toBe(false)
    expect(isDeferred(mk(TOMORROW, null), TODAY)).toBe(true)
    // overdue: yesterday=true, today=false, tomorrow=false
    expect(isOverdue(mk(null, YESTERDAY), TODAY)).toBe(true)
    expect(isOverdue(mk(null, TODAY), TODAY)).toBe(false)
    expect(isOverdue(mk(null, TOMORROW), TODAY)).toBe(false)
    // both null -> neither
    expect(isDeferred(mk(null, null), TODAY)).toBe(false)
    expect(isOverdue(mk(null, null), TODAY)).toBe(false)
  })

  it('occurrenceTimeNeverMakesSomethingOverdue', () => {
    const row = {
      due_date: TODAY,
      occurrence_date: `${TODAY}T09:00`,
    } as ItemRow
    // even "after 09:00", the time is display/sort only
    expect(isOverdue(row, TODAY)).toBe(false)
  })

  it('inboxQueueExcludesDeferredButShowsThemInTheGroup', async () => {
    await addItem({ id: 'plain', status: 'inbox', created_at: ts(10) })
    await addItem({ id: 'today', status: 'inbox', defer_date: TODAY, created_at: ts(11) })
    await addItem({ id: 'weekout', status: 'inbox', defer_date: NEXT_MONTH, created_at: ts(12) })

    expect((await inboxQueue(TODAY)).map((r) => r.id)).toEqual(['plain', 'today'])
    expect((await inboxDeferred(TODAY)).map((r) => r.id)).toEqual(['weekout'])
  })

  it('engageNextExcludesDeferredIncludesOverdue', async () => {
    await addItem({ id: 'plain', status: 'next_action' })
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW })
    await addItem({ id: 'overdue', status: 'next_action', due_date: YESTERDAY })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id).sort()).toEqual(['overdue', 'plain'])
  })

  it('engageNextSortsOverdueFirstThenDueThenUndated', async () => {
    await addItem({ id: 'u1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'u2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'due-next', status: 'next_action', due_date: NEXT_MONTH })
    await addItem({ id: 'due-today', status: 'next_action', due_date: TODAY })
    await addItem({ id: 'overdue', status: 'next_action', due_date: YESTERDAY })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['overdue', 'due-today', 'due-next', 'u1', 'u2'])
  })

  it('engageNextSortsByOccurrenceTimeWithinADay', async () => {
    await addItem({ id: 'a', status: 'next_action', due_date: TODAY, occurrence_date: `${TODAY}T14:00` })
    await addItem({ id: 'b', status: 'next_action', due_date: TODAY, occurrence_date: `${TODAY}T09:00` })
    await addItem({ id: 'c', status: 'next_action', due_date: TODAY, occurrence_date: `${TODAY}T18:30` })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })

  it('engageUndatedOrderIsUnchangedFromM4', async () => {
    await addItem({ id: 'k2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'k4', status: 'next_action', created_at: ts(4) })
    await addItem({ id: 'k1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'k3', status: 'next_action', created_at: ts(3) })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    // undated rows keep M4's (created_at, id) order among themselves
    expect(rows.map((r) => r.id)).toEqual(['k1', 'k2', 'k3', 'k4'])
  })

  it('engageWaitingExcludesDeferredSomedayShowsIt', async () => {
    await addItem({ id: 'w', status: 'waiting_for', defer_date: TOMORROW })
    await addItem({ id: 's', status: 'someday', defer_date: TOMORROW })

    expect((await engageList({ list: 'waiting', contextIds: [] }, TODAY)).map((r) => r.id)).toEqual([])
    expect((await engageList({ list: 'someday', contextIds: [] }, TODAY)).map((r) => r.id)).toEqual(['s'])
  })

  it('engageScheduledListsDeferredDuedAndScheduled', async () => {
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW, created_at: ts(1) })
    await addItem({ id: 'due', status: 'next_action', due_date: NEXT_MONTH, created_at: ts(2) })
    await addItem({ id: 'occ', status: 'next_action', occurrence_date: `${NEXT_MONTH}T10:00`, created_at: ts(3) })
    await addItem({ id: 'bare', status: 'next_action', created_at: ts(4) })

    const rows = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    // key = defer ?? due ?? dateOf(occ); tie broken by occurrence_date, so the
    // row that actually carries a 07-15 occurrence sorts before the bare due row.
    expect(rows.map((r) => r.id)).toEqual(['deferred', 'occ', 'due'])
  })

  it('engageLeaderRulesUnchangedAndFilterComposes', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'p-home', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-errand', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addLink('lh', 'p-home', 'ctx-home')
    await addLink('le', 'p-errand', 'ctx-errands')
    await addLink('ls', 's1', 'ctx-errands')

    const rows = await engageList({ list: 'next', contextIds: ['ctx-errands'] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['s1'])
  })

  it('deferredLeaderStillLeadsButIsFilteredFromEngage', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1, defer_date: NEXT_MONTH })
    await addItem({ id: 'M', status: 'next_action', project_id: 'P', sort_key: 2 })

    expect(await leadingNextActionId('P')).toBe('L') // date-blind
    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).not.toContain('L')
    expect(rows.map((r) => r.id)).not.toContain('M')
    const p = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(p.stalled).toBe(false)
  })

  it('overdueCountCountsActionableRows', async () => {
    await addItem({ id: 'o1', status: 'next_action', due_date: YESTERDAY })
    await addItem({ id: 'o2', status: 'waiting_for', due_date: YESTERDAY })
    await addItem({ id: 'today', status: 'next_action', due_date: TODAY })
    await addItem({ id: 'done', status: 'done', due_date: YESTERDAY })

    expect(await overdueCount(TODAY)).toBe(2)
  })

  it('openInstancesAndDuplicateFlagUseDifferentPredicates', async () => {
    // Series A: one open future + one open past
    await addItem({ id: 'a-future', status: 'next_action', series_id: 'A', occurrence_date: `${NEXT_MONTH}T00:00` })
    await addItem({ id: 'a-past', status: 'next_action', series_id: 'A', occurrence_date: `${YESTERDAY}T00:00` })
    // Series B: two open future
    await addItem({ id: 'b-1', status: 'next_action', series_id: 'B', occurrence_date: `${NEXT_MONTH}T00:00` })
    await addItem({ id: 'b-2', status: 'next_action', series_id: 'B', occurrence_date: `${NEXT_MONTH}T09:00` })
    // Series C: one open + two done
    await addItem({ id: 'c-open', status: 'next_action', series_id: 'C', occurrence_date: `${NEXT_MONTH}T00:00` })
    await addItem({ id: 'c-d1', status: 'done', series_id: 'C', occurrence_date: `${YESTERDAY}T00:00` })
    await addItem({ id: 'c-d2', status: 'done', series_id: 'C', occurrence_date: `${YESTERDAY}T00:00` })

    const guard = await openInstancesOfSeries('A', TODAY)
    expect(guard.map((r) => r.id)).toEqual(['a-future']) // the past one does not block

    const flagged = await duplicateSeriesIds()
    expect([...flagged].sort()).toEqual(['A', 'B']) // date-blind; C has one open
  })
})

// M7 §8.5 — behaviour pins. queries.ts does NOT change; these prove the read
// path already handles waiting_for and someday rows inside a project.
describe('db/queries — M7 action kinds', () => {
  it('projectActionsReturnsEveryOpenStatus', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'n', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'w', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's', status: 'someday', project_id: 'P', sort_key: 3 })
    await addItem({ id: 'd', status: 'done', project_id: 'P', sort_key: 4 })
    await addItem({
      id: 'gone',
      status: 'next_action',
      project_id: 'P',
      sort_key: 5,
      deleted_at: ts(99),
    })

    const rows = await projectActions('P')
    expect(rows.map((r) => r.id)).toEqual(['n', 'w', 's', 'd'])
  })

  it('leaderIgnoresWaitingAndSomedayRows', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'w', status: 'waiting_for', project_id: 'P', sort_key: 0 })
    await addItem({ id: 's', status: 'someday', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'n', status: 'next_action', project_id: 'P', sort_key: 2 })

    expect(await leadingNextActionId('P')).toBe('n')
  })

  it('projectOfOnlyWaitingRowsIsStalled', async () => {
    await addProject({ id: 'P', status: 'active' })
    await addItem({ id: 'w1', status: 'waiting_for', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'w2', status: 'waiting_for', project_id: 'P', sort_key: 2 })

    const p = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(p.stalled).toBe(true)
    expect(p.nextActionId).toBeNull()
    expect(p.openCount).toBe(2)
  })

  it('projectOfOnlySomedayRowsIsStalled', async () => {
    await addProject({ id: 'P', status: 'active' })
    await addItem({ id: 's1', status: 'someday', project_id: 'P', sort_key: 1 })
    await addItem({ id: 's2', status: 'someday', project_id: 'P', sort_key: 2 })

    const p = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(p.stalled).toBe(true)
    expect(p.openCount).toBe(2)
  })

  it('waitingProjectRowAppearsInEngageWaiting', async () => {
    await addProject({ id: 'P' })
    await addItem({
      id: 'w',
      status: 'waiting_for',
      project_id: 'P',
      delegated_to: 'Alex',
    })

    const waiting = await engageList({ list: 'waiting', contextIds: [] }, TODAY)
    expect(waiting.map((r) => r.id)).toEqual(['w'])
    const next = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(next.map((r) => r.id)).not.toContain('w')
  })

  it('deferredWaitingRowIsInScheduledNotWaiting', async () => {
    await addItem({
      id: 'w',
      status: 'waiting_for',
      defer_date: TOMORROW,
    })

    const waiting = await engageList({ list: 'waiting', contextIds: [] }, TODAY)
    expect(waiting.map((r) => r.id)).not.toContain('w')
    const scheduled = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    expect(scheduled.map((r) => r.id)).toContain('w')
  })

  it('somedayProjectRowKeepsShowingWhenDeferred', async () => {
    await addProject({ id: 'P' })
    await addItem({
      id: 's',
      status: 'someday',
      project_id: 'P',
      defer_date: TOMORROW,
    })

    const someday = await engageList({ list: 'someday', contextIds: [] }, TODAY)
    expect(someday.map((r) => r.id)).toContain('s')
  })

  it('delegatingTheLeaderDoesNotChangeTheProjectRow', async () => {
    await addProject({ id: 'P', status: 'active' })
    await addItem({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 })
    const pBefore = await db.projects.get('P')

    await delegateItem('X', 'Alex')

    expect(await db.projects.get('P')).toEqual(pBefore) // byte-identical
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(true)
  })

  // --- M8 §8.5: the read path after an undo (behaviour pins) ---------------

  it('restoredItemReappearsInEveryList', async () => {
    await addItem({ id: 'a', status: 'next_action', created_at: ts(10) })
    await addItem({ id: 'b', status: 'next_action', created_at: ts(20) })
    const list = () =>
      engageList({ list: 'next', contextIds: [] }, TODAY).then((r) =>
        r.map((x) => x.id),
      )
    expect(await list()).toEqual(['a', 'b'])

    const refs = await deleteItem('a')
    expect(await list()).toEqual(['b']) // absent while tombstoned

    await undoDelete(refs)
    expect(await list()).toEqual(['a', 'b']) // back, in its original sort slot
  })

  it('undoneCompletionReappearsInNext', async () => {
    await addItem({ id: 'x', status: 'next_action', created_at: ts(10) })
    const list = () =>
      engageList({ list: 'next', contextIds: [] }, TODAY).then((r) =>
        r.map((y) => y.id),
      )

    const { spawned } = await setItemStatus('x', 'done')
    expect(await list()).toEqual([]) // absent while done

    await undoComplete({
      sourceId: 'x',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: spawned,
    })
    expect(await list()).toEqual(['x'])
  })

  it('aRestoredLinkToATombstonedContextRendersNoChip', async () => {
    await addItem({ id: 'X', status: 'next_action' })
    await db.contexts.add({
      id: 'C',
      name: '@c',
      created_at: ts(++seq),
      updated_at: ts(seq),
      deleted_at: null,
      server_seq: 0,
      live: 1,
    } as ContextRow)
    await addLink('L', 'X', 'C')

    const refs = await deleteItem('X') // tombstones X and link L
    await deleteContext('C') // only tombstones LIVE links — L is already dead
    await undoDelete(refs) // restores X and L; C stays tombstoned

    const map = await contextsForItems(['X'])
    expect(map.get('X') ?? []).toEqual([]) // dangling link filtered by c.live === 1
  })

  it('undoneCompletionOfALeaderReturnsItToTheSlot', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'Y', status: 'next_action', project_id: 'P', sort_key: 2 })
    const yBefore = await db.items.get('Y')
    expect(await leadingNextActionId('P')).toBe('X')

    const { spawned } = await setItemStatus('X', 'done')
    expect(await leadingNextActionId('P')).toBe('Y')

    await undoComplete({
      sourceId: 'X',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: spawned,
    })

    expect(await leadingNextActionId('P')).toBe('X')
    expect(await db.items.get('Y')).toEqual(yBefore) // Y was never written
  })
})
