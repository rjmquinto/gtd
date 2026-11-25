// The read path for screens: always inside useLiveQuery, never a raw Dexie
// query in a component.

import { db, type BlockRow, type PageRow } from './schema'
import { DAILY_PREFIX } from '../domain/validate'
import { linkedTitles, normalizeTitle, pageIdFor, titleKey } from '../domain/links'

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
