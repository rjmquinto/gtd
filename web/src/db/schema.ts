// The Dexie mirror. Every synced entity is mirrored here as a plain row plus a
// client-only `live` flag (1 = live, 0 = tombstoned) that the UI filters on —
// IndexedDB does not index null well and the capture screen must never table-
// scan. `live` is stripped before a row is pushed.

import Dexie, { type Table } from 'dexie'
import type {
  Kind,
  WireContext,
  WireItem,
  WireItemContext,
  WireProject,
  WireRow,
} from '../sync/types'

export type Live = 0 | 1

export type ItemRow = WireItem & { live: Live }
export type ProjectRow = WireProject & { live: Live }
export type ContextRow = WireContext & { live: Live }
export type ItemContextRow = WireItemContext & { live: Live }
export type MirrorRow = ItemRow | ProjectRow | ContextRow | ItemContextRow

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

export class GtdDB extends Dexie {
  items!: Table<ItemRow, string>
  projects!: Table<ProjectRow, string>
  contexts!: Table<ContextRow, string>
  item_contexts!: Table<ItemContextRow, string>
  outbox!: Table<OutboxEntry, number>
  meta!: Table<MetaRow, string>

  constructor(name = 'gtd') {
    super(name)
    this.version(1).stores({
      items: 'id, live, status, [live+status], project_id',
      projects: 'id, live, status, [live+status]',
      contexts: 'id, live, name',
      item_contexts: 'id, live, item_id, context_id, [item_id+context_id]',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
  }
}

export const db = new GtdDB()

// resetDatabase drops and recreates the mirror. Test-only.
export async function resetDatabase(): Promise<void> {
  if (db.isOpen()) db.close()
  await db.delete()
  await db.open()
}

export function tableFor(kind: Kind): Table<MirrorRow, string> {
  switch (kind) {
    case 'item':
      return db.items as unknown as Table<MirrorRow, string>
    case 'project':
      return db.projects as unknown as Table<MirrorRow, string>
    case 'context':
      return db.contexts as unknown as Table<MirrorRow, string>
    case 'item_context':
      return db.item_contexts as unknown as Table<MirrorRow, string>
  }
}

// toMirrorRow adds the derived `live` flag to a wire row.
export function toMirrorRow(row: WireRow): MirrorRow {
  return { ...row, live: row.deleted_at ? 0 : 1 } as MirrorRow
}

// toWireRow strips the client-only `live` flag before a row goes on the wire.
export function toWireRow(row: MirrorRow): WireRow {
  const wire = { ...row } as Record<string, unknown>
  delete wire.live
  return wire as unknown as WireRow
}

export function emptyRow(kind: Kind, id: string): MirrorRow {
  const common = {
    id,
    created_at: '',
    updated_at: '',
    deleted_at: null,
    server_seq: 0,
    live: 1 as Live,
  }
  switch (kind) {
    case 'item':
      return { ...common, title: '', note: '', status: 'inbox', project_id: null, completed_at: null }
    case 'project':
      return { ...common, title: '', outcome: '', status: 'active', completed_at: null }
    case 'context':
      return { ...common, name: '' }
    case 'item_context':
      return { ...common, item_id: '', context_id: '' }
  }
}

// --- outbox helpers (kept here so mutate / applyRemote / loop share one impl
// with no import cycle) ----------------------------------------------------

// upsertOutboxEntry coalesces repeated edits: one reference per [kind+id], its
// updated_at refreshed and its retry state reset. Must run inside a rw
// transaction that includes db.outbox.
export async function upsertOutboxEntry(
  kind: Kind,
  id: string,
  updatedAt: string,
): Promise<void> {
  const existing = await db.outbox.where('[kind+id]').equals([kind, id]).first()
  if (existing) {
    await db.outbox.put({ ...existing, updated_at: updatedAt, attempts: 0, last_error: null })
  } else {
    await db.outbox.add({ kind, id, updated_at: updatedAt, attempts: 0, last_error: null })
  }
}

// deleteOutboxEntry removes the reference for [kind+id]. A pull only ever
// deletes outbox entries, never adds them.
export async function deleteOutboxEntry(kind: Kind, id: string): Promise<void> {
  await db.outbox.where('[kind+id]').equals([kind, id]).delete()
}
