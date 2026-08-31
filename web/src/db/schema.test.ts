import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { GtdDB, db, type ItemContextRow, type ItemRow } from './schema'

// --- v1 fixture -----------------------------------------------------------

const V1_STORES = {
  items: 'id, live, status, [live+status], project_id',
  projects: 'id, live, status, [live+status]',
  contexts: 'id, live, name',
  item_contexts: 'id, live, item_id, context_id, [item_id+context_id]',
  outbox: '++seq, kind, id, [kind+id]',
  meta: 'key',
}

let dbCounter = 0
const opened: string[] = []

function freshName(): string {
  const name = `schema-upgrade-${Date.now()}-${dbCounter++}`
  opened.push(name)
  return name
}

async function makeV1(name: string): Promise<Dexie> {
  const d = new Dexie(name)
  d.version(1).stores(V1_STORES)
  await d.open()
  return d
}

// A v1 item row — no delegated_to / sort_key / source_item_id keys at all.
function v1Item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'i-' + dbCounter + '-' + Math.random().toString(36).slice(2),
    title: 't',
    note: 'n',
    status: 'inbox',
    project_id: null,
    completed_at: null,
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000002-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 5,
    live: 1,
    ...over,
  }
}

function v1Project(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'p-' + dbCounter + '-' + Math.random().toString(36).slice(2),
    title: 't',
    outcome: 'o',
    status: 'active',
    completed_at: null,
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000002-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 9,
    live: 1,
    ...over,
  }
}

afterEach(async () => {
  while (opened.length) {
    const name = opened.pop()!
    try {
      await Dexie.delete(name)
    } catch {
      /* ignore */
    }
  }
})

describe('db/schema — v2 upgrade', () => {
  it('upgradeBackfillsDefaults', async () => {
    const name = freshName()
    const v1 = await makeV1(name)
    await v1.table('items').bulkAdd([v1Item(), v1Item(), v1Item()])
    await v1.table('projects').bulkAdd([v1Project(), v1Project()])
    v1.close()

    const v2 = new GtdDB(name)
    await v2.open()
    try {
      for (const it of await v2.items.toArray()) {
        expect(it.delegated_to).toBe('')
        expect(it.sort_key).toBe(0)
        expect(it.source_item_id).toBeNull()
        expect('energy' in it).toBe(false)
        expect('time_minutes' in it).toBe(false)
      }
      for (const p of await v2.projects.toArray()) {
        expect(p.source_item_id).toBeNull()
      }
    } finally {
      v2.close()
    }
  })

  it('upgradeDoesNotTouchSyncColumns', async () => {
    const name = freshName()
    const v1 = await makeV1(name)
    const items = [
      v1Item({ deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 3 }),
      v1Item({ server_seq: 7 }),
    ]
    const projects = [v1Project({ server_seq: 11 })]
    await v1.table('items').bulkAdd(items)
    await v1.table('projects').bulkAdd(projects)
    v1.close()

    const v2 = new GtdDB(name)
    await v2.open()
    try {
      for (const before of items) {
        const after = await v2.items.get(before.id as string)
        for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
          expect(after![k]).toEqual(before[k])
        }
      }
      const p = await v2.projects.get(projects[0].id as string)
      for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
        expect(p![k]).toEqual(projects[0][k])
      }
    } finally {
      v2.close()
    }
  })

  it('upgradeDoesNotEnqueue', async () => {
    const name = freshName()
    const v1 = await makeV1(name)
    await v1.table('items').bulkAdd([v1Item(), v1Item(), v1Item(), v1Item(), v1Item()])
    const e1 = { kind: 'item', id: 'x1', updated_at: '000000000002-0000-00000000000000AA', attempts: 2, last_error: 'boom' }
    const e2 = { kind: 'project', id: 'x2', updated_at: '000000000003-0000-00000000000000AA', attempts: 0, last_error: null }
    await v1.table('outbox').add(e1)
    await v1.table('outbox').add(e2)
    const before = await v1.table('outbox').orderBy('seq').toArray()
    v1.close()

    const v2 = new GtdDB(name)
    await v2.open()
    try {
      const after = await v2.outbox.orderBy('seq').toArray()
      expect(after).toEqual(before)
    } finally {
      v2.close()
    }
  })

  it('upgradePreservesUnknownKeys', async () => {
    const name = freshName()
    const v1 = await makeV1(name)
    await v1.table('items').add(v1Item({ id: 'weird', energy: 'low', time_minutes: 15, mystery: 'kept' }))
    v1.close()

    const v2 = new GtdDB(name)
    await v2.open()
    try {
      const row = (await v2.items.get('weird')) as unknown as Record<string, unknown>
      expect(row.energy).toBe('low')
      expect(row.time_minutes).toBe(15)
      expect(row.mystery).toBe('kept')
      // and the new defaults were still backfilled alongside
      expect(row.delegated_to).toBe('')
    } finally {
      v2.close()
    }
  })

  it('newCompoundIndexesQueryable', async () => {
    await db.items.bulkAdd([
      makeItem({ id: 'a', status: 'next_action', project_id: 'P' }),
      makeItem({ id: 'b', status: 'waiting_for', project_id: 'P' }),
      makeItem({ id: 'c', status: 'next_action', project_id: 'Q' }),
    ])
    await db.item_contexts.bulkAdd([
      makeLink({ id: 'l1', item_id: 'a', context_id: 'ctx1' }),
      makeLink({ id: 'l2', item_id: 'b', context_id: 'ctx2' }),
    ])

    expect(
      (await db.items.where('[live+status+project_id]').equals([1, 'next_action', 'P']).toArray()).map((r) => r.id),
    ).toEqual(['a'])
    expect(
      (await db.item_contexts.where('[live+context_id]').equals([1, 'ctx1']).toArray()).map((r) => r.id),
    ).toEqual(['l1'])
    expect(
      (await db.item_contexts.where('[live+item_id]').equals([1, 'b']).toArray()).map((r) => r.id),
    ).toEqual(['l2'])
  })

  it('compoundProjectIndexOmitsNullProject', async () => {
    await db.items.bulkAdd([
      makeItem({ id: 'n1', status: 'next_action', project_id: null }),
      makeItem({ id: 'n2', status: 'next_action', project_id: null }),
      makeItem({ id: 'p1', status: 'next_action', project_id: 'P' }),
    ])
    // IndexedDB does not index null, so a compound index containing project_id
    // silently omits every standalone (project_id === null) row.
    const viaCompound = await db.items.where('[live+project_id]').equals([1, 'P']).toArray()
    expect(viaCompound.map((r) => r.id)).toEqual(['p1'])

    // the "no project" case must be reached via [live+status] + a JS filter
    const standalones = (await db.items.where('[live+status]').equals([1, 'next_action']).toArray())
      .filter((r) => r.project_id === null)
      .map((r) => r.id)
      .sort()
    expect(standalones).toEqual(['n1', 'n2'])
  })
})

// full v2 item / link rows for the index-query tests
function makeItem(over: Record<string, unknown> = {}): ItemRow {
  return {
    id: 'i',
    title: 't',
    note: '',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000001-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as unknown as ItemRow
}

function makeLink(over: Record<string, unknown> = {}): ItemContextRow {
  return {
    id: 'l',
    item_id: 'i',
    context_id: 'c',
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000001-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as unknown as ItemContextRow
}
