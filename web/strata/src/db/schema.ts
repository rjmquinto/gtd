// The Dexie mirror of Strata's two synced kinds. Every row carries a
// client-only `live` flag (1 live, 0 tombstoned) that the UI filters on —
// IndexedDB does not index null well. Blocks also carry client-only `refs`
// (M32): the title keys their text links to, indexed multi-entry, so a page's
// linked references are one lookup. Both are derived from the row and are
// stripped before a push.

import Dexie, { type Table } from 'dexie'
import type { Kind, WireBlock, WirePage, WireRow } from '../sync/types'
import { refKeys } from '../domain/links'

export type Live = 0 | 1
export type PageRow = WirePage & { live: Live }
export type BlockRow = WireBlock & { live: Live; refs: string[] }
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
    // Version 2 (M32): the multi-entry `refs` index on blocks.
    this.version(2)
      .stores({ blocks: 'id, live, page_id, parent_id, [live+page_id], *refs' })
      .upgrade((tx) =>
        tx
          .table('blocks')
          .toCollection()
          .modify((b: BlockRow) => {
            b.refs = refKeys(b.text)
          }),
      )
  }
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
// and a block's `refs`. Every write into the mirror goes through it.
export function derive(kind: Kind, row: MirrorRow): MirrorRow {
  row.live = row.deleted_at ? 0 : 1
  if (kind === 'block') (row as BlockRow).refs = refKeys((row as BlockRow).text)
  return row
}

export function toMirrorRow(kind: Kind, row: WireRow): MirrorRow {
  return derive(kind, { ...row } as MirrorRow)
}

export function toWireRow(row: MirrorRow): WireRow {
  const wire = { ...row } as Record<string, unknown>
  delete wire.live
  delete wire.refs
  return wire as unknown as WireRow
}

export function emptyRow(kind: Kind, id: string): MirrorRow {
  const common = { id, created_at: '', updated_at: '', deleted_at: null, server_seq: 0, live: 1 as Live }
  return kind === 'page'
    ? { ...common, title: '' }
    : { ...common, page_id: '', parent_id: null, sort_key: '', text: '', collapsed: 0, refs: [] }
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
