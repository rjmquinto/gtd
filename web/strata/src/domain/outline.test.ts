import { describe, expect, it } from 'vitest'
import {
  indent,
  mergeDown,
  mergeUp,
  move,
  outdent,
  paste,
  pasteOutline,
  setCollapsed,
  split,
  visibleBlocks,
  type Ctx,
  type OBlock,
  type Patch,
} from './outline'
import { buildTree, flatten } from './tree'

// A tiny outline DSL: [id, parent, key, text, collapsed?]
function ctx(rows: [string, string | null, string, string, (0 | 1)?][], rootId: string | null = null): Ctx {
  let n = 0
  return {
    pageId: 'p',
    rootId,
    blocks: rows.map(([id, parent_id, sort_key, text, collapsed]) => ({ id, page_id: 'p', parent_id, sort_key, text, collapsed: collapsed ?? 0 })),
    newId: () => `new${++n}`,
  }
}

// apply returns the outline after the patches, as "depth:text" lines in order.
function apply(c: Ctx, patches: Patch[]): string[] {
  const byId = new Map<string, OBlock>(c.blocks.map((b) => [b.id, { ...b }]))
  for (const p of patches) {
    if (p.tombstone) {
      byId.delete(p.id)
      continue
    }
    const cur = byId.get(p.id) ?? ({ id: p.id, page_id: 'p', parent_id: null, sort_key: 'V', text: '', collapsed: 0 } as OBlock)
    byId.set(p.id, { ...cur, ...p.set })
  }
  const blocks = [...byId.values()]
  const depth = (b: OBlock): number => (b.parent_id && byId.has(b.parent_id) ? 1 + depth(byId.get(b.parent_id)!) : 0)
  return flatten(buildTree('p', blocks)).map((b) => `${depth(b)}:${b.text}`)
}

const abc = () => ctx([['a', null, 'V', 'A'], ['b', null, 'W', 'B'], ['c', null, 'X', 'C']])

describe('outline', () => {
  it('visibleOrderSkipsCollapsedChildren', () => {
    const c = ctx([['a', null, 'V', 'A', 1], ['a1', 'a', 'V', 'A1'], ['b', null, 'W', 'B']])
    expect(visibleBlocks(c).map((b) => b.id)).toEqual(['a', 'b'])
  })

  it('indentMakesLastChildOfPreviousSiblingAndExpandsIt', () => {
    const c = ctx([['a', null, 'V', 'A', 1], ['a1', 'a', 'V', 'A1'], ['b', null, 'W', 'B']])
    const r = indent(c, 'b', 1)
    expect(apply(c, r.patches)).toEqual(['0:A', '1:A1', '1:B'])
    expect(r.patches.find((p) => p.id === 'a')?.set.collapsed).toBe(0)
    expect(r.focus).toEqual({ id: 'b', caret: 1 })
  })

  it('indentFirstSiblingIsNoOp', () => {
    expect(indent(abc(), 'a', 0).patches).toEqual([])
  })

  it('outdentPlacesRightAfterParentAndKeepsFollowingSiblings', () => {
    const c = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1'], ['a2', 'a', 'W', 'A2'], ['x', 'a1', 'V', 'X'], ['b', null, 'W', 'B']])
    const r = outdent(c, 'a1', 0)
    expect(apply(c, r.patches)).toEqual(['0:A', '1:A2', '0:A1', '1:X', '0:B'])
  })

  it('outdentAtTopOrZoomRootIsNoOp', () => {
    expect(outdent(abc(), 'a', 0).patches).toEqual([])
    const z = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1']], 'a')
    expect(outdent(z, 'a1', 0).patches).toEqual([])
  })

  it('moveSwapsWithinSiblingsCarryingChildrenAndStopsAtEnds', () => {
    const c = ctx([['a', null, 'V', 'A'], ['b', null, 'W', 'B'], ['b1', 'b', 'V', 'B1'], ['c', null, 'X', 'C']])
    expect(apply(c, move(c, 'b', -1, 0).patches)).toEqual(['0:B', '1:B1', '0:A', '0:C'])
    expect(apply(c, move(c, 'b', 1, 0).patches)).toEqual(['0:A', '0:C', '0:B', '1:B1'])
    expect(move(c, 'a', -1, 0).patches).toEqual([])
    expect(move(c, 'c', 1, 0).patches).toEqual([])
  })

  it('splitAtEndWithExpandedChildrenMakesFirstChild', () => {
    const c = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1']])
    const r = split(c, 'a', 1)
    expect(apply(c, r.patches)).toEqual(['0:A', '1:', '1:A1'])
    expect(r.focus).toEqual({ id: 'new1', caret: 0 })
  })

  it('splitAtEndMakesNextSibling', () => {
    const c = ctx([['a', null, 'V', 'A', 1], ['a1', 'a', 'V', 'A1'], ['b', null, 'W', 'B']])
    expect(apply(c, split(c, 'a', 1).patches)).toEqual(['0:A', '1:A1', '0:', '0:B'])
  })

  it('splitAtZeroInsertsAboveKeepingIdentity', () => {
    const c = abc()
    const r = split(c, 'b', 0)
    expect(apply(c, r.patches)).toEqual(['0:A', '0:', '0:B', '0:C'])
    expect(r.patches.every((p) => p.id !== 'b')).toBe(true)
    expect(r.focus).toEqual({ id: 'b', caret: 0 })
  })

  it('splitMidTextMovesTailToNewBlock', () => {
    const c = ctx([['a', null, 'V', 'Hello world']])
    const r = split(c, 'a', 5)
    expect(apply(c, r.patches)).toEqual(['0:Hello', '0: world'])
    expect(r.focus).toEqual({ id: 'new1', caret: 0 })
  })

  it('mergeUpAppendsTextReparentsChildrenTombstones', () => {
    const c = ctx([['a', null, 'V', 'A'], ['b', null, 'W', 'B'], ['b1', 'b', 'V', 'B1']])
    const r = mergeUp(c, 'b')
    expect(apply(c, r.patches)).toEqual(['0:AB', '1:B1'])
    expect(r.patches.find((p) => p.id === 'b')?.tombstone).toBe(true)
    expect(r.focus).toEqual({ id: 'a', caret: 1 })
  })

  it('mergeUpIntoPreviousVisibleAcrossLevels', () => {
    const c = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1'], ['b', null, 'W', 'B']])
    expect(apply(c, mergeUp(c, 'b').patches)).toEqual(['0:A', '1:A1B'])
    // An empty childless block is simply deleted.
    const e = ctx([['a', null, 'V', 'A'], ['b', null, 'W', '']])
    const r = mergeUp(e, 'b')
    expect(r.patches).toEqual([{ id: 'b', set: {}, tombstone: true }])
    expect(r.focus).toEqual({ id: 'a', caret: 1 })
  })

  it('mergeUpOnFirstBlockIsNoOp', () => {
    expect(mergeUp(abc(), 'a').patches).toEqual([])
    const z = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1']], 'a')
    expect(mergeUp(z, 'a1').patches).toEqual([]) // first block of the zoom
  })

  it('mergeDownPullsNextVisibleBlock', () => {
    const c = abc()
    const r = mergeDown(c, 'a')
    expect(apply(c, r.patches)).toEqual(['0:AB', '0:C'])
    expect(r.focus).toEqual({ id: 'a', caret: 1 })
    expect(mergeDown(c, 'c').patches).toEqual([])
  })

  it('collapse only applies to a block with children', () => {
    const c = ctx([['a', null, 'V', 'A'], ['a1', 'a', 'V', 'A1'], ['b', null, 'W', 'B']])
    expect(setCollapsed(c, 'a', 1, 0).patches).toEqual([{ id: 'a', set: { collapsed: 1 } }])
    expect(setCollapsed(c, 'b', 1, 0).patches).toEqual([])
  })

  it('pasteOutlineParsesTabsSpacesAndListMarkers', () => {
    const text = ['- Paper', '  - Claims', '\t\t* claim 1', '', '1. Notes', '      too deep'].join('\n')
    expect(pasteOutline(text)).toEqual([
      { depth: 0, text: 'Paper' },
      { depth: 1, text: 'Claims' },
      { depth: 2, text: 'claim 1' },
      { depth: 0, text: 'Notes' },
      { depth: 1, text: 'too deep' },
    ])
  })

  it('pasteOutlineSplitsOversizeText', () => {
    const lines = pasteOutline('x'.repeat(45000))
    expect(lines.map((l) => l.text.length)).toEqual([20000, 20000, 5000])
  })

  it('paste joins the first line at the caret and carries the tail', () => {
    const c = ctx([['a', null, 'V', 'Hello world'], ['b', null, 'W', 'B']])
    const r = paste(c, 'a', 6, 'big\n  sub\nnext')
    expect(apply(c, r.patches)).toEqual(['0:Hello big', '1:sub', '0:nextworld', '0:B'])
    expect(r.focus).toEqual({ id: 'new2', caret: 4 })
  })

  it('operationsActOnRepairedTreeForOrphansAndCycles', () => {
    // 'o' points at a missing parent, so it is drawn (and edited) at top level.
    const c = ctx([['a', null, 'V', 'A'], ['o', 'gone', 'W', 'O']])
    expect(outdent(c, 'o', 0).patches).toEqual([])
    const r = indent(c, 'o', 0)
    expect(apply(c, r.patches)).toEqual(['0:A', '1:O'])
    const m = move(c, 'o', -1, 0)
    expect(m.patches[0].set.parent_id).toBeNull() // the repair is written back
  })
})

describe('review fixes', () => {
  it('a large paste never builds a block over the bound', () => {
    // Review finding: head + a 20 000-character first line exceeded the bound,
    // so the whole paste was rejected.
    const c = ctx([['a', null, 'V', 'Notes: tail']])
    const big = 'x'.repeat(20000)
    const r = paste(c, 'a', 7, `${big}\nsecond`)
    for (const p of r.patches) expect([...(p.set.text ?? '')].length).toBeLessThanOrEqual(20000)
    expect(apply(c, r.patches)).toEqual(['0:Notes: ', `0:${big}`, '0:secondtail'])
    // And the tail gets its own block when it would overflow the last line.
    const r2 = paste(ctx([['a', null, 'V', 'a' + 'y'.repeat(100)]]), 'a', 1, `one\n${big}`)
    for (const p of r2.patches) expect([...(p.set.text ?? '')].length).toBeLessThanOrEqual(20000)
  })

  it('a one-line paste with a trailing newline stays within the bound', () => {
    // PR #44 review: "text\n" reduces to one line, and head + line + tail
    // was written as one block unchecked.
    const half = 'h'.repeat(7500)
    const c = ctx([['a', null, 'V', half + 't'.repeat(7500)]])
    const r = paste(c, 'a', 7500, 'p'.repeat(6000) + '\n')
    for (const p of r.patches) expect([...(p.set.text ?? '')].length).toBeLessThanOrEqual(20000)
    expect(apply(c, r.patches)).toEqual([`0:${half}${'p'.repeat(6000)}`, `0:${'t'.repeat(7500)}`])
    // A one-line paste that fits still joins into one block.
    expect(paste(ctx([['a', null, 'V', 'ab']]), 'a', 1, 'X\n').patches).toHaveLength(1)
  })
})
