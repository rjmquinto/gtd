import { describe, expect, it } from 'vitest'
import { db } from '../db/schema'
import { getMeta, setMeta } from '../db/meta'
import { writeFirstBlock } from '../db/mutate'
import { syncOnce } from './loop'
import { echoApplied, installFetch, jsonResponse, pullPage, signIn } from '../test/helpers'
import type { WireBlock } from './types'

const remoteBlock = (id: string, text: string, ua: string): WireBlock => ({
  id, page_id: 'daily-2026-11-24', parent_id: null, sort_key: 'W', text, collapsed: 0,
  created_at: ua, updated_at: ua, deleted_at: null, server_seq: 7,
})

describe('sync', () => {
  it('syncPushesThenPullsAndAdoptsRemoteRows', async () => {
    await signIn()
    const id = await writeFirstBlock('2026-11-24', 'mine')
    const ua = '019B76DAA800-0000-00000000000000BB'
    const log = installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!, 1)),
      GET: () => jsonResponse(pullPage([{ kind: 'block', row: remoteBlock('remote-1', 'from the phone', ua) }], 7)),
    })
    expect(await syncOnce()).toBe('ok')
    expect(log.map((l) => l.method)).toEqual(['POST', 'GET'])
    expect(log[0].body!.changes.map((c) => c.kind).sort()).toEqual(['block', 'page'])
    expect(log[0].body!.changes.every((c) => !('live' in c.row) && !('refs' in c.row))).toBe(true)
    expect(await db.outbox.count()).toBe(0)
    expect((await db.blocks.get(id))!.server_seq).toBeGreaterThan(0)
    expect((await db.blocks.get('remote-1'))!.text).toBe('from the phone')
    expect(await getMeta<number>('cursor')).toBe(7)
  })

  it('resetPullReenqueuesLocallyNewerRows', async () => {
    await signIn()
    const id = await writeFirstBlock('2026-11-24', 'after the backup')
    await db.outbox.clear() // it had synced before the server was restored
    await setMeta('cursor', 50)
    const local = (await db.blocks.get(id))!
    const older = { ...remoteBlock(id, 'from the backup', '000000000001-0000-00000000000000BB') }
    let gets = 0
    installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!, 1)),
      GET: () => {
        gets++
        return gets === 1
          ? jsonResponse(pullPage([], 0, { reset: true, has_more: true }))
          : jsonResponse(pullPage([{ kind: 'block', row: older }], 3))
      },
    })
    await syncOnce()
    expect((await db.blocks.get(id))!.text).toBe('after the backup')
    const entry = await db.outbox.where('[kind+id]').equals(['block', id]).first()
    expect(entry?.updated_at).toBe(local.updated_at) // re-enqueued, never re-stamped
  })

  it('signed-out server answer stops sync and flips auth_state', async () => {
    await signIn()
    await writeFirstBlock('2026-11-24', 'x')
    installFetch({ POST: () => new Response('{}', { status: 401 }) })
    expect(await syncOnce()).toBe('signed_out')
    expect(await getMeta('auth_state')).toBe('signed_out')
  })
})
