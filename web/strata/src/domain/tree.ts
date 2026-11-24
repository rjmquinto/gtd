// buildTree turns one page's live blocks into a forest, repaired for display
// and never repaired in storage (the M4 "structural, not stored" rule). Offline
// moves and deletes on two devices can leave a block whose parent is missing,
// tombstoned, on another page, or part of a cycle; such a block is drawn at the
// top level of its page, so nothing is ever hidden.

import { compareKeys } from './sortKey'

export interface TreeBlock {
  id: string
  page_id: string
  parent_id: string | null
  sort_key: string
}

export interface TreeNode<B extends TreeBlock> {
  block: B
  children: TreeNode<B>[]
}

export function buildTree<B extends TreeBlock>(pageId: string, blocks: B[]): TreeNode<B>[] {
  const byId = new Map<string, B>()
  for (const b of blocks) if (b.page_id === pageId) byId.set(b.id, b)

  // effectiveParent: the stored parent when it is a block on this page and
  // walking up from it never returns to b; otherwise null (top level).
  const effectiveParent = (b: B): string | null => {
    const p = b.parent_id
    if (p === null || !byId.has(p)) return null
    const seen = new Set<string>([b.id])
    for (let cur: string | null = p; cur !== null; ) {
      if (seen.has(cur)) return null // a cycle through b
      seen.add(cur)
      const next = byId.get(cur)
      if (!next) break
      cur = next.parent_id !== null && byId.has(next.parent_id) ? next.parent_id : null
    }
    return p
  }

  const nodes = new Map<string, TreeNode<B>>()
  for (const b of byId.values()) nodes.set(b.id, { block: b, children: [] })
  const roots: TreeNode<B>[] = []
  for (const b of byId.values()) {
    const p = effectiveParent(b)
    if (p === null) roots.push(nodes.get(b.id)!)
    else nodes.get(p)!.children.push(nodes.get(b.id)!)
  }
  const sortRec = (list: TreeNode<B>[]) => {
    list.sort((x, y) => compareKeys(x.block, y.block))
    for (const n of list) sortRec(n.children)
  }
  sortRec(roots)
  return roots
}

// flatten lists a forest depth-first, in display order.
export function flatten<B extends TreeBlock>(roots: TreeNode<B>[]): B[] {
  const out: B[] = []
  const walk = (ns: TreeNode<B>[]) => {
    for (const n of ns) {
      out.push(n.block)
      walk(n.children)
    }
  }
  walk(roots)
  return out
}
