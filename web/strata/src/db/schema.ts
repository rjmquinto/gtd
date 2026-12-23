// The Dexie mirror of Strata's two synced kinds. Every row carries a
// client-only `live` flag (1 live, 0 tombstoned) that the UI filters on —
// IndexedDB does not index null well. Blocks also carry client-only `refs`
// (M32): the title keys their text links to, indexed multi-entry, so a page's
// linked references are one lookup; and `tags` (M39): the keys of the tags
// their text carries, indexed the same way for the search screen's tag
// filter. All are derived from the row and are stripped before a push.

import Dexie, { type Table } from 'dexie'
import type { Kind, WireBlock, WirePage, WireRow } from '../sync/types'
import { refKeys, tagKeys } from '../domain/links'

export type Live = 0 | 1
export type PageRow = WirePage & { live: Live }
export type BlockRow = WireBlock & { live: Live; refs: string[]; tags: string[] }
export type MirrorRow = PageRow | BlockRow

export interface OutboxEntry {
  seq?: number
  kind: Kind
  id: string
  updated_at: string
  attempts: number
  last_error: string | null
}

export interface MetaRow {
  key: string
  value: unknown
}

// The newest schema version this code declares.
export const SCHEMA_VERSION = 3

// schemaVersionOf: the declared schema version an IndexedDB version stands
// for. Dexie stores version × 10, and adds 1 for a schema patch it applies
// on its own (an index the declared schema adds without a version bump), so
// 21 is still version 2: only the tens count.
export const schemaVersionOf = (idbVersion: number): number => Math.floor(idbVersion / 10)

export class StrataDB extends Dexie {
  pages!: Table<PageRow, string>
  blocks!: Table<BlockRow, string>
  outbox!: Table<OutboxEntry, number>
  meta!: Table<MetaRow, string>

  constructor(name = 'strata') {
    super(name)
    // Version 1 is NEVER edited in place once shipped: add a version instead.
    this.version(1).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id]',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    // Version 2 (M32): the multi-entry `refs` index on blocks. Never edited
    // in place either.
    this.version(2)
      .stores({ blocks: 'id, live, page_id, parent_id, [live+page_id], *refs' })
      .upgrade((tx) =>
        tx
          .table('blocks')
          .toCollection()
          .modify((b: BlockRow) => {
            if (typeof b.text !== 'string') b.text = ''
            b.refs = refKeys(b.text)
          }),
      )
    // Version 3 (M39): tags are no pages. `refs` shrinks to [[links]] only and
    // the multi-entry `tags` index holds the tag keys.
    this.version(SCHEMA_VERSION)
      .stores({ blocks: 'id, live, page_id, parent_id, [live+page_id], *refs, *tags' })
      .upgrade((tx) =>
        tx
          .table('blocks')
          .toCollection()
          .modify((b: BlockRow) => {
            if (typeof b.text !== 'string') b.text = ''
            b.refs = refKeys(b.text)
            b.tags = tagKeys(b.text)
          }),
      )
    // Another tab running newer code upgraded the database: Dexie closes this
    // connection and reopens it on the next call (at the newer version), but
    // this tab's code is now older than its data. Say so; never reload
    // mid-typing (src/pwa/register.ts) — the user reloads.
    this.on('versionchange', (ev: IDBVersionChangeEvent) => {
      if (ev.newVersion !== null && schemaVersionOf(ev.newVersion) > SCHEMA_VERSION) markSchemaStale()
    })
    // After every open, in the background, re-derive `refs` and `tags` where
    // they are missing or stale: a tab still running older code writes blocks
    // without them (a pull) or keeps old ones across a text edit, after the
    // upgrade has run. Never on the open path — stale keys only degrade an
    // index. Not when the database is newer than this code (another tab
    // upgraded it): newer code may derive them differently, and it heals its
    // own.
    this.on(
      'ready',
      () => {
        if (schemaVersionOf(this.backendDB().version) > SCHEMA_VERSION) return
        setTimeout(() => void healDerivedQuietly(this), 0)
      },
      true,
    )
  }
}

// textOf: a stored row's text ('' if it is somehow not a string).
const textOf = (text: unknown): string => (typeof text === 'string' ? text : '')

const sameKeys = (a: unknown, b: string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((k, i) => k === b[i])

// healDerived re-derives `refs` and `tags` on every block whose stored keys
// are not what its text links to and carries, and returns how many it fixed.
// It touches nothing else: no HLC, no outbox entry. The scan is one read
// outside any write transaction; only the changed rows are written, each only
// if its text is still the one scanned (a newer write already derived its
// own keys).
export async function healDerived(d: StrataDB = db): Promise<number> {
  const stale = new Map<string, string>()
  for (const b of await d.blocks.toArray()) {
    const text = textOf(b.text)
    if (!sameKeys(b.refs, refKeys(text)) || !sameKeys(b.tags, tagKeys(text))) stale.set(b.id, b.text)
  }
  if (stale.size === 0) return 0
  return d.transaction('rw', d.blocks, async () => {
    const now = (await d.blocks.bulkGet([...stale.keys()])).filter(
      (b): b is BlockRow => b !== undefined && b.text === stale.get(b.id),
    )
    await d.blocks.bulkPut(now.map((b) => ({ ...b, refs: refKeys(textOf(b.text)), tags: tagKeys(textOf(b.text)) })))
    return now.length
  })
}

// healDerivedQuietly: healDerived as a best-effort background job — a
// failure (quota, a connection closed mid-scan) is caught, never thrown, and
// the heal runs again on the next open.
export async function healDerivedQuietly(d: StrataDB = db): Promise<void> {
  try {
    await healDerived(d)
  } catch (err) {
    // A connection closed under it (sign-out, a reset, an upgrade) is no news.
    if ((err as Error).name !== 'DatabaseClosedError') console.warn('strata: index heal failed; retrying on the next open', err)
  }
}

let schemaStale = false
const staleListeners = new Set<() => void>()

function markSchemaStale(): void {
  if (schemaStale) return
  schemaStale = true
  for (const l of staleListeners) l()
}

// schemaStale: whether another tab has upgraded the database under this one —
// a useSyncExternalStore source for the header's reload notice.
export const schemaStaleStore = {
  get: (): boolean => schemaStale,
  subscribe(l: () => void): () => void {
    staleListeners.add(l)
    return () => staleListeners.delete(l)
  },
}

// __setSchemaStaleForTests flips the flag (true fires the listeners).
export function __setSchemaStaleForTests(v: boolean): void {
  if (v) markSchemaStale()
  else schemaStale = false
}

export const db = new StrataDB()

export const ALL_TABLES = () => [db.pages, db.blocks, db.outbox, db.meta]

// resetDatabase drops and recreates the mirror. Test-only.
export async function resetDatabase(): Promise<void> {
  if (db.isOpen()) db.close()
  await db.delete()
  await db.open()
}

export function knownKind(kind: string): kind is Kind {
  return kind === 'page' || kind === 'block'
}

export function tableFor(kind: Kind): Table<MirrorRow, string> {
  return (kind === 'page' ? db.pages : db.blocks) as unknown as Table<MirrorRow, string>
}

// derive sets a mirror row's client-only fields from its synced ones: `live`,
// and a block's `refs` and `tags`. Every write into the mirror goes through it. A block
// text that is not a string (the server never sends one) is stored as '', so
// the mirror only ever holds string text — a throw here would stall a pull.
export function derive(kind: Kind, row: MirrorRow): MirrorRow {
  row.live = row.deleted_at ? 0 : 1
  if (kind === 'block') {
    const b = row as BlockRow
    if (typeof b.text !== 'string') b.text = ''
    b.refs = refKeys(b.text)
    b.tags = tagKeys(b.text)
  }
  return row
}

export function toMirrorRow(kind: Kind, row: WireRow): MirrorRow {
  return derive(kind, { ...row } as MirrorRow)
}

export function toWireRow(row: MirrorRow): WireRow {
  const wire = { ...row } as Record<string, unknown>
  delete wire.live
  delete wire.refs
  delete wire.tags
  return wire as unknown as WireRow
}

export function emptyRow(kind: Kind, id: string): MirrorRow {
  const common = { id, created_at: '', updated_at: '', deleted_at: null, server_seq: 0, live: 1 as Live }
  return kind === 'page'
    ? { ...common, title: '' }
    : { ...common, page_id: '', parent_id: null, sort_key: '', text: '', collapsed: 0, refs: [], tags: [] }
}

// upsertOutboxEntry coalesces repeated edits: one reference per [kind+id].
// Must run inside a rw transaction that includes db.outbox.
export async function upsertOutboxEntry(kind: Kind, id: string, updatedAt: string): Promise<void> {
  const existing = await db.outbox.where('[kind+id]').equals([kind, id]).first()
  if (existing) {
    await db.outbox.put({ ...existing, updated_at: updatedAt, attempts: 0, last_error: null })
  } else {
    await db.outbox.add({ kind, id, updated_at: updatedAt, attempts: 0, last_error: null })
  }
}

// deleteOutboxEntry removes the reference for [kind+id].
export async function deleteOutboxEntry(kind: Kind, id: string): Promise<void> {
  await db.outbox.where('[kind+id]').equals([kind, id]).delete()
}
