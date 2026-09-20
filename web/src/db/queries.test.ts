import { describe, expect, it, vi } from 'vitest'
import queriesSource from './queries.ts?raw'
import {
  db,
  type ContextRow,
  type ItemContextRow,
  type ItemRow,
  type ProjectRow,
} from './schema'
import type { EngageList } from '../routes'
import {
  contextsForItems,
  duplicateSeriesIds,
  engageList,
  engageTab,
  inboxDeferred,
  inboxQueue,
  isDeferred,
  isUpcoming,
  leadingNextActionId,
  localToday,
  openInstancesOfSeries,
  pendingItemIds,
  projectActions,
  projectSummaries,
  showFromDay,
  untaggedCount,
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

async function addContext(id: string, name: string, live = 1): Promise<void> {
  await db.contexts.add({
    id,
    name,
    created_at: ts(++seq),
    updated_at: ts(seq),
    deleted_at: live ? null : ts(seq),
    server_seq: 0,
    live,
  } as ContextRow)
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

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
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

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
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

    const rows = await engageList({ list: 'next', contextIds: ['ctx-errands'], untagged: false }, TODAY)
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
      { list: 'next', contextIds: ['ctx-home', 'ctx-work'], untagged: false },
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

    const rows = await engageList({ list: 'waiting', contextIds: ['ctx-home'], untagged: false }, TODAY)
    expect(rows.map((r) => r.id).sort()).toEqual(['waiting_for-both', 'waiting_for-home'])
  })

  it('engageWaitingAndSomedayLists', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'w1', status: 'waiting_for', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'w2', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'someday' })
    await addItem({ id: 's2', status: 'someday' })
    await addItem({ id: 'n1', status: 'next_action' })

    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)
    // both waiting rows survive — the leading-action rule is NOT applied here
    expect(waiting.map((r) => r.id).sort()).toEqual(['w1', 'w2'])

    const someday = await engageList({ list: 'someday', contextIds: [], untagged: false }, TODAY)
    expect(someday.map((r) => r.id).sort()).toEqual(['s1', 's2'])
  })

  it('engageContextFilterIgnoresTombstonedLinks', async () => {
    await addItem({ id: 'x', status: 'next_action' })
    await addItem({ id: 'y', status: 'next_action' })
    await addLink('live-link', 'y', 'ctx-a') // y is genuinely tagged
    await addLink('dead-link', 'x', 'ctx-a', 0) // x was tagged then untagged

    const rows = await engageList({ list: 'next', contextIds: ['ctx-a'], untagged: false }, TODAY)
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

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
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

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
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

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(rows[0].id).toBe('past')
  })

  it('engageUndatedOrderIsUnchangedFromM4', async () => {
    await addItem({ id: 'k2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'k4', status: 'next_action', created_at: ts(4) })
    await addItem({ id: 'k1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'k3', status: 'next_action', created_at: ts(3) })

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    // undated rows keep M4's (created_at, id) order among themselves
    expect(rows.map((r) => r.id)).toEqual(['k1', 'k2', 'k3', 'k4'])
  })

  it('engageWaitingExcludesDeferredSomedayShowsIt', async () => {
    await addItem({ id: 'w', status: 'waiting_for', defer_date: TOMORROW })
    await addItem({ id: 's', status: 'someday', defer_date: TOMORROW })

    expect((await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)).map((r) => r.id)).toEqual([])
    expect((await engageList({ list: 'someday', contextIds: [], untagged: false }, TODAY)).map((r) => r.id)).toEqual(['s'])
  })

  it('engageScheduledListsDeferredAndScheduled', async () => {
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW, created_at: ts(1) })
    await addItem({ id: 'occ', status: 'next_action', occurrence_date: `${NEXT_MONTH}T10:00`, created_at: ts(2) })
    await addItem({ id: 'bare', status: 'next_action', created_at: ts(3) })

    const rows = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['deferred', 'occ'])
  })

  // scheduledNoLongerAdmitsARowOnADueDateAlone: a row with no defer and no
  // occurrence (a stale client could still create one, since the wire simply
  // drops a due_date key) is absent from scheduled and present in next,
  // ordered as undated.
  it('scheduledNoLongerAdmitsARowOnADueDateAlone', async () => {
    await addItem({ id: 'bare', status: 'next_action', created_at: ts(1) })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).not.toContain('bare')
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('bare')
  })

  it('engageLeaderRulesUnchangedAndFilterComposes', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'p-home', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'p-errand', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 's1', status: 'next_action', project_id: null })
    await addLink('lh', 'p-home', 'ctx-home')
    await addLink('le', 'p-errand', 'ctx-errands')
    await addLink('ls', 's1', 'ctx-errands')

    const rows = await engageList({ list: 'next', contextIds: ['ctx-errands'], untagged: false }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['s1'])
  })

  it('deferredLeaderStillLeadsButIsFilteredFromEngage', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1, defer_date: NEXT_MONTH })
    await addItem({ id: 'M', status: 'next_action', project_id: 'P', sort_key: 2 })

    expect(await leadingNextActionId('P')).toBe('L') // date-blind
    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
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

    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)
    expect(waiting.map((r) => r.id)).toEqual(['w'])
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).not.toContain('w')
  })

  it('deferredWaitingRowIsInScheduledNotWaiting', async () => {
    await addItem({
      id: 'w',
      status: 'waiting_for',
      defer_date: TOMORROW,
    })

    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)
    expect(waiting.map((r) => r.id)).not.toContain('w')
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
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

    const someday = await engageList({ list: 'someday', contextIds: [], untagged: false }, TODAY)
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
      engageList({ list: 'next', contextIds: [], untagged: false }, TODAY).then((r) =>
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
      engageList({ list: 'next', contextIds: [], untagged: false }, TODAY).then((r) =>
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

    const homeFilter = { list: 'next' as const, contextIds: ['home'], untagged: false }
    const errandsFilter = { list: 'next' as const, contextIds: ['errands'], untagged: false }
    const unfiltered = { list: 'next' as const, contextIds: [], untagged: false }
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
      next: (await engageList({ list: 'next', contextIds: [], untagged: false }, today)).map((r) => r.id),
      waiting: (await engageList({ list: 'waiting', contextIds: [], untagged: false }, today)).map((r) => r.id),
      someday: (await engageList({ list: 'someday', contextIds: [], untagged: false }, today)).map((r) => r.id),
      scheduled: (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, today)).map((r) => r.id),
      project: (await projectActions('P')).map((r) => r.id),
    }

    for (const title of ['AAA', 'zzz']) {
      await editItem('next-2', { title })
      await editItem('waiting-2', { title })
      await editItem('someday-2', { title })
      await editItem('sched-2', { title })
      await editItem('proj-2', { title })

      const after: Record<string, string[]> = {
        next: (await engageList({ list: 'next', contextIds: [], untagged: false }, today)).map((r) => r.id),
        waiting: (await engageList({ list: 'waiting', contextIds: [], untagged: false }, today)).map((r) => r.id),
        someday: (await engageList({ list: 'someday', contextIds: [], untagged: false }, today)).map((r) => r.id),
        scheduled: (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, today)).map((r) => r.id),
        project: (await projectActions('P')).map((r) => r.id),
      }
      expect(after).toEqual(before)
    }
  })
})

// ===========================================================================
// M12 — one Engage membership function: each task in at most one tab
// ===========================================================================
//
// TODAY = 2026-06-15 (a Monday), Y = 2026-06-14, T = 2026-06-16,
// F = 2026-07-15 — the same TODAY/YESTERDAY/TOMORROW/NEXT_MONTH constants the
// M5 suite above already uses.

// fullRow builds a plain ItemRow object (no Dexie write) for the pure
// engageTab/showFromDay/isUpcoming tests.
function fullRow(over: Partial<ItemRow> & { id: string }): ItemRow {
  return {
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
    created_at: ts(1),
    updated_at: ts(1),
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as ItemRow
}

// The §3.4 table: 38 rows, each with its expected tab (null === "none").
const M12_FIXTURE: { row: Partial<ItemRow> & { id: string }; tab: EngageList | null }[] = [
  { row: { id: 'n-plain', status: 'next_action' }, tab: 'next' },
  { row: { id: 'n-defer-t', status: 'next_action', defer_date: TOMORROW }, tab: 'scheduled' },
  { row: { id: 'n-defer-today', status: 'next_action', defer_date: TODAY }, tab: 'next' },
  { row: { id: 'n-defer-y', status: 'next_action', defer_date: YESTERDAY }, tab: 'next' },
  { row: { id: 'n-occ-t', status: 'next_action', occurrence_date: `${TOMORROW}T09:00` }, tab: 'scheduled' },
  { row: { id: 'n-occ-today-late', status: 'next_action', occurrence_date: `${TODAY}T23:30` }, tab: 'next' },
  { row: { id: 'n-occ-y', status: 'next_action', occurrence_date: `${YESTERDAY}T00:00` }, tab: 'next' },
  {
    row: { id: 'n-lead-elapsed', status: 'next_action', defer_date: YESTERDAY, occurrence_date: `${NEXT_MONTH}T10:00` },
    tab: 'next',
  },
  {
    row: { id: 'n-lead-pending', status: 'next_action', defer_date: TOMORROW, occurrence_date: `${NEXT_MONTH}T10:00` },
    tab: 'scheduled',
  },
  {
    row: { id: 'n-defer-after-occ', status: 'next_action', defer_date: TOMORROW, occurrence_date: `${YESTERDAY}T00:00` },
    tab: 'scheduled',
  },
  {
    row: {
      id: 'n-repeat-f',
      status: 'next_action',
      occurrence_date: `${NEXT_MONTH}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'n-repeat-f',
    },
    tab: 'scheduled',
  },
  {
    row: {
      id: 'n-repeat-y',
      status: 'next_action',
      occurrence_date: `${YESTERDAY}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'n-repeat-y',
    },
    tab: 'next',
  },
  { row: { id: 'PL', status: 'next_action', project_id: 'P', sort_key: 1 }, tab: 'next' },
  { row: { id: 'p-undated', status: 'next_action', project_id: 'P', sort_key: 2 }, tab: null },
  {
    row: { id: 'p-defer-t', status: 'next_action', project_id: 'P', sort_key: 3, defer_date: TOMORROW },
    tab: null,
  },
  {
    row: { id: 'p-occ-y', status: 'next_action', project_id: 'P', sort_key: 4, occurrence_date: `${YESTERDAY}T00:00` },
    tab: 'next',
  },
  {
    row: { id: 'p-occ-t', status: 'next_action', project_id: 'P', sort_key: 5, occurrence_date: `${TOMORROW}T00:00` },
    tab: 'scheduled',
  },
  {
    row: {
      id: 'p-repeat-f',
      status: 'next_action',
      project_id: 'P',
      sort_key: 6,
      occurrence_date: `${NEXT_MONTH}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'p-repeat-f',
    },
    tab: 'scheduled',
  },
  { row: { id: 'QL', status: 'next_action', project_id: 'Q', sort_key: 1, defer_date: TOMORROW }, tab: 'scheduled' },
  { row: { id: 'q-undated', status: 'next_action', project_id: 'Q', sort_key: 2 }, tab: null },
  { row: { id: 'w-plain', status: 'waiting_for' }, tab: 'waiting' },
  { row: { id: 'w-defer-t', status: 'waiting_for', defer_date: TOMORROW }, tab: 'scheduled' },
  { row: { id: 'w-occ-t', status: 'waiting_for', occurrence_date: `${TOMORROW}T00:00` }, tab: 'waiting' },
  { row: { id: 'w-occ-y', status: 'waiting_for', occurrence_date: `${YESTERDAY}T00:00` }, tab: 'waiting' },
  { row: { id: 'w-in-p', status: 'waiting_for', project_id: 'P', sort_key: 0 }, tab: 'waiting' },
  {
    row: { id: 'w-lead', status: 'waiting_for', defer_date: TOMORROW, occurrence_date: `${NEXT_MONTH}T10:00` },
    tab: 'scheduled',
  },
  {
    row: {
      id: 'w-repeat-f',
      status: 'waiting_for',
      project_id: 'P',
      sort_key: 10,
      occurrence_date: `${NEXT_MONTH}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'w-repeat-f',
    },
    tab: 'waiting',
  },
  { row: { id: 'w-defer-today', status: 'waiting_for', defer_date: TODAY }, tab: 'waiting' },
  {
    row: { id: 'w-defer-y-occ-f', status: 'waiting_for', defer_date: YESTERDAY, occurrence_date: `${NEXT_MONTH}T00:00` },
    tab: 'waiting',
  },
  { row: { id: 's-plain', status: 'someday' }, tab: 'someday' },
  { row: { id: 's-defer-t', status: 'someday', defer_date: TOMORROW }, tab: 'someday' },
  {
    row: { id: 's-occ-t', status: 'someday', project_id: 'P', sort_key: 20, occurrence_date: `${TOMORROW}T00:00` },
    tab: 'someday',
  },
  { row: { id: 'i-plain', status: 'inbox' }, tab: null },
  { row: { id: 'i-defer-t', status: 'inbox', defer_date: TOMORROW }, tab: null },
  { row: { id: 'r-ref', status: 'reference' }, tab: null },
  {
    row: {
      id: 'd-done',
      status: 'done',
      occurrence_date: `${NEXT_MONTH}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'd-done',
    },
    tab: null,
  },
  { row: { id: 't-trash', status: 'trash' }, tab: null },
  { row: { id: 'x-gone', status: 'next_action', live: 0 }, tab: null },
]

const M12_LEADER_OF = (pid: string): string | null =>
  pid === 'P' ? 'PL' : pid === 'Q' ? 'QL' : null

describe('db/queries — M12 engageTab', () => {
  it('engageTabTable', () => {
    const got: Record<string, EngageList | null> = {}
    const want: Record<string, EngageList | null> = {}
    for (const { row, tab } of M12_FIXTURE) {
      got[row.id] = engageTab(fullRow(row), TODAY, M12_LEADER_OF)
      want[row.id] = tab
    }
    expect(got).toEqual(want)
  })

  it('engageListsPartitionTheMirror', async () => {
    for (const { row } of M12_FIXTURE) await addItem(row)

    const lists: EngageList[] = ['scheduled', 'next', 'waiting', 'someday']
    const seen = new Map<string, EngageList>()
    let unionSize = 0
    for (const list of lists) {
      const rows = await engageList({ list, contextIds: [], untagged: false }, TODAY)
      for (const r of rows) {
        expect(seen.has(r.id)).toBe(false) // never in two lists
        seen.set(r.id, list)
        unionSize++
      }
    }

    const nonNullCount = M12_FIXTURE.filter((f) => f.tab !== null).length
    expect(unionSize).toBe(nonNullCount)

    for (const { row, tab } of M12_FIXTURE) {
      if (tab === null) expect(seen.has(row.id)).toBe(false)
      else expect(seen.get(row.id)).toBe(tab)
    }

    expect(await leadingNextActionId('P')).toBe('PL')
    expect(await leadingNextActionId('Q')).toBe('QL')
  })

  it('showFromDayIsDeferElseOccurrenceDay', () => {
    const mk = (defer: string | null, occ: string | null) =>
      fullRow({ id: 'x', defer_date: defer, occurrence_date: occ })
    expect(showFromDay(mk(null, null))).toBeNull()
    expect(showFromDay(mk(TOMORROW, null))).toBe(TOMORROW)
    expect(showFromDay(mk(null, `${TOMORROW}T14:00`))).toBe(TOMORROW)
    expect(showFromDay(mk(YESTERDAY, `${TOMORROW}T14:00`))).toBe(YESTERDAY)
    expect(showFromDay(mk(NEXT_MONTH, `${TOMORROW}T14:00`))).toBe(NEXT_MONTH)
  })

  it('isUpcomingBoundaryIsStrict', () => {
    expect(isUpcoming(fullRow({ id: 'a', defer_date: YESTERDAY }), TODAY)).toBe(false)
    expect(isUpcoming(fullRow({ id: 'b', defer_date: TODAY }), TODAY)).toBe(false)
    expect(isUpcoming(fullRow({ id: 'c', defer_date: TOMORROW }), TODAY)).toBe(true)
    expect(
      isUpcoming(fullRow({ id: 'd', occurrence_date: `${TODAY}T23:59` }), TODAY),
    ).toBe(false)
  })

  it('aFutureOneOffIsInScheduledNotNext', async () => {
    await addItem({ id: 'x', status: 'next_action', occurrence_date: `${TOMORROW}T09:00` })
    expect(
      (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)).map((r) => r.id),
    ).toContain('x')
    expect(
      (await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)).map((r) => r.id),
    ).not.toContain('x')
  })

  // aPastOneOffIsInNextNotScheduled — REPLACES aPastOneOffIsStillInScheduled
  it('aPastOneOffIsInNextNotScheduled', async () => {
    await addItem({ id: 'past', status: 'next_action', occurrence_date: `${YESTERDAY}T00:00` })
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next[0].id).toBe('past')
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).not.toContain('past')
  })

  it('aOneOffTodayIsInNextWhateverItsTime', async () => {
    await addItem({ id: 'midnight', status: 'next_action', occurrence_date: `${TODAY}T00:00`, created_at: ts(1) })
    await addItem({ id: 'late', status: 'next_action', occurrence_date: `${TODAY}T23:59`, created_at: ts(2) })
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['midnight', 'late'])
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual([])
  })

  it('aLeadTimeDeferBringsADatedRowIntoNextBeforeItsDay', async () => {
    await addItem({ id: 'u', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'past', status: 'next_action', occurrence_date: `${YESTERDAY}T00:00` })
    await addItem({
      id: 'lead',
      status: 'next_action',
      defer_date: YESTERDAY,
      occurrence_date: `${NEXT_MONTH}T10:00`,
    })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['past', 'lead', 'u'])
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual([])
  })

  it('aDeferLaterThanTheOccurrenceHoldsTheRow', async () => {
    await addItem({
      id: 'x',
      status: 'next_action',
      defer_date: TOMORROW,
      occurrence_date: `${YESTERDAY}T00:00`,
    })
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toContain('x')
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).not.toContain('x')
    const nextAtT = await engageList({ list: 'next', contextIds: [], untagged: false }, TOMORROW)
    expect(nextAtT.map((r) => r.id)).toContain('x')
  })

  it('aWaitingRowIsSnoozedOnlyByAFutureDefer', async () => {
    await addItem({ id: 'a', status: 'waiting_for', defer_date: TOMORROW })
    await addItem({ id: 'b', status: 'waiting_for', occurrence_date: `${TOMORROW}T00:00` })
    await addItem({
      id: 'c',
      status: 'waiting_for',
      defer_date: TOMORROW,
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })
    await addItem({
      id: 'd',
      status: 'waiting_for',
      occurrence_date: `${NEXT_MONTH}T00:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'd',
    })
    await addItem({ id: 'e', status: 'waiting_for', occurrence_date: `${YESTERDAY}T00:00` })
    await addItem({ id: 'f', status: 'waiting_for', defer_date: TODAY })
    await addItem({
      id: 'g',
      status: 'waiting_for',
      defer_date: YESTERDAY,
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })

    const at = async (today: string, list: 'waiting' | 'scheduled' | 'next') =>
      (await engageList({ list, contextIds: [], untagged: false }, today)).map((r) => r.id).sort()

    expect(await at(TODAY, 'scheduled')).toEqual(['a', 'c'])
    expect(await at(TODAY, 'waiting')).toEqual(['b', 'd', 'e', 'f', 'g'])

    for (const day of [TOMORROW, '2026-07-14']) {
      expect(await at(day, 'waiting')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    }
    for (const day of [TODAY, TOMORROW, '2026-07-14']) {
      expect(await at(day, 'next')).toEqual([])
    }
  })

  it('somedayIgnoresDates', async () => {
    await addItem({ id: 'a', status: 'someday', defer_date: TOMORROW })
    await addItem({ id: 'b', status: 'someday', occurrence_date: `${TOMORROW}T00:00` })
    await addItem({
      id: 'c',
      status: 'someday',
      defer_date: TOMORROW,
      occurrence_date: `${TOMORROW}T00:00`,
    })

    const someday = await engageList({ list: 'someday', contextIds: [], untagged: false }, TODAY)
    expect(someday.map((r) => r.id).sort()).toEqual(['a', 'b', 'c'])
    for (const list of ['scheduled', 'next', 'waiting'] as const) {
      const rows = await engageList({ list, contextIds: [], untagged: false }, TODAY)
      expect(rows.map((r) => r.id)).toEqual([])
    }
  })

  it('aDatedProjectActionEscapesTheLeaderRule', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({
      id: 'M',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      occurrence_date: `${YESTERDAY}T00:00`,
    })
    await addItem({
      id: 'N',
      status: 'next_action',
      project_id: 'P',
      sort_key: 3,
      occurrence_date: `${TOMORROW}T00:00`,
    })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['M', 'L'])
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['N'])
    expect(await leadingNextActionId('P')).toBe('L')
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(false)
  })

  it('anUndatedOrDeferredNonLeaderIsInNoTab', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'U', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({
      id: 'D',
      status: 'next_action',
      project_id: 'P',
      sort_key: 3,
      defer_date: TOMORROW,
    })

    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const ids = (await engageList({ list, contextIds: [], untagged: false }, TODAY)).map((r) => r.id)
      expect(ids).not.toContain('U')
      expect(ids).not.toContain('D')
    }
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('L')

    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const ids = (await engageList({ list, contextIds: [], untagged: false }, TOMORROW)).map((r) => r.id)
      expect(ids).not.toContain('D')
    }
  })

  it('aFutureDatedLeaderHoldsItsProjectOutOfNext', async () => {
    await addProject({ id: 'P' })
    await addItem({
      id: 'L',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })
    await addItem({ id: 'M', status: 'next_action', project_id: 'P', sort_key: 2 })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toContain('L')
    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const ids = (await engageList({ list, contextIds: [], untagged: false }, TODAY)).map((r) => r.id)
      expect(ids).not.toContain('M')
    }
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual([])
    expect(await leadingNextActionId('P')).toBe('L')
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(false)
  })

  it('scheduledLeaderIsProjectWideNotFilterScoped', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({
      id: 'D',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      defer_date: TOMORROW,
    })
    await addItem({
      id: 'E',
      status: 'next_action',
      project_id: 'P',
      sort_key: 3,
      occurrence_date: `${TOMORROW}T00:00`,
    })
    await addLink('lh', 'L', 'ctx-home')
    await addLink('ld', 'D', 'ctx-errands')
    await addLink('le', 'E', 'ctx-errands')

    const schedErrands = await engageList({ list: 'scheduled', contextIds: ['ctx-errands'], untagged: false }, TODAY)
    expect(schedErrands.map((r) => r.id)).toEqual(['E'])
    const schedHome = await engageList({ list: 'scheduled', contextIds: ['ctx-home'], untagged: false }, TODAY)
    expect(schedHome.map((r) => r.id)).toEqual([])
    const nextErrands = await engageList({ list: 'next', contextIds: ['ctx-errands'], untagged: false }, TODAY)
    expect(nextErrands.map((r) => r.id)).toEqual([])
  })

  it('nextSortPutsMissedThenTodaysDatedWorkAboveUndated', async () => {
    await addItem({ id: 'u1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'u2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'a', status: 'next_action', occurrence_date: '2026-06-12T00:00' })
    await addItem({ id: 'b', status: 'next_action', occurrence_date: `${TODAY}T16:00` })
    await addItem({ id: 'c', status: 'next_action', occurrence_date: `${TODAY}T09:00` })
    await addItem({
      id: 'lead',
      status: 'next_action',
      defer_date: YESTERDAY,
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['a', 'c', 'b', 'lead', 'u1', 'u2'])
  })

  it('scheduledSortsByShowFromDay', async () => {
    await addItem({ id: 'late', status: 'next_action', occurrence_date: `${TOMORROW}T16:00`, created_at: ts(1) })
    await addItem({ id: 'early', status: 'next_action', occurrence_date: `${TOMORROW}T09:00`, created_at: ts(2) })
    await addItem({
      id: 'held',
      status: 'next_action',
      defer_date: '2026-06-17',
      occurrence_date: `${NEXT_MONTH}T00:00`,
      created_at: ts(3),
    })
    await addItem({ id: 'far', status: 'next_action', defer_date: NEXT_MONTH, created_at: ts(4) })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['early', 'late', 'held', 'far'])
  })

  it('aRowsTabOnlyEverMovesFromScheduledToItsOwnTab', () => {
    const days: string[] = []
    for (const d = new Date(2026, 5, 10); d <= new Date(2026, 6, 20); d.setDate(d.getDate() + 1)) {
      days.push(localToday(new Date(d)))
    }
    const seqOf = (row: Partial<ItemRow> & { id: string }) =>
      days.map((day) => engageTab(fullRow(row), day, M12_LEADER_OF))

    for (const { row, tab } of M12_FIXTURE) {
      const seq = seqOf(row)
      if (tab === null) {
        // A row that is "none" at TODAY is "none" on every day.
        expect(seq.every((t) => t === null)).toBe(true)
        continue
      }
      if (row.status === 'someday') {
        // Someday ignores dates entirely — never even a leading "scheduled"
        // run. Checked directly, not via the strip-then-settle loop below,
        // which would silently accept a "scheduled" prefix before settling.
        expect(seq.every((t) => t === 'someday')).toBe(true)
      }
      let i = 0
      while (i < seq.length && seq[i] === 'scheduled') i++
      const settled = seq.slice(i)
      expect(settled.length).toBeGreaterThan(0)
      const value = settled[0]
      expect(settled.every((t) => t === value)).toBe(true)
      if (row.status === 'next_action') expect(value).toBe('next')
      if (row.status === 'waiting_for') expect(value).toBe('waiting')
      if (row.status === 'someday') expect(value).toBe('someday')
    }

    for (const id of ['w-occ-t', 'w-occ-y', 'w-in-p', 'w-repeat-f']) {
      const row = M12_FIXTURE.find((f) => f.row.id === id)!.row
      expect(seqOf(row).every((t) => t === 'waiting')).toBe(true)
    }

    for (const id of [
      'n-defer-t',
      'n-occ-t',
      'n-lead-pending',
      'n-defer-after-occ',
      'n-repeat-f',
      'p-occ-t',
      'p-repeat-f',
      'QL',
      'w-defer-t',
      'w-lead',
    ]) {
      const row = M12_FIXTURE.find((f) => f.row.id === id)!.row
      expect(seqOf(row)[0]).toBe('scheduled')
    }
  })

  it('aRecurringInstanceWaitsInScheduledAndLandsInNextOnItsDay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15 10:00
      await addItem({
        id: 'r',
        status: 'next_action',
        occurrence_date: '2026-06-15T09:00',
        rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
        series_id: 'r',
      })

      const { mintedId } = await setItemStatus('r', 'done')
      expect(mintedId).not.toBeNull()
      const minted = await db.items.get(mintedId!)
      expect(minted!.occurrence_date).toBe('2026-06-22T09:00')

      const at = async (today: string, list: 'next' | 'scheduled') =>
        (await engageList({ list, contextIds: [], untagged: false }, today)).map((r) => r.id)

      expect(await at(TODAY, 'scheduled')).toContain(mintedId)
      expect(await at(TODAY, 'next')).not.toContain(mintedId)
      expect(await at('2026-06-22', 'next')).toContain(mintedId)
      expect(await at('2026-06-22', 'scheduled')).not.toContain(mintedId)
      const nextAt29 = await at('2026-06-29', 'next')
      expect(nextAt29[0]).toBe(mintedId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('twoInstancesOfOneSeriesShareOneTab', async () => {
    await addItem({
      id: 's1',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-06-22T00:00',
    })
    await addItem({
      id: 's2',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-06-23T00:00',
    })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id).sort()).toEqual(['s1', 's2'])
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual([])
    expect(await duplicateSeriesIds()).toContain('S')

    const nextAt23 = await engageList({ list: 'next', contextIds: [], untagged: false }, '2026-06-23')
    expect(nextAt23.map((r) => r.id)).toEqual(['s1', 's2'])
  })

  it('aMintedPastLeadTimeDeferIsNotAnErrorAndLandsInNext', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
      await addItem({
        id: 'r',
        status: 'next_action',
        occurrence_date: '2026-06-15T00:00',
        defer_date: '2026-06-05',
        rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
        series_id: 'r',
      })

      const { mintedId } = await setItemStatus('r', 'done')
      const minted = await db.items.get(mintedId!)
      expect(minted!.occurrence_date).toBe('2026-06-22T00:00')
      expect(minted!.defer_date).toBe('2026-06-12')
      expect(isDeferred(minted!, TODAY)).toBe(false)

      const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
      expect(next.map((r) => r.id)).toContain(mintedId)
      const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
      expect(scheduled.map((r) => r.id)).not.toContain(mintedId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('engageListUsesOnlyTheMembershipFunction', () => {
    const src = queriesSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    const start = src.indexOf('export async function engageList')
    expect(start).toBeGreaterThan(-1)
    const braceStart = src.indexOf('{', start)
    let depth = 0
    let end = braceStart
    for (let i = braceStart; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    const body = src.slice(braceStart, end + 1)
    expect(body).toContain('engageTab(')
    expect(body).not.toContain('isDeferred(')
    expect(body).not.toContain('occurrence_date !== null')
  })

  it('waitingKeepsItsCreatedOrderWhateverItsDates', async () => {
    await addItem({ id: 'w1', status: 'waiting_for', occurrence_date: `${NEXT_MONTH}T00:00`, created_at: ts(1) })
    await addItem({ id: 'w2', status: 'waiting_for', created_at: ts(2) })
    await addItem({ id: 'w3', status: 'waiting_for', defer_date: YESTERDAY, created_at: ts(3) })
    await addItem({ id: 'w4', status: 'waiting_for', occurrence_date: `${YESTERDAY}T00:00`, created_at: ts(4) })

    for (const today of [TODAY, TOMORROW]) {
      const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, today)
      expect(waiting.map((r) => r.id)).toEqual(['w1', 'w2', 'w3', 'w4'])
    }
  })

  it('scheduledHoldsNextActionsAndSnoozedWaitingRows', async () => {
    await addItem({ id: 'n', status: 'next_action', occurrence_date: `${TOMORROW}T00:00` })
    await addItem({ id: 'w', status: 'waiting_for', occurrence_date: `${TOMORROW}T00:00` })
    await addItem({ id: 'wd', status: 'waiting_for', defer_date: TOMORROW })
    await addItem({ id: 's', status: 'someday', defer_date: TOMORROW })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['n', 'wd'])

    for (const { row } of M12_FIXTURE) await addItem(row)
    const fixtureScheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    for (const r of fixtureScheduled) {
      if (r.status === 'waiting_for') {
        expect(r.defer_date).not.toBeNull()
        expect(r.defer_date! > TODAY).toBe(true)
      }
    }
  })
})

// ===========================================================================
// M13 — the "None" (untagged) filter and its per-tab count
// ===========================================================================
// Fixture: TODAY = 2026-06-15 (Mon), T = 2026-06-16, Y = 2026-06-14 (the
// existing TODAY/TOMORROW/YESTERDAY constants above).

describe('db/queries — M13 untagged filter', () => {
  it('untaggedFilterReturnsOnlyRowsWithNoLiveLink', async () => {
    await addContext('home', '@home')
    await addContext('work', '@work')
    await addItem({ id: 'a', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'b', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'c', status: 'next_action', created_at: ts(3) })
    await addItem({ id: 'd', status: 'next_action', created_at: ts(4) })
    await addLink('L1', 'a', 'home')
    await addLink('L2', 'b', 'home')
    await addLink('L3', 'b', 'work')

    const rows = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['c', 'd'])
  })

  it('untaggedComposesWithContextsAsOr', async () => {
    await addContext('home', '@home')
    await addContext('work', '@work')
    await addItem({ id: 'a', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'b', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'c', status: 'next_action', created_at: ts(3) })
    await addItem({ id: 'd', status: 'next_action', created_at: ts(4) })
    await addLink('L1', 'a', 'home')
    await addLink('L2', 'b', 'home')
    await addLink('L3', 'b', 'work')

    const home = await engageList({ list: 'next', contextIds: ['home'], untagged: true }, TODAY)
    expect(home.map((r) => r.id).sort()).toEqual(['a', 'b', 'c', 'd'])

    const work = await engageList({ list: 'next', contextIds: ['work'], untagged: true }, TODAY)
    expect(work.map((r) => r.id).sort()).toEqual(['b', 'c', 'd'])

    const workOff = await engageList({ list: 'next', contextIds: ['work'], untagged: false }, TODAY)
    expect(workOff.map((r) => r.id)).toEqual(['b'])
  })

  it('untaggedOffIsByteIdenticalToToday', async () => {
    await addContext('home', '@home')
    await addItem({ id: 'a', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'b', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'c', status: 'next_action', created_at: ts(3) })
    await addLink('L1', 'a', 'home')

    const withCtx = await engageList({ list: 'next', contextIds: ['home'], untagged: false }, TODAY)
    expect(withCtx.map((r) => r.id)).toEqual(['a'])

    const withoutCtx = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(withoutCtx.map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('untaggedAppliesOnEveryTab', async () => {
    await addContext('c', '@c')
    await addItem({ id: 'nextTagged', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'nextUntagged', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'schedTagged', status: 'next_action', defer_date: TOMORROW, created_at: ts(3) })
    await addItem({ id: 'schedUntagged', status: 'next_action', defer_date: TOMORROW, created_at: ts(4) })
    await addItem({ id: 'waitTagged', status: 'waiting_for', created_at: ts(5) })
    await addItem({ id: 'waitUntagged', status: 'waiting_for', created_at: ts(6) })
    await addItem({ id: 'somedayTagged', status: 'someday', created_at: ts(7) })
    await addItem({ id: 'somedayUntagged', status: 'someday', created_at: ts(8) })
    await addLink('l1', 'nextTagged', 'c')
    await addLink('l2', 'schedTagged', 'c')
    await addLink('l3', 'waitTagged', 'c')
    await addLink('l4', 'somedayTagged', 'c')

    for (const [list, untaggedId] of [
      ['next', 'nextUntagged'],
      ['scheduled', 'schedUntagged'],
      ['waiting', 'waitUntagged'],
      ['someday', 'somedayUntagged'],
    ] as const) {
      const rows = await engageList({ list, contextIds: [], untagged: true }, TODAY)
      expect(rows.map((r) => r.id)).toEqual([untaggedId])
    }
  })

  it('untaggedStillObeysTheMembershipFunction', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'leader', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'nonLeader', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'deferred', status: 'next_action', defer_date: TOMORROW })

    const next = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['leader'])

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: true }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['deferred'])
  })

  it('aRowWhoseOnlyLinkIsTombstonedCountsAsUntagged', async () => {
    await addContext('home', '@home')
    await addItem({ id: 'x', status: 'next_action' })
    await addLink('L', 'x', 'home', 0)

    const untagged = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(untagged.map((r) => r.id)).toEqual(['x'])

    const byHome = await engageList({ list: 'next', contextIds: ['home'], untagged: false }, TODAY)
    expect(byHome.map((r) => r.id)).toEqual([])
  })

  it('aRowWhoseOnlyContextWasDeletedCountsAsUntagged', async () => {
    await addContext('home', '@home', 0)
    await addItem({ id: 'x', status: 'next_action' })
    await addLink('L', 'x', 'home', 1)

    const untagged = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(untagged.map((r) => r.id)).toEqual(['x'])

    const map = await contextsForItems(['x'])
    expect(map.get('x')).toEqual([])
  })

  it('untaggedCountIsPerListAndIgnoresContextChips', async () => {
    await addContext('c', '@c')
    await addItem({ id: 'n1', status: 'next_action' })
    await addItem({ id: 'n2', status: 'next_action' })
    await addItem({ id: 'nTagged', status: 'next_action' })
    await addItem({ id: 'w1', status: 'waiting_for' })
    await addItem({ id: 'wTagged', status: 'waiting_for' })
    await addItem({ id: 'sTagged', status: 'someday' })
    await addLink('l1', 'nTagged', 'c')
    await addLink('l2', 'wTagged', 'c')
    await addLink('l3', 'sTagged', 'c')

    expect(await untaggedCount('next', TODAY)).toBe(2)
    expect(await untaggedCount('waiting', TODAY)).toBe(1)
    expect(await untaggedCount('someday', TODAY)).toBe(0)
  })

  it('untaggedCountEqualsTheFilteredListLength', async () => {
    await addContext('c', '@c')
    await addItem({ id: 'n1', status: 'next_action' })
    await addItem({ id: 'nTagged', status: 'next_action' })
    await addItem({ id: 'w1', status: 'waiting_for' })
    await addItem({ id: 's1', status: 'someday' })
    await addItem({ id: 'sch1', status: 'next_action', defer_date: TOMORROW })
    await addLink('l1', 'nTagged', 'c')

    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const count = await untaggedCount(list, TODAY)
      const filtered = await engageList({ list, contextIds: [], untagged: true }, TODAY)
      expect(count).toBe(filtered.length)
    }
  })

  it('untaggedKeepsEachListsSort', async () => {
    await addItem({ id: 'past', status: 'next_action', occurrence_date: `${YESTERDAY}T00:00`, created_at: ts(10) })
    await addItem({ id: 'today', status: 'next_action', occurrence_date: `${TODAY}T09:00`, created_at: ts(20) })
    await addItem({ id: 'undated1', status: 'next_action', created_at: ts(30) })
    await addItem({ id: 'undated2', status: 'next_action', created_at: ts(40) })

    const rows = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(rows.map((r) => r.id)).toEqual(['past', 'today', 'undated1', 'undated2'])
  })

  it('theLeaderIsComputedBeforeTheUntaggedFilter', async () => {
    await addContext('home', '@home')
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'U', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addLink('link', 'L', 'home')

    const rows = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(rows.map((r) => r.id)).toEqual([])
    expect(await leadingNextActionId('P')).toBe('L')
  })

  it('engageListStillUsesOnlyTheMembershipFunction', () => {
    const src = queriesSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    const start = src.indexOf('export async function engageList')
    expect(start).toBeGreaterThan(-1)
    const braceStart = src.indexOf('{', start)
    let depth = 0
    let end = braceStart
    for (let i = braceStart; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    const body = src.slice(braceStart, end + 1)
    expect(body).toContain('engageTab(')
    expect(body).not.toContain('isDeferred(')
    expect(body).not.toContain('occurrence_date !== null')
  })
})
