import { afterEach, describe, expect, it, vi } from 'vitest'
import mutateSource from './mutate.ts?raw'
import { db, type ContextRow, type ItemContextRow, type ItemRow, type ProjectRow } from './schema'
import { MAX_TEXT_LEN, countRunes } from '../domain/validate'
import { __resetClockForTests, getMeta } from './meta'
import { leadingNextActionId, projectActions } from './queries'
import {
  addProjectAction,
  addTask,
  applyLocal,
  captureItem,
  captureShared,
  clarifyDecompose,
  clarifyDelegate,
  clarifyDoNow,
  delegateItem,
  completeItem,
  createContext,
  createProject,
  deleteContext,
  deleteItem,
  deleteProject,
  editItem,
  linkContext,
  moveAction,
  mutate,
  promoteNextAction,
  renameContext,
  saveItem,
  setDelegatedTo,
  setItemDates,
  setItemStatus,
  setWhen,
  undoClarify,
  undoComplete,
  undoDelete,
  updateItemDetail,
  updateItemText,
  updateProject,
  unlinkContext,
  type SpawnedRef,
  type UndoEntry,
} from './mutate'

// clarifyToProject was M4's three-op Clarify write; M20 folded it into
// createProject(draft, { sourceItemId }). These cases still pin that shape —
// one project, one first action, the source trashed — through the new write.
async function clarifyToProject(
  sourceId: string,
  p: { title: string; outcome: string; firstAction: string },
): Promise<{ projectId: string; actionId: string }> {
  const { projectId, spawned } = await createProject(
    {
      title: p.title,
      outcome: p.outcome,
      note: '',
      actions: [{ title: p.firstAction, status: 'next_action' }],
    },
    { sourceItemId: sourceId },
  )
  return { projectId, actionId: spawned[1].id }
}

const emptyDraft = { outcome: '', note: '', actions: [] }

describe('E4 mutate.test.ts / enqueues in the same transaction', () => {
  it('writes the mirror row and exactly one matching outbox entry', async () => {
    const id = await mutate('item', { title: 'capture me' })

    const row = await db.items.get(id)
    expect(row).toBeDefined()
    expect(row!.live).toBe(1)

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      kind: 'item',
      id,
      updated_at: row!.updated_at,
      attempts: 0,
      last_error: null,
    })
  })

  it('rolls back BOTH the row and the entry when the outbox write aborts', async () => {
    vi.spyOn(db.outbox, 'add').mockRejectedValue(new Error('boom'))

    await expect(mutate('item', { title: 'doomed' })).rejects.toThrow()

    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await db.meta.get('hlc')).toBeUndefined()
  })
})

describe('E5 mutate.test.ts / coalesces repeated edits', () => {
  it('keeps one outbox entry across three edits, at the latest HLC', async () => {
    const id = await mutate('item', { title: 'a' })
    await mutate('item', { id, title: 'b' })
    await mutate('item', { id, title: 'c' })

    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(await db.outbox.count()).toBe(1)

    const row = await db.items.get(id)
    expect(row!.title).toBe('c')
    expect(entries[0].updated_at).toBe(row!.updated_at)
  })
})

describe('E6 mutate.test.ts / delete tombstones links in the same transaction', () => {
  it('tombstones the item and all its live links and enqueues them together', async () => {
    const id = await mutate('item', { title: 'task' })
    const l1 = await mutate('item_context', { item_id: id, context_id: 'ctx-1' })
    const l2 = await mutate('item_context', { item_id: id, context_id: 'ctx-2' })

    await deleteItem(id)

    const item = await db.items.get(id)
    expect(item!.deleted_at).not.toBeNull()
    expect(item!.live).toBe(0)

    for (const lid of [l1, l2]) {
      const link = await db.item_contexts.get(lid)
      expect(link!.deleted_at).not.toBeNull()
      expect(link!.live).toBe(0)
    }

    expect(await db.outbox.count()).toBe(3)
    const linkEntries = await db.outbox.where('kind').equals('item_context').toArray()
    for (const e of linkEntries) {
      const link = await db.item_contexts.get(e.id)
      expect(e.updated_at).toBe(link!.updated_at)
    }
  })
})

describe('mutate.test.ts / captureShared — the share write path', () => {
  const fields = (over: Partial<{ title: string; note: string; sourceKey: string }> = {}) => ({
    title: 'shared thought',
    note: '',
    sourceKey: 'raw payload',
    ...over,
  })

  afterEach(() => {
    vi.restoreAllMocks()
    const d = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    if (d && d.configurable && d.get) delete (navigator as unknown as { onLine?: unknown }).onLine
  })

  it('TestCaptureSharedWritesItemAndOutboxEntry', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { id } = await captureShared(fields())

    const row = await db.items.get(id)
    expect(row!.status).toBe('inbox')
    expect(row!.live).toBe(1)
    expect(row!.updated_at).toHaveLength(34)
    expect(await db.items.count()).toBe(1)

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'item', id })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('TestCaptureSharedIsIdempotentWithinWindow', async () => {
    const f = fields({ sourceKey: 'same' })
    const r1 = await captureShared(f)
    const before = (await db.items.get(r1.id))!.updated_at

    const r2 = await captureShared(f)

    expect(await db.items.count()).toBe(1)
    expect(await db.outbox.count()).toBe(1)
    expect(r2).toEqual({ id: r1.id, deduped: true })
    expect((await db.items.get(r1.id))!.updated_at).toBe(before)
  })

  it('TestCaptureSharedDifferentPayloadsCreateTwoItems', async () => {
    const a = await captureShared(fields({ sourceKey: 'a' }))
    const b = await captureShared(fields({ sourceKey: 'b' }))

    expect(a.id).not.toBe(b.id)
    expect(await db.items.count()).toBe(2)
    expect(await db.outbox.count()).toBe(2)
  })

  it('TestCaptureSharedAfterWindowCreatesSecondItem', async () => {
    const f = fields({ sourceKey: 'k' })
    await captureShared(f)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)

    await captureShared(f)

    expect(await db.items.count()).toBe(2)
  })

  it('TestCaptureSharedMatchesTypedCaptureShape', async () => {
    const shared = await captureShared(fields({ sourceKey: 'k' }))
    const srow = await db.items.get(shared.id)
    expect(await getMeta('hlc')).toBe(srow!.updated_at)

    const tid = await captureItem('typed thought')
    const trow = await db.items.get(tid)

    expect(new Set(Object.keys(srow!))).toEqual(new Set(Object.keys(trow!)))
    expect(srow!.created_at).toBe(srow!.updated_at)
    expect(srow!.deleted_at).toBeNull()
    expect(srow!.server_seq).toBe(0)
    expect(srow!.live).toBe(1)
  })

  it('TestCaptureSharedRollsBackAsOneTransaction', async () => {
    vi.spyOn(db.outbox, 'add').mockRejectedValue(new Error('boom'))

    await expect(captureShared(fields({ sourceKey: 'k' }))).rejects.toThrow()

    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await db.meta.get('last_share')).toBeUndefined()
  })

  it('TestCaptureSharedSurvivesOffline', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const fetchMock = vi.fn(() => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', fetchMock)

    const r = await captureShared(fields({ sourceKey: 'k' }))

    expect(await db.items.get(r.id)).toBeDefined()
    expect(await db.outbox.count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('TestCaptureUsesLazyClock', async () => {
    __resetClockForTests()

    const id = await captureItem('x')

    const row = await db.items.get(id)
    expect(row).toBeDefined()
    expect(row!.updated_at).toHaveLength(34)
    expect(await db.items.count()).toBe(1)
  })
})

describe('E7 mutate.test.ts / stamps a strictly increasing HLC', () => {
  it('50 rapid mutations produce 50 distinct, strictly increasing updated_at values', async () => {
    const seen: string[] = []
    for (let i = 0; i < 50; i++) {
      const id = await mutate('item', { title: `t${i}` })
      const row = await db.items.get(id)
      seen.push(row!.updated_at)
    }
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i - 1] < seen[i]).toBe(true)
    }
    expect(new Set(seen).size).toBe(50)
  })
})

// ===========================================================================
// M4 entry points (§9.5 "Write path")
// ===========================================================================

const T0 = '000000000001-0000-00000000000000AA'

function itemRow(over: Partial<ItemRow> & { id: string }): ItemRow {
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
    occurrence_minutes: null,
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as unknown as ItemRow
}

function projRow(over: Partial<ProjectRow> & { id: string }): ProjectRow {
  return {
    title: 't',
    outcome: '',
    status: 'active',
    source_item_id: null,
    completed_at: null,
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as unknown as ProjectRow
}

describe('mutate.test.ts / M4 status + clarify', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    const d = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    if (d && d.configurable && d.get) delete (navigator as unknown as { onLine?: unknown }).onLine
  })

  it('setItemStatusClearsCompletedAt', async () => {
    const id = await captureItem('x')
    await completeItem(id)
    expect((await db.items.get(id))!.completed_at).not.toBeNull()

    await setItemStatus(id, 'next_action')

    const row = await db.items.get(id)
    expect(row!.status).toBe('next_action')
    expect(row!.completed_at).toBeNull()
    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
  })

  it('setItemStatusRejectsIllegalTransition', async () => {
    await db.items.add(itemRow({ id: 'z', status: 'trash' }))

    await expect(setItemStatus('z', 'done')).rejects.toThrow()

    expect(await db.outbox.count()).toBe(0)
    const row = await db.items.get('z')
    expect(row!.status).toBe('trash')
    expect(row!.updated_at).toBe(T0)
  })

  it('clarifyToProjectWritesThreeRowsOneTransaction', async () => {
    const src = await captureItem('make a thing')

    await clarifyToProject(src, { title: 'Proj', outcome: 'done well', firstAction: 'first step' })

    expect(await db.projects.count()).toBe(1)
    expect(await db.items.count()).toBe(2)
    const source = await db.items.get(src)
    expect(source!.status).toBe('trash')
    expect(await db.outbox.count()).toBe(3)

    const project = (await db.projects.toArray())[0]
    const action = (await db.items.toArray()).find((r) => r.id !== src)!
    expect(project.source_item_id).toBe(src)
    expect(action.source_item_id).toBe(src)
    expect(action.sort_key).toBe(1)
    expect(project.updated_at < action.updated_at).toBe(true)
    expect(action.updated_at < source!.updated_at).toBe(true)
    expect(await getMeta('hlc')).toBe(source!.updated_at)
  })

  it('clarifyToProjectRollsBackAsOne', async () => {
    await db.items.add(itemRow({ id: 'src', status: 'inbox' }))
    const orig = db.items.put.bind(db.items)
    let n = 0
    vi.spyOn(db.items, 'put').mockImplementation(((row: ItemRow) => {
      n++
      if (n === 2) return Promise.reject(new Error('boom')) // the source -> trash op
      return orig(row)
    }) as typeof db.items.put)

    await expect(
      clarifyToProject('src', { title: 'P', outcome: '', firstAction: 'a' }),
    ).rejects.toThrow()

    expect(await db.projects.count()).toBe(0)
    expect(await db.items.count()).toBe(1)
    expect((await db.items.get('src'))!.status).toBe('inbox')
    expect(await db.outbox.count()).toBe(0)
  })

  it('clarifyDecomposeWritesEveryChildAndTrashesSource', async () => {
    const src = await captureItem('doctor consultation')

    const spawned = await clarifyDecompose(src, [
      { kind: 'project', title: 'Referral', firstAction: 'call clinic' },
      { kind: 'project', title: 'Insurance' },
      { kind: 'item', title: 'buy meds', status: 'next_action' },
    ])

    expect(await db.projects.count()).toBe(2)
    expect(await db.items.count()).toBe(3) // first-action + standalone + source
    expect((await db.items.get(src))!.status).toBe('trash')
    expect(spawned).toHaveLength(4)
    for (const id of spawned) {
      const row = (await db.projects.get(id)) ?? (await db.items.get(id))
      expect(row).toBeDefined()
      expect((row as { source_item_id: string | null }).source_item_id).toBe(src)
    }
    expect(await db.outbox.count()).toBe(5)

    const insurance = (await db.projects.toArray()).find((p) => p.title === 'Insurance')!
    expect(await leadingNextActionId(insurance.id)).toBeNull() // stalled
  })

  it('clarifyDecomposeIssuesZeroFetches', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const src = await captureItem('split me')
    await clarifyDecompose(src, [
      { kind: 'item', title: 'a', status: 'next_action' },
      { kind: 'item', title: 'b', status: 'someday' },
    ])

    expect(fetchMock).not.toHaveBeenCalled()
    expect(await db.items.count()).toBe(3)
    expect(await db.outbox.count()).toBe(3)
  })

  it('clarifyDelegateStoresWho', async () => {
    const id = await captureItem('ask bob')
    await clarifyDelegate(id, 'Bob')
    const row = await db.items.get(id)
    expect(row!.status).toBe('waiting_for')
    expect(row!.delegated_to).toBe('Bob')
  })

  it('delegatedToSurvivesLaterStatusChange', async () => {
    const id = await captureItem('ask bob')
    await clarifyDelegate(id, 'Bob')
    await setItemStatus(id, 'next_action')
    expect((await db.items.get(id))!.delegated_to).toBe('Bob')
  })

  it('undoClarifyOfDoNowGoesThroughNextAction', async () => {
    const id = await captureItem('quick task')
    await clarifyDoNow(id)
    expect((await db.items.get(id))!.status).toBe('done')

    const entry: UndoEntry = { sourceId: id, priorStatus: 'inbox', priorCompletedAt: null, spawnedIds: [], referenceIds: [] }
    await undoClarify(entry)

    const row = await db.items.get(id)
    expect(row!.status).toBe('inbox')
    expect(row!.completed_at).toBeNull()
    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].updated_at).toBe(row!.updated_at) // the 'inbox' HLC, not the intermediate
  })

  it('undoClarifyTombstonesSpawnedEntities', async () => {
    const src = await captureItem('big thing')
    const { projectId, actionId } = await clarifyToProject(src, { title: 'P', outcome: '', firstAction: 'a' })

    const entry: UndoEntry = {
      sourceId: src,
      priorStatus: 'inbox',
      priorCompletedAt: null,
      spawnedIds: [
        { kind: 'project', id: projectId },
        { kind: 'item', id: actionId },
      ],
      referenceIds: [],
    }
    await undoClarify(entry)

    const p = await db.projects.get(projectId)
    const a = await db.items.get(actionId)
    expect(p!.live).toBe(0)
    expect(p!.deleted_at).not.toBeNull()
    expect(a!.live).toBe(0)
    expect(a!.deleted_at).not.toBeNull()
    expect((await db.items.get(src))!.status).toBe('inbox')
  })
})

describe('mutate.test.ts / M4 projects + reorder', () => {
  afterEach(() => vi.restoreAllMocks())

  it('promoteNextActionWritesOnlyThePromotedRow', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'Y', status: 'next_action', project_id: 'P', sort_key: 2 }))
    const xBefore = await db.items.get('X')

    await promoteNextAction('Y')

    const x = await db.items.get('X')
    const y = await db.items.get('Y')
    expect(y!.sort_key).toBe(0)
    expect(x!.updated_at).toBe(xBefore!.updated_at)
    expect(x!.server_seq).toBe(xBefore!.server_seq)
    expect(await db.outbox.count()).toBe(1)
    expect((await db.outbox.toArray())[0].id).toBe('Y')
    expect(await leadingNextActionId('P')).toBe('Y')
  })

  it('promoteAlsoSetsStatusWhenNotNextAction', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'W', status: 'waiting_for', project_id: 'P', sort_key: 5 }))

    await promoteNextAction('W')

    const w = await db.items.get('W')
    expect(w!.status).toBe('next_action')
    expect(w!.sort_key).toBe(0)
    expect(await db.outbox.count()).toBe(1)
  })

  it('moveActionUsesMidpoint', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'B', status: 'next_action', project_id: 'P', sort_key: 2 }))
    await db.items.add(itemRow({ id: 'C', status: 'next_action', project_id: 'P', sort_key: 3 }))

    await moveAction('C', 'up')

    const c = await db.items.get('C')
    expect(c!.sort_key).toBeGreaterThan(1)
    expect(c!.sort_key).toBeLessThan(2)
    expect((await projectActions('P')).map((r) => r.id)).toEqual(['A', 'C', 'B'])
  })

  it('moveActionRenumbersOnCollapse', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'B', status: 'next_action', project_id: 'P', sort_key: 1 + 1e-12 }))
    await db.items.add(itemRow({ id: 'C', status: 'next_action', project_id: 'P', sort_key: 5 }))

    await moveAction('C', 'up')

    const all = await db.items.where('[live+project_id]').equals([1, 'P']).toArray()
    for (const r of all) expect(Number.isFinite(r.sort_key)).toBe(true)
    expect(await db.outbox.count()).toBe(3) // A, B, C renumbered (C's move coalesced)
    expect((await projectActions('P')).map((r) => r.id)).toEqual(['A', 'C', 'B'])
  })

  it('sortKeyIsAlwaysFinite', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'B', status: 'next_action', project_id: 'P', sort_key: 2 }))

    for (let i = 0; i < 200; i++) {
      await promoteNextAction(i % 2 === 0 ? 'A' : 'B')
    }

    for (const id of ['A', 'B']) {
      const r = await db.items.get(id)
      expect(Number.isFinite(r!.sort_key)).toBe(true)
    }
  })

  it('deleteContextCascadesToLinks', async () => {
    const cid = await createContext('@home')
    const i1 = await captureItem('a')
    const i2 = await captureItem('b')
    const i3 = await captureItem('c')
    await linkContext(i1, cid)
    await linkContext(i2, cid)
    await linkContext(i3, cid)

    const txSpy = vi.spyOn(db, 'transaction')
    await deleteContext(cid)
    expect(txSpy).toHaveBeenCalledTimes(1)

    expect((await db.contexts.get(cid))!.live).toBe(0)
    const links = await db.item_contexts.where('context_id').equals(cid).toArray()
    expect(links).toHaveLength(3)
    for (const l of links) expect(l.live).toBe(0)

    expect(await db.outbox.where('kind').equals('context').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(3)
  })

  // M24: deleting a project deletes its actions. Every LIVE child, whatever
  // its status, goes with its live links; a dead child and everything outside
  // the project are byte-identical afterwards.
  const lnk = (id: string, item: string): ItemContextRow =>
    ({ id, item_id: item, context_id: 'ctx', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 }) as ItemContextRow

  async function seedProjectToDelete(): Promise<void> {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'c1', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'c2', status: 'waiting_for', delegated_to: 'Finance', project_id: 'P', sort_key: 2 }))
    await db.items.add(itemRow({ id: 'c3', status: 'done', completed_at: T0, project_id: 'P', sort_key: 3 }))
    await db.items.add(
      itemRow({
        id: 'dead',
        status: 'next_action',
        project_id: 'P',
        sort_key: 4,
        deleted_at: '000000000005-0000-00000000000000AA',
        live: 0,
      }),
    )
    await db.items.add(itemRow({ id: 'loose', status: 'next_action' }))
    await db.item_contexts.add(lnk('L1', 'c1'))
    await db.item_contexts.add(lnk('L3', 'c3'))
    await db.item_contexts.add(lnk('Lloose', 'loose'))
  }

  it('deleteProjectTombstonesLiveChildrenAndTheirLinks', async () => {
    await seedProjectToDelete()
    const deadBefore = await db.items.get('dead')
    const looseBefore = await db.items.get('loose')
    const looseLinkBefore = await db.item_contexts.get('Lloose')

    await deleteProject('P')

    expect((await db.projects.get('P'))!.live).toBe(0)
    for (const id of ['c1', 'c2', 'c3']) {
      const c = (await db.items.get(id))!
      expect(c.live).toBe(0)
      expect(c.deleted_at).not.toBeNull()
      expect(c.project_id).toBe('P') // kept on the tombstone
    }
    for (const id of ['L1', 'L3']) expect((await db.item_contexts.get(id))!.live).toBe(0)
    expect(await db.items.get('dead')).toEqual(deadBefore)
    expect(await db.items.get('loose')).toEqual(looseBefore)
    expect(await db.item_contexts.get('Lloose')).toEqual(looseLinkBefore)

    expect(await db.outbox.where('kind').equals('project').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item').count()).toBe(3)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(2)
  })

  it('deleteProjectReturnsWhatItTombstoned', async () => {
    await seedProjectToDelete()
    const refs = await deleteProject('P')
    expect(refs[0]).toEqual({ kind: 'project', id: 'P' })
    expect(refs.slice(1).map((r) => `${r.kind}:${r.id}`).sort()).toEqual(
      ['item:c1', 'item:c2', 'item:c3', 'item_context:L1', 'item_context:L3'].sort(),
    )
    // Each child is followed by its own links.
    const at = (k: string) => refs.findIndex((r) => `${r.kind}:${r.id}` === k)
    expect(at('item_context:L1')).toBe(at('item:c1') + 1)
    expect(at('item_context:L3')).toBe(at('item:c3') + 1)
  })

  it('linkContextIsIdempotentAndNeverUnTombstones', async () => {
    const i = await captureItem('task')
    const c = await createContext('@home')

    await linkContext(i, c)
    expect(await db.item_contexts.count()).toBe(1)
    const first = (await db.item_contexts.toArray())[0]

    await linkContext(i, c) // no-op — a live link already exists
    expect(await db.item_contexts.count()).toBe(1)

    await unlinkContext(i, c) // tombstones the live row
    expect((await db.item_contexts.get(first.id))!.live).toBe(0)

    await linkContext(i, c) // inserts a NEW row with a NEW id
    const rows = await db.item_contexts.toArray()
    expect(rows).toHaveLength(2)
    const live = rows.filter((r) => r.live === 1)
    expect(live).toHaveLength(1)
    expect(live[0].id).not.toBe(first.id)
  })

  it('everyMutationGoesThroughWriteOp', () => {
    const src = mutateSource
    // The HLC is stamped in exactly one place — writeOp.
    expect(src.match(/clock\.now\(\)/g) ?? []).toHaveLength(1)
    // meta.hlc is persisted only by applyLocal and captureShared.
    expect(src.match(/key: 'hlc'/g) ?? []).toHaveLength(2)
    // The outbox is written only by writeOp, via upsertOutboxEntry.
    expect(src.match(/upsertOutboxEntry\(/g) ?? []).toHaveLength(1)
    // ensureClock is awaited only by the two entry points into the write path.
    expect(src.match(/ensureClock\(/g) ?? []).toHaveLength(2)
  })
})

// ===========================================================================
// M5 — dates, recurrence mint, and undo (§9.6 "Write path")
// ===========================================================================

function freezeToday(y: number, m: number, d: number, hh = 12, mm = 0): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(y, m - 1, d, hh, mm))
}

async function seedRecurring(
  over: Partial<ItemRow> & { id: string },
): Promise<ItemRow> {
  const row = itemRow({
    status: 'next_action',
    rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    occurrence_date: '2026-03-02T14:00',
    series_id: over.id,
    ...over,
  })
  await db.items.add(row)
  return row
}

const UUIDV7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('mutate.test.ts / M5+M10 setItemDates + setWhen', () => {
  afterEach(() => vi.restoreAllMocks())

  it('setItemDatesTakesNoDueDate', async () => {
    const id = await captureItem('pay rent')
    await setItemDates(id, { deferDate: '2026-04-01' })
    let row = await db.items.get(id)
    expect(row!.defer_date).toBe('2026-04-01')
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
    // no due_date key anywhere in mutate.ts's source
    expect(mutateSource).not.toContain('due_date')

    // the defer key still clears with an explicit null, and stays a single
    // coalesced outbox entry.
    await setItemDates(id, { deferDate: null })
    row = await db.items.get(id)
    expect(row!.defer_date).toBeNull()
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)

    // an empty patch is a no-op: no write, no outbox change.
    const before = row!.updated_at
    await setItemDates(id, {})
    row = await db.items.get(id)
    expect(row!.updated_at).toBe(before)
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('setItemDatesRejectsMalformedDate', async () => {
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    const hlcBefore = await getMeta('hlc')
    await expect(setItemDates('x', { deferDate: '2026-02-30' })).rejects.toThrow()
    expect((await db.items.get('x'))!.defer_date).toBeNull()
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  it('setWhenOnceWritesTheAnchorAndNoRule', async () => {
    const id = await captureItem('dentist')
    await setItemStatus(id, 'next_action')
    // Seed a REAL series_id first (a formerly recurring row, E12) so the
    // assertion below can actually distinguish "series_id preserved" from
    // "series_id was null and stayed null" — the latter would let a once
    // write of series_id: null silently destroy provenance and still pass.
    await setWhen(id, { kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: '2026-03-01T00:00', occurrenceMinutes: null })
    const series = (await db.items.get(id))!.series_id
    expect(series).toBe(id)

    await setWhen(id, { kind: 'once', occurrenceDate: '2026-03-09T14:00', occurrenceMinutes: null })
    const row = await db.items.get(id)
    expect(row!.occurrence_date).toBe('2026-03-09T14:00')
    expect(row!.rrule).toBeNull()
    expect(row!.series_id).toBe(series) // provenance preserved, not null
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('setWhenNoneClearsBothRuleAndAnchor', async () => {
    const id = await captureItem('x')
    await setItemStatus(id, 'next_action')
    await setWhen(id, { rrule: 'AFTER=14;UNIT=DAY', kind: 'repeat', occurrenceDate: '2026-03-10T00:00', occurrenceMinutes: null })
    await setWhen(id, { kind: 'none' })
    const row = await db.items.get(id)
    expect(row!.rrule).toBeNull()
    expect(row!.occurrence_date).toBeNull()
    expect(row!.series_id).toBe(id) // retained as provenance
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('setWhenRepeatSeedsSeriesIdFromTheItemId', async () => {
    for (const rrule of ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1', 'AFTER=14;UNIT=DAY']) {
      const id = await captureItem('chore ' + rrule)
      await setItemStatus(id, 'next_action')
      await setWhen(id, { kind: 'repeat', rrule, occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null })
      const row = await db.items.get(id)
      expect(row!.series_id).toBe(id)
      expect(row!.rrule).toBe(rrule)
      expect(row!.occurrence_date).toBe('2026-03-09T00:00')
    }
  })

  it('setWhenDoesNotOverwriteAnExistingSeriesId', async () => {
    const id = await captureItem('x')
    await setItemStatus(id, 'next_action')
    await setWhen(id, { kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null })
    const series = (await db.items.get(id))!.series_id
    await setWhen(id, { kind: 'repeat', rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1', occurrenceDate: '2026-04-01T00:00', occurrenceMinutes: null })
    expect((await db.items.get(id))!.series_id).toBe(series)
  })

  it('setWhenThrowsBeforeOpeningTheTransaction', async () => {
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    const hlcBefore = await getMeta('hlc')
    await expect(
      setWhen('x', { kind: 'once', occurrenceDate: '2026-03-09', occurrenceMinutes: null }),
    ).rejects.toThrow()
    await expect(
      setWhen('x', { kind: 'repeat', rrule: 'every monday', occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null }),
    ).rejects.toThrow()
    // The repeat branch must ALSO validate the anchor itself — a valid rrule
    // paired with a bare-date anchor. assertStorable does not catch a bare
    // date; parseDateTime inside setWhen's repeat branch is the only guard,
    // and without it the server rejects the row `invalid`: stuck in the
    // outbox and undeletable.
    await expect(
      setWhen('x', { kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: '2026-03-09', occurrenceMinutes: null }),
    ).rejects.toThrow()
    expect((await db.items.get('x'))!.rrule).toBeNull()
    expect((await db.items.get('x'))!.occurrence_date).toBeNull()
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  it('setWhenRepeatRejectsMalformedOrMixedRule', async () => {
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    for (const rrule of ['every monday', 'AFTER=0;UNIT=DAY', 'FREQ=DAILY;INTERVAL=1;UNIT=DAY']) {
      await expect(
        setWhen('x', { kind: 'repeat', rrule, occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null }),
      ).rejects.toThrow()
    }
    expect((await db.items.get('x'))!.rrule).toBeNull()
    expect(await db.outbox.count()).toBe(0)
  })

  it('setWhenSwitchesModeCleanly', async () => {
    const id = await captureItem('x')
    await setItemStatus(id, 'next_action')
    await setWhen(id, {
      kind: 'repeat',
      rrule: 'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU',
      occurrenceDate: '2026-03-10T00:00',
      occurrenceMinutes: null,
    })
    await setWhen(id, { kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: '2026-03-10T00:00', occurrenceMinutes: null })
    const row = await db.items.get(id)
    expect(row!.rrule).toBe('AFTER=14;UNIT=DAY')
    expect(row!.rrule).not.toContain('BYDAY')
    expect(row!.series_id).toBe(id)
    expect(row!.occurrence_date).toBe('2026-03-10T00:00')
  })

  // W5
  it('setWhenOnceWritesTheOccurrenceAndItsMinutes', async () => {
    const id = await captureItem('meet')
    await setItemStatus(id, 'next_action')
    await setWhen(id, { kind: 'once', occurrenceDate: '2026-06-19T14:00', occurrenceMinutes: 60 })
    const row = await db.items.get(id)
    expect(row!.occurrence_date).toBe('2026-06-19T14:00')
    expect(row!.occurrence_minutes).toBe(60)
    expect(row!.rrule).toBeNull()
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  // W6
  it('setWhenRepeatWritesTheMinutesAndSeedsTheSeries', async () => {
    const id = await captureItem('team sync')
    await setItemStatus(id, 'next_action')
    await setWhen(id, {
      kind: 'repeat',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrenceDate: '2026-06-22T14:00',
      occurrenceMinutes: 90,
    })
    const row = await db.items.get(id)
    expect(row!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row!.series_id).toBe(id)
    expect(row!.occurrence_date).toBe('2026-06-22T14:00')
    expect(row!.occurrence_minutes).toBe(90)
  })

  // W7
  it('setWhenNoneClearsTheMinutesToo', async () => {
    const id = await captureItem('x')
    await setItemStatus(id, 'next_action')
    await setWhen(id, {
      kind: 'repeat',
      rrule: 'AFTER=14;UNIT=DAY',
      occurrenceDate: '2026-06-19T14:00',
      occurrenceMinutes: 90,
    })
    const series = (await db.items.get(id))!.series_id
    await setWhen(id, { kind: 'none' })
    const row = await db.items.get(id)
    expect(row!.rrule).toBeNull()
    expect(row!.occurrence_date).toBeNull()
    expect(row!.occurrence_minutes).toBeNull()
    expect(row!.series_id).toBe(series) // provenance kept
  })

  // W8
  it('setWhenThrowsOnAnOutOfRangeMinutesBeforeTheTransaction', async () => {
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    const hlcBefore = await getMeta('hlc')
    const txSpy = vi.spyOn(db, 'transaction')
    for (const bad of [0, 1440, 90.5]) {
      await expect(
        setWhen('x', { kind: 'once', occurrenceDate: '2026-03-09T14:00', occurrenceMinutes: bad }),
      ).rejects.toThrow()
    }
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
    expect(txSpy).not.toHaveBeenCalled()
  })

  // W9
  it('setWhenAcceptsANullMinutesOnADatedRow', async () => {
    const id = await captureItem('meet')
    await setItemStatus(id, 'next_action')
    await setWhen(id, { kind: 'once', occurrenceDate: '2026-06-19T14:00', occurrenceMinutes: 90 })
    await setWhen(id, { kind: 'once', occurrenceDate: '2026-06-19T14:00', occurrenceMinutes: null })
    expect((await db.items.get(id))!.occurrence_minutes).toBeNull()
  })
})

// ===========================================================================
// M15 — addTask: the Engage add form's one write (§4.1, A1-A14)
// ===========================================================================

describe('M15 mutate.test.ts / addTask', () => {
  afterEach(() => vi.restoreAllMocks())

  function ctxRow(id: string, name: string, live: 0 | 1 = 1): ContextRow {
    return {
      id,
      name,
      created_at: T0,
      updated_at: T0,
      deleted_at: live ? null : T0,
      server_seq: 0,
      live,
    }
  }

  it('addTaskCreatesOneStandaloneItemInOneTransaction', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const txSpy = vi.spyOn(db, 'transaction')

    const id = await addTask({ title: 'X', status: 'next_action' })

    const row = await db.items.get(id)
    expect(row).toBeDefined()
    expect(row!.status).toBe('next_action')
    expect(row!.created_at).toBe(row!.updated_at)
    expect(row!.project_id).toBeNull()
    expect(row!.sort_key).toBe(0)
    expect(row!.delegated_to).toBe('')
    expect(row!.note).toBe('')
    expect(row!.defer_date).toBeNull()
    expect(row!.rrule).toBeNull()
    expect(row!.series_id).toBeNull()
    expect(row!.occurrence_date).toBeNull()

    expect(txSpy).toHaveBeenCalledTimes(1)
    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(await getMeta('hlc')).toBe(row!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('addTaskWritesItsContextLinksInTheSameTransaction', async () => {
    await db.contexts.bulkAdd([ctxRow('c1', '@c1'), ctxRow('c2', '@c2')])
    const txSpy = vi.spyOn(db, 'transaction')

    const id = await addTask({
      title: 'X',
      status: 'next_action',
      contextIds: ['c1', 'c2'],
    })

    const links = await db.item_contexts.where('item_id').equals(id).toArray()
    expect(links).toHaveLength(2)
    for (const l of links) {
      expect(l.live).toBe(1)
      expect(l.id).not.toBe(id)
    }
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.count()).toBe(3)
  })

  it('addTaskDropsADeadContextAndStillWritesTheItem', async () => {
    await db.contexts.bulkAdd([ctxRow('live1', '@live1'), ctxRow('dead', '@dead', 0)])

    const id = await addTask({
      title: 'X',
      status: 'next_action',
      contextIds: ['live1', 'dead', 'absent'],
    })

    expect(await db.items.get(id)).toBeDefined()
    const links = await db.item_contexts.where('item_id').equals(id).toArray()
    expect(links).toHaveLength(1)
    expect(links[0].context_id).toBe('live1')
  })

  it('addTaskStoresTheWhoItValidated', async () => {
    const id = await addTask({
      title: 'X',
      status: 'waiting_for',
      delegatedTo: '  Sam  ',
    })
    expect((await db.items.get(id))!.delegated_to).toBe('Sam')
  })

  it('addTaskThrowsOnAnOverlongWhoWithZeroWrites', async () => {
    const hlcBefore = await getMeta('hlc')
    await expect(
      addTask({ title: 'X', status: 'waiting_for', delegatedTo: 'a'.repeat(201) }),
    ).rejects.toThrow()
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toBe(hlcBefore)
  })

  it('addTaskTruncatesAnOverlongTitleIntoTheNote', async () => {
    const longTitle = 'x'.repeat(600)
    const id = await addTask({ title: longTitle, status: 'next_action' })
    const row = await db.items.get(id)
    expect(countRunes(row!.title)).toBe(500)
    expect(row!.title.endsWith('…')).toBe(true)
    expect(row!.note).toBe(longTitle)
  })

  it('addTaskThrowsOnABlankTitleWithZeroWrites', async () => {
    for (const blank of ['   ', '']) {
      const hlcBefore = await getMeta('hlc')
      await expect(addTask({ title: blank, status: 'next_action' })).rejects.toThrow()
      expect(await db.items.count()).toBe(0)
      expect(await db.outbox.count()).toBe(0)
      expect(await getMeta('hlc')).toBe(hlcBefore)
    }
  })

  it('addTaskRefusesAStatusItHasNoReadSideFor', async () => {
    for (const status of ['inbox', 'reference', 'done', 'trash']) {
      const hlcBefore = await getMeta('hlc')
      await expect(
        addTask({ title: 'X', status: status as never }),
      ).rejects.toThrow()
      expect(await db.items.count()).toBe(0)
      expect(await db.outbox.count()).toBe(0)
      expect(await getMeta('hlc')).toBe(hlcBefore)
    }
  })

  it('addTaskWritesAOneOff', async () => {
    const id = await addTask({
      title: 'X',
      status: 'next_action',
      when: { kind: 'once', occurrenceDate: '2026-06-15T14:00', occurrenceMinutes: null },
    })
    const row = await db.items.get(id)
    expect(row!.occurrence_date).toBe('2026-06-15T14:00')
    expect(row!.rrule).toBeNull()
    expect(row!.series_id).toBeNull()
    expect(row!.defer_date).toBeNull()
  })

  it('addTaskSeedsSeriesIdFromTheNewItemIdForARepeat', async () => {
    const id = await addTask({
      title: 'X',
      status: 'next_action',
      when: {
        kind: 'repeat',
        rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
        occurrenceDate: '2026-06-22T09:00',
        occurrenceMinutes: null,
      },
    })
    const row = await db.items.get(id)
    expect(row!.series_id).toBe(id)
    expect(row!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row!.occurrence_date).toBe('2026-06-22T09:00')
  })

  it('addTaskThrowsOnABadDateOrRuleBeforeTheTransaction', async () => {
    const hlcBefore = await getMeta('hlc')
    const txSpy = vi.spyOn(db, 'transaction')

    await expect(
      addTask({
        title: 'X',
        status: 'next_action',
        when: { kind: 'once', occurrenceDate: '2026-06-19', occurrenceMinutes: null },
      }),
    ).rejects.toThrow()
    await expect(
      addTask({
        title: 'X',
        status: 'next_action',
        when: { kind: 'repeat', rrule: 'every monday', occurrenceDate: '2026-06-22T09:00', occurrenceMinutes: null },
      }),
    ).rejects.toThrow()

    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toBe(hlcBefore)
    expect(txSpy).not.toHaveBeenCalled()
  })

  it('addTaskIsOneOpPlusOneOpPerLink', async () => {
    await db.contexts.bulkAdd([ctxRow('a', '@a'), ctxRow('b', '@b'), ctxRow('c', '@c')])
    const txSpy = vi.spyOn(db, 'transaction')

    await addTask({
      title: 'X',
      status: 'next_action',
      contextIds: ['a', 'b', 'c'],
    })

    expect(await db.outbox.count()).toBe(4)
    expect(txSpy).toHaveBeenCalledTimes(1)
  })

  // W11 — retargets the pre-M17 addTaskNeverWritesADeferDate (X3): request A
  // is the user's explicit reversal of M15's rule.
  it('addTaskWritesADeferDate', async () => {
    const id = await addTask({ title: 'X', status: 'next_action', deferDate: '2026-06-16' })
    expect((await db.items.get(id))!.defer_date).toBe('2026-06-16')
  })

  it('addTaskWritesNoDeferDateWhenNoneIsGiven', async () => {
    const id = await addTask({ title: 'X', status: 'next_action' })
    expect((await db.items.get(id))!.defer_date).toBeNull()
  })

  // W12
  it('addTaskThrowsOnAMalformedDeferDateWithZeroWrites', async () => {
    for (const bad of ['2026-06-31', 'tomorrow']) {
      const hlcBefore = await getMeta('hlc')
      await expect(
        addTask({ title: 'X', status: 'next_action', deferDate: bad }),
      ).rejects.toThrow()
      expect(await db.items.count()).toBe(0)
      expect(await db.outbox.count()).toBe(0)
      expect(await getMeta('hlc')).toBe(hlcBefore)
    }
  })

  // W10
  it('addTaskWritesAnEndTime', async () => {
    const txSpy = vi.spyOn(db, 'transaction')
    const id = await addTask({
      title: 'X',
      status: 'next_action',
      when: { kind: 'once', occurrenceDate: '2026-06-19T14:00', occurrenceMinutes: 60 },
    })
    const row = await db.items.get(id)
    expect(row!.occurrence_date).toBe('2026-06-19T14:00')
    expect(row!.occurrence_minutes).toBe(60)
    expect(txSpy).toHaveBeenCalledTimes(1)
  })

  // W13 — retargets the pre-M17 addTaskCanCreateAChoreEvenThoughTheFormDoesNot
  // (X6): the entry point was already mode-blind; the form now uses it (§3.6).
  it('addTaskCreatesAChoreSeededToToday', async () => {
    freezeToday(2026, 6, 15)
    const id = await addTask({
      title: 'water plants',
      status: 'next_action',
      when: {
        kind: 'repeat',
        rrule: 'AFTER=14;UNIT=DAY',
        occurrenceDate: '2026-06-15T00:00',
        occurrenceMinutes: null,
      },
    })
    const row = await db.items.get(id)
    expect(row!.rrule).toBe('AFTER=14;UNIT=DAY')
    expect(row!.series_id).toBe(id)
    expect(row!.occurrence_date).toBe('2026-06-15T00:00')
  })
})

describe('mutate.test.ts / M5 recurrence mint on completion', () => {
  afterEach(() => vi.restoreAllMocks())

  it('completeCalendarModeMintsOneInstanceWithAFreshUuidV7', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1' })

    const { mintedId } = await setItemStatus('i1', 'done')

    expect(mintedId).not.toBeNull()
    expect(mintedId!).toMatch(UUIDV7_RE)
    expect(mintedId).not.toBe('i1')
    expect(await db.items.count()).toBe(2)
    const outbox = await db.outbox.toArray()
    expect(outbox.map((e) => e.id).sort()).toEqual(['i1', mintedId].sort())
    const minted = await db.items.get(mintedId!)
    expect(minted!.status).toBe('next_action')
    expect(minted!.series_id).toBe('i1')
  })

  it('completeCalendarModeRollsForwardPastMissedOccurrences', async () => {
    freezeToday(2026, 3, 24)
    await seedRecurring({ id: 'i1', occurrence_date: '2026-03-02T14:00' })

    const { mintedId } = await setItemStatus('i1', 'done')
    const minted = await db.items.get(mintedId!)
    expect(minted!.occurrence_date).toBe('2026-03-30T14:00')
    // no intermediate rows for the skipped Mondays
    expect(await db.items.count()).toBe(2)
  })

  it('completeCalendarModeCompletedEarlyStepsOnce', async () => {
    freezeToday(2026, 3, 9)
    await seedRecurring({
      id: 'i1',
      rrule: 'FREQ=DAILY;INTERVAL=1',
      occurrence_date: '2026-05-01T00:00',
    })
    const { mintedId } = await setItemStatus('i1', 'done')
    expect((await db.items.get(mintedId!))!.occurrence_date).toBe('2026-05-02T00:00')
  })

  it('completeCompletionModeUsesTheCompletionDate', async () => {
    freezeToday(2026, 3, 11) // 2 days after the 2026-03-09 due date
    await seedRecurring({
      id: 'i1',
      rrule: 'AFTER=14;UNIT=DAY',
      occurrence_date: '2026-03-09T08:00',
    })
    const { mintedId } = await setItemStatus('i1', 'done')
    // 14 days from the LATE completion (03-11), not 12 from the due date
    expect((await db.items.get(mintedId!))!.occurrence_date).toBe('2026-03-25T08:00')
  })

  it('completionModeDoesNotDeriveTheDateFromCompletedAt', async () => {
    // 23:30 local — the HLC's UTC day may already be tomorrow, but the mint
    // must use localToday().
    freezeToday(2026, 3, 11, 23, 30)
    await seedRecurring({
      id: 'i1',
      rrule: 'AFTER=14;UNIT=DAY',
      occurrence_date: '2026-03-09T08:00',
    })
    const { mintedId } = await setItemStatus('i1', 'done')
    const src = await db.items.get('i1')
    expect(src!.completed_at).not.toBeNull() // an HLC was stamped
    // localToday() is 2026-03-11 -> +14 -> 2026-03-25, NOT an HLC-derived day
    expect((await db.items.get(mintedId!))!.occurrence_date).toBe('2026-03-25T08:00')
  })

  it('timeOfDayCarriedVerbatimInBothModes', async () => {
    for (const [rrule, whenM, whenD] of [
      ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', 3, 2],
      ['AFTER=5;UNIT=DAY', 3, 11],
    ] as const) {
      await db.items.clear()
      freezeToday(2026, whenM, whenD)
      await seedRecurring({ id: 'i1', rrule, occurrence_date: '2026-03-02T07:15' })
      const { mintedId } = await setItemStatus('i1', 'done')
      expect((await db.items.get(mintedId!))!.occurrence_date!.endsWith('T07:15')).toBe(true)
      vi.useRealTimers()
    }
  })

  it('mintCarriesTheDeferOffsetAndNoDueDate', async () => {
    freezeToday(2026, 3, 24)
    await db.projects.add(projRow({ id: 'P' }))
    await seedRecurring({
      id: 'i1',
      title: 'weekly report',
      note: 'the note',
      project_id: 'P',
      sort_key: 4.5,
      delegated_to: 'Bob',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T14:00',
      defer_date: '2026-02-27', // 3 days before
    })
    const { mintedId } = await setItemStatus('i1', 'done')
    const m = await db.items.get(mintedId!) as unknown as Record<string, unknown>
    expect(m.title).toBe('weekly report')
    expect(m.note).toBe('the note')
    expect(m.project_id).toBe('P')
    expect(m.sort_key).toBe(4.5) // NOT maxKey + 1
    expect(m.delegated_to).toBe('Bob')
    expect(m.status).toBe('next_action')
    expect(m.completed_at).toBeNull()
    expect(m.source_item_id).toBe('i1')
    // occurrence rolled to 2026-03-30; the defer offset is preserved relative
    // to it, and there is no due_date anywhere in the minted op.
    expect(m.occurrence_date).toBe('2026-03-30T14:00')
    expect(m.defer_date).toBe('2026-03-27')
    expect('due_date' in m).toBe(false)
  })

  // W14
  it('theMintCarriesTheOccurrenceMinutesVerbatim', async () => {
    for (const rrule of ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', 'AFTER=14;UNIT=DAY']) {
      await db.items.clear()
      freezeToday(2026, 3, 2)
      await seedRecurring({
        id: 'i1',
        rrule,
        occurrence_date: '2026-03-02T14:00',
        occurrence_minutes: 60,
      })
      const { mintedId } = await setItemStatus('i1', 'done')
      expect((await db.items.get(mintedId!))!.occurrence_minutes, rrule).toBe(60)
      vi.useRealTimers()
    }
  })

  // W15 — the ellipsize self-heal, applied to the new field.
  it('theMintDropsAnOutOfRangeLegacyMinutesValue', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1', occurrence_minutes: 1440 })
    const { mintedId } = await setItemStatus('i1', 'done')
    expect(mintedId).not.toBeNull()
    expect((await db.items.get(mintedId!))!.occurrence_minutes).toBeNull()
  })

  // W16 — the two mechanisms (defer offset, minutes carry) are independent.
  it('theMintStillCarriesTheDeferOffsetAndTheMinutes', async () => {
    freezeToday(2026, 3, 24)
    await seedRecurring({
      id: 'i1',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T14:00',
      defer_date: '2026-02-27', // 3 days before
      occurrence_minutes: 60,
    })
    const { mintedId } = await setItemStatus('i1', 'done')
    const m = await db.items.get(mintedId!)
    expect(m!.occurrence_date).toBe('2026-03-30T14:00')
    expect(m!.defer_date).toBe('2026-03-27')
    expect(m!.occurrence_minutes).toBe(60)
  })

  it('completeMintsContextLinksWithFreshIds', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1' })
    await db.item_contexts.bulkAdd([
      { id: 'lc1', item_id: 'i1', context_id: 'ctx-a', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'lc2', item_id: 'i1', context_id: 'ctx-b', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'lc3', item_id: 'i1', context_id: 'ctx-c', created_at: T0, updated_at: T0, deleted_at: T0, server_seq: 0, live: 0 },
    ] as never)

    const { mintedId } = await setItemStatus('i1', 'done')
    const newLinks = await db.item_contexts.where('[live+item_id]').equals([1, mintedId!]).toArray()
    expect(newLinks).toHaveLength(2)
    expect(newLinks.map((l) => l.context_id).sort()).toEqual(['ctx-a', 'ctx-b'])
    for (const l of newLinks) {
      expect(l.id).toMatch(UUIDV7_RE)
      expect(['lc1', 'lc2', 'lc3']).not.toContain(l.id)
    }
  })

  it('mintGuardBehaviour', async () => {
    const futureOcc = '2999-01-01T00:00'
    const pastOcc = '2000-01-01T00:00'
    const cases: Array<{ name: string; sibling: Partial<ItemRow> | null; suppressed: boolean }> = [
      { name: 'later open sibling', sibling: { status: 'next_action', occurrence_date: futureOcc }, suppressed: true },
      { name: 'done sibling', sibling: { status: 'done', occurrence_date: futureOcc }, suppressed: false },
      { name: 'trash sibling', sibling: { status: 'trash', occurrence_date: futureOcc }, suppressed: false },
      { name: 'tombstoned sibling', sibling: { status: 'next_action', occurrence_date: futureOcc, deleted_at: T0, live: 0 }, suppressed: false },
      { name: 'past-dated sibling', sibling: { status: 'next_action', occurrence_date: pastOcc }, suppressed: false },
      { name: 'no sibling', sibling: null, suppressed: false },
    ]
    for (const rrule of ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', 'AFTER=14;UNIT=DAY']) {
      for (const c of cases) {
        await db.items.clear()
        freezeToday(2026, 3, 2)
        await seedRecurring({ id: 'cur', rrule, occurrence_date: '2026-03-02T14:00' })
        if (c.sibling) {
          await db.items.add(itemRow({ id: 'sib', series_id: 'cur', rrule, ...c.sibling }))
        }
        const { mintedId } = await setItemStatus('cur', 'done')
        expect(mintedId === null, `${rrule} / ${c.name}`).toBe(c.suppressed)
        vi.useRealTimers()
      }
    }
  })

  it('completeMintRollsBackAsOneAndIssuesZeroFetches', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1' })

    const realPut = db.items.put.bind(db.items)
    let calls = 0
    vi.spyOn(db.items, 'put').mockImplementation(((row: unknown) => {
      calls += 1
      if (calls >= 2) return Promise.reject(new Error('mint put failed'))
      return realPut(row as ItemRow)
    }) as typeof db.items.put)

    await expect(setItemStatus('i1', 'done')).rejects.toThrow()

    const src = await db.items.get('i1')
    expect(src!.status).toBe('next_action') // completion rolled back too
    expect(src!.completed_at).toBeNull()
    expect(await db.items.count()).toBe(1) // no minted row
    expect(await db.outbox.count()).toBe(0)

    vi.restoreAllMocks()

    // Offline: zero fetches.
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await db.items.clear()
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i2' })
    await setItemStatus('i2', 'done')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('undoCompleteTombstonesOnlyWhatItMinted', async () => {
    // (a) complete then undo
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'a1' })
    await db.item_contexts.add({
      id: 'al1', item_id: 'a1', context_id: 'ctx', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1,
    } as never)
    const { mintedId } = await setItemStatus('a1', 'done')
    const linkIds = (await db.item_contexts.where('[live+item_id]').equals([1, mintedId!]).toArray()).map((l) => l.id)

    const entry: UndoEntry = {
      sourceId: 'a1',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: [
        { kind: 'item', id: mintedId! },
        ...linkIds.map((id) => ({ kind: 'item_context' as const, id })),
      ],
      referenceIds: [],
    }
    await undoComplete(entry)

    const minted = await db.items.get(mintedId!)
    expect(minted!.live).toBe(0)
    expect(minted!.deleted_at).not.toBeNull()
    for (const id of linkIds) expect((await db.item_contexts.get(id))!.live).toBe(0)
    const src = await db.items.get('a1')
    expect(src!.status).toBe('next_action')
    expect(src!.completed_at).toBeNull()

    // (b) guard-suppressed mint then undo — must NOT tombstone the pre-existing
    await db.items.clear()
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'b1' })
    await db.items.add(itemRow({ id: 'b-open', series_id: 'b1', status: 'next_action', occurrence_date: '2999-01-01T00:00' }))
    const r = await setItemStatus('b1', 'done')
    expect(r.mintedId).toBeNull()

    await undoComplete({
      sourceId: 'b1',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: [],
      referenceIds: [],
    })
    expect((await db.items.get('b-open'))!.live).toBe(1) // untouched
  })

  it('everyDateMutationGoesThroughWriteOp', () => {
    // no new entry point stamps an HLC, writes meta.hlc or touches the outbox
    // outside writeOp — the counts stay exactly as the M4 assertion. Adding
    // setWhen (replacing setRecurrence) and the one-off completion path moved
    // NEITHER count: both still funnel through applyLocal, which was already
    // counted.
    expect(mutateSource.match(/clock\.now\(\)/g) ?? []).toHaveLength(1)
    expect(mutateSource.match(/key: 'hlc'/g) ?? []).toHaveLength(2)
    expect(mutateSource.match(/upsertOutboxEntry\(/g) ?? []).toHaveLength(1)
  })
})

// ===========================================================================
// M10 — a one-off's completion mints nothing
// ===========================================================================

describe('mutate.test.ts / M10 one-off completion', () => {
  afterEach(() => vi.restoreAllMocks())

  it('completingAOneOffMintsNothing', async () => {
    await db.items.add(
      itemRow({
        id: 'x',
        status: 'next_action',
        occurrence_date: '2026-03-09T14:00',
        rrule: null,
        series_id: null,
      }),
    )
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await setItemStatus('x', 'done')

    expect(result).toEqual({ mintedId: null, spawned: [] })
    expect(await db.items.count()).toBe(1)
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].id).toBe('x')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // W20
  it('aOneOffWithAnEndMintsNothingOnCompletion', async () => {
    await db.items.add(
      itemRow({
        id: 'x',
        status: 'next_action',
        occurrence_date: '2026-03-09T14:00',
        occurrence_minutes: 60,
        rrule: null,
        series_id: null,
      }),
    )
    const result = await setItemStatus('x', 'done')
    expect(result).toEqual({ mintedId: null, spawned: [] })
    expect(await db.items.count()).toBe(1)
    await undoComplete({
      sourceId: 'x',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: result.spawned,
      referenceIds: [],
    })
    expect(await db.items.count()).toBe(1) // its own undo tombstones nothing
  })

  it('undoCompleteOfAOneOffTombstonesNothing', async () => {
    await db.items.add(
      itemRow({
        id: 'x',
        status: 'next_action',
        occurrence_date: '2026-03-09T14:00',
        rrule: null,
        series_id: null,
      }),
    )
    const { spawned } = await setItemStatus('x', 'done')
    const completedAt = (await db.items.get('x'))!.updated_at

    await undoComplete({
      sourceId: 'x',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: spawned,
      referenceIds: [],
    })

    const row = await db.items.get('x')
    expect(row!.status).toBe('next_action')
    expect(row!.completed_at).toBeNull()
    expect(row!.deleted_at).toBeNull() // x itself is not tombstoned
    expect(await db.items.count()).toBe(1) // nothing tombstoned anywhere
    expect(row!.updated_at > completedAt).toBe(true) // undo is a forward write
  })

  it('completingAOneOffThatWasOnceRecurringMintsNothing', async () => {
    // series_id set, rrule cleared (E12): the guard is rrule && occurrence_date
    // && series_id, all three.
    await db.items.add(
      itemRow({
        id: 'x',
        status: 'next_action',
        occurrence_date: '2026-03-09T14:00',
        rrule: null,
        series_id: 'some-series',
      }),
    )
    const result = await setItemStatus('x', 'done')
    expect(result).toEqual({ mintedId: null, spawned: [] })
    expect(await db.items.count()).toBe(1)
  })
})

// ===========================================================================
// M7 — action kinds inside a project (§8.4 "the write path")
// ===========================================================================

describe('mutate.test.ts / M7 delegate, someday, promote', () => {
  afterEach(() => vi.restoreAllMocks())

  it('delegateItemWritesStatusAndWhoInOneTransaction', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 }),
    )
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const txSpy = vi.spyOn(db, 'transaction')

    await delegateItem('X', 'Alex')

    const row = await db.items.get('X')
    expect(row!.status).toBe('waiting_for')
    expect(row!.delegated_to).toBe('Alex')
    expect(row!.completed_at).toBeNull()
    const entries = await db.outbox.where('[kind+id]').equals(['item', 'X']).toArray()
    expect(entries).toHaveLength(1)
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('delegateItemAcceptsAnEmptyWho', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))

    await delegateItem('X', '')

    const row = await db.items.get('X')
    expect(row!.status).toBe('waiting_for')
    expect(row!.delegated_to).toBe('')
    expect(await db.outbox.count()).toBe(1)
  })

  it('delegateItemRejectsAnOverlongWho', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    const before = await db.items.get('X')
    const hlcBefore = await db.meta.get('hlc')
    const who = 'y'.repeat(201)

    await expect(delegateItem('X', who)).rejects.toThrow()

    expect(await db.items.get('X')).toEqual(before)
    expect(await db.outbox.count()).toBe(0)
    expect(await db.meta.get('hlc')).toEqual(hlcBefore)
  })

  it('delegateItemRejectsAnIllegalTransition', async () => {
    await db.items.add(
      itemRow({ id: 'X', status: 'done', completed_at: T0 }),
    )

    await expect(delegateItem('X', 'Alex')).rejects.toThrow(
      'illegal status transition: done -> waiting_for',
    )

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('X'))!.status).toBe('done')
    expect((await db.items.get('X'))!.updated_at).toBe(T0)
  })

  it('clarifyDelegateStillDelegates', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    await db.items.add(itemRow({ id: 'Y', status: 'next_action' }))

    await delegateItem('X', 'Alex')
    await clarifyDelegate('Y', 'Alex')

    const strip = (r: ItemRow): Partial<ItemRow> => {
      const rest: Record<string, unknown> = { ...r }
      delete rest.id
      delete rest.created_at
      delete rest.updated_at
      return rest as Partial<ItemRow>
    }
    // Nothing but id/created_at/updated_at may differ between the two paths.
    expect(strip((await db.items.get('Y'))!)).toEqual(strip((await db.items.get('X'))!))
    expect(await db.outbox.where('[kind+id]').equals(['item', 'Y']).count()).toBe(1)
  })

  it('somedayFromAProjectKeepsProjectIdAndSortKey', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 3 }),
    )

    await setItemStatus('X', 'someday')

    const row = await db.items.get('X')
    expect(row!.status).toBe('someday')
    expect(row!.project_id).toBe('P')
    expect(row!.sort_key).toBe(3)
    expect(row!.completed_at).toBeNull()
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
  })

  it('delegateThenSomedayCoalescesToOneOutboxEntry', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))

    await delegateItem('X', 'Alex')
    await setItemStatus('X', 'someday')

    const row = await db.items.get('X')
    const entries = await db.outbox.where('[kind+id]').equals(['item', 'X']).toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].updated_at).toBe(row!.updated_at)
    expect(row!.status).toBe('someday')
    expect(row!.delegated_to).toBe('Alex')
  })

  it('promoteFromWaitingClearsNothingButStatus', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }),
    )
    await db.items.add(
      itemRow({
        id: 'W',
        status: 'waiting_for',
        project_id: 'P',
        sort_key: 9,
        delegated_to: 'Alex',
      }),
    )

    await promoteNextAction('W')

    const w = await db.items.get('W')
    expect(w!.status).toBe('next_action')
    expect(w!.completed_at).toBeNull()
    expect(w!.sort_key).toBeLessThan(1)
    expect(w!.delegated_to).toBe('Alex')
  })

  it('promoteFromSomedayMakesItTheLeader', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }),
    )
    await db.items.add(
      itemRow({ id: 'B', status: 'next_action', project_id: 'P', sort_key: 2 }),
    )
    await db.items.add(
      itemRow({ id: 'S', status: 'someday', project_id: 'P', sort_key: 7 }),
    )
    const aBefore = await db.items.get('A')
    const bBefore = await db.items.get('B')

    await promoteNextAction('S')

    expect((await db.items.get('S'))!.sort_key).toBe(0)
    expect(await leadingNextActionId('P')).toBe('S')
    expect((await db.items.get('A'))!.updated_at).toBe(aBefore!.updated_at)
    expect((await db.items.get('B'))!.updated_at).toBe(bBefore!.updated_at)
  })

  it('promoteReopensADoneAction', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({
        id: 'X',
        status: 'done',
        project_id: 'P',
        sort_key: 3,
        completed_at: T0,
      }),
    )

    await promoteNextAction('X')

    const x = await db.items.get('X')
    expect(x!.status).toBe('next_action')
    expect(x!.completed_at).toBeNull()
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
  })

  it('moveActionOnAWaitingRowWritesNothing', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 }),
    )
    await db.items.add(
      itemRow({ id: 'W', status: 'waiting_for', project_id: 'P', sort_key: 2 }),
    )
    const wBefore = await db.items.get('W')

    await expect(moveAction('W', 'up')).resolves.toBeUndefined()

    expect(await db.items.get('W')).toEqual(wBefore)
    expect(await db.outbox.count()).toBe(0)
  })

  it('delegatingTheLeaderWritesExactlyOneRow', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(
      itemRow({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 1 }),
    )
    await db.items.add(
      itemRow({ id: 'Y', status: 'next_action', project_id: 'P', sort_key: 2 }),
    )
    const yBefore = await db.items.get('Y')

    await delegateItem('X', 'Alex')

    const y = await db.items.get('Y')
    expect(y!.updated_at).toBe(yBefore!.updated_at)
    expect(y!.server_seq).toBe(yBefore!.server_seq)
    expect(await db.outbox.count()).toBe(1)
    expect((await db.outbox.toArray())[0].id).toBe('X')
  })
})

// ===========================================================================
// M8 — safe completion and undo (§8.4 "the write path")
// ===========================================================================

describe('mutate.test.ts / M8 delete + undo', () => {
  afterEach(() => vi.restoreAllMocks())

  async function seedDeletableItem(): Promise<void> {
    // X live, two live links, one link already tombstoned by an earlier action.
    await db.items.add(itemRow({ id: 'X', status: 'next_action', created_at: T0 }))
    await db.item_contexts.bulkAdd([
      { id: 'l1', item_id: 'X', context_id: 'c1', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'l2', item_id: 'X', context_id: 'c2', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'l3', item_id: 'X', context_id: 'c3', created_at: T0, updated_at: T0, deleted_at: T0, server_seq: 0, live: 0 },
    ] as never)
  }

  it('deleteItemReportsWhatItTombstoned', async () => {
    await seedDeletableItem()

    const refs = await deleteItem('X')

    expect(refs).toHaveLength(3)
    expect(refs[0]).toEqual({ kind: 'item', id: 'X' })
    expect(refs.slice(1).map((r) => r.id).sort()).toEqual(['l1', 'l2'])
    expect(refs.some((r) => r.id === 'l3')).toBe(false)
  })

  it('undoDeleteRestoresExactlyThoseRefs', async () => {
    await seedDeletableItem()
    const l3Before = await db.item_contexts.get('l3')

    const refs = await deleteItem('X')
    await undoDelete(refs)

    for (const id of ['l1', 'l2']) {
      const l = await db.item_contexts.get(id)
      expect(l!.live).toBe(1)
      expect(l!.deleted_at).toBeNull()
    }
    const x = await db.items.get('X')
    expect(x!.live).toBe(1)
    expect(x!.deleted_at).toBeNull()
    // the link tombstoned earlier is byte-identical — updated_at unmoved
    expect(await db.item_contexts.get('l3')).toEqual(l3Before)
  })

  it('undoDeleteStampsFreshHlcsAndNeverRewinds', async () => {
    await seedDeletableItem()
    const refs = await deleteItem('X')
    const tomb = {
      X: (await db.items.get('X'))!.updated_at,
      l1: (await db.item_contexts.get('l1'))!.updated_at,
      l2: (await db.item_contexts.get('l2'))!.updated_at,
    }
    const hlcBefore = (await getMeta<string>('hlc'))!

    await undoDelete(refs)

    const after = {
      X: (await db.items.get('X'))!.updated_at,
      l1: (await db.item_contexts.get('l1'))!.updated_at,
      l2: (await db.item_contexts.get('l2'))!.updated_at,
    }
    for (const k of ['X', 'l1', 'l2'] as const) {
      expect(after[k] > tomb[k]).toBe(true) // strictly greater than its tombstone
      expect(after[k] > hlcBefore).toBe(true) // and than meta.hlc before the call
    }
    expect((await getMeta<string>('hlc'))! > hlcBefore).toBe(true)
  })

  it('undoDeletePreservesCreatedAt', async () => {
    await seedDeletableItem()
    const refs = await deleteItem('X')

    await undoDelete(refs)

    expect((await db.items.get('X'))!.created_at).toBe(T0)
    expect((await db.item_contexts.get('l1'))!.created_at).toBe(T0)
    expect((await db.item_contexts.get('l2'))!.created_at).toBe(T0)
  })

  it('deleteThenUndoLeavesOneLiveOutboxEntryPerRow', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await seedDeletableItem()

    const refs = await deleteItem('X')
    await undoDelete(refs)

    expect(await db.outbox.count()).toBe(3)
    for (const ref of refs) {
      const e = await db.outbox
        .where('[kind+id]')
        .equals([ref.kind, ref.id])
        .toArray()
      expect(e).toHaveLength(1)
      const row =
        ref.kind === 'item'
          ? await db.items.get(ref.id)
          : await db.item_contexts.get(ref.id)
      expect(e[0].updated_at).toBe(row!.updated_at)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('undoDeleteIsIdempotentOnAlreadyLiveRows', async () => {
    await seedDeletableItem()
    const refs = await deleteItem('X')
    await undoDelete(refs)
    const firstHlc = (await db.items.get('X'))!.updated_at

    await expect(undoDelete(refs)).resolves.toBeUndefined()

    expect((await db.items.get('X'))!.live).toBe(1)
    for (const id of ['l1', 'l2']) {
      expect((await db.item_contexts.get(id))!.live).toBe(1)
    }
    expect(await db.outbox.count()).toBe(3)
    expect((await db.items.get('X'))!.updated_at > firstHlc).toBe(true)
  })

  it('restoreOpFlagIsTheOnlyWayToClearDeletedAt', () => {
    // EXCLUSIVITY: every reference to `deleted_at` in the source (after stripping
    // line comments) falls inside writeOp's span — set by op.tombstone, cleared
    // by op.restore, read for the `live` recompute and the row cast. No entry
    // point clears it through a `set:` literal or anywhere else.
    const code = mutateSource.replace(/\/\/[^\n]*/g, '')
    const wStart = code.indexOf('async function writeOp')
    const wEnd = code.indexOf('\n}\n', wStart)
    expect(wStart).toBeGreaterThan(-1)
    expect(wEnd).toBeGreaterThan(wStart)
    const hits = [...code.matchAll(/deleted_at/g)].map((m) => m.index ?? -1)
    expect(hits.length).toBeGreaterThan(0)
    for (const i of hits) {
      expect(
        i > wStart && i < wEnd,
        `deleted_at reference at index ${i} is outside writeOp`,
      ).toBe(true)
    }
    // and the restore flag is the clear path, living in writeOp
    expect(code).toMatch(/if \(op\.restore\) row\.deleted_at = null/)
  })

  it('undoIsNeverARollback', () => {
    for (const fn of ['undoComplete', 'undoClarify', 'undoDelete']) {
      const from = mutateSource.indexOf(`export async function ${fn}`)
      expect(from).toBeGreaterThan(-1)
      const body = mutateSource.slice(from, mutateSource.indexOf('\n}\n', from))
      expect(body).toContain('applyLocal(')
    }
    // updated_at is written from clock.now() (as `hlc`) in exactly one place.
    expect(mutateSource.match(/updated_at:/g) ?? []).toHaveLength(1)
    expect(mutateSource).toMatch(/updated_at: hlc/)
  })
})

describe('mutate.test.ts / M8 setItemStatus reports every minted row', () => {
  afterEach(() => vi.restoreAllMocks())

  it('setItemStatusReportsEveryMintedRow', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1' })
    await db.item_contexts.bulkAdd([
      { id: 'k1', item_id: 'i1', context_id: 'ctx-a', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'k2', item_id: 'i1', context_id: 'ctx-b', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
    ] as never)

    const { mintedId, spawned } = await setItemStatus('i1', 'done')

    expect(mintedId).not.toBeNull()
    expect(spawned).toHaveLength(3)
    expect(spawned[0]).toEqual({ kind: 'item', id: mintedId })
    const links = spawned.slice(1)
    expect(links.every((s) => s.kind === 'item_context')).toBe(true)
    expect(links).toHaveLength(2)
  })

  it('setItemStatusReportsNoSpawnWhenTheGuardSuppressedTheMint', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'i1' })
    await db.items.add(
      itemRow({
        id: 'sib',
        series_id: 'i1',
        status: 'next_action',
        rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
        occurrence_date: '2999-01-01T00:00',
      }),
    )

    const { mintedId, spawned } = await setItemStatus('i1', 'done')

    expect(mintedId).toBeNull()
    expect(spawned).toEqual([])
  })

  it('setItemStatusReportsNoSpawnForANonRecurringRow', async () => {
    await db.items.add(itemRow({ id: 'plain', status: 'next_action' }))

    const { mintedId, spawned } = await setItemStatus('plain', 'done')

    expect(mintedId).toBeNull()
    expect(spawned).toEqual([])
    expect(await db.items.count()).toBe(1)
  })

  it('undoCompleteTombstonesTheMintedLinksToo', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'r1' })
    await db.item_contexts.bulkAdd([
      { id: 'own1', item_id: 'r1', context_id: 'ctx-a', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
      { id: 'own2', item_id: 'r1', context_id: 'ctx-b', created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 },
    ] as never)
    const { mintedId, spawned } = await setItemStatus('r1', 'done')
    const own1Before = await db.item_contexts.get('own1')
    const own2Before = await db.item_contexts.get('own2')

    // The thing under test: two re-minted links must be in `spawned`. Without
    // this line the loop below is vacuous if `spawned` regresses to item-only.
    const mintedLinks = spawned.filter((x) => x.kind === 'item_context')
    expect(mintedLinks).toHaveLength(2)

    await undoComplete({
      sourceId: 'r1',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: spawned,
      referenceIds: [],
    })

    expect((await db.items.get(mintedId!))!.live).toBe(0)
    for (const s of mintedLinks) {
      expect((await db.item_contexts.get(s.id))!.live).toBe(0)
    }
    // the source's own links are untouched
    expect(await db.item_contexts.get('own1')).toEqual(own1Before)
    expect(await db.item_contexts.get('own2')).toEqual(own2Before)
    expect((await db.items.get('r1'))!.status).toBe('next_action')
  })

  it('undoCompleteFromWaitingForWritesTwoOpsAndOneOutboxEntry', async () => {
    await db.items.add(
      itemRow({ id: 'w', status: 'waiting_for', delegated_to: 'Alex' }),
    )
    await setItemStatus('w', 'done')

    await undoComplete({
      sourceId: 'w',
      priorStatus: 'waiting_for',
      priorCompletedAt: null,
      spawnedIds: [],
      referenceIds: [],
    })

    const w = await db.items.get('w')
    expect(w!.status).toBe('waiting_for')
    expect(w!.completed_at).toBeNull()
    expect(w!.delegated_to).toBe('Alex')
    expect(
      await db.outbox.where('[kind+id]').equals(['item', 'w']).count(),
    ).toBe(1)
  })

  it('undoCompleteAfterAPushStampsAStrictlyGreaterHlc', async () => {
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    await db.items.add(itemRow({ id: 'other', status: 'next_action' }))
    const otherBefore = await db.items.get('other')
    await setItemStatus('x', 'done')
    const completedAt = (await db.items.get('x'))!.updated_at
    await db.outbox.clear() // simulate a successful push clearing the entry

    await undoComplete({
      sourceId: 'x',
      priorStatus: 'next_action',
      priorCompletedAt: null,
      spawnedIds: [] as SpawnedRef[],
      referenceIds: [],
    })

    expect((await db.items.get('x'))!.updated_at > completedAt).toBe(true)
    expect(
      await db.outbox.where('[kind+id]').equals(['item', 'x']).count(),
    ).toBe(1)
    expect(await db.items.get('other')).toEqual(otherBefore)
  })

  it('undoCompleteRunsWhenTheRowWasTombstonedUnderneath', async () => {
    // Edge case 13: another device tombstoned the source between the completion
    // and the undo. The UndoEntry is id-based, so undoComplete still writes by
    // id — and it does NOT resurrect the row (edge case 26): writeOp leaves
    // deleted_at set, so LWW still decides liveness on the wire.
    await db.items.add(itemRow({ id: 'x', status: 'next_action' }))
    await setItemStatus('x', 'done')
    const completedAt = (await db.items.get('x'))!.updated_at
    // simulate a tombstone for the source arriving from another device
    const pulledTombstone = '999999999999-0000-00000000000000BB'
    await db.items.update('x', { deleted_at: pulledTombstone, live: 0 })

    await expect(
      undoComplete({
        sourceId: 'x',
        priorStatus: 'next_action',
        priorCompletedAt: null,
        spawnedIds: [] as SpawnedRef[],
        referenceIds: [],
      }),
    ).resolves.toBeUndefined()

    const x = await db.items.get('x')
    expect(x!.status).toBe('next_action') // the status write ran, by id
    expect(x!.completed_at).toBeNull()
    expect(x!.updated_at > completedAt).toBe(true) // fresh HLC
    expect(x!.deleted_at).toBe(pulledTombstone) // NOT resurrected
    expect(x!.live).toBe(0)
  })
})


// ===========================================================================
// M9 - validation parity between client and server (docs/m9 section 7.4)
// ===========================================================================

describe('M9 mutate.test.ts / validation parity - the write path', () => {
  afterEach(() => vi.restoreAllMocks())

  const A500 = 'a'.repeat(500)
  const A501 = 'a'.repeat(501)
  const A600 = 'a'.repeat(600)
  const B600 = 'b'.repeat(600)
  const ELL = '\u2026'
  const NEL = '\u0085'
  const BOM = '\uFEFF'
  const EMOJI = '\u{1F600}'
  const last = (s: string) => [...s].slice(-1)[0]

  it('captureTruncatesAnOverlongTitleInsteadOfThrowing', async () => {
    const id = await captureItem(A600)
    expect(id).toBeTruthy()
    const rows = await db.items.toArray()
    expect(rows).toHaveLength(1)
    expect(countRunes(rows[0].title)).toBe(500)
    expect(last(rows[0].title)).toBe(ELL)
  })

  it('captureOverflowGoesIntoTheNote', async () => {
    const id = await captureItem(A600)
    const row = await db.items.get(id)
    expect(row!.note).toBe(A600)
    expect(countRunes(row!.note)).toBe(600)
  })

  it('captureAtExactlyFiveHundredIsUntouched', async () => {
    const id = await captureItem(A500)
    const row = await db.items.get(id)
    expect(row!.title).toBe(A500)
    expect(row!.title.includes(ELL)).toBe(false)
    expect(row!.note).toBe('')
  })

  it('captureTruncatesByScalarNotByUtf16Unit', async () => {
    const id = await captureItem(EMOJI.repeat(600))
    const row = await db.items.get(id)
    expect(countRunes(row!.title)).toBe(500)
    const rt = new TextDecoder().decode(new TextEncoder().encode(row!.title))
    expect(rt).toBe(row!.title)
    expect(last(row!.title)).toBe(ELL)
  })

  it('captureStoresTheCanonicallyTrimmedTitle', async () => {
    const id = await captureItem('Buy milk' + NEL)
    expect((await db.items.get(id))!.title).toBe('Buy milk')
  })

  it('captureKeepsATrailingBom', async () => {
    const id = await captureItem('Buy milk' + BOM)
    expect((await db.items.get(id))!.title).toBe('Buy milk' + BOM)
  })

  it('captureRejectsAWhitespaceOnlyTitle', async () => {
    const hlcBefore = await getMeta('hlc')
    await expect(captureItem(NEL)).rejects.toThrow()
    await expect(captureItem('   ')).rejects.toThrow()
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  it('captureBomOnlyTitleIsAccepted', async () => {
    const id = await captureItem(BOM)
    expect((await db.items.get(id))!.title).toBe(BOM)
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('addProjectActionTruncatesTheSameWay', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'incumbent', status: 'next_action', project_id: 'P', sort_key: 1 }))
    const id = await addProjectAction('P', A600)
    const row = await db.items.get(id)
    expect(countRunes(row!.title)).toBe(500)
    expect(last(row!.title)).toBe(ELL)
    expect(row!.note).toBe(A600)
    expect(Number.isFinite(row!.sort_key)).toBe(true)
    expect(row!.sort_key).toBeGreaterThan(1)
  })

  it('decomposeItemChildrenTruncateTheSameWay', async () => {
    await db.items.add(itemRow({ id: 'src', status: 'inbox' }))
    const txSpy = vi.spyOn(db, 'transaction')
    const spawned = await clarifyDecompose('src', [{ kind: 'item', title: A600 }])
    const child = await db.items.get(spawned[0])
    expect(countRunes(child!.title)).toBe(500)
    expect(child!.note).toBe(A600)
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', spawned[0]]).count()).toBe(1)
  })

  it('decomposeProjectChildOverflowsIntoOutcome', async () => {
    await db.items.add(itemRow({ id: 'src', status: 'inbox' }))
    const spawned = await clarifyDecompose('src', [{ kind: 'project', title: A600 }])
    const proj = await db.projects.get(spawned[0])
    expect(countRunes(proj!.title)).toBe(500)
    expect(proj!.outcome).toBe(A600)
  })

  it('clarifyToProjectOverflowsTitleIntoOutcomeAndActionIntoNote', async () => {
    await db.items.add(itemRow({ id: 'src', status: 'inbox' }))
    const txSpy = vi.spyOn(db, 'transaction')
    const { projectId, actionId } = await clarifyToProject('src', {
      title: A600,
      outcome: 'why',
      firstAction: B600,
    })
    const proj = await db.projects.get(projectId)
    expect(countRunes(proj!.title)).toBe(500)
    expect(proj!.outcome).toBe('why\n\n' + A600)
    const action = await db.items.get(actionId)
    expect(countRunes(action!.title)).toBe(500)
    expect(action!.note).toBe(B600)
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect((await db.items.get('src'))!.status).toBe('trash')
  })

  it('createProjectTruncatesTitleIntoOutcome', async () => {
    const { projectId: id } = await createProject({ ...emptyDraft, title: A600 })
    const p = await db.projects.get(id)
    expect(countRunes(p!.title)).toBe(500)
    expect(p!.outcome).toBe(A600)
  })

  it('overflowIntoAFieldWithContentIsSeparatedByABlankLine', async () => {
    const { projectId: id } = await createProject({ ...emptyDraft, title: A600, outcome: 'ship it' })
    const p = await db.projects.get(id)
    expect(p!.outcome).toBe('ship it\n\n' + A600)
  })

  it('overflowIsItselfBoundedAtOneHundredThousand', async () => {
    const id = await captureItem('a'.repeat(120_000))
    const row = await db.items.get(id)
    expect(countRunes(row!.title)).toBe(500)
    expect(countRunes(row!.note)).toBe(100_000)
  })

  it('setDelegatedToStoresTheTrimmedValue', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    await setDelegatedTo('X', 'Alex ')
    expect((await db.items.get('X'))!.delegated_to).toBe('Alex')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
  })

  it('setDelegatedToStripsANextLineButKeepsABom', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    await setDelegatedTo('X', 'Alex' + NEL)
    expect((await db.items.get('X'))!.delegated_to).toBe('Alex')
    await setDelegatedTo('X', 'Alex' + BOM)
    expect((await db.items.get('X'))!.delegated_to).toBe('Alex' + BOM)
  })

  it('setDelegatedToRejectsAValueTheServerWouldReject', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    const before = (await db.items.get('X'))!.updated_at
    await expect(setDelegatedTo('X', 'd'.repeat(200) + BOM)).rejects.toThrow()
    expect((await db.items.get('X'))!.updated_at).toBe(before)
    expect(await db.outbox.count()).toBe(0)
  })

  it('setDelegatedToAcceptsExactlyTwoHundred', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    await setDelegatedTo('X', 'd'.repeat(200))
    expect((await db.items.get('X'))!.delegated_to).toBe('d'.repeat(200))
  })

  it('updateItemDetailStoresTheTrimmedValue', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    await updateItemDetail('X', { delegatedTo: 'Alex ' })
    expect((await db.items.get('X'))!.delegated_to).toBe('Alex')
  })

  it('delegateItemStoresTheTrimmedValue', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action' }))
    const txSpy = vi.spyOn(db, 'transaction')
    await delegateItem('X', ' Alex ')
    const row = await db.items.get('X')
    expect(row!.status).toBe('waiting_for')
    expect(row!.delegated_to).toBe('Alex')
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
  })

  it('updateItemTextRejectsAnEmptiedTitle', async () => {
    const id = await captureItem('keep me')
    const before = (await db.items.get(id))!.updated_at
    const outboxBefore = await db.outbox.count()
    await expect(updateItemText(id, { title: '   ' })).rejects.toThrow()
    const row = await db.items.get(id)
    expect(row!.title).toBe('keep me')
    expect(row!.updated_at).toBe(before)
    expect(await db.outbox.count()).toBe(outboxBefore)
  })

  it('updateItemTextRejectsAWhitespaceOnlyTitleByTheCanonicalRule', async () => {
    const id = await captureItem('keep me')
    await expect(updateItemText(id, { title: NEL })).rejects.toThrow()
    expect((await db.items.get(id))!.title).toBe('keep me')
  })

  it('updateItemTextRejectsAnOverlongTitleInsteadOfTruncating', async () => {
    const id = await captureItem('keep me')
    const before = (await db.items.get(id))!.updated_at
    await expect(updateItemText(id, { title: A501 })).rejects.toThrow()
    const row = await db.items.get(id)
    expect(row!.title).toBe('keep me')
    expect(row!.updated_at).toBe(before)
  })

  it('updateItemTextStoresTheTrimmedTitleAndTheVerbatimNote', async () => {
    const id = await captureItem('x')
    await updateItemText(id, { title: '  hi  ', note: '  body  ' })
    const row = await db.items.get(id)
    expect(row!.title).toBe('hi')
    expect(row!.note).toBe('  body  ')
  })

  it('updateItemTextAllowsANoteOnlyPatch', async () => {
    const id = await captureItem('original')
    await updateItemText(id, { note: 'n' })
    const row = await db.items.get(id)
    expect(row!.title).toBe('original')
    expect(row!.note).toBe('n')
  })

  it('updateProjectRejectsAnOverlongTitle', async () => {
    await db.projects.add(projRow({ id: 'P', title: 'proj' }))
    await expect(updateProject('P', { title: A501 })).rejects.toThrow()
    expect((await db.projects.get('P'))!.title).toBe('proj')
  })

  it('updateProjectStatusOnlyPatchIsUnaffected', async () => {
    await db.projects.add(projRow({ id: 'P', title: 'proj' }))
    await updateProject('P', { status: 'done' })
    expect((await db.projects.get('P'))!.status).toBe('done')
  })

  it('createContextRejectsAnOverlongName', async () => {
    await expect(createContext('c'.repeat(101))).rejects.toThrow()
    expect(await db.contexts.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('createContextRejectsANameOnlyOverlongBecauseOfABom', async () => {
    await expect(createContext('c'.repeat(100) + BOM)).rejects.toThrow()
    expect(await db.contexts.count()).toBe(0)
  })

  it('contextNameAtExactlyOneHundredIsAccepted', async () => {
    const id = await createContext('c'.repeat(100))
    expect((await db.contexts.get(id))!.name).toBe('c'.repeat(100))
  })

  it('renameContextRejectsAnOverlongName', async () => {
    const id = await createContext('home')
    const before = (await db.contexts.get(id))!.updated_at
    await expect(renameContext(id, 'c'.repeat(101))).rejects.toThrow()
    const row = await db.contexts.get(id)
    expect(row!.name).toBe('home')
    expect(row!.updated_at).toBe(before)
  })

  it('renameContextStoresTheCanonicallyTrimmedName', async () => {
    const id = await createContext('office')
    await renameContext(id, ' home' + NEL)
    expect((await db.contexts.get(id))!.name).toBe('home')
  })

  it('writeOpRejectsANonCanonicalTitle', async () => {
    const hlcBefore = await getMeta('hlc')
    await expect(
      applyLocal([{ kind: 'item', id: 'z', set: { title: '  raw  ', status: 'inbox' } }]),
    ).rejects.toThrow(/assertStorable/)
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  it('writeOpAssertionAbortsTheWholeTransaction', async () => {
    const hlcBefore = await getMeta('hlc')
    await expect(
      applyLocal([
        { kind: 'item', id: 'a', set: { title: 'first', status: 'inbox' } },
        { kind: 'item', id: 'b', set: { title: 'second', status: 'inbox' } },
        { kind: 'item', id: 'c', set: { title: '  raw  ', status: 'inbox' } },
      ]),
    ).rejects.toThrow()
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  // W17
  it('assertStorableRejectsABadOccurrenceMinutesOp', async () => {
    const hlcBefore = await getMeta('hlc')
    await expect(
      applyLocal([{ kind: 'item', id: 'z', set: { occurrence_minutes: 1440 } }]),
    ).rejects.toThrow(/assertStorable/)
    await expect(
      applyLocal([{ kind: 'item', id: 'z', set: { occurrence_minutes: 90.5 } }]),
    ).rejects.toThrow(/assertStorable/)
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toEqual(hlcBefore)
  })

  it('writeOpIgnoresFieldsNotPresentInSet', async () => {
    await db.items.add(itemRow({ id: 'X', status: 'next_action', title: A501 }))
    await applyLocal([{ kind: 'item', id: 'X', set: { status: 'done' } }])
    expect((await db.items.get('X'))!.status).toBe('done')
  })

  it('recurrenceMintEllipsizesALegacyTitle', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'X', title: A600, occurrence_date: '2026-03-02T14:00' })
    const { mintedId } = await setItemStatus('X', 'done')
    expect(mintedId).toBeTruthy()
    const minted = await db.items.get(mintedId!)
    expect(countRunes(minted!.title)).toBe(500)
    expect(last(minted!.title)).toBe(ELL)
    expect((await db.items.get('X'))!.title).toBe(A600)
    vi.useRealTimers()
  })

  it('recurrenceMintIsIdentityForAValidTitle', async () => {
    freezeToday(2026, 3, 2)
    await seedRecurring({ id: 'X', title: 'water plants', occurrence_date: '2026-03-02T14:00' })
    const { mintedId } = await setItemStatus('X', 'done')
    expect((await db.items.get(mintedId!))!.title).toBe('water plants')
    vi.useRealTimers()
  })

  it('genericMutateIsNotReachableFromTheUi', () => {
    const files = import.meta.glob('../ui/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const importRe = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"][^'"]*db\/mutate['"]/g
    for (const [path, src] of Object.entries(files)) {
      if (path.includes('.test.')) continue
      let m: RegExpExecArray | null
      while ((m = importRe.exec(src)) !== null) {
        const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim())
        expect(names, path).not.toContain('mutate')
      }
    }
  })

  it('mutateExportsNoSetRecurrence', () => {
    expect(mutateSource).not.toMatch(/export (async )?function setRecurrence/)
    expect(mutateSource).toMatch(/export async function setWhen/)
    expect(mutateSource).toMatch(/export async function addTask/)

    // Every "occurrence_date:" write site is inside exactly ONE of FOUR
    // bounded functions — mintOps, clarifyToNextAction, whenSet (setWhen's
    // rules, which M18's saveItem shares rather than copies) and (M15)
    // addTask, the fourth writer. Tightened, not loosened, now that a fourth
    // writer exists (web/DOX.md records this as the agreed response): assert
    // there are exactly these four, and that a fifth writer anywhere in the
    // file — one whose offset falls outside every bounded range — fails.
    const bounds = (fnSig: string): [number, number] => {
      const start = mutateSource.indexOf(fnSig)
      expect(start, fnSig).toBeGreaterThanOrEqual(0)
      const end = mutateSource.indexOf('\n}\n', start)
      return [start, end]
    }
    const ranges: [number, number][] = [
      bounds('async function mintOps'),
      bounds('export async function clarifyToNextAction'),
      bounds('function whenSet('),
      bounds('export async function addTask'),
    ]

    const re = /occurrence_date:/g
    let m: RegExpExecArray | null
    let total = 0
    while ((m = re.exec(mutateSource)) !== null) {
      total++
      const idx = m.index
      const inOne = ranges.some(([s, e]) => idx > s && idx < e)
      expect(
        inOne,
        `occurrence_date: write at offset ${idx} is outside mintOps / clarifyToNextAction / whenSet / addTask`,
      ).toBe(true)
    }
    // Sanity: the scan actually found writers, so a vacuously-true loop (all
    // four ranges collapsing to zero matches) cannot pass this test by doing
    // nothing.
    expect(total).toBeGreaterThan(0)

    // M17: occurrence_minutes: writers are the SAME four functions, no fifth.
    const reMin = /occurrence_minutes:/g
    let totalMin = 0
    while ((m = reMin.exec(mutateSource)) !== null) {
      totalMin++
      const idx = m.index
      const inOne = ranges.some(([s, e]) => idx > s && idx < e)
      expect(
        inOne,
        `occurrence_minutes: write at offset ${idx} is outside mintOps / clarifyToNextAction / whenSet / addTask`,
      ).toBe(true)
    }
    expect(totalMin).toBeGreaterThan(0)
  })

  it('applyRemoteIsNotValidated', async () => {
    const src = (await import('./applyRemote.ts?raw')).default
    expect(src).not.toMatch(/from ['"][^'"]*domain\/validate['"]/)
    expect(src).not.toMatch(/\bcheck[A-Z][A-Za-z]+\(/)
  })

  it('captureStripsANulFromTheTitle', async () => {
    const id = await captureItem('Buy\u0000 milk')
    const row = await db.items.get(id)
    expect(row!.title).toBe('Buy milk')
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('updateItemTextRejectsANulOnlyTitle', async () => {
    const idx = await captureItem('keep me')
    const before = (await db.items.get(idx))!.updated_at
    const outboxBefore = await db.outbox.count()
    await expect(updateItemText(idx, { title: '\u0000' })).rejects.toThrow()
    const row = await db.items.get(idx)
    expect(row!.title).toBe('keep me')
    expect(row!.updated_at).toBe(before)
    expect(await db.outbox.count()).toBe(outboxBefore)
  })
})


// ===========================================================================
// M11 — editItem: the write path behind the row Edit panel (§7.4)
// ===========================================================================

describe('M11 mutate.test.ts / editItem — the write path', () => {
  let m11seq = 0
  function m11ts(): string {
    m11seq++
    return String(m11seq).padStart(14, '0') + '-0000-00000000000000BB'
  }

  function ctxRow(id: string, name: string, live: 0 | 1 = 1): ContextRow {
    const at = m11ts()
    return {
      id,
      name,
      created_at: at,
      updated_at: at,
      deleted_at: live ? null : at,
      server_seq: 0,
      live,
    }
  }

  function linkRow(
    id: string,
    itemId: string,
    contextId: string,
    live: 0 | 1 = 1,
  ): ItemContextRow {
    const at = m11ts()
    return {
      id,
      item_id: itemId,
      context_id: contextId,
      created_at: at,
      updated_at: at,
      deleted_at: live ? null : at,
      server_seq: 0,
      live,
    }
  }

  // Fixture (§7.4): a live next_action item I, contexts A-D, live links LA
  // (I,A) and LB (I,B). fetch is stubbed globally in this project's setup.
  async function seedFixture(over: Partial<ItemRow> = {}): Promise<void> {
    await db.items.add(itemRow({ id: 'I', title: 'Buy milk', note: 'n0', status: 'next_action', ...over }))
    await db.contexts.bulkAdd([
      ctxRow('A', '@a'),
      ctxRow('B', '@b'),
      ctxRow('C', '@c'),
      ctxRow('D', '@d'),
    ])
    await db.item_contexts.bulkAdd([linkRow('LA', 'I', 'A'), linkRow('LB', 'I', 'B')])
  }

  afterEach(() => vi.restoreAllMocks())

  it('editItemWritesContextAddsAndRemovesInOneTransaction', async () => {
    vi.stubGlobal('fetch', vi.fn())
    await seedFixture()
    const lbBefore = await db.item_contexts.get('LB')
    const txSpy = vi.spyOn(db, 'transaction')

    await editItem('I', { contexts: { add: ['C', 'D'], remove: ['A'] } })

    expect(txSpy).toHaveBeenCalledTimes(1)
    expect((await db.item_contexts.get('LA'))!.live).toBe(0)
    expect(await db.item_contexts.get('LB')).toEqual(lbBefore)

    const live = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    const liveCtx = live.map((l) => l.context_id).sort()
    expect(liveCtx).toEqual(['B', 'C', 'D'])
    for (const l of live.filter((l) => l.context_id === 'C' || l.context_id === 'D')) {
      expect(l.id).not.toBe('LA')
      expect(l.id).not.toBe('LB')
    }

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(3)
    expect(entries.every((e) => e.kind === 'item_context')).toBe(true)
    expect(await db.outbox.where('kind').equals('item').count()).toBe(0)

    const maxUpdatedAt = (await db.item_contexts.toArray())
      .map((r) => r.updated_at)
      .sort()
      .at(-1)
    expect(await getMeta('hlc')).toBe(maxUpdatedAt)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('editItemWritesTitleNoteAndLinksInOneTransaction', async () => {
    await seedFixture()
    const before = (await db.items.get('I'))!
    const txSpy = vi.spyOn(db, 'transaction')

    await editItem('I', {
      title: 'Buy oat milk',
      note: 'n1',
      contexts: { add: ['C'], remove: [] },
    })

    expect(txSpy).toHaveBeenCalledTimes(1)
    const row = (await db.items.get('I'))!
    expect(row.title).toBe('Buy oat milk')
    expect(row.note).toBe('n1')
    expect(row.updated_at > before.updated_at).toBe(true)

    const newLink = (await db.item_contexts.toArray()).find(
      (l) => l.context_id === 'C' && l.live === 1,
    )
    expect(newLink).toBeDefined()

    expect(await db.outbox.where('kind').equals('item').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(1)
  })

  it('editItemWithNothingToDoOpensNoTransaction', async () => {
    await seedFixture()
    const cases: import('./mutate').ItemEdit[] = [
      {},
      { contexts: { add: ['B'], remove: [] } }, // B already live
      { contexts: { add: [], remove: ['C'] } }, // C never linked
      { title: 'Buy milk' },
      { note: 'n0' },
    ]
    for (const edit of cases) {
      const txSpy = vi.spyOn(db, 'transaction')
      // Snapshot the actual rows and meta.hlc, not row counts — a mutation
      // that overwrites an existing row in place (leaving the count
      // unchanged) would otherwise pass silently.
      const iBefore = await db.items.get('I')
      const laBefore = await db.item_contexts.get('LA')
      const lbBefore = await db.item_contexts.get('LB')
      const hlcBefore = await getMeta('hlc')
      const outboxBefore = await db.outbox.toArray()
      await editItem('I', edit)
      expect(txSpy, JSON.stringify(edit)).not.toHaveBeenCalled()
      expect(await db.items.get('I')).toEqual(iBefore)
      expect(await db.item_contexts.get('LA')).toEqual(laBefore)
      expect(await db.item_contexts.get('LB')).toEqual(lbBefore)
      expect(await getMeta('hlc')).toBe(hlcBefore)
      expect(await db.outbox.toArray()).toEqual(outboxBefore)
      txSpy.mockRestore()
    }
  })

  it('aContextOnlyEditDoesNotWriteTheItemRow', async () => {
    await seedFixture()
    const before = await db.items.get('I')

    await editItem('I', { contexts: { add: ['C'], remove: ['A'] } })

    expect(await db.items.get('I')).toEqual(before)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'I']).count()).toBe(0)
  })

  it('aTextOnlyEditWritesOnlyTheItemRow', async () => {
    await seedFixture()
    const laBefore = await db.item_contexts.get('LA')
    const lbBefore = await db.item_contexts.get('LB')

    await editItem('I', { title: 'x' })

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'item', id: 'I' })
    expect(await db.item_contexts.get('LA')).toEqual(laBefore)
    expect(await db.item_contexts.get('LB')).toEqual(lbBefore)
  })

  it('editItemStoresTheCanonicalTitleAndTheVerbatimNote', async () => {
    await seedFixture()
    await editItem('I', { title: '  Buy eggs', note: '  spaced  ' })
    const row = (await db.items.get('I'))!
    expect(row.title).toBe('Buy eggs')
    expect(row.note).toBe('  spaced  ')
  })

  it('editItemElidesATextFieldEqualToTheStoredValue', async () => {
    await seedFixture()
    const before = await db.items.get('I')

    await editItem('I', { title: 'Buy milk ', contexts: { add: ['C'], remove: [] } })

    expect(await db.items.get('I')).toEqual(before)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'I']).count()).toBe(0)
    const newLink = (await db.item_contexts.toArray()).find(
      (l) => l.context_id === 'C' && l.live === 1,
    )
    expect(newLink).toBeDefined()
  })

  it('editItemBlankTitleThrowsWithZeroWrites', async () => {
    await seedFixture()
    for (const edit of [
      { title: '', contexts: { add: ['C'], remove: ['A'] } },
      { title: '' },
    ]) {
      const txSpy = vi.spyOn(db, 'transaction')
      const itemsBefore = await db.items.count()
      const linksBefore = await db.item_contexts.count()
      await expect(editItem('I', edit)).rejects.toThrow(/title is required/)
      expect(await db.items.count()).toBe(itemsBefore)
      expect(await db.item_contexts.count()).toBe(linksBefore)
      expect(txSpy).not.toHaveBeenCalled()
      txSpy.mockRestore()
    }
  })

  it('editItemOverlongTitleOrNoteThrowsWithZeroWrites', async () => {
    await seedFixture()
    // Snapshot the actual rows and meta.hlc, not just outbox count.
    const iBefore = await db.items.get('I')
    const laBefore = await db.item_contexts.get('LA')
    const lbBefore = await db.item_contexts.get('LB')
    const hlcBefore = await getMeta('hlc')
    const outboxBefore = await db.outbox.toArray()
    const txSpy = vi.spyOn(db, 'transaction')

    await expect(editItem('I', { title: 'x'.repeat(501) })).rejects.toThrow(/at most 500/)
    await expect(editItem('I', { note: 'x'.repeat(100_001) })).rejects.toThrow(/at most 100000/)

    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.items.get('I')).toEqual(iBefore)
    expect(await db.item_contexts.get('LA')).toEqual(laBefore)
    expect(await db.item_contexts.get('LB')).toEqual(lbBefore)
    expect(await getMeta('hlc')).toBe(hlcBefore)
    expect(await db.outbox.toArray()).toEqual(outboxBefore)
  })

  it('aNoteOnlyEditOnALegacyOverlongTitleSucceeds', async () => {
    const bigTitle = 'x'.repeat(600)
    await seedFixture({ title: bigTitle })

    await expect(editItem('I', { note: 'fixed' })).resolves.toBeUndefined()
    const row = (await db.items.get('I'))!
    expect(row.note).toBe('fixed')
    expect(row.title).toBe(bigTitle)
  })

  it('editItemNeverUnTombstones', async () => {
    await db.items.add(itemRow({ id: 'I', title: 'Buy milk', note: 'n0', status: 'next_action' }))
    await db.contexts.bulkAdd([ctxRow('A', '@a')])
    await db.item_contexts.add(linkRow('LA', 'I', 'A', 0))
    const laBefore = await db.item_contexts.get('LA')

    await editItem('I', { contexts: { add: ['A'], remove: [] } })

    expect(await db.item_contexts.get('LA')).toEqual(laBefore)
    const live = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    expect(live).toHaveLength(1)
    expect(live[0].id).not.toBe('LA')
  })

  it('editItemRemovesEveryLiveDuplicateOfAPair', async () => {
    await db.items.add(itemRow({ id: 'I', title: 'Buy milk', note: 'n0', status: 'next_action' }))
    await db.contexts.bulkAdd([ctxRow('A', '@a')])
    await db.item_contexts.bulkAdd([linkRow('LA1', 'I', 'A'), linkRow('LA2', 'I', 'A')])
    const txSpy = vi.spyOn(db, 'transaction')

    await editItem('I', { contexts: { add: [], remove: ['A'] } })

    expect((await db.item_contexts.get('LA1'))!.live).toBe(0)
    expect((await db.item_contexts.get('LA2'))!.live).toBe(0)
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.count()).toBe(2)

    // A FRESH copy — both duplicates still live — adding the same context is
    // idempotent: it is already linked, so there is nothing to write.
    await db.item_contexts.clear()
    await db.item_contexts.bulkAdd([linkRow('LA1', 'I', 'A'), linkRow('LA2', 'I', 'A')])
    txSpy.mockClear()
    const before = await db.item_contexts.toArray()
    await editItem('I', { contexts: { add: ['A'], remove: [] } })
    expect(await db.item_contexts.toArray()).toEqual(before)
    expect(txSpy).not.toHaveBeenCalled()
  })

  it('editItemDropsAnAddForATombstonedContext', async () => {
    await db.items.add(itemRow({ id: 'I', title: 'Buy milk', note: 'n0', status: 'next_action' }))
    await db.contexts.bulkAdd([ctxRow('C', '@c'), ctxRow('Z', '@z', 0)])

    await editItem('I', { contexts: { add: ['Z', 'C'], remove: [] } })
    const live1 = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    expect(live1.map((l) => l.context_id)).toEqual(['C'])

    const txSpy = vi.spyOn(db, 'transaction')
    await editItem('I', { contexts: { add: ['Z'], remove: [] } })
    expect(txSpy).not.toHaveBeenCalled()
    await editItem('I', { contexts: { add: ['no-such-id'], remove: [] } })
    expect(txSpy).not.toHaveBeenCalled()
    expect((await db.item_contexts.toArray()).filter((l) => l.live === 1)).toHaveLength(1)
  })

  it('editItemThrowsForAMissingOrTombstonedItem', async () => {
    await seedFixture()
    await expect(editItem('nope', { title: 'x' })).rejects.toThrow()

    await db.items.add(
      itemRow({ id: 'T', title: 'gone', status: 'next_action', deleted_at: m11ts(), live: 0 }),
    )
    const txSpy = vi.spyOn(db, 'transaction')
    await expect(editItem('T', { title: 'x' })).rejects.toThrow()
    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
  })

  it('editItemThrowsWhenAnIdIsInBothLists', async () => {
    await seedFixture()
    await expect(
      editItem('I', { contexts: { add: ['C'], remove: ['C'] } }),
    ).rejects.toThrow()
    expect(await db.outbox.count()).toBe(0)
  })

  it('editItemDedupesRepeatedIds', async () => {
    await seedFixture()
    await editItem('I', { contexts: { add: ['C', 'C'], remove: ['A', 'A'] } })

    expect((await db.item_contexts.get('LA'))!.live).toBe(0)
    const cLinks = (await db.item_contexts.toArray()).filter(
      (l) => l.context_id === 'C' && l.live === 1,
    )
    expect(cLinks).toHaveLength(1)
    expect(await db.outbox.count()).toBe(2)
  })

  it('anEditIsAllOrNothing', async () => {
    await seedFixture()
    const itemBefore = await db.items.get('I')
    const laBefore = await db.item_contexts.get('LA')
    const hlcBefore = await getMeta('hlc')

    let calls = 0
    const origPut = db.item_contexts.put.bind(db.item_contexts)
    vi.spyOn(db.item_contexts, 'put').mockImplementation((row, key) => {
      calls++
      if (calls === 2) throw new Error('boom')
      return origPut(row, key)
    })

    await expect(
      editItem('I', { title: 'x', contexts: { add: ['C', 'D'], remove: ['A'] } }),
    ).rejects.toThrow()

    expect(await db.items.get('I')).toEqual(itemBefore)
    expect(await db.item_contexts.get('LA')).toEqual(laBefore)
    expect(
      (await db.item_contexts.toArray()).filter((l) => l.context_id === 'C' || l.context_id === 'D'),
    ).toHaveLength(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toBe(hlcBefore)
  })

  it('linkAndUnlinkAreWrappersOverEditItem', () => {
    const body = (name: string): string => {
      const start = mutateSource.indexOf(`export async function ${name}(`)
      expect(start, name).toBeGreaterThanOrEqual(0)
      const end = mutateSource.indexOf('\n}\n', start)
      return mutateSource.slice(start, end)
    }
    for (const name of ['linkContext', 'unlinkContext']) {
      const src = body(name)
      expect(src).toMatch(/editItem\(/)
      expect(src).not.toMatch(/applyLocal\(/)
      expect(src).not.toMatch(/db\.item_contexts/)
    }
  })

  it('editThenCompleteCarriesTitleNoteAndContextsForward', async () => {
    await seedFixture({
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T14:00',
      series_id: 'I',
    })

    await editItem('I', {
      title: 'Water plants',
      note: 'n1',
      contexts: { add: ['C'], remove: ['A', 'B'] },
    })
    const { mintedId, spawned } = await setItemStatus('I', 'done')

    expect(mintedId).not.toBeNull()
    const minted = await db.items.get(mintedId!)
    expect(minted!.title).toBe('Water plants')
    expect(minted!.note).toBe('n1')

    const mintedLinks = (await db.item_contexts.toArray()).filter(
      (l) => l.item_id === mintedId && l.live === 1,
    )
    expect(mintedLinks).toHaveLength(1)
    expect(mintedLinks[0].context_id).toBe('C')

    expect(spawned).toEqual(
      expect.arrayContaining([
        { kind: 'item', id: mintedId },
        { kind: 'item_context', id: mintedLinks[0].id },
      ]),
    )
    expect(spawned).toHaveLength(2)
  })
})

// ===========================================================================
// M18 — saveItem, the task editor's one write
// ===========================================================================

describe('M18 mutate.test.ts / saveItem', () => {
  function ctx(id: string, name: string): ContextRow {
    return { id, name, created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1 }
  }
  function link(id: string, itemId: string, contextId: string): ItemContextRow {
    return {
      id, item_id: itemId, context_id: contextId,
      created_at: T0, updated_at: T0, deleted_at: null, server_seq: 0, live: 1,
    }
  }

  async function seed(over: Partial<ItemRow> = {}): Promise<void> {
    await db.items.add(
      itemRow({ id: 'I', title: 'Buy milk', note: 'n0', status: 'next_action', ...over }),
    )
    await db.projects.bulkAdd([
      projRow({ id: 'P', title: 'Kitchen' }),
      projRow({ id: 'Q', title: 'Garden' }),
    ])
    await db.items.add(
      itemRow({ id: 'J', title: 'Paint', status: 'next_action', project_id: 'Q', sort_key: 4 }),
    )
    await db.contexts.bulkAdd([ctx('A', '@a'), ctx('B', '@b')])
    await db.item_contexts.add(link('LA', 'I', 'A'))
  }

  afterEach(() => vi.restoreAllMocks())

  it('saveItemIsOneTransaction', async () => {
    await seed()
    const txSpy = vi.spyOn(db, 'transaction')

    await saveItem('I', {
      title: 'Buy oat milk',
      note: 'n1',
      status: 'waiting_for',
      delegatedTo: 'Sam',
      projectId: 'P',
      deferDate: '2099-03-01',
      when: { kind: 'once', occurrenceDate: '2099-03-09T14:00', occurrenceMinutes: 90 },
      contexts: { add: ['B'], remove: ['A'] },
    })

    expect(txSpy).toHaveBeenCalledTimes(1)
    const row = (await db.items.get('I'))!
    expect(row).toMatchObject({
      title: 'Buy oat milk',
      note: 'n1',
      status: 'waiting_for',
      completed_at: null,
      delegated_to: 'Sam',
      project_id: 'P',
      defer_date: '2099-03-01',
      rrule: null,
      occurrence_date: '2099-03-09T14:00',
      occurrence_minutes: 90,
    })
    expect((await db.item_contexts.get('LA'))!.live).toBe(0)
    const live = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    expect(live.map((l) => l.context_id)).toEqual(['B'])
    // One item op, one tombstone, one new link.
    expect(await db.outbox.where('kind').equals('item').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(2)
  })

  it('saveItemNoChangeWritesNothing', async () => {
    await seed({ defer_date: '2099-01-01', project_id: 'P', delegated_to: 'Alex' })
    const cases: import('./mutate').ItemSave[] = [
      {},
      { title: 'Buy milk', note: 'n0' },
      { status: 'next_action' },
      { delegatedTo: 'Alex' },
      { projectId: 'P' },
      { deferDate: '2099-01-01' },
      { contexts: { add: ['A'], remove: ['B'] } }, // A already linked, B never was
    ]
    for (const s of cases) {
      const txSpy = vi.spyOn(db, 'transaction')
      const before = await db.items.get('I')
      const hlcBefore = await getMeta('hlc')
      await saveItem('I', s)
      expect(txSpy, JSON.stringify(s)).not.toHaveBeenCalled()
      expect(await db.items.get('I')).toEqual(before)
      expect(await getMeta('hlc')).toBe(hlcBefore)
      expect(await db.outbox.count()).toBe(0)
      txSpy.mockRestore()
    }
  })

  it('saveItemValidatesBeforeWriting', async () => {
    await seed()
    await db.items.add(itemRow({ id: 'D', title: 'Done one', status: 'done' }))
    const bad: [string, import('./mutate').ItemSave][] = [
      ['I', { title: '   ' }],
      ['I', { title: 'ok', when: { kind: 'repeat', rrule: 'FREQ=NOPE', occurrenceDate: '2099-03-09T14:00', occurrenceMinutes: null } }],
      ['I', { note: 'ok', when: { kind: 'once', occurrenceDate: '2099-03-09T14:00', occurrenceMinutes: 1440 } }],
      ['I', { title: 'ok', when: { kind: 'once', occurrenceDate: '2099-03-09', occurrenceMinutes: null } }],
      ['I', { title: 'ok', deferDate: 'not a date' }],
      ['I', { title: 'ok', contexts: { add: ['A'], remove: ['A'] } }],
      ['I', { title: 'ok', delegatedTo: 'x'.repeat(201) }],
      ['D', { title: 'ok', status: 'someday' }], // done -> someday is illegal
      ['missing', { title: 'ok' }],
    ]
    for (const [id, s] of bad) {
      const txSpy = vi.spyOn(db, 'transaction')
      const itemsBefore = await db.items.toArray()
      const linksBefore = await db.item_contexts.toArray()
      await expect(saveItem(id, s), JSON.stringify(s)).rejects.toThrow()
      expect(txSpy, JSON.stringify(s)).not.toHaveBeenCalled()
      expect(await db.items.toArray()).toEqual(itemsBefore)
      expect(await db.item_contexts.toArray()).toEqual(linksBefore)
      expect(await db.outbox.count()).toBe(0)
      txSpy.mockRestore()
    }
  })

  it('saveItemProjectChangeAppendsSortKey', async () => {
    await seed()
    await saveItem('I', { projectId: 'Q' })
    const row = (await db.items.get('I'))!
    expect(row.project_id).toBe('Q')
    expect(row.sort_key).toBe(5) // after J's 4

    await saveItem('I', { projectId: null })
    const detached = (await db.items.get('I'))!
    expect(detached.project_id).toBeNull()
    expect(detached.sort_key).toBe(5) // detaching leaves the key, as attachToProject does
  })

  it('saveItemRepeatDefaultsSeriesId', async () => {
    await seed()
    await saveItem('I', {
      when: { kind: 'repeat', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', occurrenceDate: '2099-03-09T09:00', occurrenceMinutes: null },
    })
    const row = (await db.items.get('I'))!
    expect(row.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row.series_id).toBe('I')

    await saveItem('I', { when: { kind: 'none' } })
    const cleared = (await db.items.get('I'))!
    expect(cleared).toMatchObject({ rrule: null, occurrence_date: null, occurrence_minutes: null })
    expect(cleared.series_id).toBe('I') // provenance, as setWhen
  })

  // M25: the task editor edits the project's description.
  it('saveItemWritesProjectNoteInTheSameTransaction', async () => {
    await seed({ project_id: 'P' })
    const txSpy = vi.spyOn(db, 'transaction')
    await saveItem('I', { title: 'Measure', projectNote: 'shelf 80 x 30 cm' })
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect((await db.items.get('I'))!.title).toBe('Measure')
    expect((await db.projects.get('P'))!.note).toBe('shelf 80 x 30 cm')
    expect(await db.outbox.where('kind').equals('item').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('project').count()).toBe(1)
  })

  it('saveItemProjectNoteOnlyWritesNoItemOp', async () => {
    await seed({ project_id: 'P' })
    const before = await db.items.get('I')
    await saveItem('I', { projectNote: 'n' })
    expect(await db.items.get('I')).toEqual(before)
    expect((await db.projects.get('P'))!.note).toBe('n')
    expect(await db.outbox.where('kind').equals('item').count()).toBe(0)
    expect(await db.outbox.where('kind').equals('project').count()).toBe(1)
  })

  it('saveItemDropsAnUnchangedProjectNote', async () => {
    await seed({ project_id: 'P' })
    await db.projects.update('P', { note: 'same' })
    const txSpy = vi.spyOn(db, 'transaction')
    await saveItem('I', { projectNote: 'same' })
    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
  })

  it('saveItemProjectNoteWithoutAProjectThrowsAndWritesNothing', async () => {
    await seed() // I has no project
    await db.projects.add(projRow({ id: 'X', title: 'Gone', live: 0, deleted_at: T0 }))
    await db.items.add(itemRow({ id: 'K', title: 'Orphan', status: 'next_action', project_id: 'X' }))
    for (const id of ['I', 'K']) {
      const txSpy = vi.spyOn(db, 'transaction')
      const itemsBefore = await db.items.toArray()
      await expect(saveItem(id, { title: 'ok', projectNote: 'n' }), id).rejects.toThrow()
      expect(txSpy, id).not.toHaveBeenCalled()
      expect(await db.items.toArray()).toEqual(itemsBefore)
      expect(await db.outbox.count()).toBe(0)
      txSpy.mockRestore()
    }
  })

  it('saveItemOverlongProjectNoteThrowsAndWritesNothing', async () => {
    await seed({ project_id: 'P' })
    await db.projects.update('P', { note: '' })
    const txSpy = vi.spyOn(db, 'transaction')
    await expect(
      saveItem('I', { title: 'ok', projectNote: 'x'.repeat(MAX_TEXT_LEN + 1) }),
    ).rejects.toThrow()
    expect(txSpy).not.toHaveBeenCalled()
    expect((await db.projects.get('P'))!.note).toBe('')
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('M20 mutate.test.ts / createProject(draft)', () => {
  afterEach(() => vi.restoreAllMocks())

  function ctxRow(id: string, name: string, live: 0 | 1 = 1): ContextRow {
    return {
      id,
      name,
      created_at: T0,
      updated_at: T0,
      deleted_at: live ? null : T0,
      server_seq: 0,
      live,
    }
  }

  it('createProjectWritesProjectAndActionsInOneTransaction', async () => {
    await db.contexts.add(ctxRow('c1', '@phone'))
    const txSpy = vi.spyOn(db, 'transaction')
    const { projectId, spawned } = await createProject({
      title: 'Plan party',
      outcome: 'Party happens',
      note: 'budget ~20k',
      actions: [{ title: 'Call Lorna', status: 'next_action', contextIds: ['c1'] }],
    })
    expect(txSpy).toHaveBeenCalledTimes(1)
    const p = await db.projects.get(projectId)
    expect(p!.title).toBe('Plan party')
    expect(p!.outcome).toBe('Party happens')
    expect(p!.note).toBe('budget ~20k')
    expect(p!.status).toBe('active')
    expect(p!.source_item_id).toBeNull()
    expect(spawned.map((r) => r.kind)).toEqual(['project', 'item', 'item_context'])
    const action = await db.items.get(spawned[1].id)
    expect(action!.project_id).toBe(projectId)
    expect(action!.sort_key).toBe(1)
    expect(action!.source_item_id).toBeNull()
    expect(await db.outbox.count()).toBe(3)
    expect(await leadingNextActionId(projectId)).toBe(spawned[1].id)
  })

  it('createProjectOrdersActionsBySortKey', async () => {
    const { projectId, spawned } = await createProject({
      ...emptyDraft,
      title: 'Templated',
      actions: [
        { title: 'first', status: 'next_action' },
        { title: 'second', status: 'next_action' },
        { title: 'third', status: 'next_action' },
      ],
    })
    const rows = await projectActions(projectId)
    expect(rows.map((r) => [r.title, r.sort_key])).toEqual([
      ['first', 1],
      ['second', 2],
      ['third', 3],
    ])
    expect(await leadingNextActionId(projectId)).toBe(spawned[1].id)
  })

  it('createProjectSkipsBlankActionsAndLandsStalled', async () => {
    const { projectId, spawned } = await createProject({
      ...emptyDraft,
      title: 'Someday maybe',
      actions: [{ title: '   ', status: 'next_action' }],
    })
    expect(spawned).toEqual([{ kind: 'project', id: projectId }])
    expect(await projectActions(projectId)).toHaveLength(0)
    expect(await leadingNextActionId(projectId)).toBeNull()
    expect(await db.outbox.count()).toBe(1)
  })

  it('createProjectCarriesContextsNoteWhenDeferAndWho', async () => {
    await db.contexts.bulkAdd([ctxRow('c1', '@phone'), ctxRow('c2', '@errand')])
    const { spawned } = await createProject({
      ...emptyDraft,
      title: 'Passport',
      actions: [
        {
          title: 'Appointment confirmation',
          status: 'waiting_for',
          delegatedTo: ' DFA ',
          note: 'ref #123',
          contextIds: ['c1', 'c2', 'c1'],
          when: { kind: 'once', occurrenceDate: '2026-11-14T10:00', occurrenceMinutes: 30 },
          deferDate: '2026-11-10',
        },
      ],
    })
    const a = await db.items.get(spawned[1].id)
    expect(a!.status).toBe('waiting_for')
    expect(a!.delegated_to).toBe('DFA')
    expect(a!.note).toBe('ref #123')
    expect(a!.occurrence_date).toBe('2026-11-14T10:00')
    expect(a!.occurrence_minutes).toBe(30)
    expect(a!.rrule).toBeNull()
    expect(a!.defer_date).toBe('2026-11-10')
    const links = await db.item_contexts.where('item_id').equals(a!.id).toArray()
    expect(links.map((l) => l.context_id).sort()).toEqual(['c1', 'c2'])
  })

  it('createProjectRepeatingActionIsItsOwnSeriesRoot', async () => {
    const { spawned } = await createProject({
      ...emptyDraft,
      title: 'Garden',
      actions: [
        {
          title: 'Water plants',
          status: 'next_action',
          when: { kind: 'repeat', rrule: 'AFTER=3;UNIT=DAY', occurrenceDate: '2026-11-08T00:00', occurrenceMinutes: null },
        },
      ],
    })
    const a = await db.items.get(spawned[1].id)
    expect(a!.series_id).toBe(a!.id)
    expect(a!.rrule).toBe('AFTER=3;UNIT=DAY')
  })

  it('createProjectDropsTombstonedContext', async () => {
    await db.contexts.bulkAdd([ctxRow('live1', '@live'), ctxRow('dead', '@dead', 0)])
    const { spawned } = await createProject({
      ...emptyDraft,
      title: 'P',
      actions: [{ title: 'a', status: 'next_action', contextIds: ['live1', 'dead', 'absent'] }],
    })
    const links = await db.item_contexts.where('item_id').equals(spawned[1].id).toArray()
    expect(links.map((l) => l.context_id)).toEqual(['live1'])
  })

  it('createProjectThrowsOnBadDateWithZeroWrites', async () => {
    await db.items.add(itemRow({ id: 'src', status: 'inbox' }))
    const txSpy = vi.spyOn(db, 'transaction')
    for (const bad of [
      { deferDate: '2026-13-40' },
      { when: { kind: 'once' as const, occurrenceDate: '2026-11-14', occurrenceMinutes: null } },
      { when: { kind: 'repeat' as const, rrule: 'FREQ=NOPE', occurrenceDate: '2026-11-14T00:00', occurrenceMinutes: null } },
    ]) {
      await expect(
        createProject(
          { ...emptyDraft, title: 'P', actions: [{ title: 'a', status: 'next_action', ...bad }] },
          { sourceItemId: 'src' },
        ),
      ).rejects.toThrow()
    }
    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.projects.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('src'))!.status).toBe('inbox')
  })

  it('createProjectWithSourceTrashesSourceAndStampsProvenance', async () => {
    await db.contexts.add(ctxRow('c1', '@phone'))
    const src = await captureItem('Plan Mom\'s 70th')
    const { projectId, spawned } = await createProject(
      {
        title: 'Plan Mom\'s 70th',
        outcome: 'Plan Mom\'s 70th',
        note: 'near Tagaytay',
        actions: [{ title: 'Call Lorna', status: 'next_action', contextIds: ['c1'] }],
      },
      { sourceItemId: src },
    )
    expect((await db.items.get(src))!.status).toBe('trash')
    expect((await db.projects.get(projectId))!.source_item_id).toBe(src)
    expect((await db.items.get(spawned[1].id))!.source_item_id).toBe(src)
    // The source is not a spawned row: undo restores it rather than tombstoning it.
    expect(spawned.some((r) => r.id === src)).toBe(false)
  })

  it('undoClarifyTombstonesProjectActionAndLinks', async () => {
    await db.contexts.add(ctxRow('c1', '@phone'))
    const src = await captureItem('big thing')
    const { spawned } = await createProject(
      { ...emptyDraft, title: 'P', actions: [{ title: 'a', status: 'next_action', contextIds: ['c1'] }] },
      { sourceItemId: src },
    )
    await undoClarify({ sourceId: src, priorStatus: 'inbox', priorCompletedAt: null, spawnedIds: spawned, referenceIds: [] })
    expect((await db.projects.get(spawned[0].id))!.live).toBe(0)
    expect((await db.items.get(spawned[1].id))!.live).toBe(0)
    expect((await db.item_contexts.get(spawned[2].id))!.live).toBe(0)
    expect((await db.items.get(src))!.status).toBe('inbox')
  })

  it('createProjectRejectsAnOverlongNoteWithZeroWrites', async () => {
    await expect(
      createProject({ ...emptyDraft, title: 'P', note: 'n'.repeat(100_001) }),
    ).rejects.toThrow()
    expect(await db.projects.count()).toBe(0)
  })

  it('addTaskStoresTheNoteAheadOfTheTitleOverflow', async () => {
    const id = await addTask({ title: 'x'.repeat(600), status: 'next_action', note: 'context' })
    const row = await db.items.get(id)
    expect(countRunes(row!.title)).toBe(500)
    expect(row!.note).toBe('context\n\n' + 'x'.repeat(600))
    const plain = await db.items.get(await addTask({ title: 'y', status: 'someday', note: 'n' }))
    expect(plain!.note).toBe('n')
  })
})
