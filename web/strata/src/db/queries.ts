// The read path for screens: always inside useLiveQuery, never a raw Dexie
// query in a component.

import { db, type BlockRow, type PageRow } from './schema'
import { DAILY_PREFIX } from '../domain/validate'
import { linkedTitles, mentionMatcher, normalizeTitle, pageIdFor, titleKey } from '../domain/links'
import { buildTree, type TreeNode } from '../domain/tree'

// pageBlocks: a page's live blocks (unordered; buildTree orders them).
export function pageBlocks(pageId: string): Promise<BlockRow[]> {
  return db.blocks.where('[live+page_id]').equals([1, pageId]).toArray()
}

// dailyDays: today, then every other day that has a live daily page with at
// least one live block, newest first (a day "ahead" of this device's clock,
// written from another time zone, is kept rather than hidden).
export async function dailyDays(today: string): Promise<string[]> {
  const pages = await db.pages.where('live').equals(1).toArray()
  const days: string[] = []
  for (const p of pages) {
    if (!p.id.startsWith(DAILY_PREFIX)) continue
    const day = p.id.slice(DAILY_PREFIX.length)
    if (day === today) continue
    const n = await db.blocks.where('[live+page_id]').equals([1, p.id]).count()
    if (n > 0) days.push(day)
  }
  days.sort((a, b) => (a < b ? 1 : -1))
  return [today, ...days]
}

// liveBlock: one block, or null when missing or tombstoned (undefined from
// useLiveQuery means "still loading", so the three states stay distinct).
export async function liveBlock(id: string): Promise<BlockRow | null> {
  const b = await db.blocks.get(id)
  return b && b.live === 1 ? b : null
}

export async function livePage(id: string): Promise<PageRow | null> {
  const p = await db.pages.get(id)
  return p && p.live === 1 ? p : null
}

// --- links and pages (M31) ----------------------------------------------

export interface VirtualPage {
  id: string
  title: string
  virtual: true
}

// pageForTitle: the page a title opens. The live row at its deterministic id;
// else any live page whose title has the same key (a page renamed later),
// oldest first; else a virtual page — linked, not yet written in.
export async function pageForTitle(title: string): Promise<PageRow | VirtualPage> {
  const id = pageIdFor(title)
  const row = await db.pages.get(id)
  if (row && row.live === 1) return row
  const key = titleKey(title)
  const match = (await db.pages.where('live').equals(1).toArray())
    .filter((p) => titleKey(p.title) === key)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1))[0]
  return match ?? { id, title: normalizeTitle(title), virtual: true }
}

// linkTitles: every title autocomplete can offer — live pages, and titles
// linked from live blocks but not yet written in — one per key, keeping the
// earliest-written casing (pages first, then links in block order).
export async function linkTitles(): Promise<string[]> {
  const pages = (await db.pages.where('live').equals(1).toArray()).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
  const blocks = (await db.blocks.where('live').equals(1).toArray()).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
  const seen = new Map<string, string>()
  for (const p of pages) if (!seen.has(titleKey(p.title))) seen.set(titleKey(p.title), p.title)
  for (const b of blocks) for (const t of linkedTitles(b.text)) if (!seen.has(titleKey(t))) seen.set(titleKey(t), t)
  return [...seen.values()]
}

// --- references (M32) ---------------------------------------------------

export interface RefEntry {
  block: BlockRow
  children: TreeNode<BlockRow>[]
  trail: { id: string; text: string }[] // ancestors, outermost first
}

export interface RefGroup {
  pageId: string
  title: string // the source page's stored title ('' when it has no row)
  entries: RefEntry[]
  hits: number // the matching blocks shown, nested ones included
}

// groupRefs turns matching blocks into groups by source page — the page with
// the most recently edited match first — each in outline order. With nest, a
// match inside another match is shown only within it (as one of its
// children) — unless a collapsed block on the way hides it there, in which
// case it is an entry of its own.
async function groupRefs(hits: BlockRow[], nest: boolean): Promise<RefGroup[]> {
  const byPage = new Map<string, { ids: Set<string>; latest: string }>()
  for (const b of hits) {
    const g = byPage.get(b.page_id) ?? { ids: new Set<string>(), latest: '' }
    g.ids.add(b.id)
    if (b.updated_at > g.latest) g.latest = b.updated_at
    byPage.set(b.page_id, g)
  }
  const order = [...byPage.entries()].sort((a, b) => (a[1].latest > b[1].latest ? -1 : a[1].latest < b[1].latest ? 1 : a[0] < b[0] ? -1 : 1))
  const groups: RefGroup[] = []
  for (const [pageId, { ids }] of order) {
    const page = await db.pages.get(pageId)
    const entries: RefEntry[] = []
    let found = 0
    // shown: the node is drawn inside an entry already (its parent is drawn
    // and not collapsed), the way ui/References' RefRow draws children.
    const walk = (nodes: TreeNode<BlockRow>[], trail: { id: string; text: string }[], shown: boolean) => {
      for (const n of nodes) {
        const hit = ids.has(n.block.id)
        if (hit) found++
        if (hit && !shown) entries.push({ block: n.block, children: nest ? n.children : [], trail })
        const drawn = nest && (shown || hit)
        const open = drawn && !(n.block.collapsed === 1 && n.children.length > 0)
        walk(n.children, [...trail, { id: n.block.id, text: n.block.text }], open)
      }
    }
    walk(buildTree(pageId, await pageBlocks(pageId)), [], false)
    if (entries.length > 0) groups.push({ pageId, title: page && page.live === 1 ? page.title : '', entries, hits: found })
  }
  return groups
}

const keysOf = (page: { title: string }, asked: string): string[] => [...new Set([titleKey(asked), titleKey(page.title)])]

// linkedReferences: the live blocks on other pages that link to this page —
// by the title asked for or the page's stored title — grouped by page.
export async function linkedReferences(page: { id: string; title: string }, asked: string): Promise<RefGroup[]> {
  const hits = (await db.blocks.where('refs').anyOf(keysOf(page, asked)).distinct().toArray()).filter(
    (b) => b.live === 1 && b.page_id !== page.id,
  )
  return groupRefs(hits, true)
}

export const MAX_MENTIONS = 100

// mentionTitles: the titles whose plain mentions count — the one asked for
// and the page's stored one, once per key.
export function mentionTitles(page: { title: string }, asked: string): string[] {
  return [...new Map([asked, page.title].map((t) => [titleKey(t), normalizeTitle(t)])).values()]
}

// unlinkedMentions: live blocks on other pages that mention the page's title
// as plain text (domain/links mentionMatcher, built once per title), the
// most recently edited MAX_MENTIONS of them, grouped by page. It scans every
// block, so the UI runs it only while its section is open; a block the
// pattern misses is never parsed for links.
export async function unlinkedMentions(
  page: { id: string; title: string },
  asked: string,
): Promise<{ groups: RefGroup[]; total: number }> {
  const matchers = mentionTitles(page, asked).map(mentionMatcher)
  const keys = keysOf(page, asked)
  // A block that already links the page is a linked reference, not a mention.
  const hits = (await db.blocks.where('live').equals(1).toArray())
    .filter(
      (b) =>
        b.page_id !== page.id && !(b.refs ?? []).some((k) => keys.includes(k)) && matchers.some((m) => m(b.text).length > 0),
    )
    .sort((a, b) => (a.updated_at > b.updated_at ? -1 : a.updated_at < b.updated_at ? 1 : 0))
  return { groups: await groupRefs(hits.slice(0, MAX_MENTIONS), false), total: hits.length }
}

