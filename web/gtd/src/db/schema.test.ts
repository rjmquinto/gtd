import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { GtdDB, db, emptyRow, type ItemContextRow, type ItemRow } from './schema'
import schemaSource from './schema.ts?raw'

// --- v1 fixture -----------------------------------------------------------

const V1_STORES = {
  items: 'id, live, status, [live+status], project_id',
  projects: 'id, live, status, [live+status]',
  contexts: 'id, live, name',
  item_contexts: 'id, live, item_id, context_id, [item_id+context_id]',
  outbox: '++seq, kind, id, [kind+id]',
  meta: 'key',
}

// The exact v2 schema, frozen — a real v2 install is what the v3 upgrade must
// open cleanly.
const V2_STORES = {
  items:
    'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id]',
  projects: 'id, live, status, [live+status]',
  contexts: 'id, live, name',
  item_contexts:
    'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
  outbox: '++seq, kind, id, [kind+id]',
  meta: 'key',
}

async function makeV2(name: string): Promise<Dexie> {
  const d = new Dexie(name)
  d.version(1).stores(V1_STORES)
  d.version(2).stores(V2_STORES)
  await d.open()
  return d
}

// The exact v3 schema, frozen — a real v3 install is what the v4 upgrade must
// open cleanly.
const V3_STORES = {
  items:
    'id, live, status, [live+status], project_id, [live+project_id], [live+status+project_id], series_id',
  projects: 'id, live, status, [live+status]',
  contexts: 'id, live, name',
  item_contexts:
    'id, live, item_id, context_id, [item_id+context_id], [live+item_id], [live+context_id]',
  outbox: '++seq, kind, id, [kind+id]',
  meta: 'key',
}

async function makeV3(name: string): Promise<Dexie> {
  const d = new Dexie(name)
  d.version(1).stores(V1_STORES)
  d.version(2).stores(V2_STORES)
  d.version(3).stores(V3_STORES)
  await d.open()
  return d
}

// The exact v4 schema, frozen — byte-identical to v3 (M10 removed a column,
// not an index). A real v4 install is what the v5 upgrade must open cleanly.
const V4_STORES = V3_STORES

async function makeV4(name: string): Promise<Dexie> {
  const d = new Dexie(name)
  d.version(1).stores(V1_STORES)
  d.version(2).stores(V2_STORES)
  d.version(3).stores(V3_STORES)
  d.version(4).stores(V4_STORES)
  await d.open()
  return d
}

// A v4 item row — the M5/M10 four scheduling keys, no due_date (M10 already
// removed it), no occurrence_minutes (M17 hasn't landed yet). That is the
// fixture the v5 upgrade must clean up.
function v4Item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'i-' + dbCounter + '-' + Math.random().toString(36).slice(2),
    title: 't',
    note: 'n',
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
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000002-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 5,
    live: 1,
    ...over,
  }
}

// A v3 item row — has the M4 keys AND all five M5 date keys, due_date
// included. That is the fixture the v4 upgrade must clean up.
function v3Item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'i-' + dbCounter + '-' + Math.random().toString(36).slice(2),
    title: 't',
    note: 'n',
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
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000002-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 5,
    live: 1,
    ...over,
  }
}

// A v2 item row — has the M4 keys but NONE of the five M5 date keys.
function v2Item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'i-' + dbCounter + '-' + Math.random().toString(36).slice(2),
    title: 't',
    note: 'n',
    status: 'inbox',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    created_at: '000000000001-0000-00000000000000AA',
    updated_at: '000000000002-0000-00000000000000AA',
    deleted_at: null,
    server_seq: 5,
    live: 1,
    ...over,
  }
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

describe('db/schema — v3 upgrade', () => {
  it('v3UpgradeBackfillsDateDefaults', async () => {
    const name = freshName()
    const v2 = await makeV2(name)
    await v2.table('items').bulkAdd([v2Item(), v2Item(), v2Item(), v2Item()])
    await v2.table('projects').bulkAdd([v1Project(), v1Project()])
    v2.close()

    const v3 = new GtdDB(name)
    await v3.open()
    try {
      // due_date's v3 backfill-to-null is no longer observable AS null
      // through GtdDB: M10's v4 upgrade deletes the key outright the moment
      // this same Open reaches it, so by the time this loop runs the key is
      // gone, not null. Asserting its absence here pins the FULL v2->v4
      // chain end to end (the v4-specific tests below all start from a real
      // v3 fixture, not from this v2->head path), rather than silently
      // dropping the due_date coverage from this test.
      for (const it of await v3.items.toArray()) {
        const row = it as unknown as Record<string, unknown>
        expect(it.defer_date).toBeNull()
        expect('due_date' in row).toBe(false)
        expect(it.rrule).toBeNull()
        expect(it.series_id).toBeNull()
        expect(it.occurrence_date).toBeNull()
      }
      // projects are NOT touched
      for (const p of await v3.projects.toArray()) {
        expect('defer_date' in p).toBe(false)
        expect('rrule' in p).toBe(false)
      }
    } finally {
      v3.close()
    }
  })

  it('v3UpgradeDoesNotTouchSyncColumns', async () => {
    const name = freshName()
    const v2 = await makeV2(name)
    const items = [
      v2Item({ deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 3 }),
      v2Item({ server_seq: 7 }),
    ]
    await v2.table('items').bulkAdd(items)
    v2.close()

    const v3 = new GtdDB(name)
    await v3.open()
    try {
      for (const before of items) {
        const after = await v3.items.get(before.id as string)
        for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
          expect(after![k]).toEqual(before[k])
        }
      }
    } finally {
      v3.close()
    }
  })

  it('v3UpgradeDoesNotEnqueue', async () => {
    const name = freshName()
    const v2 = await makeV2(name)
    await v2.table('items').bulkAdd([v2Item(), v2Item(), v2Item(), v2Item(), v2Item(), v2Item()])
    const e1 = { kind: 'item', id: 'x1', updated_at: '000000000002-0000-00000000000000AA', attempts: 2, last_error: 'boom' }
    const e2 = { kind: 'project', id: 'x2', updated_at: '000000000003-0000-00000000000000AA', attempts: 0, last_error: null }
    await v2.table('outbox').add(e1)
    await v2.table('outbox').add(e2)
    await v2.table('meta').add({ key: 'hlc', value: '000000000005-0000-00000000000000AA' })
    const before = await v2.table('outbox').orderBy('seq').toArray()
    v2.close()

    const v3 = new GtdDB(name)
    await v3.open()
    try {
      expect(await v3.outbox.orderBy('seq').toArray()).toEqual(before)
      expect((await v3.meta.get('hlc'))!.value).toBe('000000000005-0000-00000000000000AA')
    } finally {
      v3.close()
    }
  })

  it('v3UpgradePreservesUnknownKeys', async () => {
    const name = freshName()
    const v2 = await makeV2(name)
    await v2.table('items').add(v2Item({ id: 'weird', energy: 'low', mystery: 'kept' }))
    v2.close()

    const v3 = new GtdDB(name)
    await v3.open()
    try {
      const row = (await v3.items.get('weird')) as unknown as Record<string, unknown>
      expect(row.energy).toBe('low')
      expect(row.mystery).toBe('kept')
      expect(row.rrule).toBeNull()
    } finally {
      v3.close()
    }
  })

  it('v3CarriesForwardEveryV2Index', async () => {
    await db.items.bulkAdd([
      makeItem({ id: 'a', status: 'next_action', project_id: 'P' }),
      makeItem({ id: 'b', status: 'waiting_for', project_id: 'P' }),
    ])
    await db.item_contexts.bulkAdd([
      makeLink({ id: 'l1', item_id: 'a', context_id: 'ctx1' }),
    ])
    // every v2 compound index still resolves
    expect((await db.items.where('[live+status]').equals([1, 'next_action']).toArray()).map((r) => r.id)).toEqual(['a'])
    expect((await db.items.where('[live+project_id]').equals([1, 'P']).toArray()).map((r) => r.id).sort()).toEqual(['a', 'b'])
    expect((await db.items.where('[live+status+project_id]').equals([1, 'next_action', 'P']).toArray()).map((r) => r.id)).toEqual(['a'])
    expect((await db.item_contexts.where('[live+item_id]').equals([1, 'a']).toArray()).map((r) => r.id)).toEqual(['l1'])
    expect((await db.item_contexts.where('[live+context_id]').equals([1, 'ctx1']).toArray()).map((r) => r.id)).toEqual(['l1'])
    expect((await db.item_contexts.where('[item_id+context_id]').equals(['a', 'ctx1']).toArray()).map((r) => r.id)).toEqual(['l1'])
  })

  it('seriesIdIndexOmitsNonRecurringRows', async () => {
    await db.items.bulkAdd([
      makeItem({ id: 'r1', series_id: 'S1' }),
      makeItem({ id: 'r2', series_id: 'S1' }),
      makeItem({ id: 'r3', series_id: 'S2' }),
      makeItem({ id: 'n1' }),
      makeItem({ id: 'n2' }),
      makeItem({ id: 'n3' }),
      makeItem({ id: 'n4' }),
      makeItem({ id: 'n5' }),
    ])
    expect((await db.items.where('series_id').equals('S1').toArray()).map((r) => r.id).sort()).toEqual(['r1', 'r2'])
    // IndexedDB does not index null: the index holds ONLY the 3 recurring rows.
    const indexed = await db.items.orderBy('series_id').toArray()
    expect(indexed.map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3'])
  })

  it('emptyRowItemHasNoDueDateKey', () => {
    // A freshly-minted item row (the base every LocalOp builds on) must carry
    // the four surviving scheduling columns as explicit null — never absent,
    // never '' — matching the wire contract, and NO due_date key at all: an
    // op against an id not in the mirror builds from this, so forgetting to
    // remove it here would leave the key on newly-created rows even after the
    // v4 upgrade cleaned the existing ones.
    const row = emptyRow('item', 'x') as unknown as Record<string, unknown>
    expect('due_date' in row).toBe(false)
    for (const k of ['defer_date', 'rrule', 'series_id', 'occurrence_date']) {
      expect(k in row).toBe(true)
      expect(row[k]).toBeNull()
    }
    // projects gain none of them.
    const p = emptyRow('project', 'p') as unknown as Record<string, unknown>
    for (const k of ['defer_date', 'rrule', 'series_id', 'occurrence_date']) {
      expect(k in p).toBe(false)
    }
  })

  // W27
  it('emptyRowItemHasTheOccurrenceMinutesKey', () => {
    const row = emptyRow('item', 'x') as unknown as Record<string, unknown>
    expect('occurrence_minutes' in row).toBe(true)
    expect(row.occurrence_minutes).toBeNull()
    const p = emptyRow('project', 'p') as unknown as Record<string, unknown>
    expect('occurrence_minutes' in p).toBe(false)
  })
})

describe('db/schema — v4 upgrade', () => {
  it('v4UpgradeDeletesDueDateFromEveryItemRow', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    await v3.table('items').bulkAdd([
      v3Item({ id: 'a', due_date: '2026-03-09' }),
      v3Item({ id: 'b', due_date: null }),
      v3Item({ id: 'c', due_date: '2026-04-01', occurrence_date: '2026-04-05T09:00' }),
    ])
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      const rows = (await v4.items.toArray()) as unknown as Record<string, unknown>[]
      expect(rows.length).toBe(3)
      for (const it of rows) {
        expect('due_date' in it).toBe(false)
      }
    } finally {
      v4.close()
    }
  })

  it('v4UpgradeLeavesTheSyncColumnsUntouched', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    const items = [
      v3Item({ deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 3 }),
      v3Item({ server_seq: 7, due_date: '2026-03-09' }),
    ]
    const projects = [v1Project({ server_seq: 11 })]
    await v3.table('items').bulkAdd(items)
    await v3.table('projects').bulkAdd(projects)
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      for (const before of items) {
        const after = await v4.items.get(before.id as string)
        for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
          expect(after![k]).toEqual(before[k])
        }
      }
      const p = await v4.projects.get(projects[0].id as string)
      for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
        expect(p![k]).toEqual(projects[0][k])
      }
    } finally {
      v4.close()
    }
  })

  it('v4UpgradeLeavesTheOutboxByteIdentical', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    await v3.table('items').bulkAdd([v3Item(), v3Item({ due_date: '2026-03-09' })])
    const e1 = {
      kind: 'item', id: 'x1',
      updated_at: '000000000002-0000-00000000000000AA', attempts: 2, last_error: 'boom',
    }
    const e2 = {
      kind: 'project', id: 'x2',
      updated_at: '000000000003-0000-00000000000000AA', attempts: 0, last_error: null,
    }
    await v3.table('outbox').add(e1)
    await v3.table('outbox').add(e2)
    const before = await v3.table('outbox').orderBy('seq').toArray()
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      const after = await v4.outbox.orderBy('seq').toArray()
      expect(after).toEqual(before)
    } finally {
      v4.close()
    }
  })

  it('v4UpgradeDoesNotWriteOccurrenceDate', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    await v3.table('items').add(
      v3Item({ id: 'x', due_date: '2026-03-09', occurrence_date: null }),
    )
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      const row = await v4.items.get('x')
      expect(row!.occurrence_date).toBeNull()
    } finally {
      v4.close()
    }
  })

  it('v4UpgradeTouchesProjectsNotAtAll', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    const projects = [v1Project({ server_seq: 21 }), v1Project({ server_seq: 22 })]
    await v3.table('projects').bulkAdd(projects)
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      for (const before of projects) {
        const after = await v4.projects.get(before.id as string)
        expect(after).toEqual({ ...before, note: '' }) // GtdDB also runs v6 (M20)
      }
    } finally {
      v4.close()
    }
  })

  it('v4UpgradeStampsNoHlc', async () => {
    const name = freshName()
    const v3 = await makeV3(name)
    await v3.table('items').bulkAdd([v3Item(), v3Item({ due_date: '2026-03-09' })])
    await v3.table('meta').add({ key: 'hlc', value: '000000000005-0000-00000000000000AA' })
    v3.close()

    const v4 = new GtdDB(name)
    await v4.open()
    try {
      expect((await v4.meta.get('hlc'))!.value).toBe('000000000005-0000-00000000000000AA')
    } finally {
      v4.close()
    }
  })
})

describe('db/schema — v5 upgrade (M17: occurrence_minutes)', () => {
  // W21
  it('v5UpgradeBackfillsOccurrenceMinutesToNull', async () => {
    const name = freshName()
    const v4 = await makeV4(name)
    await v4.table('items').bulkAdd([v4Item({ id: 'a' }), v4Item({ id: 'b' }), v4Item({ id: 'c' })])
    v4.close()

    const v5 = new GtdDB(name)
    await v5.open()
    try {
      const rows = (await v5.items.toArray()) as unknown as Record<string, unknown>[]
      expect(rows.length).toBe(3)
      for (const it of rows) {
        expect('occurrence_minutes' in it).toBe(true)
        expect(it.occurrence_minutes).toBeNull()
      }
    } finally {
      v5.close()
    }
  })

  // W22
  it('v5UpgradeLeavesTheSyncColumnsUntouched', async () => {
    const name = freshName()
    const v4 = await makeV4(name)
    const items = [
      v4Item({ deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 3 }),
      v4Item({ server_seq: 7 }),
    ]
    const projects = [v1Project({ server_seq: 11 })]
    await v4.table('items').bulkAdd(items)
    await v4.table('projects').bulkAdd(projects)
    v4.close()

    const v5 = new GtdDB(name)
    await v5.open()
    try {
      for (const before of items) {
        const after = await v5.items.get(before.id as string)
        for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
          expect(after![k]).toEqual(before[k])
        }
      }
      const p = await v5.projects.get(projects[0].id as string)
      for (const k of ['updated_at', 'created_at', 'deleted_at', 'live', 'server_seq'] as const) {
        expect(p![k]).toEqual(projects[0][k])
      }
    } finally {
      v5.close()
    }
  })

  // W23
  it('v5UpgradeLeavesTheOutboxByteIdentical', async () => {
    const name = freshName()
    const v4 = await makeV4(name)
    await v4.table('items').bulkAdd([v4Item(), v4Item()])
    const e1 = {
      kind: 'item', id: 'x1',
      updated_at: '000000000002-0000-00000000000000AA', attempts: 2, last_error: 'boom',
    }
    const e2 = {
      kind: 'project', id: 'x2',
      updated_at: '000000000003-0000-00000000000000AA', attempts: 0, last_error: null,
    }
    await v4.table('outbox').add(e1)
    await v4.table('outbox').add(e2)
    const before = await v4.table('outbox').orderBy('seq').toArray()
    v4.close()

    const v5 = new GtdDB(name)
    await v5.open()
    try {
      const after = await v5.outbox.orderBy('seq').toArray()
      expect(after).toEqual(before)
    } finally {
      v5.close()
    }
  })

  // W24
  it('v5UpgradeStampsNoHlc', async () => {
    const name = freshName()
    const v4 = await makeV4(name)
    await v4.table('items').bulkAdd([v4Item(), v4Item()])
    await v4.table('meta').add({ key: 'hlc', value: '000000000005-0000-00000000000000AA' })
    v4.close()

    const v5 = new GtdDB(name)
    await v5.open()
    try {
      expect((await v5.meta.get('hlc'))!.value).toBe('000000000005-0000-00000000000000AA')
    } finally {
      v5.close()
    }
  })

  // W25
  it('v5UpgradeTouchesProjectsNotAtAll', async () => {
    const name = freshName()
    const v4 = await makeV4(name)
    const projects = [v1Project({ server_seq: 21 }), v1Project({ server_seq: 22 })]
    await v4.table('projects').bulkAdd(projects)
    v4.close()

    const v5 = new GtdDB(name)
    await v5.open()
    try {
      for (const before of projects) {
        const after = await v5.projects.get(before.id as string)
        // Opening GtdDB also runs v6 (M20), which adds `note` and nothing else.
        expect(after).toEqual({ ...before, note: '' })
      }
    } finally {
      v5.close()
    }
  })

  // W26 — V4_STORES/V5_STORES above are frozen TEST fixtures, not read from
  // schema.ts, so comparing them to each other proves nothing about the real
  // file: it would stay green even if v5's actual `.stores({...})` literal
  // drifted. Extract the real object literal that follows each
  // `this.version(N)` call in the source and compare THOSE, so a stray index
  // added to the real v5 schema fails this test.
  function storesBlockFor(version: number): string {
    const re = new RegExp(`this\\.version\\(${version}\\)\\s*\\.stores\\(\\{([\\s\\S]*?)\\}\\)`)
    const m = schemaSource.match(re)
    if (!m) throw new Error(`no .stores({...}) found for this.version(${version}) in schema.ts`)
    return m[1].replace(/\s+/g, ' ').trim()
  }

  it('v5StoresIsByteIdenticalToV4', () => {
    expect(storesBlockFor(5)).toBe(storesBlockFor(4))
  })

  // M20: v6 adds projects.note — a column, not an index.
  it('v6StoresIsByteIdenticalToV5', () => {
    expect(storesBlockFor(6)).toBe(storesBlockFor(5))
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
    defer_date: null,
    rrule: null,
    series_id: null,
    occurrence_date: null,
    occurrence_minutes: null,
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

// The exact v5 schema, frozen — byte-identical to v4 (M17 added a column, not
// an index). A real v5 install is what the v6 upgrade must open cleanly.
const V5_STORES = V4_STORES

async function makeV5(name: string): Promise<Dexie> {
  const d = new Dexie(name)
  d.version(1).stores(V1_STORES)
  d.version(2).stores(V2_STORES)
  d.version(3).stores(V3_STORES)
  d.version(4).stores(V4_STORES)
  d.version(5).stores(V5_STORES)
  await d.open()
  return d
}

describe('db/schema — v6 upgrade (M20: projects.note)', () => {
  it('schemaV6BackfillsProjectNoteOnly', async () => {
    const name = freshName()
    const v5 = await makeV5(name)
    const projects = [
      v1Project({ server_seq: 31 }),
      v1Project({ deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 32 }),
    ]
    const items = [v4Item({ occurrence_minutes: null })]
    await v5.table('projects').bulkAdd(projects)
    await v5.table('items').bulkAdd(items)
    await v5.table('outbox').add({
      kind: 'project', id: projects[0].id,
      updated_at: '000000000003-0000-00000000000000AA', attempts: 1, last_error: null,
    })
    await v5.table('meta').add({ key: 'hlc', value: '000000000005-0000-00000000000000AA' })
    const outboxBefore = await v5.table('outbox').orderBy('seq').toArray()
    v5.close()

    const v6 = new GtdDB(name)
    await v6.open()
    try {
      for (const before of projects) {
        const after = await v6.projects.get(before.id as string)
        expect(after).toEqual({ ...before, note: '' })
      }
      const it0 = await v6.items.get(items[0].id as string)
      // Opening GtdDB runs every later upgrade too: v8 (M38) adds the pin marker.
      expect(it0).toEqual({ ...items[0], pin_at: null, pinned: false })
      expect(await v6.outbox.orderBy('seq').toArray()).toEqual(outboxBefore)
      expect((await v6.meta.get('hlc'))!.value).toBe('000000000005-0000-00000000000000AA')
    } finally {
      v6.close()
    }
  })
})

// M23: v7 adds one table, project_templates, and no upgrade function.
describe('db/schema — v7 (M23: project_templates)', () => {
  function storesBlock(version: number): string {
    const re = new RegExp(`this\\.version\\(${version}\\)\\s*\\.stores\\(\\{([\\s\\S]*?)\\}\\)`)
    const m = schemaSource.match(re)
    if (!m) throw new Error(`no .stores({...}) for this.version(${version})`)
    return m[1].replace(/\s+/g, ' ').trim()
  }

  it('v7CarriesV6ForwardAndAddsOnlyProjectTemplates', () => {
    const v6 = storesBlock(6).replace(/,$/, '')
    const v7 = storesBlock(7).replace(/,$/, '')
    expect(v7).toBe(`${v6}, project_templates: 'id, live'`)
  })

  it('v7HasNoUpgradeFunction', () => {
    const v7 = schemaSource.slice(schemaSource.indexOf('this.version(7)'))
    const end = v7.indexOf('this.version(8)')
    expect(v7.slice(0, end)).not.toContain('.upgrade(')
  })

  it('v7OpenLeavesEveryExistingRowAndTheOutboxAlone', async () => {
    const name = freshName()
    const v6 = new Dexie(name)
    v6.version(1).stores(V1_STORES)
    v6.version(2).stores(V2_STORES)
    v6.version(3).stores(V3_STORES)
    v6.version(4).stores(V4_STORES)
    v6.version(5).stores(V5_STORES)
    v6.version(6).stores(V5_STORES) // v6's stores are byte-identical to v5's
    await v6.open()
    const project: Record<string, unknown> = { ...v1Project({ server_seq: 41 }), note: 'n' }
    await v6.table('projects').add(project)
    await v6.table('outbox').add({
      kind: 'project', id: project.id,
      updated_at: '000000000003-0000-00000000000000AA', attempts: 0, last_error: null,
    })
    const outboxBefore = await v6.table('outbox').orderBy('seq').toArray()
    v6.close()

    const v7 = new GtdDB(name)
    await v7.open()
    try {
      expect(await v7.projects.get(project.id as string)).toEqual(project)
      expect(await v7.outbox.orderBy('seq').toArray()).toEqual(outboxBefore)
      expect(await v7.project_templates.count()).toBe(0)
    } finally {
      v7.close()
    }
  })

  it('emptyRowForATemplateHasEveryWireKey', () => {
    expect(emptyRow('project_template', 't')).toEqual({
      id: 't', name: '', outcome: '', note: '', actions: [],
      created_at: '', updated_at: '', deleted_at: null, server_seq: 0, live: 1,
    })
  })
})

// M38: v8 adds a pin_at index on items and backfills the pin marker.
describe('db/schema — v8 (M38: the pin marker)', () => {
  function storesBlock(version: number): string {
    const re = new RegExp(`this\\.version\\(${version}\\)\\s*\\.stores\\(\\{([\\s\\S]*?)\\}\\)`)
    const m = schemaSource.match(re)
    if (!m) throw new Error(`no .stores({...}) for this.version(${version})`)
    return m[1].replace(/\s+/g, ' ').trim()
  }

  it('v8CarriesV7ForwardAndAddsOnlyThePinAtIndex', () => {
    expect(storesBlock(8)).toBe(
      storesBlock(7).replace("series_id',", "series_id, pin_at',"),
    )
  })

  it('v8UpgradeBackfillsThePinMarkerWithoutTouchingOutbox', async () => {
    const name = freshName()
    const v7 = new Dexie(name)
    v7.version(1).stores(V1_STORES)
    v7.version(2).stores(V2_STORES)
    v7.version(3).stores(V3_STORES)
    v7.version(4).stores(V4_STORES)
    v7.version(5).stores(V5_STORES)
    v7.version(6).stores(V5_STORES)
    v7.version(7).stores({ ...V5_STORES, project_templates: 'id, live' })
    await v7.open()
    const items = [
      makeItem({ id: 'a', status: 'next_action', server_seq: 51 }),
      makeItem({ id: 'b', deleted_at: '000000000009-0000-00000000000000AA', live: 0, server_seq: 52 }),
    ]
    for (const r of items) {
      delete (r as unknown as Record<string, unknown>).pin_at
      delete (r as unknown as Record<string, unknown>).pinned
    }
    const project: Record<string, unknown> = { ...v1Project({ server_seq: 53 }), note: '' }
    await v7.table('items').bulkAdd(items)
    await v7.table('projects').add(project)
    await v7.table('outbox').add({
      kind: 'item', id: 'a',
      updated_at: '000000000003-0000-00000000000000AA', attempts: 2, last_error: 'x',
    })
    await v7.table('meta').add({ key: 'hlc', value: '000000000005-0000-00000000000000AA' })
    const outboxBefore = await v7.table('outbox').orderBy('seq').toArray()
    v7.close()

    const v8 = new GtdDB(name)
    await v8.open()
    try {
      for (const before of items) {
        expect(await v8.items.get(before.id)).toEqual({ ...before, pin_at: null, pinned: false })
      }
      expect(await v8.projects.get(project.id as string)).toEqual(project)
      expect(await v8.outbox.orderBy('seq').toArray()).toEqual(outboxBefore)
      expect((await v8.meta.get('hlc'))!.value).toBe('000000000005-0000-00000000000000AA')
      // IndexedDB does not index null: the index holds only stamped rows.
      expect(await v8.items.orderBy('pin_at').count()).toBe(0)
      await v8.items.update('a', { pin_at: '000000000006-0000-00000000000000AA', pinned: true })
      expect((await v8.items.orderBy('pin_at').toArray()).map((r) => r.id)).toEqual(['a'])
    } finally {
      v8.close()
    }
  })

  it('emptyRowForAnItemCarriesAnEmptyPinMarker', () => {
    const r = emptyRow('item', 'i') as ItemRow
    expect([r.pin_at, r.pinned]).toEqual([null, false])
  })
})
