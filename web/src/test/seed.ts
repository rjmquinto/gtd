// Shared Dexie seed helpers for the M4 screen integration tests. These write
// mirror rows DIRECTLY (not through mutate.ts) so a test starts from a known
// state with an empty outbox — the assertions are about what the screen writes.

import { act } from '@testing-library/react'
import { db, type ItemRow, type ProjectRow } from '../db/schema'

let seq = 0

// settle flushes pending microtasks/timers (Dexie transactions, liveQuery
// re-runs, post-await setState in async click handlers) inside act(), so a
// screen test does not leak an "update not wrapped in act" warning after its
// assertions.
export async function settle(ms = 50): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

export function ts(n: number): string {
  return String(n).padStart(14, '0') + '-0000-00000000000000AA'
}

export async function seedItem(
  over: Partial<ItemRow> & { id: string },
): Promise<ItemRow> {
  seq++
  const row = {
    title: 'item ' + seq,
    note: '',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    defer_date: null,
    due_date: null,
    rrule: null,
    series_id: null,
    occurrence_date: null,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: over.deleted_at ? 0 : 1,
    ...over,
  } as ItemRow
  await db.items.add(row)
  return row
}

export async function seedProject(
  over: Partial<ProjectRow> & { id: string },
): Promise<ProjectRow> {
  seq++
  const row = {
    title: 'project ' + seq,
    outcome: '',
    status: 'active',
    source_item_id: null,
    completed_at: null,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: over.deleted_at ? 0 : 1,
    ...over,
  } as ProjectRow
  await db.projects.add(row)
  return row
}

export async function seedContext(id: string, name: string): Promise<void> {
  seq++
  await db.contexts.add({
    id,
    name,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: 1,
  })
}

export async function seedLink(
  id: string,
  itemId: string,
  contextId: string,
): Promise<void> {
  seq++
  await db.item_contexts.add({
    id,
    item_id: itemId,
    context_id: contextId,
    created_at: ts(seq),
    updated_at: ts(seq),
    deleted_at: null,
    server_seq: 0,
    live: 1,
  })
}
