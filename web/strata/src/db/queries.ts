// The read path for screens: always inside useLiveQuery, never a raw Dexie
// query in a component.

import { db, type BlockRow, type PageRow } from './schema'
import { DAILY_PREFIX } from '../domain/validate'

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
