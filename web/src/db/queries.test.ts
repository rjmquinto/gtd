import { describe, expect, it } from 'vitest'
import queriesSource from './queries.ts?raw'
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
  leadingNextActionId,
  localToday,
  openInstancesOfSeries,
  pendingItemIds,
  projectActions,
  projectSummaries,
} from './queries'
import {
  delegateItem,
  deleteContext,
  deleteItem,
  editItem,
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

  it('deferredBoundaryIsUnchanged', () => {
    const mk = (defer: string | null): ItemRow => ({ defer_date: defer }) as ItemRow
    // deferred: yesterday=false, today=false, tomorrow=true
    expect(isDeferred(mk(YESTERDAY), TODAY)).toBe(false)
    expect(isDeferred(mk(TODAY), TODAY)).toBe(false)
    expect(isDeferred(mk(TOMORROW), TODAY)).toBe(true)
    expect(isDeferred(mk(null), TODAY)).toBe(false)
  })

  it('inboxQueueExcludesDeferredButShowsThemInTheGroup', async () => {
    await addItem({ id: 'plain', status: 'inbox', created_at: ts(10) })
    await addItem({ id: 'today', status: 'inbox', defer_date: TODAY, created_at: ts(11) })
    await addItem({ id: 'weekout', status: 'inbox', defer_date: NEXT_MONTH, created_at: ts(12) })

    expect((await inboxQueue(TODAY)).map((r) => r.id)).toEqual(['plain', 'today'])
    expect((await inboxDeferred(TODAY)).map((r) => r.id)).toEqual(['weekout'])
  })

  it('engageNextExcludesDeferredIncludesAPastOccurrence', async () => {
    await addItem({ id: 'plain', status: 'next_action' })
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW })
    await addItem({
      id: 'past-occ',
      status: 'next_action',
      occurrence_date: `${YESTERDAY}T00:00`,
    })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id).sort()).toEqual(['past-occ', 'plain'])
  })

  // sortNextKeysOnOccurrenceThenCreated: occurrence ascending (including the
  // time), then undated rows in (created_at, id) order.
  it('sortNextKeysOnOccurrenceThenCreated', async () => {
    await addItem({ id: 'z-undated', status: 'next_action', created_at: ts(9) })
    await addItem({
      id: 'x',
      status: 'next_action',
      occurrence_date: `${TODAY}T16:00`,
      created_at: ts(1),
    })
    await addItem({
      id: 'y',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      created_at: ts(2),
    })
    await addItem({ id: 'w-undated', status: 'next_action', created_at: ts(5) })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    // occurrence ascending (y before x, 09:00 before 16:00), then undated by
    // (created_at, id) — w-undated (ts5) before z-undated (ts9).
    expect(rows.map((r) => r.id)).toEqual(['y', 'x', 'w-undated', 'z-undated'])
  })

  // aPastOneOffSortsToTheTopOfNext: this is what replaces the overdue badge —
  // a one-off dated in the past floats above everything, including a future
  // one-off and undated rows.
  it('aPastOneOffSortsToTheTopOfNext', async () => {
    await addItem({ id: 'undated-1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'undated-2', status: 'next_action', created_at: ts(2) })
    await addItem({
      id: 'future',
      status: 'next_action',
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })
    await addItem({
      id: 'past',
      status: 'next_action',
      occurrence_date: `${YESTERDAY}T00:00`,
    })

    const rows = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(rows[0].id).toBe('past')
  })

  // aPastOneOffIsStillInScheduled: membership is date-blind on occurrence_date.
  it('aPastOneOffIsStillInScheduled', async () => {
    await addItem({
      id: 'past',
      status: 'next_action',
      occurrence_date: `${YESTERDAY}T00:00`,
    })

    const rows = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).toContain('past')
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

  it('engageScheduledListsDeferredAndScheduled', async () => {
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW, created_at: ts(1) })
    await addItem({ id: 'occ', status: 'next_action', occurrence_date: `${NEXT_MONTH}T10:00`, created_at: ts(2) })
    await addItem({ id: 'bare', status: 'next_action', created_at: ts(3) })

    const rows = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['deferred', 'occ'])
  })

  // scheduledNoLongerAdmitsARowOnADueDateAlone: a row with no defer and no
  // occurrence (a stale client could still create one, since the wire simply
  // drops a due_date key) is absent from scheduled and present in next,
  // ordered as undated.
  it('scheduledNoLongerAdmitsARowOnADueDateAlone', async () => {
    await addItem({ id: 'bare', status: 'next_action', created_at: ts(1) })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    expect(scheduled.map((r) => r.id)).not.toContain('bare')
    const next = await engageList({ list: 'next', contextIds: [] }, TODAY)
    expect(next.map((r) => r.id)).toContain('bare')
  })

  // scheduledKeyFallsBackToTheOccurrenceDay: defer_date ?? dateOf(occurrence),
  // then occurrence_date (so 09:00 precedes 16:00 on the same day), then
  // (created_at, id).
  it('scheduledKeyFallsBackToTheOccurrenceDay', async () => {
    await addItem({
      id: 'occ-late',
      status: 'next_action',
      occurrence_date: `${TODAY}T16:00`,
      created_at: ts(1),
    })
    await addItem({
      id: 'occ-early',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      created_at: ts(2),
    })
    await addItem({
      id: 'deferred',
      status: 'next_action',
      defer_date: TOMORROW,
      created_at: ts(3),
    })

    const rows = await engageList({ list: 'scheduled', contextIds: [] }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['occ-early', 'occ-late', 'deferred'])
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

// M10 — the removal is genuinely complete, not a dead branch.
describe('db/queries — M10 due_date removal', () => {
  it('queriesExportsNoOverduePredicate', () => {
    expect(queriesSource).not.toContain('isOverdue')
    expect(queriesSource).not.toContain('isDueToday')
    expect(queriesSource).not.toContain('overdueCount')
    expect(queriesSource).not.toContain('due_date')
  })
})


// M11 — pendingItemIds (§7.5) and the read-side pins that follow from editItem.
describe('db/queries — M11 pendingItemIds and editItem-neutral reads', () => {
  it('pendingItemIdsCountsAPendingLinkAsItsItem', async () => {
    await addItem({ id: 'I' })
    await db.contexts.add({
      id: 'A',
      name: '@a',
      created_at: ts(++seq),
      updated_at: ts(seq),
      deleted_at: null,
      server_seq: 0,
      live: 1,
    })
    await addLink('L', 'I', 'A')
    await db.outbox.add({
      kind: 'item_context',
      id: 'L',
      updated_at: ts(seq),
      attempts: 0,
      last_error: null,
    })

    expect(await pendingItemIds()).toEqual(new Set(['I']))
  })

  it('pendingItemIdsCountsAPendingLinkTombstone', async () => {
    await addItem({ id: 'I' })
    await db.contexts.add({
      id: 'A',
      name: '@a',
      created_at: ts(++seq),
      updated_at: ts(seq),
      deleted_at: null,
      server_seq: 0,
      live: 1,
    })
    await addLink('L', 'I', 'A', 0)
    await db.outbox.add({
      kind: 'item_context',
      id: 'L',
      updated_at: ts(seq),
      attempts: 0,
      last_error: null,
    })

    expect(await pendingItemIds()).toContain('I')
  })

  it('pendingItemIdsStillCountsItemEntriesAndNothingElse', async () => {
    await addItem({ id: 'J' })
    await addItem({ id: 'K' })
    await db.outbox.add({
      kind: 'item',
      id: 'J',
      updated_at: ts(++seq),
      attempts: 0,
      last_error: null,
    })
    await db.outbox.add({
      kind: 'context',
      id: 'some-context',
      updated_at: ts(++seq),
      attempts: 0,
      last_error: null,
    })
    // An item_context entry whose link row is absent contributes nothing and
    // must not throw.
    await db.outbox.add({
      kind: 'item_context',
      id: 'missing-link',
      updated_at: ts(++seq),
      attempts: 0,
      last_error: null,
    })

    await expect(pendingItemIds()).resolves.toEqual(new Set(['J']))
  })

  it('engageFilterDropsARowOnceItsOnlyFilteredContextIsRemoved', async () => {
    await addItem({ id: 'X', status: 'next_action' })
    await db.contexts.bulkAdd([
      { id: 'home', name: '@home', created_at: ts(++seq), updated_at: ts(seq), deleted_at: null, server_seq: 0, live: 1 },
      { id: 'errands', name: '@errands', created_at: ts(++seq), updated_at: ts(seq), deleted_at: null, server_seq: 0, live: 1 },
    ])
    await addLink('L', 'X', 'home')

    const homeFilter = { list: 'next' as const, contextIds: ['home'] }
    const errandsFilter = { list: 'next' as const, contextIds: ['errands'] }
    const unfiltered = { list: 'next' as const, contextIds: [] }
    const today = localToday()

    expect((await engageList(homeFilter, today)).map((r) => r.id)).toContain('X')

    await editItem('X', { contexts: { add: ['errands'], remove: ['home'] } })

    expect((await engageList(homeFilter, today)).map((r) => r.id)).not.toContain('X')
    expect((await engageList(unfiltered, today)).map((r) => r.id)).toContain('X')
    expect((await engageList(errandsFilter, today)).map((r) => r.id)).toContain('X')
  })

  it('aTitleEditNeverReordersAnyList', async () => {
    const today = localToday()
    for (const list of ['next', 'waiting', 'someday'] as const) {
      const status = list === 'next' ? 'next_action' : list === 'waiting' ? 'waiting_for' : 'someday'
      await addItem({ id: `${list}-1`, status })
      await addItem({ id: `${list}-2`, status })
      await addItem({ id: `${list}-3`, status })
    }
    await addItem({ id: 'sched-1', status: 'next_action', occurrence_date: '2026-01-01T00:00' })
    await addItem({ id: 'sched-2', status: 'next_action', occurrence_date: '2026-02-01T00:00' })
    await addItem({ id: 'sched-3', status: 'next_action', occurrence_date: '2026-03-01T00:00' })
    await addProject({ id: 'P' })
    await addItem({ id: 'proj-1', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'proj-2', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'proj-3', status: 'next_action', project_id: 'P', sort_key: 3 })

    const before: Record<string, string[]> = {
      next: (await engageList({ list: 'next', contextIds: [] }, today)).map((r) => r.id),
      waiting: (await engageList({ list: 'waiting', contextIds: [] }, today)).map((r) => r.id),
      someday: (await engageList({ list: 'someday', contextIds: [] }, today)).map((r) => r.id),
      scheduled: (await engageList({ list: 'scheduled', contextIds: [] }, today)).map((r) => r.id),
      project: (await projectActions('P')).map((r) => r.id),
    }

    for (const title of ['AAA', 'zzz']) {
      await editItem('next-2', { title })
      await editItem('waiting-2', { title })
      await editItem('someday-2', { title })
      await editItem('sched-2', { title })
      await editItem('proj-2', { title })

      const after: Record<string, string[]> = {
        next: (await engageList({ list: 'next', contextIds: [] }, today)).map((r) => r.id),
        waiting: (await engageList({ list: 'waiting', contextIds: [] }, today)).map((r) => r.id),
        someday: (await engageList({ list: 'someday', contextIds: [] }, today)).map((r) => r.id),
        scheduled: (await engageList({ list: 'scheduled', contextIds: [] }, today)).map((r) => r.id),
        project: (await projectActions('P')).map((r) => r.id),
      }
      expect(after).toEqual(before)
    }
  })
})
