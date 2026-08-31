import { afterEach, describe, expect, it, vi } from 'vitest'
import mutateSource from './mutate.ts?raw'
import { db, type ItemRow, type ProjectRow } from './schema'
import { __resetClockForTests, getMeta } from './meta'
import { leadingNextActionId, projectActions } from './queries'
import {
  captureItem,
  captureShared,
  clarifyDecompose,
  clarifyDelegate,
  clarifyDoNow,
  clarifyToProject,
  completeItem,
  createContext,
  deleteContext,
  deleteItem,
  deleteProject,
  linkContext,
  moveAction,
  mutate,
  promoteNextAction,
  setItemStatus,
  undoClarify,
  unlinkContext,
  type UndoEntry,
} from './mutate'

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

    const entry: UndoEntry = { sourceId: id, priorStatus: 'inbox', priorCompletedAt: null, spawnedIds: [] }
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

  it('deleteProjectNullsLiveChildrenOnly', async () => {
    await db.projects.add(projRow({ id: 'P' }))
    await db.items.add(itemRow({ id: 'c1', status: 'next_action', project_id: 'P', sort_key: 1 }))
    await db.items.add(itemRow({ id: 'c2', status: 'next_action', project_id: 'P', sort_key: 2 }))
    await db.items.add(
      itemRow({
        id: 'dead',
        status: 'next_action',
        project_id: 'P',
        sort_key: 3,
        deleted_at: '000000000005-0000-00000000000000AA',
        live: 0,
      }),
    )
    const deadBefore = await db.items.get('dead')

    await deleteProject('P')

    expect((await db.projects.get('P'))!.live).toBe(0)
    for (const id of ['c1', 'c2']) {
      const c = await db.items.get(id)
      expect(c!.project_id).toBeNull()
      expect(c!.updated_at).not.toBe(T0)
    }
    expect(await db.items.get('dead')).toEqual(deadBefore)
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
