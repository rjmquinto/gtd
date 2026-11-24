// The ONLY local write path (the design of web/gtd's mutate.ts, M29). Every
// mutation stamps a strictly-increasing HLC, writes the mirror row (keeping
// `live`), validates the row exactly as the server will, and upserts one outbox
// reference — all in ONE Dexie transaction. A pull never comes through here.

import type { Kind, WireBlock, WirePage } from '../sync/types'
import type { Clock } from '../sync/hlc'
import { ensureClock } from './meta'
import { ALL_TABLES, db, emptyRow, type BlockRow, type MirrorRow, tableFor, toWireRow, upsertOutboxEntry } from './schema'
import { between, compareKeys } from '../domain/sortKey'
import { validateBlock, validatePage } from '../domain/validate'
import { dailyId } from '../domain/dates'
import { scheduleSync } from '../sync/loop'

// uuidv7 mints a time-ordered id, matching the server's ids.NewID().
export function uuidv7(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  const ts = Date.now()
  b[0] = Math.floor(ts / 2 ** 40) & 0xff
  b[1] = Math.floor(ts / 2 ** 32) & 0xff
  b[2] = Math.floor(ts / 2 ** 24) & 0xff
  b[3] = Math.floor(ts / 2 ** 16) & 0xff
  b[4] = Math.floor(ts / 2 ** 8) & 0xff
  b[5] = ts & 0xff
  b[6] = (b[6] & 0x0f) | 0x70
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export interface LocalOp {
  kind: Kind
  id: string
  set?: Record<string, unknown>
  tombstone?: boolean
}

// writeOp applies one op inside the caller's rw transaction and returns its HLC.
// The row is validated as the server will validate it: a write this would
// reject never reaches the outbox.
async function writeOp(clock: Clock, op: LocalOp): Promise<string> {
  const table = tableFor(op.kind)
  const existing = (await table.get(op.id)) as MirrorRow | undefined
  const hlc = clock.now().toString()
  const row = { ...(existing ?? emptyRow(op.kind, op.id)), ...(op.set ?? {}), id: op.id, updated_at: hlc } as MirrorRow
  if (!existing) row.created_at = hlc
  if (op.tombstone) row.deleted_at = hlc
  row.live = row.deleted_at ? 0 : 1
  const wire = toWireRow(row)
  const why = op.kind === 'page' ? validatePage(wire as WirePage) : validateBlock(wire as WireBlock)
  if (why) throw new Error(`mutate: ${op.kind} ${op.id}: ${why}`)
  await table.put(row)
  await upsertOutboxEntry(op.kind, op.id, hlc)
  return hlc
}

// applyLocal runs ops as one transaction. The clock is awaited BEFORE the
// transaction opens — awaiting inside a Dexie transaction aborts it.
export async function applyLocal(ops: LocalOp[]): Promise<void> {
  const clock = await ensureClock()
  await db.transaction('rw', ALL_TABLES(), async () => {
    let last = ''
    for (const op of ops) last = await writeOp(clock, op)
    await db.meta.put({ key: 'hlc', value: last })
  })
  scheduleSync()
}

// siblingsOf: the live blocks sharing b's page and parent, in display order.
async function siblingsOf(b: BlockRow): Promise<BlockRow[]> {
  const all = await db.blocks.where('[live+page_id]').equals([1, b.page_id]).toArray()
  return all.filter((x) => x.parent_id === b.parent_id).sort(compareKeys)
}

// writeFirstBlock turns an empty day's placeholder into real rows on the first
// keystroke: the daily page (only if it does not exist live yet — its id is
// deterministic, so two devices converge on one row) and the block, in ONE
// transaction. `id` is minted by the caller up front, so the placeholder
// editor and the real block are the same editor. Returns the block's id.
export async function writeFirstBlock(day: string, text: string, id: string = uuidv7()): Promise<string> {
  const pageId = dailyId(day)
  const page = await db.pages.get(pageId)
  const existing = await db.blocks.where('[live+page_id]').equals([1, pageId]).toArray()
  const top = existing.filter((x) => x.parent_id === null).sort(compareKeys)
  const sortKey = between(top.length ? top[top.length - 1].sort_key : null, null)
  const ops: LocalOp[] = []
  if (!page || page.live !== 1) ops.push({ kind: 'page', id: pageId, set: { title: day, deleted_at: null } })
  ops.push({ kind: 'block', id, set: { page_id: pageId, parent_id: null, sort_key: sortKey, text, collapsed: 0 } })
  await applyLocal(ops)
  return id
}

// saveBlock is the editor's one save: it creates the day's first block (and
// page) when the row does not exist yet, and otherwise saves the text.
export async function saveBlock(day: string, id: string, text: string): Promise<void> {
  if (await db.blocks.get(id)) await setBlockText(id, text)
  else await writeFirstBlock(day, text, id)
}

// setBlockText saves an edit. Unchanged text writes nothing.
export async function setBlockText(id: string, text: string): Promise<void> {
  const b = await db.blocks.get(id)
  if (!b || b.live !== 1 || b.text === text) return
  await applyLocal([{ kind: 'block', id, set: { text } }])
}

// insertBlockAfter adds an empty sibling right after `id` and returns its id.
export async function insertBlockAfter(id: string): Promise<string> {
  const b = await db.blocks.get(id)
  if (!b || b.live !== 1) throw new Error(`insertBlockAfter: block ${id} not found`)
  const sibs = await siblingsOf(b)
  const i = sibs.findIndex((x) => x.id === id)
  const next = sibs[i + 1]
  // Two siblings minted the same key offline: insert after both, by id order.
  const lo = b.sort_key
  const hi = next && next.sort_key > lo ? next.sort_key : null
  const newId = uuidv7()
  await applyLocal([
    {
      kind: 'block',
      id: newId,
      set: { page_id: b.page_id, parent_id: b.parent_id, sort_key: between(lo, hi), text: '', collapsed: 0 },
    },
  ])
  return newId
}

// deleteBlock tombstones a block and every live descendant, in one transaction.
export async function deleteBlock(id: string): Promise<void> {
  const b = await db.blocks.get(id)
  if (!b || b.live !== 1) return
  const onPage = await db.blocks.where('[live+page_id]').equals([1, b.page_id]).toArray()
  const doomed = new Set([id])
  for (let grew = true; grew; ) {
    grew = false
    for (const x of onPage) {
      if (x.parent_id && doomed.has(x.parent_id) && !doomed.has(x.id)) {
        doomed.add(x.id)
        grew = true
      }
    }
  }
  await applyLocal([...doomed].map((d) => ({ kind: 'block' as const, id: d, tombstone: true })))
}
