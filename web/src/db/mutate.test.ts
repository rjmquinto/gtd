import { describe, expect, it, vi } from 'vitest'
import { db } from './schema'
import { deleteItem, mutate } from './mutate'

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
