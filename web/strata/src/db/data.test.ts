import { describe, expect, it } from 'vitest'
import { db } from './schema'
import { getMeta } from './meta'
import { deleteBlock, insertBlockAfter, setBlockText, writeFirstBlock } from './mutate'
import { dailyDays, pageBlocks } from './queries'
import { buildTree, flatten } from '../domain/tree'

describe('mutate', () => {
  it('firstKeystrokeCreatesDailyPageAndBlockInOneWrite', async () => {
    const id = await writeFirstBlock('2026-11-24', 'h')
    const page = await db.pages.get('daily-2026-11-24')
    expect(page).toMatchObject({ title: '2026-11-24', live: 1, deleted_at: null })
    const block = await db.blocks.get(id)
    expect(block).toMatchObject({ page_id: 'daily-2026-11-24', parent_id: null, text: 'h', live: 1 })
    const out = await db.outbox.toArray()
    expect(out.map((o) => `${o.kind}:${o.id}`).sort()).toEqual([`block:${id}`, 'page:daily-2026-11-24'])
    // A second first-block on the same (now existing) day writes no page op.
    await writeFirstBlock('2026-11-24', 'again')
    expect(await db.outbox.where('kind').equals('page').count()).toBe(1)
  })

  it('writesStampAnHlcAndCoalesceInTheOutbox', async () => {
    const id = await writeFirstBlock('2026-11-24', 'a')
    const first = (await db.blocks.get(id))!.updated_at
    await setBlockText(id, 'ab')
    await setBlockText(id, 'abc')
    const b = (await db.blocks.get(id))!
    expect(b.updated_at > first).toBe(true)
    expect(await getMeta<string>('hlc')).toBe(b.updated_at)
    const entries = await db.outbox.where('[kind+id]').equals(['block', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].updated_at).toBe(b.updated_at)
    // An unchanged save writes nothing.
    await setBlockText(id, 'abc')
    expect((await db.blocks.get(id))!.updated_at).toBe(b.updated_at)
  })

  it('insertBlockAfter keeps order and deleteBlock takes descendants', async () => {
    const a = await writeFirstBlock('2026-11-24', 'a')
    const c = await insertBlockAfter(a)
    const b = await insertBlockAfter(a)
    const order = flatten(buildTree('daily-2026-11-24', await pageBlocks('daily-2026-11-24'))).map((x) => x.id)
    expect(order).toEqual([a, b, c])
    // A child of b (outliner indent arrives in M30; the data model has it now).
    await db.blocks.update(c, { parent_id: b })
    await deleteBlock(b)
    expect((await db.blocks.get(b))!.live).toBe(0)
    expect((await db.blocks.get(c))!.live).toBe(0)
    expect((await db.blocks.get(a))!.live).toBe(1)
  })

  it('rejects a write the server would reject, with zero writes', async () => {
    const id = await writeFirstBlock('2026-11-24', 'a')
    const before = await db.outbox.count()
    await expect(setBlockText(id, 'x'.repeat(20001))).rejects.toThrow(/text/)
    expect(await db.outbox.count()).toBe(before)
    expect((await db.blocks.get(id))!.text).toBe('a')
  })
})

describe('queries', () => {
  it('earlierDaysWithBlocksListBelowToday', async () => {
    await writeFirstBlock('2026-11-20', 'old')
    await writeFirstBlock('2026-11-22', 'newer')
    const gone = await writeFirstBlock('2026-11-21', 'deleted')
    await deleteBlock(gone)
    expect(await dailyDays('2026-11-24')).toEqual(['2026-11-24', '2026-11-22', '2026-11-20'])
  })
})
