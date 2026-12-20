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
import { ruleMode } from '../domain/recurrence'
import {
  contextsForItems,
  duplicateSeriesIds,
  engageList,
  engageTab,
  inboxDeferred,
  inboxQueue,
  isDeferred,
  leadingNextActionId,
  liveReferenceCount,
  localToday,
  nextStartDay,
  notYet,
  openInstancesOfSeries,
  pendingItemIds,
  projectActions,
  projectSummaries,
  referenceHandoffs,
  untaggedCount,
} from './queries'
import {
  delegateItem,
  deleteContext,
  deleteItem,
  deleteProject,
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
    occurrence_minutes: null,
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

  // M24: a deleted project's actions are deleted with it, so none is left on
  // any Engage list as a standalone action.
  it('deletedProjectsActionsAreOffEveryEngageList', async () => {
    await addProject({ id: 'P', status: 'active' })
    await addItem({ id: 'a1', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'a2', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'w', status: 'waiting_for', delegated_to: 'Finance', project_id: 'P', sort_key: 3 })
    await addItem({ id: 's', status: 'someday', project_id: 'P', sort_key: 4 })
    await addItem({ id: 'mine', status: 'next_action' })

    await deleteProject('P')

    const ids: string[] = []
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as EngageList[]) {
      ids.push(...(await engageList({ list, contextIds: [], untagged: false }, '2026-06-15')).map((r) => r.id))
    }
    expect(ids).toEqual(['mine'])
    expect((await projectSummaries()).map((s) => s.id)).not.toContain('P')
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

  it('engageUndatedOrderIsUnchangedFromM4', async () => {
    await addItem({ id: 'k2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'k4', status: 'next_action', created_at: ts(4) })
    await addItem({ id: 'k1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'k3', status: 'next_action', created_at: ts(3) })

    const rows = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    // undated rows keep M4's (created_at, id) order among themselves
    expect(rows.map((r) => r.id)).toEqual(['k1', 'k2', 'k3', 'k4'])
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

  it('projectOpenCountIgnoresReferences', async () => {
    await addProject({ id: 'P', status: 'active' })
    await addItem({ id: 'n', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'r', status: 'reference', project_id: 'P', sort_key: 2 })

    const p = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(p.openCount).toBe(1)
  })

  it('liveReferenceCountCountsLiveReferencesOnly', async () => {
    await addItem({ id: 'r1', status: 'reference' })
    await addItem({ id: 'r2', status: 'reference' })
    await addItem({ id: 'gone', status: 'reference', deleted_at: ts(99), live: 0 })
    await addItem({ id: 'n', status: 'next_action' })
    await addItem({ id: 'i', status: 'inbox' })

    expect(await liveReferenceCount()).toBe(2)
  })

  it('referenceHandoffsReportsLivenessStatusAndOutboxInIdOrder', async () => {
    await addItem({ id: 'r1', status: 'reference' })
    await addItem({ id: 'gone', status: 'reference', deleted_at: ts(99), live: 0 })
    await db.outbox.add({
      kind: 'item',
      id: 'r1',
      updated_at: ts(5),
      attempts: 0,
      last_error: null,
      first_push_at: 1234,
    })

    // r2's entry is gone (acknowledged); its push time survives in meta,
    // keyed by its current version. r1's entry stamp is the earlier of the two.
    await addItem({ id: 'r2', status: 'reference' })
    const r1 = (await db.items.get('r1'))!
    const r2 = (await db.items.get('r2'))!
    await db.meta.put({
      key: 'reference_pushes',
      value: { [`r1@${r1.updated_at}`]: 2000, [`r2@${r2.updated_at}`]: 999, 'r2@older': 5 },
    })
    expect(await referenceHandoffs(['r2'])).toEqual([
      { id: 'r2', live: true, status: 'reference', outboxPresent: false, entryUpdatedAt: null, firstPushAt: 999 },
    ])

    expect(await referenceHandoffs(['missing', 'gone', 'r1'])).toEqual([
      { id: 'missing', live: false, status: null, outboxPresent: false, entryUpdatedAt: null, firstPushAt: null },
      { id: 'gone', live: false, status: 'reference', outboxPresent: false, entryUpdatedAt: null, firstPushAt: null },
      { id: 'r1', live: true, status: 'reference', outboxPresent: true, entryUpdatedAt: ts(5), firstPushAt: 1234 },
    ])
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
      referenceIds: [],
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
      referenceIds: [],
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
// M14 — the calendar membership model: a date decides the tab, unless it is
// a chore; waiting always wins; membership never reads the clock (§3.1/§7.2)
// ===========================================================================
//
// TODAY = 2026-06-15 (a Monday), Y = 2026-06-14, T = 2026-06-16,
// F = 2026-07-15 — the same TODAY/YESTERDAY/TOMORROW/NEXT_MONTH constants the
// M5 suite above already uses.

// fullRow builds a plain ItemRow object (no Dexie write) for the pure
// engageTab/nextStartDay/notYet tests.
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

// The §7.2 table: 46 rows, each with its expected M14 tab (null === "none").
// Project P has undated leader PL; project Q has defer-only leader QL. Rows
// 41-46 are the mode-split additions: 41-44 and p-chore-y (45) are chores
// (AFTER=…, so §3.8 keeps them in Next); 46 carries an unclassifiable rule
// (ruleMode -> null) and pins the safe-side default into Scheduled.
const M14_FIXTURE: { row: Partial<ItemRow> & { id: string }; tab: EngageList | null }[] = [
  { row: { id: 'n-plain', status: 'next_action' }, tab: 'next' },
  { row: { id: 'n-defer-t', status: 'next_action', defer_date: TOMORROW }, tab: 'next' },
  { row: { id: 'n-defer-today', status: 'next_action', defer_date: TODAY }, tab: 'next' },
  { row: { id: 'n-defer-y', status: 'next_action', defer_date: YESTERDAY }, tab: 'next' },
  { row: { id: 'n-defer-f', status: 'next_action', defer_date: NEXT_MONTH }, tab: 'next' },
  { row: { id: 'n-occ-t', status: 'next_action', occurrence_date: `${TOMORROW}T09:00` }, tab: 'scheduled' },
  { row: { id: 'n-occ-today-late', status: 'next_action', occurrence_date: `${TODAY}T23:30` }, tab: 'scheduled' },
  { row: { id: 'n-occ-y', status: 'next_action', occurrence_date: `${YESTERDAY}T00:00` }, tab: 'scheduled' },
  {
    row: { id: 'n-lead-elapsed', status: 'next_action', defer_date: YESTERDAY, occurrence_date: `${NEXT_MONTH}T10:00` },
    tab: 'scheduled',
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
    tab: 'scheduled',
  },
  { row: { id: 'PL', status: 'next_action', project_id: 'P', sort_key: 1 }, tab: 'next' },
  { row: { id: 'p-undated', status: 'next_action', project_id: 'P', sort_key: 2 }, tab: null },
  {
    row: { id: 'p-defer-t', status: 'next_action', project_id: 'P', sort_key: 3, defer_date: TOMORROW },
    tab: null,
  },
  {
    row: { id: 'p-occ-y', status: 'next_action', project_id: 'P', sort_key: 4, occurrence_date: `${YESTERDAY}T00:00` },
    tab: 'scheduled',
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
  { row: { id: 'QL', status: 'next_action', project_id: 'Q', sort_key: 1, defer_date: TOMORROW }, tab: 'next' },
  { row: { id: 'q-undated', status: 'next_action', project_id: 'Q', sort_key: 2 }, tab: null },
  { row: { id: 'w-plain', status: 'waiting_for' }, tab: 'waiting' },
  { row: { id: 'w-defer-t', status: 'waiting_for', defer_date: TOMORROW }, tab: 'waiting' },
  { row: { id: 'w-occ-t', status: 'waiting_for', occurrence_date: `${TOMORROW}T00:00` }, tab: 'waiting' },
  { row: { id: 'w-occ-y', status: 'waiting_for', occurrence_date: `${YESTERDAY}T00:00` }, tab: 'waiting' },
  { row: { id: 'w-in-p', status: 'waiting_for', project_id: 'P', sort_key: 0 }, tab: 'waiting' },
  {
    row: { id: 'w-lead', status: 'waiting_for', defer_date: TOMORROW, occurrence_date: `${NEXT_MONTH}T10:00` },
    tab: 'waiting',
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
  { row: { id: 's-occ-y', status: 'someday', occurrence_date: `${YESTERDAY}T00:00` }, tab: 'someday' },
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
  {
    row: {
      id: 'n-chore-t',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'n-chore-t',
    },
    tab: 'next',
  },
  {
    row: {
      id: 'n-chore-today',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'n-chore-today',
    },
    tab: 'next',
  },
  {
    row: {
      id: 'n-chore-y',
      status: 'next_action',
      occurrence_date: `${YESTERDAY}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'n-chore-y',
    },
    tab: 'next',
  },
  {
    row: {
      id: 'n-chore-lead',
      status: 'next_action',
      defer_date: TODAY,
      occurrence_date: `${NEXT_MONTH}T09:00`,
      rrule: 'AFTER=1;UNIT=WEEK',
      series_id: 'n-chore-lead',
    },
    tab: 'next',
  },
  {
    row: {
      id: 'p-chore-y',
      status: 'next_action',
      project_id: 'P',
      sort_key: 7,
      occurrence_date: `${YESTERDAY}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'p-chore-y',
    },
    tab: 'next',
  },
  {
    row: {
      id: 'n-rule-weird',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T09:00`,
      rrule: 'WEIRD=1',
      series_id: 'n-rule-weird',
    },
    tab: 'scheduled',
  },
]

const M14_LEADER_OF = (pid: string): string | null =>
  pid === 'P' ? 'PL' : pid === 'Q' ? 'QL' : null

async function seedM14Fixture(): Promise<void> {
  for (const { row } of M14_FIXTURE) await addItem(row)
}

describe('db/queries — M14 the calendar membership model', () => {
  it('engageTabTable', () => {
    const got: Record<string, EngageList | null> = {}
    const want: Record<string, EngageList | null> = {}
    for (const { row, tab } of M14_FIXTURE) {
      got[row.id] = engageTab(fullRow(row), M14_LEADER_OF)
      want[row.id] = tab
    }
    expect(got).toEqual(want)
  })

  it('engageListsPartitionTheMirror', async () => {
    await seedM14Fixture()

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

    const nonNullCount = M14_FIXTURE.filter((f) => f.tab !== null).length
    expect(unionSize).toBe(nonNullCount)

    for (const { row, tab } of M14_FIXTURE) {
      if (tab === null) expect(seen.has(row.id)).toBe(false)
      else expect(seen.get(row.id)).toBe(tab)
    }

    expect(await leadingNextActionId('P')).toBe('PL')
    expect(await leadingNextActionId('Q')).toBe('QL')
  })

  it('aRowsTabNeverChangesWithTheClock', async () => {
    // (a) engageTab is a pure function of the row and the leader lookup only.
    expect(engageTab.length).toBe(2)

    // (b) a source scan of engageTab's own body: none of the live ways to
    // reintroduce a clock, and none of the retired names either.
    const src = queriesSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const start = src.indexOf('export function engageTab')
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
    for (const forbidden of ['today', 'isDeferred(', 'notYet(', 'nextStartDay(', 'isUpcoming(', 'showFromDay(']) {
      expect(body).not.toContain(forbidden)
    }

    // (c) the id set returned per list is identical on every day from
    // 2026-06-10 to 2026-08-01 (53 days) — chores included.
    await seedM14Fixture()
    const days: string[] = []
    for (const d = new Date(2026, 5, 10); d <= new Date(2026, 7, 1); d.setDate(d.getDate() + 1)) {
      days.push(localToday(new Date(d)))
    }
    const idSetsByList: Record<EngageList, Set<string>[]> = {
      scheduled: [],
      next: [],
      waiting: [],
      someday: [],
    }
    for (const day of days) {
      for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
        const rows = await engageList({ list, contextIds: [], untagged: false }, day)
        idSetsByList[list].push(new Set(rows.map((r) => r.id)))
      }
    }
    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const first = idSetsByList[list][0]
      for (const set of idSetsByList[list]) expect(set).toEqual(first)
    }
  })

  it('anyCalendarDatedNextActionIsInScheduledWhateverItsDefer', async () => {
    await seedM14Fixture()
    const calendarIds = [
      'n-occ-t',
      'n-occ-today-late',
      'n-occ-y',
      'n-lead-elapsed',
      'n-lead-pending',
      'n-defer-after-occ',
      'n-repeat-f',
      'n-repeat-y',
      'n-rule-weird',
    ]
    const choreIds = ['n-chore-t', 'n-chore-today', 'n-chore-y', 'n-chore-lead', 'p-chore-y']

    for (const day of [TODAY, TOMORROW, NEXT_MONTH, '2026-08-01']) {
      const scheduled = new Set(
        (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      const next = new Set(
        (await engageList({ list: 'next', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      for (const id of calendarIds) {
        expect(scheduled.has(id)).toBe(true)
        expect(next.has(id)).toBe(false)
      }
      for (const id of choreIds) {
        expect(next.has(id)).toBe(true)
        expect(scheduled.has(id)).toBe(false)
      }
    }
  })

  it('anUndatedNextActionIsInNextWhateverItsDefer', async () => {
    await seedM14Fixture()
    const ids = ['n-plain', 'n-defer-t', 'n-defer-today', 'n-defer-y', 'n-defer-f']
    for (const day of [TODAY, '2026-08-01']) {
      const next = new Set(
        (await engageList({ list: 'next', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      const scheduled = new Set(
        (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      for (const id of ids) {
        expect(next.has(id)).toBe(true)
        expect(scheduled.has(id)).toBe(false)
      }
    }
  })

  it('waitingAlwaysWins', async () => {
    await seedM14Fixture()
    const ids = [
      'w-plain',
      'w-defer-t',
      'w-occ-t',
      'w-occ-y',
      'w-in-p',
      'w-lead',
      'w-repeat-f',
      'w-defer-today',
      'w-defer-y-occ-f',
    ]
    for (const day of [TODAY, TOMORROW, '2026-07-14', NEXT_MONTH]) {
      const waiting = new Set(
        (await engageList({ list: 'waiting', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      const scheduled = new Set(
        (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      const next = new Set(
        (await engageList({ list: 'next', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      for (const id of ids) {
        expect(waiting.has(id)).toBe(true)
        expect(scheduled.has(id)).toBe(false)
        expect(next.has(id)).toBe(false)
      }
    }
  })

  // somedayIgnoresEveryDateIncludingAPastOne — EXTENDS somedayIgnoresDates
  // (M12) with row 34 (a past occurrence).
  it('somedayIgnoresEveryDateIncludingAPastOne', async () => {
    await seedM14Fixture()
    const ids = ['s-plain', 's-defer-t', 's-occ-t', 's-occ-y']
    for (const day of [TODAY, NEXT_MONTH]) {
      const someday = new Set(
        (await engageList({ list: 'someday', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      for (const id of ids) expect(someday.has(id)).toBe(true)
    }
    for (const list of ['scheduled', 'next', 'waiting'] as const) {
      const rows = new Set(
        (await engageList({ list, contextIds: [], untagged: false }, TODAY)).map((r) => r.id),
      )
      for (const id of ids) expect(rows.has(id)).toBe(false)
    }
  })

  it('scheduledSortsByOccurrenceWithMissedWorkFirst', async () => {
    await addItem({ id: 'far', status: 'next_action', occurrence_date: `${NEXT_MONTH}T00:00`, created_at: ts(1) })
    await addItem({ id: 'soon', status: 'next_action', occurrence_date: `${TOMORROW}T09:00`, created_at: ts(2) })
    await addItem({ id: 'todayLate', status: 'next_action', occurrence_date: `${TODAY}T16:00`, created_at: ts(3) })
    await addItem({ id: 'todayEarly', status: 'next_action', occurrence_date: `${TODAY}T09:00`, created_at: ts(4) })
    await addItem({ id: 'yest', status: 'next_action', occurrence_date: `${YESTERDAY}T16:00`, created_at: ts(5) })
    await addItem({ id: 'old', status: 'next_action', occurrence_date: '2026-06-10T09:00', created_at: ts(6) })

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['old', 'yest', 'todayEarly', 'todayLate', 'soon', 'far'])
  })

  it('scheduledTiesBreakOnCreatedThenId', async () => {
    await addItem({ id: 'b', status: 'next_action', occurrence_date: `${TOMORROW}T09:00`, created_at: ts(2) })
    await addItem({ id: 'a', status: 'next_action', occurrence_date: `${TOMORROW}T09:00`, created_at: ts(1) })
    let scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['a', 'b'])

    await addItem({ id: 'y', status: 'next_action', occurrence_date: `${NEXT_MONTH}T09:00`, created_at: ts(9) })
    await addItem({ id: 'x', status: 'next_action', occurrence_date: `${NEXT_MONTH}T09:00`, created_at: ts(9) })
    scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    const tied = scheduled.filter((r) => r.occurrence_date === `${NEXT_MONTH}T09:00`)
    expect(tied.map((r) => r.id)).toEqual(['x', 'y'])
  })

  it('nextSortsActionableFirstThenDeferredByDay', async () => {
    await addItem({ id: 'u1', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'u2', status: 'next_action', created_at: ts(2) })
    await addItem({ id: 'past', status: 'next_action', defer_date: YESTERDAY, created_at: ts(3) })
    await addItem({ id: 'today', status: 'next_action', defer_date: TODAY, created_at: ts(4) })
    await addItem({ id: 'dF', status: 'next_action', defer_date: NEXT_MONTH, created_at: ts(5) })
    await addItem({ id: 'dT', status: 'next_action', defer_date: TOMORROW, created_at: ts(6) })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['u1', 'u2', 'past', 'today', 'dT', 'dF'])
  })

  it('nextHoldsOnlyUndatedWorkAndChoresAndScheduledOnlyCommitments', async () => {
    await seedM14Fixture()
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    for (const r of next) {
      expect(r.status).toBe('next_action')
      const isChoreRow = r.rrule !== null && ruleMode(r.rrule) === 'completion'
      expect(r.occurrence_date === null || isChoreRow).toBe(true)
    }
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    for (const r of scheduled) {
      expect(r.status).toBe('next_action')
      expect(r.occurrence_date).not.toBeNull()
      expect(r.rrule === null || ruleMode(r.rrule) !== 'completion').toBe(true)
    }
    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)
    for (const r of waiting) expect(r.status).toBe('waiting_for')
  })

  // scheduledHoldsOnlyDatedCommitments — REPLACES M12's
  // scheduledHoldsNextActionsAndSnoozedWaitingRows.
  it('scheduledHoldsOnlyDatedCommitments', async () => {
    await seedM14Fixture()
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    for (const r of scheduled) {
      expect(r.status).toBe('next_action')
      expect(r.occurrence_date).not.toBeNull()
      expect(r.rrule === null || ruleMode(r.rrule) !== 'completion').toBe(true)
    }
  })

  it('aDatedProjectActionEscapesTheLeaderRuleIntoScheduledOnly', async () => {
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

    for (const day of [TODAY, TOMORROW, NEXT_MONTH]) {
      const next = await engageList({ list: 'next', contextIds: [], untagged: false }, day)
      expect(next.map((r) => r.id)).toEqual(['L'])
      const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)
      expect(scheduled.map((r) => r.id)).toEqual(['M', 'N'])
    }
    expect(await leadingNextActionId('P')).toBe('L')
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(false)
  })

  it('anUndatedOrDeferOnlyNonLeaderIsStillInNoTab', async () => {
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'U', status: 'next_action', project_id: 'P', sort_key: 2 })
    await addItem({ id: 'D', status: 'next_action', project_id: 'P', sort_key: 3, defer_date: TOMORROW })

    for (const day of [TODAY, TOMORROW, NEXT_MONTH]) {
      for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
        const ids = (await engageList({ list, contextIds: [], untagged: false }, day)).map((r) => r.id)
        expect(ids).not.toContain('U')
        expect(ids).not.toContain('D')
      }
    }
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('L')
  })

  it('aDatedLeaderHoldsItsProjectOutOfNextPermanently', async () => {
    await addProject({ id: 'P' })
    await addItem({
      id: 'L',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      occurrence_date: `${NEXT_MONTH}T00:00`,
    })
    await addItem({ id: 'M', status: 'next_action', project_id: 'P', sort_key: 2 })

    for (const day of [TODAY, NEXT_MONTH, '2026-08-01']) {
      const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)
      expect(scheduled.map((r) => r.id)).toContain('L')
      for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
        const ids = (await engageList({ list, contextIds: [], untagged: false }, day)).map((r) => r.id)
        expect(ids).not.toContain('M')
      }
      const next = await engageList({ list: 'next', contextIds: [], untagged: false }, day)
      expect(next.map((r) => r.id)).toEqual([])
    }
    expect(await leadingNextActionId('P')).toBe('L')
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(false)
  })

  it('aDeferOnlyLeaderIsInNextAndItsPeerStillDoesNotStepUp', async () => {
    await addItem({ id: 'QL', status: 'next_action', project_id: 'Q', sort_key: 1, defer_date: TOMORROW })
    await addItem({ id: 'q-undated', status: 'next_action', project_id: 'Q', sort_key: 2 })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('QL')
    expect(isDeferred((await db.items.get('QL'))!, TODAY)).toBe(true)
    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const ids = (await engageList({ list, contextIds: [], untagged: false }, TODAY)).map((r) => r.id)
      expect(ids).not.toContain('q-undated')
    }
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual([])
  })

  it('theLeaderIsStillComputedProjectWideBeforeTheFilters', async () => {
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({ id: 'D', status: 'next_action', project_id: 'P', sort_key: 2, defer_date: TOMORROW })
    await addItem({ id: 'E', status: 'next_action', project_id: 'P', sort_key: 3, occurrence_date: `${TOMORROW}T00:00` })
    await addLink('lh', 'L', 'ctx-home')
    await addLink('ld', 'D', 'ctx-errands')
    await addLink('le', 'E', 'ctx-errands')

    const schedErrands = await engageList({ list: 'scheduled', contextIds: ['ctx-errands'], untagged: false }, TODAY)
    expect(schedErrands.map((r) => r.id)).toEqual(['E'])
    const schedHome = await engageList({ list: 'scheduled', contextIds: ['ctx-home'], untagged: false }, TODAY)
    expect(schedHome.map((r) => r.id)).toEqual([])
    const nextErrands = await engageList({ list: 'next', contextIds: ['ctx-errands'], untagged: false }, TODAY)
    expect(nextErrands.map((r) => r.id)).toEqual([])
    const nextHome = await engageList({ list: 'next', contextIds: ['ctx-home'], untagged: false }, TODAY)
    expect(nextHome.map((r) => r.id)).toEqual(['L'])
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

  it('aFutureOneOffIsInScheduledNotNext', async () => {
    await addItem({ id: 'x', status: 'next_action', occurrence_date: `${TOMORROW}T09:00` })
    expect(
      (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)).map((r) => r.id),
    ).toContain('x')
    expect(
      (await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)).map((r) => r.id),
    ).not.toContain('x')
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

  it('aCalendarRecurringInstanceStaysInScheduledBeforeAndAfterItsDay', async () => {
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

      for (const day of [TODAY, '2026-06-22', '2026-06-29']) {
        const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)
        expect(scheduled.map((r) => r.id)).toContain(mintedId)
        const next = await engageList({ list: 'next', contextIds: [], untagged: false }, day)
        expect(next.map((r) => r.id)).not.toContain(mintedId)
      }
      const scheduledAt29 = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, '2026-06-29')
      expect(scheduledAt29[0].id).toBe(mintedId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aMintedPastLeadTimeDeferIsNotAnErrorAndStaysInScheduled', async () => {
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

      const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
      expect(scheduled.map((r) => r.id)).toContain(mintedId)
      const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
      expect(next.map((r) => r.id)).not.toContain(mintedId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('twoInstancesOfOneSeriesShareOneTabInBothModes', async () => {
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
    await addItem({
      id: 'c1',
      status: 'next_action',
      series_id: 'Cch',
      rrule: 'AFTER=14;UNIT=DAY',
      occurrence_date: '2026-06-22T00:00',
    })
    await addItem({
      id: 'c2',
      status: 'next_action',
      series_id: 'Cch',
      rrule: 'AFTER=14;UNIT=DAY',
      occurrence_date: '2026-06-23T00:00',
    })

    for (const day of [TODAY, '2026-06-23', '2026-07-01']) {
      const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)
      expect(scheduled.map((r) => r.id).sort()).toEqual(['s1', 's2'])
      const next = await engageList({ list: 'next', contextIds: [], untagged: false }, day)
      const nextIds = new Set(next.map((r) => r.id))
      expect(nextIds.has('s1')).toBe(false)
      expect(nextIds.has('s2')).toBe(false)
      expect(nextIds.has('c1')).toBe(true)
      expect(nextIds.has('c2')).toBe(true)
    }

    // U2 (resolved): an overdue/due chore keeps its ordinary (created_at, id)
    // position — both are ungreyed by 2026-07-01, so plain created order.
    const nextAt0701 = await engageList({ list: 'next', contextIds: [], untagged: false }, '2026-07-01')
    expect(nextAt0701.map((r) => r.id)).toEqual(['c1', 'c2'])

    const dup = await duplicateSeriesIds()
    expect(dup).toContain('S')
    expect(dup).toContain('Cch')
  })

  it('aTombstonedRowIsInNoTabAndComesBackToTheTabItsDatesName', async () => {
    await addItem({ id: 'd1', status: 'next_action', occurrence_date: `${TOMORROW}T00:00` })
    await addItem({ id: 'w1', status: 'waiting_for', defer_date: TOMORROW })
    await addItem({ id: 's1', status: 'someday', occurrence_date: `${YESTERDAY}T00:00` })

    const refs1 = await deleteItem('d1')
    const refs2 = await deleteItem('w1')
    const refs3 = await deleteItem('s1')

    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const ids = (await engageList({ list, contextIds: [], untagged: false }, TODAY)).map((r) => r.id)
      expect(ids).not.toContain('d1')
      expect(ids).not.toContain('w1')
      expect(ids).not.toContain('s1')
    }
    expect(engageTab((await db.items.get('d1'))!, () => null)).toBeNull()
    expect(engageTab((await db.items.get('w1'))!, () => null)).toBeNull()
    expect(engageTab((await db.items.get('s1'))!, () => null)).toBeNull()

    await undoDelete(refs1)
    await undoDelete(refs2)
    await undoDelete(refs3)

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toContain('d1')
    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, TODAY)
    expect(waiting.map((r) => r.id)).toContain('w1')
    const someday = await engageList({ list: 'someday', contextIds: [], untagged: false }, TODAY)
    expect(someday.map((r) => r.id)).toContain('s1')

    expect((await db.items.get('d1'))!.occurrence_date).toBe(`${TOMORROW}T00:00`)
    expect((await db.items.get('w1'))!.defer_date).toBe(TOMORROW)
    expect((await db.items.get('s1'))!.occurrence_date).toBe(`${YESTERDAY}T00:00`)
  })

  it('queriesNoLongerExportsShowFromDayOrIsUpcoming', () => {
    expect(queriesSource).not.toContain('showFromDay')
    expect(queriesSource).not.toContain('isUpcoming')
    expect(queriesSource).toContain('export function isDeferred')
    expect(queriesSource).toMatch(/inboxQueue[\s\S]*?isDeferred\(/)
    expect(queriesSource).toMatch(/inboxDeferred[\s\S]*?isDeferred\(/)
    expect(queriesSource).not.toContain('isOverdue')
    expect(queriesSource).not.toContain('isDueToday')
    expect(queriesSource).not.toContain('overdueCount')
    expect(queriesSource).not.toContain('due_date')
  })

  it('theInboxHoldbackIsUnchangedAndIsDeliberatelyDifferentFromNext', async () => {
    await addItem({ id: 'plain', status: 'inbox', created_at: ts(1) })
    await addItem({ id: 'today', status: 'inbox', defer_date: TODAY, created_at: ts(2) })
    await addItem({ id: 'weekout', status: 'inbox', defer_date: NEXT_MONTH, created_at: ts(3) })
    await addItem({ id: 'na-deferred', status: 'next_action', defer_date: NEXT_MONTH, created_at: ts(4) })

    expect((await inboxQueue(TODAY)).map((r) => r.id)).toEqual(['plain', 'today'])
    expect((await inboxDeferred(TODAY)).map((r) => r.id)).toEqual(['weekout'])
    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('na-deferred')
  })

  it('untaggedAndItsCountFollowTheNewMembership', async () => {
    await addContext('c', '@c')
    await addItem({ id: 'nu', status: 'next_action', created_at: ts(1) })
    await addItem({ id: 'ns', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, created_at: ts(2) })
    await addItem({ id: 'nd', status: 'next_action', defer_date: TOMORROW, created_at: ts(3) })
    await addItem({
      id: 'nc',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'nc',
      created_at: ts(4),
    })
    await addItem({ id: 'nTagged', status: 'next_action', created_at: ts(5) })
    await addItem({ id: 'sTagged', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, created_at: ts(6) })
    await addItem({ id: 'wTagged', status: 'waiting_for', created_at: ts(7) })
    await addItem({ id: 'somedayTagged', status: 'someday', created_at: ts(8) })
    await addLink('l1', 'nTagged', 'c')
    await addLink('l2', 'sTagged', 'c')
    await addLink('l3', 'wTagged', 'c')
    await addLink('l4', 'somedayTagged', 'c')

    expect(await untaggedCount('next', TODAY)).toBe(3)
    expect(await untaggedCount('scheduled', TODAY)).toBe(1)

    const nextUntagged = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(nextUntagged.map((r) => r.id)).toEqual(['nu', 'nd', 'nc'])

    for (const list of ['next', 'scheduled', 'waiting', 'someday'] as const) {
      const count = await untaggedCount(list, TODAY)
      const filtered = await engageList({ list, contextIds: [], untagged: true }, TODAY)
      expect(count).toBe(filtered.length)
    }
  })

  it('aChoreIsInNextAndNeverInScheduled', async () => {
    await seedM14Fixture()
    await addItem({
      id: 'control',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T09:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'control',
    })
    const choreIds = ['n-chore-t', 'n-chore-today', 'n-chore-y', 'n-chore-lead', 'p-chore-y']

    for (const day of [TODAY, TOMORROW, NEXT_MONTH, '2026-08-01']) {
      const next = new Set(
        (await engageList({ list: 'next', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      const scheduled = new Set(
        (await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)).map((r) => r.id),
      )
      for (const id of choreIds) {
        expect(next.has(id)).toBe(true)
        expect(scheduled.has(id)).toBe(false)
      }
      expect(scheduled.has('control')).toBe(true)
    }
  })

  it('nextStartDayAndNotYetTable', () => {
    const table: { row: Partial<ItemRow>; day: string | null; notYet: boolean }[] = [
      { row: {}, day: null, notYet: false },
      { row: { defer_date: TOMORROW }, day: TOMORROW, notYet: true },
      { row: { defer_date: TODAY }, day: TODAY, notYet: false },
      { row: { defer_date: YESTERDAY }, day: YESTERDAY, notYet: false },
      {
        row: { occurrence_date: `${TOMORROW}T09:00`, rrule: 'AFTER=14;UNIT=DAY' },
        day: TOMORROW,
        notYet: true,
      },
      {
        row: { occurrence_date: `${TODAY}T09:00`, rrule: 'AFTER=14;UNIT=DAY' },
        day: TODAY,
        notYet: false,
      },
      {
        row: { occurrence_date: `${YESTERDAY}T09:00`, rrule: 'AFTER=14;UNIT=DAY' },
        day: YESTERDAY,
        notYet: false,
      },
      {
        row: { defer_date: TODAY, occurrence_date: `${NEXT_MONTH}T09:00`, rrule: 'AFTER=14;UNIT=DAY' },
        day: TODAY,
        notYet: false,
      },
      {
        row: { defer_date: NEXT_MONTH, occurrence_date: `${TOMORROW}T09:00`, rrule: 'AFTER=14;UNIT=DAY' },
        day: NEXT_MONTH,
        notYet: true,
      },
      {
        row: { occurrence_date: `${TOMORROW}T09:00`, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' },
        day: TOMORROW,
        notYet: true,
      },
    ]
    for (const { row, day, notYet: expectNotYet } of table) {
      const r = fullRow({ id: 'x', ...row })
      expect(nextStartDay(r)).toBe(day)
      expect(notYet(r, TODAY)).toBe(expectNotYet)
    }
  })

  it('anUnknownRuleGrammarWithAnOccurrenceIsScheduled', async () => {
    await addItem({ id: 'weird', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, rrule: 'WEIRD=1' })
    await addItem({ id: 'empty', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, rrule: '' })
    await addItem({
      id: 'lower',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T00:00`,
      rrule: 'after=14;unit=day',
    })
    await addItem({
      id: 'control',
      status: 'next_action',
      occurrence_date: `${TOMORROW}T00:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'control',
    })

    expect(ruleMode('WEIRD=1')).toBeNull()
    expect(ruleMode('')).toBeNull()
    expect(ruleMode('after=14;unit=day')).toBeNull()

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    const scheduledIds = scheduled.map((r) => r.id)
    expect(scheduledIds).toContain('weird')
    expect(scheduledIds).toContain('empty')
    expect(scheduledIds).toContain('lower')
    expect(scheduledIds).not.toContain('control')

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('control')
  })

  it('completingAChoreMintsTheNextOneIntoNextGreyed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
      await addItem({
        id: 'r',
        status: 'next_action',
        occurrence_date: '2026-06-15T09:00',
        rrule: 'AFTER=14;UNIT=DAY',
        series_id: 'r',
      })

      const { mintedId } = await setItemStatus('r', 'done')
      const minted = await db.items.get(mintedId!)
      expect(minted!.occurrence_date).toBe('2026-06-29T09:00')

      for (const day of [TODAY, '2026-06-28', '2026-06-29']) {
        const next = await engageList({ list: 'next', contextIds: [], untagged: false }, day)
        expect(next.map((r) => r.id)).toContain(mintedId)
        const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, day)
        expect(scheduled.map((r) => r.id)).not.toContain(mintedId)
      }
      expect(notYet(minted!, TODAY)).toBe(true)
      expect(notYet(minted!, '2026-06-29')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aChoreThatIsNotItsProjectsLeaderIsInNext', async () => {
    await addProject({ id: 'P' })
    await addItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await addItem({
      id: 'ch',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      occurrence_date: `${YESTERDAY}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'ch',
    })
    await addItem({ id: 'u', status: 'next_action', project_id: 'P', sort_key: 3 })

    const next = await engageList({ list: 'next', contextIds: [], untagged: false }, TODAY)
    expect(next.map((r) => r.id)).toContain('L')
    expect(next.map((r) => r.id)).toContain('ch')
    expect(next.map((r) => r.id)).not.toContain('u')
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual([])
    expect(await leadingNextActionId('P')).toBe('L')
    const summary = (await projectSummaries()).find((s) => s.id === 'P')!
    expect(summary.stalled).toBe(false)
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
    await addItem({ id: 'schedTagged', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, created_at: ts(3) })
    await addItem({ id: 'schedUntagged', status: 'next_action', occurrence_date: `${TOMORROW}T00:00`, created_at: ts(4) })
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
    await addItem({ id: 'dated', status: 'next_action', occurrence_date: `${TOMORROW}T00:00` })

    const next = await engageList({ list: 'next', contextIds: [], untagged: true }, TODAY)
    expect(next.map((r) => r.id)).toEqual(['leader'])

    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: true }, TODAY)
    expect(scheduled.map((r) => r.id)).toEqual(['dated'])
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
    await addItem({ id: 'sch1', status: 'next_action', occurrence_date: `${TOMORROW}T00:00` })
    await addLink('l1', 'nTagged', 'c')

    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const count = await untaggedCount(list, TODAY)
      const filtered = await engageList({ list, contextIds: [], untagged: true }, TODAY)
      expect(count).toBe(filtered.length)
    }
  })

  it('untaggedKeepsEachListsSort', async () => {
    // M14: a next-tab row is never dated (a date puts it in Scheduled), so
    // the "not yet ungreyed" case is now expressed with a defer, per Q10's
    // sortNext order — a past and a today defer are both ungreyed (rank 0),
    // so plain (created_at, id) order still holds among these four.
    await addItem({ id: 'past', status: 'next_action', defer_date: YESTERDAY, created_at: ts(10) })
    await addItem({ id: 'today', status: 'next_action', defer_date: TODAY, created_at: ts(20) })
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

describe('db/queries — M17 occurrence_minutes is invisible to the read layer', () => {
  // W29 — the "zero lines" claim, made executable.
  it('queriesNeverReadsTheOccurrenceMinutes', () => {
    expect(queriesSource).not.toContain('occurrence_minutes')
  })

  // W31 — the length is invisible to membership and both sorts.
  it('aMinutesBearingRowIsInTheSameTabAsOneWithout', async () => {
    await addItem({
      id: 'plain', status: 'next_action',
      occurrence_date: `${TODAY}T14:00`, created_at: ts(1),
    })
    await addItem({
      id: 'withEnd', status: 'next_action',
      occurrence_date: `${TODAY}T14:00`, occurrence_minutes: 60, created_at: ts(2),
    })
    const rows = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, TODAY)
    const ids = rows.map((r) => r.id)
    expect(ids).toContain('plain')
    expect(ids).toContain('withEnd')
    expect(ids.indexOf('plain')).toBeLessThan(ids.indexOf('withEnd'))
  })
})
