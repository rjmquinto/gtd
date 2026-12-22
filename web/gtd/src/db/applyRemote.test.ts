// M23: the pull path learns a fifth kind, and from now on skips a kind it
// does not know instead of throwing (a throw would roll back the page and
// stall the cursor forever on a newer server).
import { describe, expect, it } from 'vitest'
import { applyPage } from './applyRemote'
import { db } from './schema'
import { getMeta } from './meta'
import type { ChangeEnvelope, Kind, WireProjectTemplate } from '../sync/types'
import { seedItem } from '../test/seed'
import { wireItem } from '../test/helpers'

const H = '000000000010-0000-00000000000000BB'

function template(over: Partial<WireProjectTemplate> = {}): WireProjectTemplate {
  return {
    id: 't1',
    name: 'Work reimbursement',
    outcome: '',
    note: '',
    actions: [{ title: 'Scan receipts', status: 'next_action', delegated_to: '', context_ids: [] }],
    created_at: H,
    updated_at: H,
    deleted_at: null,
    server_seq: 7,
    ...over,
  }
}

describe('db/applyRemote — M23', () => {
  it('pulledTemplateIsMirroredWithLive', async () => {
    await applyPage([{ kind: 'project_template', row: template() }], 7)
    const row = await db.project_templates.get('t1')
    expect(row).toEqual({ ...template(), live: 1 })
    expect(await getMeta('cursor')).toBe(7)
  })

  it('pulledTemplateTombstoneIsKeptNotDeleted', async () => {
    await applyPage([{ kind: 'project_template', row: template({ deleted_at: H }) }], 7)
    expect((await db.project_templates.get('t1'))!.live).toBe(0)
  })

  it('unknownKindIsSkippedAndThePageStillCommits', async () => {
    const future = {
      kind: 'checklist' as unknown as Kind,
      row: { id: 'z', created_at: H, updated_at: H, deleted_at: null, server_seq: 8 },
    } as unknown as ChangeEnvelope
    await applyPage([future, { kind: 'project_template', row: template() }], 8)
    expect(await getMeta('cursor')).toBe(8)
    expect(await db.project_templates.count()).toBe(1)
  })
})

// M38: an item's pin marker merges as a register apart from the row's LWW —
// the greater pin_at wins, null is the lowest, and a missing key is null.
describe('db/applyRemote — M38 pin marker', () => {
  const P1 = '000000000001-0000-00000000000000BB'
  const P2 = '000000000002-0000-00000000000000BB'
  const OLD = '000000000005-0000-00000000000000BB'
  const NEW = '000000000020-0000-00000000000000BB'

  it('aPulledRowNeverLowersTheLocalPinMarker', async () => {
    await seedItem({ id: 'a', status: 'next_action', updated_at: OLD, pin_at: P2, pinned: false })
    // A newer remote row edited on a device that still held the older pin.
    await applyPage([{ kind: 'item', row: wireItem({ id: 'a', title: 'renamed', updated_at: NEW, pin_at: P1, pinned: true }) }], 9)
    const row = (await db.items.get('a'))!
    expect([row.title, row.updated_at, row.pin_at, row.pinned]).toEqual(['renamed', NEW, P2, false])
    // A row from an older server or client with no pin keys at all.
    const keyless = wireItem({ id: 'a', title: 'again', updated_at: '000000000030-0000-00000000000000BB' }) as unknown as Record<string, unknown>
    delete keyless.pin_at
    delete keyless.pinned
    await applyPage([{ kind: 'item', row: keyless } as unknown as ChangeEnvelope], 10)
    const after = (await db.items.get('a'))!
    expect([after.title, after.pin_at, after.pinned]).toEqual(['again', P2, false])
  })

  it('aNewerRemoteMarkerLandsOnAStrictlyNewerLocalRow', async () => {
    await seedItem({ id: 'a', status: 'next_action', title: 'mine', updated_at: NEW })
    await db.outbox.add({ kind: 'item', id: 'a', updated_at: NEW, attempts: 0, last_error: null })
    await applyPage([{ kind: 'item', row: wireItem({ id: 'a', title: 'theirs', updated_at: OLD, pin_at: P1, pinned: true }) }], 9)
    const row = (await db.items.get('a'))!
    expect([row.title, row.updated_at, row.pin_at, row.pinned]).toEqual(['mine', NEW, P1, true])
    expect((await db.outbox.toArray()).map((e) => [e.id, e.updated_at])).toEqual([['a', NEW]])
  })

  it('anUnpushedNewerLocalMarkerKeepsItsOutboxEntry', async () => {
    await seedItem({ id: 'a', status: 'next_action', updated_at: OLD, pin_at: OLD, pinned: true })
    await db.outbox.add({ kind: 'item', id: 'a', updated_at: OLD, attempts: 0, last_error: null })
    await applyPage([{ kind: 'item', row: wireItem({ id: 'a', title: 'theirs', updated_at: NEW }) }], 9)
    const row = (await db.items.get('a'))!
    expect([row.title, row.pin_at, row.pinned]).toEqual(['theirs', OLD, true])
    // Re-pointed at the adopted row, so the marker still pushes.
    expect((await db.outbox.toArray()).map((e) => [e.id, e.updated_at])).toEqual([['a', NEW]])
  })
})
