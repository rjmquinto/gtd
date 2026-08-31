// The ONLY local write path. Every mutation:
//   - stamps a strictly-increasing HLC and persists it to meta.hlc
//   - writes the mirror row (maintaining `live`)
//   - upserts one outbox reference on [kind+id]
// all in a SINGLE Dexie transaction. If any step throws, the whole mutation
// rolls back — the mirror row and the outbox entry are two halves of one write.
//
// A pull never comes through here; see applyRemote.ts.

import type { Kind } from '../sync/types'
import type { Clock } from '../sync/hlc'
import type { SharedItemFields } from '../routes'
import { ensureClock } from './meta'
import {
  db,
  emptyRow,
  type MirrorRow,
  tableFor,
  upsertOutboxEntry,
} from './schema'
import { scheduleSync } from '../sync/loop'

// uuidv7 mints a time-ordered id, matching the server's domain.NewID(). v7 sorts
// lexically in creation order, which the "lower id wins" collision rule relies
// on.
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

interface LocalOp {
  kind: Kind
  id: string
  set?: Record<string, unknown>
  tombstone?: boolean
  complete?: boolean
}

const ALL_TABLES = () => [
  db.items,
  db.projects,
  db.contexts,
  db.item_contexts,
  db.outbox,
  db.meta,
]

// writeOp applies one op — mirror row + one outbox entry — and returns the HLC
// it stamped. It assumes it is already inside the rw transaction. This is the
// single per-op body; applyLocal and captureShared both call it so the
// HLC/outbox/meta.hlc logic is never duplicated.
async function writeOp(clock: Clock, op: LocalOp): Promise<string> {
  const table = tableFor(op.kind)
  const existing = (await table.get(op.id)) as MirrorRow | undefined
  const hlc = clock.now().toString()
  const base = existing ?? emptyRow(op.kind, op.id)
  const row = {
    ...base,
    ...(op.set ?? {}),
    id: op.id,
    updated_at: hlc,
  } as MirrorRow & { deleted_at: string | null; completed_at?: string | null }
  if (!existing) row.created_at = hlc
  if (op.tombstone) row.deleted_at = hlc
  if (op.complete) row.completed_at = hlc
  row.live = row.deleted_at ? 0 : 1
  await table.put(row as MirrorRow)
  await upsertOutboxEntry(op.kind, op.id, hlc)
  return hlc
}

// applyLocal runs a group of ops as one transaction. Each op gets its own fresh
// HLC (so a multi-row delete still yields strictly-increasing timestamps); the
// last one is persisted to meta.hlc. The clock is awaited BEFORE the transaction
// opens — awaiting inside a Dexie transaction leaves the zone and aborts it.
async function applyLocal(ops: LocalOp[]): Promise<void> {
  const clock = await ensureClock()
  await db.transaction('rw', ALL_TABLES(), async () => {
    let lastHlc = ''
    for (const op of ops) {
      lastHlc = await writeOp(clock, op)
    }
    await db.meta.put({ key: 'hlc', value: lastHlc })
  })
  scheduleSync()
}

// mutate is the general entry point used by tests and callers that already hold
// the full field set. Returns the row id.
export async function mutate(
  kind: Kind,
  input: Record<string, unknown> & { id?: string },
): Promise<string> {
  const id = typeof input.id === 'string' && input.id ? input.id : uuidv7()
  const set: Record<string, unknown> = { ...input }
  delete set.id
  await applyLocal([{ kind, id, set }])
  return id
}

// captureItem writes a fresh inbox item and returns immediately-usable id.
export async function captureItem(title: string): Promise<string> {
  const id = uuidv7()
  await applyLocal([{ kind: 'item', id, set: { title: title.trim(), status: 'inbox' } }])
  return id
}

export interface ShareResult {
  id: string
  deduped: boolean
}

interface LastShare {
  key: string
  id: string
  at: number
}

// captureShared writes an inbox item from a Web Share Target payload. In ONE
// transaction it checks the meta.last_share dedupe window and, if this is a new
// payload, runs the same per-op body applyLocal uses. It is a legitimate second
// entry into the write path — not a second write path: the HLC/outbox/meta.hlc
// logic is writeOp's, shared with applyLocal.
export async function captureShared(f: SharedItemFields): Promise<ShareResult> {
  const clock = await ensureClock()
  let result: ShareResult = { id: '', deduped: false }
  await db.transaction('rw', ALL_TABLES(), async () => {
    const prev = (await db.meta.get('last_share'))?.value as LastShare | undefined
    if (
      prev &&
      prev.key === f.sourceKey &&
      Date.now() - prev.at < 60_000 &&
      (await db.items.get(prev.id))
    ) {
      result = { id: prev.id, deduped: true }
      return
    }
    const id = uuidv7()
    const hlc = await writeOp(clock, {
      kind: 'item',
      id,
      set: { title: f.title, note: f.note, status: 'inbox' },
    })
    await db.meta.put({ key: 'hlc', value: hlc })
    await db.meta.put({
      key: 'last_share',
      value: { key: f.sourceKey, id, at: Date.now() } satisfies LastShare,
    })
    result = { id, deduped: false }
  })
  if (!result.deduped) scheduleSync()
  return result
}

export async function completeItem(id: string): Promise<void> {
  await applyLocal([{ kind: 'item', id, set: { status: 'done' }, complete: true }])
}

export async function setItemStatus(id: string, status: string): Promise<void> {
  await applyLocal([{ kind: 'item', id, set: { status } }])
}

// deleteItem tombstones the item AND every live link on it, and enqueues them
// all, in ONE transaction. The server never cascades — the client does, here.
export async function deleteItem(id: string): Promise<void> {
  const links = await db.item_contexts
    .where('item_id')
    .equals(id)
    .filter((l) => l.live === 1)
    .toArray()
  await applyLocal([
    { kind: 'item', id, tombstone: true },
    ...links.map((l) => ({ kind: 'item_context' as const, id: l.id, tombstone: true })),
  ])
}
