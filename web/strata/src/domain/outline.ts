// Pure outline editing (M30). Every structural edit — indent, outdent, move,
// split, merge, collapse, paste — is computed here as a list of row patches
// plus where the caret goes next; nothing is written here (db/mutate.ts
// writes). All of it works on the DISPLAY tree from buildTree, so it acts on
// what the user sees: a block drawn at the top level because its parent is
// gone, or because of a cycle, behaves as top level, and the patch writes that
// effective parent back (the repair happens when the user touches the block).

import { between } from './sortKey'
import { buildTree, type TreeNode } from './tree'
import { MAX_TEXT_RUNES } from './validate'

export interface OBlock {
  id: string
  page_id: string
  parent_id: string | null
  sort_key: string
  text: string
  collapsed: 0 | 1
}

export interface Patch {
  id: string
  set: Partial<Pick<OBlock, 'page_id' | 'parent_id' | 'sort_key' | 'text' | 'collapsed'>>
  create?: boolean
  tombstone?: boolean
}

export interface Focus {
  id: string
  caret: number
}

export interface Result {
  patches: Patch[]
  focus: Focus | null
}

export interface Ctx {
  pageId: string
  blocks: OBlock[] // the page's live blocks
  rootId?: string | null // zoomed-in block: the scope is its children
  newId: () => string
}

type Node = TreeNode<OBlock>

interface Place {
  node: Node
  parentId: string | null // effective parent (display tree)
  siblings: Node[]
  index: number
}

interface Index {
  scope: Node[] // the top level being edited (page roots, or the zoom root's children)
  places: Map<string, Place>
}

function index(ctx: Ctx): Index {
  const roots = buildTree(ctx.pageId, ctx.blocks)
  const places = new Map<string, Place>()
  const walk = (list: Node[], parentId: string | null) => {
    list.forEach((node, i) => {
      places.set(node.block.id, { node, parentId, siblings: list, index: i })
      walk(node.children, node.block.id)
    })
  }
  walk(roots, null)
  let scope = roots
  if (ctx.rootId) scope = places.get(ctx.rootId)?.node.children ?? []
  return { scope, places }
}

const NONE: Result = { patches: [], focus: null }

// visibleOrder: depth-first, skipping the children of collapsed blocks.
export function visibleOrder(list: Node[]): OBlock[] {
  const out: OBlock[] = []
  const walk = (ns: Node[]) => {
    for (const n of ns) {
      out.push(n.block)
      if (n.block.collapsed !== 1) walk(n.children)
    }
  }
  walk(list)
  return out
}

export function visibleBlocks(ctx: Ctx): OBlock[] {
  return visibleOrder(index(ctx).scope)
}

// --- keys ---------------------------------------------------------------

// keyAfter: a key strictly between siblings[i] and the next sibling whose key
// is greater (ties, minted offline on two devices, are skipped over).
function keyAfter(siblings: Node[], i: number): string {
  const lo = siblings[i].block.sort_key
  const hi = siblings.slice(i + 1).find((s) => s.block.sort_key > lo)?.block.sort_key ?? null
  return between(lo, hi)
}

function keyBefore(siblings: Node[], i: number): string {
  const hi = siblings[i].block.sort_key
  const lo = [...siblings.slice(0, i)].reverse().find((s) => s.block.sort_key < hi)?.block.sort_key ?? null
  return between(lo, hi)
}

const lastChildKey = (n: Node): string | null =>
  n.children.length ? n.children[n.children.length - 1].block.sort_key : null

// --- operations ---------------------------------------------------------

// indent: become the last child of the previous sibling (expanding it).
export function indent(ctx: Ctx, id: string, caret: number): Result {
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p || p.index === 0) return NONE
  const prev = p.siblings[p.index - 1]
  const patches: Patch[] = [{ id, set: { parent_id: prev.block.id, sort_key: between(lastChildKey(prev), null) } }]
  if (prev.block.collapsed === 1) patches.push({ id: prev.block.id, set: { collapsed: 0 } })
  return { patches, focus: { id, caret } }
}

// outdent: become the sibling right after the parent. Children come along;
// following siblings stay under the old parent.
export function outdent(ctx: Ctx, id: string, caret: number): Result {
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p || p.parentId === null || p.parentId === (ctx.rootId ?? null)) return NONE
  const parent = places.get(p.parentId)!
  return {
    patches: [{ id, set: { parent_id: parent.parentId, sort_key: keyAfter(parent.siblings, parent.index) } }],
    focus: { id, caret },
  }
}

// move: swap with the previous (dir -1) or next (dir +1) sibling.
export function move(ctx: Ctx, id: string, dir: -1 | 1, caret: number): Result {
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p) return NONE
  const j = p.index + dir
  if (j < 0 || j >= p.siblings.length) return NONE
  // Place relative to the neighbour, among the siblings without this block:
  // the previous neighbour keeps its index there, the next one shifts down.
  const others = p.siblings.filter((_, k) => k !== p.index)
  const key = dir < 0 ? keyBefore(others, p.index - 1) : keyAfter(others, p.index)
  return { patches: [{ id, set: { parent_id: p.parentId, sort_key: key } }], focus: { id, caret } }
}

// newBlockAfter: where Enter puts a new block — the first child when the
// block has expanded children, else the next sibling.
function placeAfter(p: Place): Pick<OBlock, 'parent_id' | 'sort_key'> {
  const n = p.node
  if (n.children.length > 0 && n.block.collapsed !== 1) {
    return { parent_id: n.block.id, sort_key: between(null, n.children[0].block.sort_key) }
  }
  return { parent_id: p.parentId, sort_key: keyAfter(p.siblings, p.index) }
}

export function split(ctx: Ctx, id: string, caret: number): Result {
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p) return NONE
  const text = p.node.block.text
  const at = Math.max(0, Math.min(caret, text.length))
  const newId = ctx.newId()
  if (at === 0 && text !== '') {
    // Insert an empty block above; this block keeps its identity and text.
    return {
      patches: [
        {
          id: newId,
          create: true,
          set: { page_id: ctx.pageId, parent_id: p.parentId, sort_key: keyBefore(p.siblings, p.index), text: '', collapsed: 0 },
        },
      ],
      focus: { id, caret: 0 },
    }
  }
  const patches: Patch[] = []
  if (at < text.length) patches.push({ id, set: { text: text.slice(0, at) } })
  patches.push({ id: newId, create: true, set: { page_id: ctx.pageId, ...placeAfter(p), text: text.slice(at), collapsed: 0 } })
  return { patches, focus: { id: newId, caret: 0 } }
}

// mergeUp: Backspace at the start. An empty, childless block is deleted;
// otherwise its text joins the previous visible block, its children move to
// the end of that block's children, and it is tombstoned.
export function mergeUp(ctx: Ctx, id: string): Result {
  const { scope, places } = index(ctx)
  const order = visibleOrder(scope)
  const k = order.findIndex((b) => b.id === id)
  if (k <= 0) return NONE
  const me = places.get(id)!
  const prev = places.get(order[k - 1].id)!
  if (me.node.block.text === '' && me.node.children.length === 0) {
    return { patches: [{ id, set: {}, tombstone: true }], focus: { id: prev.node.block.id, caret: prev.node.block.text.length } }
  }
  const patches: Patch[] = [{ id: prev.node.block.id, set: { text: prev.node.block.text + me.node.block.text } }]
  // Children of `me` go to the end of prev's children (prev may be me's parent:
  // then they land after me's siblings, in order).
  const prevKids = prev.node.children.filter((c) => c.block.id !== id)
  let lo = prevKids.length ? prevKids[prevKids.length - 1].block.sort_key : null
  for (const c of me.node.children) {
    lo = between(lo, null)
    patches.push({ id: c.block.id, set: { parent_id: prev.node.block.id, sort_key: lo } })
  }
  if (me.node.children.length && prev.node.block.collapsed === 1) patches[0].set.collapsed = 0
  patches.push({ id, set: {}, tombstone: true })
  return { patches, focus: { id: prev.node.block.id, caret: prev.node.block.text.length } }
}

// mergeDown: Delete at the end pulls the next visible block into this one.
export function mergeDown(ctx: Ctx, id: string): Result {
  const order = visibleBlocks(ctx)
  const k = order.findIndex((b) => b.id === id)
  if (k < 0 || k + 1 >= order.length) return NONE
  return mergeUp(ctx, order[k + 1].id)
}

export function setCollapsed(ctx: Ctx, id: string, collapsed: 0 | 1, caret: number): Result {
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p || p.node.children.length === 0 || p.node.block.collapsed === collapsed) return NONE
  return { patches: [{ id, set: { collapsed } }], focus: { id, caret } }
}

// --- paste ---------------------------------------------------------------

export interface PastedLine {
  depth: number
  text: string
}

const MARKER = /^(?:[-*+]|\d+[.)])\s+/

// pasteOutline parses pasted text into lines with depths. Indentation is tabs
// or 2-space steps; list markers are stripped; blank lines dropped. Depths are
// normalised so the first line is 0 and no line is more than one level deeper
// than the line before it. A line over the block bound becomes several
// blocks at the same depth.
export function pasteOutline(text: string): PastedLine[] {
  const raw = text.replace(/\r\n?/g, '\n').split('\n')
  const lines: { units: number; text: string }[] = []
  for (const line of raw) {
    if (line.trim() === '') continue
    const ws = /^[\t ]*/.exec(line)![0]
    let units = 0
    let spaces = 0
    for (const ch of ws) {
      if (ch === '\t') {
        units += 1 + Math.floor(spaces / 2)
        spaces = 0
      } else spaces++
    }
    units += Math.floor(spaces / 2)
    lines.push({ units, text: line.slice(ws.length).replace(MARKER, '') })
  }
  if (lines.length === 0) return []
  const base = Math.min(...lines.map((l) => l.units))
  const out: PastedLine[] = []
  let prevDepth = -1
  for (const l of lines) {
    const depth = Math.max(0, Math.min(l.units - base, prevDepth + 1))
    prevDepth = depth
    for (const chunk of chunks(l.text)) out.push({ depth, text: chunk })
  }
  out[0].depth = 0
  return out
}

function chunks(s: string): string[] {
  const cps = [...s]
  if (cps.length <= MAX_TEXT_RUNES) return [s]
  const out: string[] = []
  for (let i = 0; i < cps.length; i += MAX_TEXT_RUNES) out.push(cps.slice(i, i + MAX_TEXT_RUNES).join(''))
  return out
}

// paste: the first pasted line joins this block at the caret; the rest become
// new blocks after it, nested by their depths; the text that was after the
// caret ends up on the last pasted block.
export function paste(ctx: Ctx, id: string, caret: number, text: string): Result {
  const lines = pasteOutline(text)
  if (lines.length === 0) return NONE
  const { places } = index(ctx)
  const p = places.get(id)
  if (!p) return NONE
  const cur = p.node.block.text
  const at = Math.max(0, Math.min(caret, cur.length))
  const head = cur.slice(0, at)
  const tail = cur.slice(at)
  // Keep every block within the bound: when the text before the caret plus
  // the first pasted line would exceed it, the first line starts its own block
  // (as if the paste began with a newline); likewise the text after the caret
  // gets its own block when it would overflow the last pasted line.
  const runes = (x: string) => [...x].length
  if (runes(head) + runes(lines[0].text) > MAX_TEXT_RUNES) lines.unshift({ depth: 0, text: '' })
  const lastLine = lines[lines.length - 1]
  if (runes(lastLine.text) + runes(tail) > MAX_TEXT_RUNES) lines.push({ depth: lastLine.depth, text: '' })
  // One line ("text\n" reduces to one): head + line + tail must fit as well.
  else if (lines.length === 1 && runes(head) + runes(lines[0].text) + runes(tail) > MAX_TEXT_RUNES)
    lines.push({ depth: 0, text: '' })
  const patches: Patch[] = []
  const first: Patch = { id, set: { text: head + lines[0].text } }
  patches.push(first)
  if (lines.length === 1) {
    first.set.text = head + lines[0].text + tail
    return { patches, focus: { id, caret: (head + lines[0].text).length } }
  }

  // Siblings of `id` go between it and its next sibling; children of `id`
  // go before its existing children; children of a new block are appended.
  const siblingHi = p.siblings.slice(p.index + 1).find((s) => s.block.sort_key > p.node.block.sort_key)?.block.sort_key ?? null
  const firstChildKey = p.node.children[0]?.block.sort_key ?? null
  // stack[d] = { id, lastKey, hi } for the parent at depth d (depth 0 = id's level).
  const level0 = { parent: p.parentId, lastKey: p.node.block.sort_key, hi: siblingHi }
  const stack: { blockId: string; lastChildKey: string | null; hi: string | null }[] = [
    { blockId: id, lastChildKey: null, hi: firstChildKey },
  ]
  let last: Patch = first
  for (const line of lines.slice(1)) {
    const newId = ctx.newId()
    let parent: string | null
    let key: string
    if (line.depth === 0) {
      parent = level0.parent
      key = between(level0.lastKey, level0.hi)
      level0.lastKey = key
      stack.length = 0
      stack.push({ blockId: newId, lastChildKey: null, hi: null })
    } else {
      const d = Math.min(line.depth, stack.length)
      stack.length = d
      const host = stack[d - 1]
      parent = host.blockId
      key = between(host.lastChildKey, host.hi)
      host.lastChildKey = key
      stack.push({ blockId: newId, lastChildKey: null, hi: null })
    }
    last = { id: newId, create: true, set: { page_id: ctx.pageId, parent_id: parent, sort_key: key, text: line.text, collapsed: 0 } }
    patches.push(last)
  }
  const lastText = last.set.text ?? ''
  last.set.text = lastText + tail
  if (p.node.block.collapsed === 1 && lines.some((l) => l.depth > 0)) first.set.collapsed = 0
  return { patches, focus: { id: last.id, caret: lastText.length } }
}
