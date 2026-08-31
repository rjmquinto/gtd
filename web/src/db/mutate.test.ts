import { afterEach, describe, expect, it, vi } from 'vitest'
import { db } from './schema'
import { __resetClockForTests, getMeta } from './meta'
import { captureItem, captureShared, deleteItem, mutate } from './mutate'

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
