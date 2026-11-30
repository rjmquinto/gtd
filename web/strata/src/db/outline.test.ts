import { describe, expect, it } from 'vitest'
import { db } from './schema'
import {
  applyLocal,
  indentBlock,
  mergeUpBlock,
  pasteIntoBlock,
  redo,
  saveBlock,
  setBlockText,
  splitBlock,
  undo,
  writeFirstBlock,
} from './mutate'
import { clearUndo, MAX_UNDO, redoDepth, undoDepth } from './undo'
import { pageBlocks } from './queries'
import { buildTree, flatten } from '../domain/tree'

const PAGE = 'daily-2026-11-24'
const scope = { pageId: PAGE, rootId: null, day: '2026-11-24' }

async function outlineText(): Promise<string[]> {
  const blocks = await pageBlocks(PAGE)
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const depth = (id: string | null): number => (id && byId.has(id) ? 1 + depth(byId.get(id)!.parent_id) : 0)
  return flatten(buildTree(PAGE, blocks)).map((b) => `${depth(b.parent_id)}:${b.text}`)
}

async function seed(...texts: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const t of texts) {
    const id = `b${ids.length}`
    await saveBlock(scope, id, t)
    ids.push(id)
  }
  return ids
}

describe('outline writes', () => {
  it('eachStructuralOpIsOneTransactionWithOutboxEntries', async () => {
    const [a, b] = await seed('A', 'B')
    await db.outbox.clear()
    const focus = await indentBlock(b, 1)
    expect(focus).toEqual({ id: b, caret: 1 })
    expect(await outlineText()).toEqual(['0:A', '1:B'])
    const out = await db.outbox.toArray()
    expect(out.map((o) => o.id)).toEqual([b])
    expect((await db.blocks.get(b))!.parent_id).toBe(a)
    // A no-op writes nothing.
    await db.outbox.clear()
    expect(await indentBlock(a, 0)).toBeNull()
    expect(await db.outbox.count()).toBe(0)
  })

  it('split and merge round-trip through the database', async () => {
    const [a] = await seed('Hello world')
    const f = await splitBlock(a, 5)
    expect(await outlineText()).toEqual(['0:Hello', '0: world'])
    await mergeUpBlock(f!.id)
    expect(await outlineText()).toEqual(['0:Hello world'])
  })

  it('pasteIntoBlockJoinsFirstLineAndCarriesTailToLastBlock', async () => {
    const [a] = await seed('Read: later')
    const f = await pasteIntoBlock(a, 6, 'paper one\n  claims\npaper two ')
    expect(await outlineText()).toEqual(['0:Read: paper one', '1:claims', '0:paper two later'])
    expect(f!.caret).toBe('paper two '.length)
  })

  it('undoRestoresEveryTouchedRowAtAFreshHlc', async () => {
    const [, b] = await seed('A', 'B')
    const before = (await db.blocks.get(b))!
    await indentBlock(b, 0)
    await undo()
    const after = (await db.blocks.get(b))!
    expect(after.parent_id).toBe(before.parent_id)
    expect(after.sort_key).toBe(before.sort_key)
    expect(after.updated_at > before.updated_at).toBe(true) // a new edit, not a rollback
    expect(await db.outbox.where('[kind+id]').equals(['block', b]).count()).toBe(1)
  })

  it('undoOfCreateTombstonesAndUndoOfDeleteRestores', async () => {
    const [a] = await seed('Hello world')
    const f = await splitBlock(a, 5)
    await undo()
    expect((await db.blocks.get(f!.id))!.live).toBe(0)
    expect(await outlineText()).toEqual(['0:Hello world'])
    clearUndo()
    const y = 'b9'
    await saveBlock(scope, y, 'q')
    await mergeUpBlock(y)
    expect((await db.blocks.get(y))!.live).toBe(0)
    await undo()
    expect((await db.blocks.get(y))!.live).toBe(1)
    expect((await db.blocks.get(y))!.text).toBe('q')
    expect(await outlineText()).toEqual(['0:Hello world', '0:q'])
  })

  it('redoReappliesAndNewEditClearsRedo', async () => {
    const [, b] = await seed('A', 'B')
    await indentBlock(b, 0)
    await undo()
    expect(redoDepth()).toBe(1)
    await redo()
    expect(await outlineText()).toEqual(['0:A', '1:B'])
    await undo()
    await setBlockText(b, 'B2')
    expect(redoDepth()).toBe(0)
  })

  it('undoIsCappedAt200AndClearedOnSignOut', async () => {
    const [a] = await seed('0')
    for (let i = 1; i <= MAX_UNDO + 20; i++) await setBlockText(a, String(i))
    expect(undoDepth()).toBe(MAX_UNDO)
    clearUndo()
    expect(undoDepth()).toBe(0)
    expect(redoDepth()).toBe(0)
  })

  it('sortKeyOverflowThrowsWithZeroWrites', async () => {
    const lo = 'V'.repeat(64)
    const hi = 'V'.repeat(63) + 'W'
    await applyLocal([
      { kind: 'page', id: PAGE, set: { title: '2026-11-24' } },
      { kind: 'block', id: 'x', set: { page_id: PAGE, parent_id: null, sort_key: lo, text: 'x', collapsed: 0 } },
      { kind: 'block', id: 'y', set: { page_id: PAGE, parent_id: null, sort_key: hi, text: 'y', collapsed: 0 } },
    ])
    const out = await db.outbox.count()
    await expect(splitBlock('x', 1)).rejects.toThrow(/sort_key/)
    expect(await db.outbox.count()).toBe(out)
    expect(await db.blocks.count()).toBe(2)
  })

  it('writeFirstBlock still creates the daily page', async () => {
    await writeFirstBlock('2026-11-25', 'x', 'first')
    expect(await db.pages.get('daily-2026-11-25')).toBeTruthy()
  })

  it('undo of a structural edit leaves fields it never wrote alone', async () => {
    // Review finding: undo used to restore whole rows, reverting text another
    // device changed after the indent.
    const [, b] = await seed('A', 'B')
    await indentBlock(b, 0)
    // The laptop's newer text arrives by pull (no undo entry of its own here).
    await db.blocks.update(b, { text: 'B revised' })
    await undo()
    const row = (await db.blocks.get(b))!
    expect(row.parent_id).toBeNull()
    expect(row.text).toBe('B revised')
  })

  it('typing into the placeholder after undoing its block re-creates the block', async () => {
    // Review finding: saveBlock saw the tombstoned row and silently wrote nothing.
    await saveBlock(scope, 'first', 'hello')
    await undo()
    expect((await db.blocks.get('first'))!.live).toBe(0)
    await saveBlock(scope, 'first', 'world')
    const row = (await db.blocks.get('first'))!
    expect(row).toMatchObject({ live: 1, deleted_at: null, text: 'world' })
    expect(await db.outbox.where('[kind+id]').equals(['block', 'first']).count()).toBe(1)
  })
})
