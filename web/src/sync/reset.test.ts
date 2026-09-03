// Restore recovery (design §2 / §10.4). After a `gtdd backup` snapshot is
// restored the server rewinds server_seq; an ahead client gets reset:true and
// re-pulls the OLDER version of every row it wrote after the snapshot. Those
// outbox entries were already cleared, so the reset pull runs in re-enqueue
// mode: a strictly-newer local row (or tombstone) is pushed back AT ITS
// EXISTING updated_at — never re-stamped, which would be last-syncer-wins.

import { describe, expect, it, vi } from 'vitest'
import { db, emptyRow, tableFor } from '../db/schema'
import { getMeta, setMeta } from '../db/meta'
import { deleteItem, mutate } from '../db/mutate'
import { applyPage } from '../db/applyRemote'
import { syncOnce } from './loop'
import { Clock, HLC, parseHLC } from './hlc'
import {
  emptyPull,
  installFetch,
  jsonResponse,
  pullPage,
  serverHlc,
  signIn,
  wireItem,
} from '../test/helpers'
import type { ChangeEnvelope, GetSyncResponse, Kind } from './types'

function older(h: string, ms = 60_000): string {
  const p = parseHLC(h)
  return new HLC(p.physical - ms, p.logical, p.node).toString()
}
function newer(h: string, ms = 60_000): string {
  const p = parseHLC(h)
  return new HLC(p.physical + ms, p.logical, p.node).toString()
}

// resetResponse — the GET body a restored server returns to an ahead client.
function resetResponse(): GetSyncResponse {
  return {
    changes: [],
    cursor: 0,
    has_more: true,
    reset: true,
    server_hlc: serverHlc(),
  }
}

// seedLocalItem writes a row the normal way (fresh HLC, meta.hlc, outbox entry)
// then clears the outbox — the post-snapshot state: the row was written, pushed,
// and its outbox entry cleared before the restore rewound the cursor.
async function seedLocalItem(title = 'local'): Promise<{ id: string; B: string }> {
  const id = await mutate('item', { title })
  const B = (await db.items.get(id))!.updated_at
  await db.outbox.clear()
  return { id, B }
}

async function seedNewerRow(kind: Kind, id: string, hlc: string): Promise<void> {
  await tableFor(kind).put({ ...emptyRow(kind, id), updated_at: hlc, created_at: hlc })
}

describe('reset.test.ts / applyRemote re-enqueue mode', () => {
  it('resetPullReEnqueuesALocallyNewerRow', async () => {
    const { id, B } = await seedLocalItem()
    const before = await db.items.get(id)
    const hlcBefore = await getMeta('hlc')

    await applyPage(
      [
        {
          kind: 'item',
          row: wireItem({ id, title: 'restored', updated_at: older(B), created_at: older(B) }),
        },
      ],
      5,
      { reenqueueLocalWins: true },
    )

    expect(await db.items.get(id)).toEqual(before) // mirror row byte-identical
    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].updated_at).toBe(B) // existing HLC, not re-stamped
    expect(await getMeta('hlc')).toBe(hlcBefore) // meta.hlc unmoved
  })

  it('normalPullStillNeverEnqueues', async () => {
    const { id, B } = await seedLocalItem()
    const before = await db.items.get(id)

    await applyPage(
      [{ kind: 'item', row: wireItem({ id, title: 'restored', updated_at: older(B) }) }],
      5,
    )

    expect(await db.items.get(id)).toEqual(before)
    expect(await db.outbox.count()).toBe(0)
  })

  it('resetPullAdoptsAnOlderLocalRowWithoutEnqueueing', async () => {
    const { id, B } = await seedLocalItem()
    const remoteHlc = newer(B)

    await applyPage(
      [
        {
          kind: 'item',
          row: wireItem({ id, title: 'restored', updated_at: remoteHlc, server_seq: 99 }),
        },
      ],
      5,
      { reenqueueLocalWins: true },
    )

    const row = await db.items.get(id)
    expect(row!.updated_at).toBe(remoteHlc) // adopted verbatim, no re-stamp
    expect(row!.title).toBe('restored')
    expect(row!.server_seq).toBe(99)
    expect(await db.outbox.count()).toBe(0)
  })

  it('resetPullAdoptsAnEqualRowWithoutEnqueueing', async () => {
    const { id, B } = await seedLocalItem()

    await applyPage(
      [{ kind: 'item', row: wireItem({ id, title: 'local', updated_at: B, server_seq: 12 }) }],
      5,
      { reenqueueLocalWins: true },
    )

    const row = await db.items.get(id)
    expect(row!.updated_at).toBe(B)
    expect(row!.server_seq).toBe(12) // equal HLC => adopt; duplicate is not a conflict
    expect(await db.outbox.count()).toBe(0)
  })

  it('resetReEnqueuesALocalTombstoneThatBeatsALiveServerRow', async () => {
    const id = await mutate('item', { title: 'doomed' })
    await deleteItem(id)
    const tomb = await db.items.get(id)
    expect(tomb!.live).toBe(0)
    const B = tomb!.updated_at
    const deletedAt = tomb!.deleted_at
    await db.outbox.clear()

    await applyPage(
      [
        {
          kind: 'item',
          row: wireItem({ id, title: 'doomed', updated_at: older(B), deleted_at: null }),
        },
      ],
      5,
      { reenqueueLocalWins: true },
    )

    const row = await db.items.get(id)
    expect(row!.live).toBe(0) // deletion not resurrected
    expect(row!.deleted_at).toBe(deletedAt)
    const entries = await db.outbox.where('[kind+id]').equals(['item', id]).toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].updated_at).toBe(B)
  })

  it('resetReEnqueuesAcrossEveryKind', async () => {
    const B = new HLC(Date.now(), 3, 'AAAAAAAAAAAAAAAA').toString()
    const A = older(B)
    await seedNewerRow('item', 'i1', B)
    await seedNewerRow('project', 'p1', B)
    await seedNewerRow('context', 'c1', B)
    await seedNewerRow('item_context', 'l1', B)

    await applyPage(
      [
        { kind: 'item', row: { ...emptyRow('item', 'i1'), updated_at: A } },
        { kind: 'project', row: { ...emptyRow('project', 'p1'), updated_at: A } },
        { kind: 'context', row: { ...emptyRow('context', 'c1'), updated_at: A } },
        { kind: 'item_context', row: { ...emptyRow('item_context', 'l1'), updated_at: A } },
      ],
      5,
      { reenqueueLocalWins: true },
    )

    const entries = await db.outbox.toArray()
    expect(entries.map((e) => `${e.kind} ${e.id}`).sort()).toEqual([
      'context c1',
      'item i1',
      'item_context l1',
      'project p1',
    ])
  })

  it('resetReEnqueueDoesNotMintAnHLC', async () => {
    const nowSpy = vi.spyOn(Clock.prototype, 'now')
    const a = await seedLocalItem('a')
    const b = await seedLocalItem('b')
    nowSpy.mockClear()
    const hlcBefore = await getMeta('hlc')

    await applyPage(
      [
        { kind: 'item', row: wireItem({ id: a.id, updated_at: older(a.B) }) },
        { kind: 'item', row: wireItem({ id: b.id, updated_at: older(b.B) }) },
      ],
      9,
      { reenqueueLocalWins: true },
    )

    expect(nowSpy).not.toHaveBeenCalled()
    expect(await getMeta('hlc')).toBe(hlcBefore)
    for (const r of [a, b]) {
      const entry = await db.outbox.where('[kind+id]').equals(['item', r.id]).first()
      const mirror = await db.items.get(r.id)
      expect(entry!.updated_at).toBe(mirror!.updated_at)
      expect(mirror!.updated_at).toBe(r.B)
    }
  })

  it('pageFailureDuringResetLeavesFlagAndCursorUnchanged', async () => {
    await signIn()
    await setMeta('reset_pending', true)
    await setMeta('cursor', 0)

    const changes: ChangeEnvelope[] = Array.from({ length: 4 }, (_, i) => ({
      kind: 'item' as const,
      row: wireItem({ title: `r${i}` }),
    }))
    const realPut = db.items.put.bind(db.items)
    let n = 0
    vi.spyOn(db.items, 'put').mockImplementation(((row: never, key?: never) => {
      n += 1
      if (n === 2) return Promise.reject(new Error('boom'))
      return realPut(row, key)
    }) as typeof db.items.put)

    installFetch({ GET: () => jsonResponse(pullPage(changes, 999, false)) })

    await syncOnce()

    expect(await db.items.count()).toBe(0)
    expect(await getMeta('cursor')).toBe(0)
    expect(await getMeta('reset_pending')).toBe(true)
  })
})

describe('reset.test.ts / the reset_pending flag through the loop', () => {
  it('resetFlagAndCursorZeroAreBothSetOnAResetResponse', async () => {
    await signIn()
    await setMeta('cursor', 50)
    installFetch({
      GET: (_l, since) =>
        since === 50
          ? jsonResponse(resetResponse())
          : jsonResponse({ error: 'boom' }, 500), // fail the re-pull; flag stays observable
    })

    await syncOnce()

    expect(await getMeta('cursor')).toBe(0)
    expect(await getMeta('reset_pending')).toBe(true)
  })

  it('resetFlagSurvivesPagesAndClearsOnTheLastPage', async () => {
    await signIn()
    await setMeta('cursor', 50)
    const x = await seedLocalItem('x')
    const y = await seedLocalItem('y')

    installFetch({
      GET: async (_l, since) => {
        if (since === 50) return jsonResponse(resetResponse())
        if (since === 0) {
          return jsonResponse(
            pullPage(
              [{ kind: 'item', row: wireItem({ id: x.id, updated_at: older(x.B) }) }],
              1,
              true,
            ),
          )
        }
        if (since === 1) {
          expect(await getMeta('reset_pending')).toBe(true) // still armed after page 1
          return jsonResponse(
            pullPage(
              [{ kind: 'item', row: wireItem({ id: y.id, updated_at: older(y.B) }) }],
              2,
              false,
            ),
          )
        }
        throw new Error('unexpected since ' + since)
      },
    })

    await syncOnce()

    expect(await getMeta('reset_pending')).toBeUndefined() // cleared on the last page
    expect(await db.outbox.where('[kind+id]').equals(['item', x.id]).count()).toBe(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', y.id]).count()).toBe(1)
  })

  it('resetPendingSurvivesATabDeathMidReset', async () => {
    await signIn()
    await setMeta('reset_pending', true) // armed by a previous, interrupted run
    await setMeta('cursor', 0)
    const x = await seedLocalItem('x')

    installFetch({
      GET: () =>
        jsonResponse(
          pullPage(
            [{ kind: 'item', row: wireItem({ id: x.id, updated_at: older(x.B) }) }],
            7,
            false,
          ),
        ),
    })

    await syncOnce()

    const entry = await db.outbox.where('[kind+id]').equals(['item', x.id]).first()
    expect(entry!.updated_at).toBe(x.B) // page applied in re-enqueue mode
    expect(await getMeta('reset_pending')).toBeUndefined() // cleared on has_more === false
  })

  it('resetReEnqueueConvergesInOneCycle', async () => {
    await signIn()
    await setMeta('cursor', 50)
    const a = await seedLocalItem('a')
    const b = await seedLocalItem('b')
    // c is a post-snapshot local DELETION: the restored server still has it live.
    const cId = await mutate('item', { title: 'c' })
    await deleteItem(cId)
    const cB = (await db.items.get(cId))!.updated_at
    await db.outbox.clear()

    const nowSpy = vi.spyOn(Clock.prototype, 'now')
    nowSpy.mockClear()
    const before = await db.items.toArray()

    let phase: 'reset' | 'push' = 'reset'
    installFetch({
      POST: (l) => {
        // Server accepts the re-enqueued rows and echoes them unchanged, so
        // compare-and-clear adopts an identical row.
        const req = JSON.parse(l.body!) as { changes: ChangeEnvelope[] }
        return jsonResponse({
          applied: req.changes.map((c) => ({ kind: c.kind, row: c.row })),
          rejected: [],
          server_hlc: serverHlc(),
        })
      },
      GET: (_l, since) => {
        if (phase === 'reset') {
          if (since === 50) return jsonResponse(resetResponse())
          return jsonResponse(
            pullPage(
              [
                { kind: 'item', row: wireItem({ id: a.id, updated_at: older(a.B) }) },
                { kind: 'item', row: wireItem({ id: b.id, updated_at: older(b.B) }) },
                // the restored server's LIVE version of the deleted row
                {
                  kind: 'item',
                  row: wireItem({ id: cId, updated_at: older(cB), deleted_at: null }),
                },
              ],
              3,
              false,
            ),
          )
        }
        return jsonResponse(emptyPull(3))
      },
    })

    await syncOnce() // cycle 1: push (empty) -> reset pull -> 3 re-enqueued
    expect(await db.outbox.count()).toBe(3)

    phase = 'push'
    await syncOnce() // cycle 2: push the 3 -> server applies -> entries clear

    expect(await db.outbox.count()).toBe(0)
    expect(await db.items.toArray()).toEqual(before) // mirror byte-identical
    expect((await db.items.get(cId))!.live).toBe(0) // deletion not resurrected
    expect(nowSpy).not.toHaveBeenCalled() // no fresh HLC minted for any row
  })
})
