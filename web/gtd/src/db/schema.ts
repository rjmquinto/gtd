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
  WireProjectTemplate,
  WireRow,
} from '../sync/types'

export type Live = 0 | 1

export type ItemRow = WireItem & { live: Live }
export type ProjectRow = WireProject & { live: Live }
export type ContextRow = WireContext & { live: Live }
export type ItemContextRow = WireItemContext & { live: Live }
export type ProjectTemplateRow = WireProjectTemplate & { live: Live }
export type MirrorRow = ItemRow | ProjectRow | ContextRow | ItemContextRow | ProjectTemplateRow

export interface OutboxEntry {
  seq?: number
  kind: Kind
  id: string
  updated_at: string
  attempts: number
  last_error: string | null
  // Wall ms of the sync loop's first push attempt of this entry's CURRENT
  // version; absent until then. Not indexed, so no schema version. Kept for
  // the same version (a failed push, an attempts bump); dropped by a new
  // version (upsertOutboxEntry) and by a push the server definitely refused
  // (401, 413). Read by Clarify's hand-off Undo (src/db/handoff.ts).
  first_push_at?: number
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
  project_templates!: Table<ProjectTemplateRow, string>
  outbox!: Table<OutboxEntry, number>
  meta!: Table<MetaRow, string>

  constructor(name = 'gtd') {
    super(name)
    // Version 1 is NEVER edited in place — an install that opened it must still
    // be able to migrate forward.
    this.version(1).stores({
      items: 'id, live, status, [live+status], project_id',
      projects: 'id, live, status, [live+status]',
      contexts: 'id, live, name',
      item_contexts: 'id, live, item_id, context_id, [item_id+context_id]',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    // Version 2 (M4): three new compound indexes on items and two on
    // item_contexts. No index is added for the cut time/energy filters. The
    // upgrade only backfills the three new item columns and the one new project
    // column with their defaults — it MUST NOT touch updated_at / created_at /
    // deleted_at / live / server_seq, must NOT add/remove/modify any outbox
    // entry, and must NOT stamp an HLC or call anything in mutate.ts. This is a
    // schema fix, not a mutation.
    this.version(2)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id]',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('items')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.delegated_to === undefined) r.delegated_to = ''
            if (r.sort_key === undefined) r.sort_key = 0
            if (r.source_item_id === undefined) r.source_item_id = null
          })
        await tx
          .table('projects')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.source_item_id === undefined) r.source_item_id = null
          })
      })
    // Version 3 (M5): one new index — series_id on items — backing
    // openInstancesOfSeries() (the write-path soft guard) and the duplicate-flag
    // read. IndexedDB does not index null, so this index holds ONLY recurring
    // rows; that is desired and is asserted so nobody "fixes" it into a scan.
    // Every v2 key is carried forward — removing a key from a version drops that
    // index. The upgrade only backfills the five new item columns to null. Same
    // prohibitions as v2, restated because this is the most dangerous code in
    // the client: it MUST NOT touch updated_at / created_at / deleted_at / live
    // / server_seq, MUST NOT add/remove/modify any outbox entry, and MUST NOT
    // call ensureClock / writeOp / anything in mutate.ts. projects is NOT
    // touched. It is a schema fix, not a mutation.
    this.version(3)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('items')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.defer_date === undefined) r.defer_date = null
            if (r.due_date === undefined) r.due_date = null
            if (r.rrule === undefined) r.rrule = null
            if (r.series_id === undefined) r.series_id = null
            if (r.occurrence_date === undefined) r.occurrence_date = null
          })
      })
    // Version 4 (M10): the retired deadline field is removed — the column,
    // the wire field, and this mirror key. `.stores({...})` is
    // BYTE-IDENTICAL to v3: every key is carried forward (removing a key
    // from a version drops that index), and the removed field was never an
    // index anyway. The upgrade does exactly one thing: delete the key on
    // every items row (see the `.modify` below). It is the most dangerous
    // code in the client on the same terms as v2/v3: it MUST NOT touch
    // updated_at / created_at / deleted_at / live / server_seq, MUST NOT
    // add/remove/modify any outbox entry, MUST NOT call ensureClock /
    // writeOp / anything in mutate.ts, MUST NOT touch projects, and — the
    // M10-specific clause — MUST NOT write occurrence_date. The server
    // already migrated the old deadline value into occurrence_date;
    // replicating that transform here would be a second, independent
    // migration of the same fact, which is exactly the divergence this
    // design exists to prevent. Those values arrive through the ordinary
    // change feed instead. `toWireRow` only strips `live`, so a mirror row
    // that kept the retired key would push a dead field forever.
    this.version(4)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('items')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            delete r.due_date
          })
      })
    // Version 5 (M17): a new nullable column, occurrence_minutes — the
    // occurrence's length in whole minutes, 1..1439; null means no end.
    // `.stores({...})` is BYTE-IDENTICAL to v4: no new index, because the
    // read layer never filters or sorts by it (queries.ts changes by zero
    // lines). The upgrade backfills the one new key to null on every items
    // row and touches nothing else: same prohibitions as v2/v3/v4 — it MUST
    // NOT touch updated_at / created_at / deleted_at / live / server_seq,
    // MUST NOT add/remove/modify any outbox entry, MUST NOT call
    // ensureClock / writeOp / anything in mutate.ts, and MUST NOT touch
    // projects.
    this.version(5)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('items')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.occurrence_minutes === undefined) r.occurrence_minutes = null
          })
      })
    // Version 6 (M20): projects gain `note`, the project description ('' when
    // unset, matching the server's NOT NULL DEFAULT ''). `.stores({...})` is
    // BYTE-IDENTICAL to v5 — nothing filters or sorts by it. The upgrade
    // backfills the one key on every projects row and touches nothing else:
    // it MUST NOT touch updated_at / created_at / deleted_at / live /
    // server_seq, MUST NOT touch the outbox, MUST NOT call ensureClock /
    // writeOp / anything in mutate.ts, and MUST NOT touch items.
    this.version(6)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('projects')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.note === undefined) r.note = ''
          })
      })
    // Version 7 (M23): a NEW table, project_templates, and nothing else. The
    // six existing tables' keys are carried forward byte-identical. There is
    // no upgrade function: a new table has no rows to backfill, and touching
    // any existing row would stamp nothing but still risks the push-the-
    // whole-mirror hazard every upgrade is guarded against.
    this.version(7).stores({
      items:
        'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
      projects: 'id, live, status, [live+status]',
      contexts: 'id, live, name',
      item_contexts:
        'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
      project_templates: 'id, live',
    })
    // Version 8 (M38): items gain the pin marker — `pin_at`, the HLC of the
    // row's last pin or unpin (null if never), and `pinned`, which it was.
    // pin_at gets an index because the read path and applyLocal's pin sweep
    // read the row with the newest marker (orderBy('pin_at').last()), and
    // IndexedDB does not index null, so the index holds ONLY stamped rows.
    // Every v7 key is carried forward. The upgrade backfills the two keys to
    // null / false on every items row and touches nothing else: same
    // prohibitions as v2-v6 — it MUST NOT touch updated_at / created_at /
    // deleted_at / live / server_seq, MUST NOT add/remove/modify any outbox
    // entry, MUST NOT call ensureClock / writeOp / anything in mutate.ts,
    // and MUST NOT touch projects.
    this.version(8)
      .stores({
        items:
          'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id, pin_at',
        projects: 'id, live, status, [live+status]',
        contexts: 'id, live, name',
        item_contexts:
          'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
        outbox: '++seq, kind, id, [kind+id]',
        meta: 'key',
        project_templates: 'id, live',
      })
      .upgrade(async (tx) => {
        await tx
          .table('items')
          .toCollection()
          .modify((r: Record<string, unknown>) => {
            if (r.pin_at === undefined) r.pin_at = null
            if (r.pinned === undefined) r.pinned = false
          })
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

// tableFor names the mirror table for a kind, or undefined for a kind this
// client does not know (a newer server's). Callers on the pull path skip such
// a row rather than throw — a throw there would stall the cursor forever.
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
    case 'project_template':
      return db.project_templates as unknown as Table<MirrorRow, string>
  }
}

// knownKind reports whether this client mirrors `kind`. The pull path checks
// it before tableFor, so a newer server's kind is skipped, not a crash.
export function knownKind(kind: string): kind is Kind {
  return (
    kind === 'item' ||
    kind === 'project' ||
    kind === 'context' ||
    kind === 'item_context' ||
    kind === 'project_template'
  )
}

// toMirrorRow adds the derived `live` flag to a wire row.
export function toMirrorRow(row: WireRow): MirrorRow {
  return { ...row, live: row.deleted_at ? 0 : 1 } as MirrorRow
}

// pinMarkerNewer (M38) — whether pin marker a outranks b. The marker is a
// register merged on its own, apart from the row's last-writer-wins: the
// greater pin_at wins, and null (or a missing key) is the lowest. The
// server's store.PinMarkerNewer is the same rule.
export function pinMarkerNewer(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return a != null && (b == null || a > b)
}

// withNewerPin (M38) — `row` with the pin marker of `other` when other's is
// newer, and with the marker keys always present. Only items carry one.
export function withNewerPin(kind: Kind, row: MirrorRow, other: MirrorRow | undefined): MirrorRow {
  if (kind !== 'item') return row
  const r = row as ItemRow
  const o = other as ItemRow | undefined
  if (o && pinMarkerNewer(o.pin_at, r.pin_at)) {
    return { ...r, pin_at: o.pin_at, pinned: o.pinned === true }
  }
  return { ...r, pin_at: r.pin_at ?? null, pinned: r.pinned === true }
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
      return {
        ...common,
        title: '',
        note: '',
        status: 'inbox',
        project_id: null,
        delegated_to: '',
        sort_key: 0,
        source_item_id: null,
        completed_at: null,
        defer_date: null,
        rrule: null,
        series_id: null,
        occurrence_date: null,
        occurrence_minutes: null,
        pin_at: null,
        pinned: false,
      }
    case 'project':
      return { ...common, title: '', outcome: '', note: '', status: 'active', source_item_id: null, completed_at: null }
    case 'context':
      return { ...common, name: '' }
    case 'item_context':
      return { ...common, item_id: '', context_id: '' }
    case 'project_template':
      return { ...common, name: '', outcome: '', note: '', actions: [] }
  }
}

// --- outbox helpers (kept here so mutate / applyRemote / loop share one impl
// with no import cycle) ----------------------------------------------------

// upsertOutboxEntry coalesces repeated edits: one reference per [kind+id], its
// updated_at refreshed and its retry state reset. A new version also drops
// first_push_at: an earlier attempt carried an older version, and the next
// push stamps this one before sending. Must run inside a rw transaction that
// includes db.outbox.
export async function upsertOutboxEntry(
  kind: Kind,
  id: string,
  updatedAt: string,
): Promise<void> {
  const existing = await db.outbox.where('[kind+id]').equals([kind, id]).first()
  if (existing) {
    const next: OutboxEntry = { ...existing, updated_at: updatedAt, attempts: 0, last_error: null }
    if (existing.updated_at !== updatedAt) delete next.first_push_at
    await db.outbox.put(next)
  } else {
    await db.outbox.add({ kind, id, updated_at: updatedAt, attempts: 0, last_error: null })
  }
}

// deleteOutboxEntry removes the reference for [kind+id]. A pull only ever
// deletes outbox entries, never adds them.
export async function deleteOutboxEntry(kind: Kind, id: string): Promise<void> {
  await db.outbox.where('[kind+id]').equals([kind, id]).delete()
}
