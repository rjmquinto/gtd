import { afterEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { getMeta, setMeta } from '../db/meta'
import { mutate } from '../db/mutate'
import { applyPage } from '../db/applyRemote'
import { syncOnce, syncSoon } from './loop'
import { HLC, parseHLC } from './hlc'
import {
  echoApplied,
  emptyPull,
  installFetch,
  jsonResponse,
  pullPage,
  serverHlc,
  signIn,
  wireItem,
} from '../test/helpers'
import type { ChangeEnvelope } from './types'

function paths(log: { method: string; url: string }[]): string[] {
  return log.map((l) => {
    const u = new URL(l.url, 'http://x')
    return `${l.method} ${u.pathname}${u.search}`
  })
}
function sinces(log: { method: string; url: string }[]): number[] {
  return log
    .filter((l) => l.method === 'GET')
    .map((l) => Number(new URL(l.url, 'http://x').searchParams.get('since')))
}

describe('E8 loop.test.ts / push then pull then clear', () => {
  it('POSTs the batch, then GETs since=0, then clears and adopts server_seq', async () => {
    await signIn()
    const id1 = await mutate('item', { title: 'one' })
    const id2 = await mutate('item', { title: 'two' })

    const log = installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!, 1000)),
      GET: () => jsonResponse(emptyPull(0)),
    })

    const res = await syncOnce()
    expect(res).toBe('ok')
    expect(paths(log)).toEqual(['POST /api/sync', 'GET /api/sync?since=0'])

    const body = JSON.parse(log[0].body!) as { changes: ChangeEnvelope[] }
    expect(body.changes).toHaveLength(2)
    for (const ch of body.changes) {
      expect(ch.kind).toBe('item')
      expect(ch.row).not.toHaveProperty('live')
      expect(new Set(Object.keys(ch.row))).toEqual(
        new Set([
          'id', 'title', 'note', 'status', 'project_id', 'completed_at',
          'created_at', 'updated_at', 'deleted_at', 'server_seq',
          'delegated_to', 'sort_key', 'source_item_id',
          'defer_date', 'rrule', 'series_id', 'occurrence_date', 'occurrence_minutes',
          'pin_at', 'pinned',
        ]),
      )
    }

    expect(await db.outbox.count()).toBe(0)
    const r1 = await db.items.get(id1)
    const r2 = await db.items.get(id2)
    expect([r1!.server_seq, r2!.server_seq].sort()).toEqual([1000, 1001])
  })

  it('a newer local edit made during the in-flight push is not clobbered', async () => {
    await signIn()
    const id = await mutate('item', { title: 'v1' })
    const v1 = await db.items.get(id)

    installFetch({
      POST: async (l) => {
        await mutate('item', { id, title: 'v2' }) // user edits mid-flight
        const pushed = (JSON.parse(l.body!) as { changes: ChangeEnvelope[] }).changes[0].row
        return jsonResponse({
          applied: [{ kind: 'item', row: { ...pushed, server_seq: 500 } }],
          rejected: [],
          server_hlc: serverHlc(),
        })
      },
      GET: () => jsonResponse(emptyPull(0)),
    })

    await syncOnce()

    const row = await db.items.get(id)
    expect(row!.title).toBe('v2')
    expect(row!.updated_at).not.toBe(v1!.updated_at)
    expect(row!.server_seq).toBe(0) // server's stale row was NOT adopted

    const entry = await db.outbox.where('[kind+id]').equals(['item', id]).first()
    expect(entry).toBeDefined()
    expect(entry!.updated_at).toBe(row!.updated_at)
  })
})

describe('E9 loop.test.ts / pull does not clobber a newer local edit', () => {
  async function seedLocal() {
    const id = await mutate('item', { title: 'local' })
    const row = await db.items.get(id)
    return { id, h2: row!.updated_at }
  }

  it('(a) older remote: mirror unchanged, outbox entry retained', async () => {
    const { id, h2 } = await seedLocal()
    const p = parseHLC(h2)
    const h1 = new HLC(p.physical - 5000, 0, p.node).toString()

    await applyPage([{ kind: 'item', row: wireItem({ id, title: 'remote', updated_at: h1 }) }], 10)

    const row = await db.items.get(id)
    expect(row!.updated_at).toBe(h2)
    expect(row!.title).toBe('local')
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)
  })

  it('(b) newer remote: mirror adopts it and the outbox entry is deleted', async () => {
    const { id, h2 } = await seedLocal()
    const p = parseHLC(h2)
    const h3 = new HLC(p.physical + 5000, 0, p.node).toString()

    await applyPage(
      [{ kind: 'item', row: wireItem({ id, title: 'remote', updated_at: h3, server_seq: 42 }) }],
      10,
    )

    const row = await db.items.get(id)
    expect(row!.updated_at).toBe(h3)
    expect(row!.title).toBe('remote')
    expect(row!.server_seq).toBe(42)
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(0)
  })

  it('(c) equal remote: outbox entry deleted, row still at h2', async () => {
    const { id, h2 } = await seedLocal()

    await applyPage(
      [{ kind: 'item', row: wireItem({ id, title: 'local', updated_at: h2, server_seq: 9 }) }],
      10,
    )

    const row = await db.items.get(id)
    expect(row!.updated_at).toBe(h2)
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(0)
  })
})

describe('E10 loop.test.ts / pull never enqueues', () => {
  it('applies 10 pulled rows and leaves the outbox empty', async () => {
    await signIn()
    const changes: ChangeEnvelope[] = Array.from({ length: 10 }, (_, i) => ({
      kind: 'item',
      row: wireItem({ title: `r${i}` }),
    }))
    installFetch({ GET: () => jsonResponse(pullPage(changes, 100)) })

    await syncOnce()

    expect(await db.outbox.count()).toBe(0)
    expect(await db.items.count()).toBe(10)
  })
})

describe('E11 loop.test.ts / cursor and rows advance in one transaction', () => {
  it('a mid-page failure rolls back every row and leaves the cursor untouched', async () => {
    const changes: ChangeEnvelope[] = Array.from({ length: 10 }, (_, i) => ({
      kind: 'item',
      row: wireItem({ title: `r${i}` }),
    }))
    const realPut = db.items.put.bind(db.items)
    let n = 0
    vi.spyOn(db.items, 'put').mockImplementation(((row: never, key?: never) => {
      n += 1
      if (n === 5) return Promise.reject(new Error('boom'))
      return realPut(row, key)
    }) as typeof db.items.put)

    await expect(applyPage(changes, 999)).rejects.toThrow()

    expect(await db.items.count()).toBe(0)
    expect(await getMeta('cursor')).toBeUndefined()
  })
})

describe('E12 loop.test.ts / follows has_more', () => {
  it('pages twice with the right since and lands every row', async () => {
    await signIn()
    const page1: ChangeEnvelope[] = Array.from({ length: 5 }, (_, i) => ({
      kind: 'item', row: wireItem({ title: `a${i}` }),
    }))
    const page2: ChangeEnvelope[] = Array.from({ length: 5 }, (_, i) => ({
      kind: 'item', row: wireItem({ title: `b${i}` }),
    }))
    const log = installFetch({
      GET: (_l, since) => {
        if (since === 0) return jsonResponse(pullPage(page1, 5, true))
        if (since === 5) return jsonResponse(pullPage(page2, 10, false))
        throw new Error(`unexpected since ${since}`)
      },
    })

    await syncOnce()

    expect(await db.items.count()).toBe(10)
    expect(await getMeta('cursor')).toBe(10)
    expect(sinces(log)).toEqual([0, 5])
  })
})

describe('E13 loop.test.ts / handles reset', () => {
  it('resets the cursor to 0 and re-pulls from the start', async () => {
    await signIn()
    await setMeta('cursor', 50)
    const fresh: ChangeEnvelope[] = [{ kind: 'item', row: wireItem({ title: 'fresh' }) }]
    const log = installFetch({
      GET: (_l, since) => {
        if (since === 50) {
          return jsonResponse({
            changes: [], cursor: 0, has_more: true, reset: true, server_hlc: serverHlc(),
          })
        }
        return jsonResponse(pullPage(fresh, 7, false))
      },
    })

    await syncOnce()

    expect(sinces(log)).toEqual([50, 0])
    expect(await getMeta('cursor')).toBe(7)
    expect(await db.items.count()).toBe(1)
  })
})

describe('E14 loop.test.ts / stale rejection adopts and clears', () => {
  it('adopts the server row, clears the entry, and never re-stamps', async () => {
    await signIn()
    const id = await mutate('item', { title: 'mine' })
    const local = await db.items.get(id)
    const p = parseHLC(local!.updated_at)
    const hServer = new HLC(p.physical + 10_000, 3, p.node).toString()
    const serverRow = wireItem({ id, title: 'theirs', updated_at: hServer, server_seq: 77 })

    installFetch({
      POST: () =>
        jsonResponse({
          applied: [],
          rejected: [{ kind: 'item', id, reason: 'stale', row: serverRow }],
          server_hlc: serverHlc(),
        }),
      GET: () => jsonResponse(emptyPull(0)),
    })

    await syncOnce()

    const row = await db.items.get(id)
    expect(row!.title).toBe('theirs')
    expect(row!.updated_at).toBe(hServer)
    expect(row!.server_seq).toBe(77)
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('E15 loop.test.ts / missing_parent keeps the entry', () => {
  it('keeps the entry with attempts=1 and retries next cycle', async () => {
    await signIn()
    const id = await mutate('item', { title: 'orphan' })
    const log = installFetch({
      POST: () =>
        jsonResponse({
          applied: [],
          rejected: [{ kind: 'item', id, reason: 'missing_parent', row: null }],
          server_hlc: serverHlc(),
        }),
      GET: () => jsonResponse(emptyPull(0)),
    })

    await syncOnce()

    const entry = await db.outbox.where('[kind+id]').equals(['item', id]).first()
    expect(entry).toBeDefined()
    expect(entry!.attempts).toBe(1)
    expect(entry!.last_error).toBe('missing_parent')

    const posts1 = log.filter((l) => l.method === 'POST').length
    await syncOnce()
    const posts2 = log.filter((l) => l.method === 'POST').length
    expect(posts2).toBe(posts1 + 1)
  })
})

describe('E16 loop.test.ts / clock_drift blocks pushes only', () => {
  it('blocks the push phase, keeps pulling, and unblocks when the server catches up', async () => {
    const { initClock, getClock } = await import('../db/meta')
    await initClock(() => Date.now() + 24 * 60 * 60 * 1000) // 24h-fast device

    await signIn()
    const id = await mutate('item', { title: 'fast' })

    let phase: 'drift' | 'recovered' = 'drift'
    const log = installFetch({
      POST: (l) =>
        phase === 'drift'
          ? jsonResponse({
              applied: [],
              rejected: [{ kind: 'item', id, reason: 'clock_drift', row: null }],
              server_hlc: serverHlc(),
            })
          : jsonResponse(echoApplied(l.body!)),
      GET: () =>
        phase === 'drift'
          ? jsonResponse(emptyPull(0))
          : jsonResponse({
              changes: [],
              cursor: 0,
              has_more: false,
              reset: false,
              // server's real time is now within the drift window of the device
              server_hlc: new HLC(
                getClock().get().physical - 60_000,
                0,
                'FFFFFFFFFFFFFFFF',
              ).toString(),
            }),
    })

    // Phase 1: the push trips clock_drift and the block goes up.
    await syncOnce()
    expect(await getMeta('sync_state')).toBe('clock_blocked')
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(1)

    // Phase 2: still blocked — a syncOnce issues the GET but not the POST.
    const before = {
      post: log.filter((l) => l.method === 'POST').length,
      get: log.filter((l) => l.method === 'GET').length,
    }
    await syncOnce()
    const after = {
      post: log.filter((l) => l.method === 'POST').length,
      get: log.filter((l) => l.method === 'GET').length,
    }
    expect(after.post).toBe(before.post)
    expect(after.get).toBe(before.get + 1)

    // Phase 3: the server catches up; the same syncOnce unblocks AND resumes push.
    phase = 'recovered'
    const postsBefore = log.filter((l) => l.method === 'POST').length
    await syncOnce()
    expect(await getMeta('sync_state')).toBe('ok')
    expect(log.filter((l) => l.method === 'POST').length).toBe(postsBefore + 1)
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).count()).toBe(0)
  })
})

describe('E17 loop.test.ts / 401 stops the loop and preserves the outbox', () => {
  it('signs out, keeps the outbox, and issues nothing until a new token', async () => {
    await signIn()
    const id = await mutate('item', { title: 'keep' })
    const entryBefore = await db.outbox.where('[kind+id]').equals(['item', id]).first()

    const log = installFetch({
      POST: () => jsonResponse({ error: 'nope' }, 401),
      GET: () => jsonResponse(emptyPull(0)),
    })

    expect(await syncOnce()).toBe('signed_out')
    expect(await getMeta('auth_state')).toBe('signed_out')
    // Byte-identical: the refused attempt's first_push_at stamp is undone too.
    expect(await db.outbox.where('[kind+id]').equals(['item', id]).first()).toEqual(entryBefore)

    const calls = log.length
    await syncOnce()
    expect(log.length).toBe(calls)

    await signIn('fresh-token')
    await syncOnce()
    expect(log.length).toBeGreaterThan(calls)
  })
})

describe('E18 loop.test.ts / offline is a no-op', () => {
  afterEach(() => {
    if (Object.getOwnPropertyDescriptor(navigator, 'onLine')) {
      delete (navigator as unknown as { onLine?: boolean }).onLine
    }
  })

  it('returns skipped, issues zero fetches, and leaves the outbox alone', async () => {
    await signIn()
    await mutate('item', { title: 'x' })
    const before = await db.outbox.toArray()

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const log = installFetch({})

    expect(await syncOnce()).toBe('skipped')
    expect(log.length).toBe(0)
    expect(await db.outbox.toArray()).toEqual(before)
  })
})

describe('E19 loop.test.ts / single-flight', () => {
  it('collapses three concurrent calls into one POST and one GET', async () => {
    await signIn()
    await mutate('item', { title: 'x' })
    const log = installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!)),
      GET: () => jsonResponse(emptyPull(0)),
    })

    await Promise.all([syncOnce(), syncOnce(), syncOnce()])

    expect(log.filter((l) => l.method === 'POST')).toHaveLength(1)
    expect(log.filter((l) => l.method === 'GET')).toHaveLength(1)
  })
})

describe('E20 loop.test.ts / backoff on 5xx', () => {
  it('retries at ~2s then ~4s and resets to the base after a success', async () => {
    await signIn()
    await mutate('item', { title: 'x' })

    // Capture the retry-timer delays without actually scheduling them; drive the
    // "retries" by calling syncOnce() directly. Sub-second timers (fake-indexeddb
    // internals) pass through to the real setTimeout.
    const delays: number[] = []
    const realSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (typeof ms === 'number' && ms >= 1000) {
        delays.push(ms)
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(fn as () => void, ms, ...args)
    }) as typeof globalThis.setTimeout)

    let status = 500
    installFetch({
      POST: (l) =>
        status === 200
          ? jsonResponse(echoApplied(l.body!))
          : jsonResponse({ error: 'boom' }, status),
      GET: () => jsonResponse(emptyPull(0)),
    })

    expect(await syncOnce()).toBe('error') // 500 -> retry @ base
    expect(await syncOnce()).toBe('error') // 500 -> retry doubled
    status = 200
    expect(await syncOnce()).toBe('ok') // success -> backoff reset
    status = 500
    await mutate('item', { title: 'y' }) // re-fill the outbox
    expect(await syncOnce()).toBe('error') // 500 -> retry back at base

    expect(delays).toEqual([2000, 4000, 2000])
  })
})

describe('loop.test.ts / syncSoon runs again after an in-flight cycle', () => {
  it('a write made while a cycle is pushing goes out in the next cycle, not after the debounce', async () => {
    await signIn()
    await mutate('item', { title: 'first' })
    let undoId = ''
    const bodies: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    installFetch({
      POST: async (l) => {
        bodies.push(l.body!)
        if (bodies.length === 1) await gate // the first push is in flight
        return jsonResponse(echoApplied(l.body!))
      },
      GET: () => jsonResponse(emptyPull(0)),
    })

    const running = syncOnce()
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    // The Undo's write lands after that push read the outbox.
    undoId = await mutate('item', { title: 'undo' })
    const soon = syncSoon()
    expect(syncSoon()).toBe(soon) // a second request shares the queued cycle
    release()
    await running
    expect(await soon).toBe('ok')

    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toContain(undoId)
    expect(await db.outbox.count()).toBe(0)
  })

  it('with no cycle running it is syncOnce', async () => {
    await signIn()
    await mutate('item', { title: 'x' })
    const log = installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!)),
      GET: () => jsonResponse(emptyPull(0)),
    })
    expect(await syncSoon()).toBe('ok')
    expect(log.filter((l) => l.method === 'POST')).toHaveLength(1)
  })
})

describe('loop.test.ts / first_push_at records the first push attempt of the current version', () => {
  const entryOf = (id: string) => db.outbox.where('[kind+id]').equals(['item', id]).first()

  it('is set before sending and survives a failed push and an attempts bump for the same version', async () => {
    await signIn()
    const id = await mutate('item', { title: 'x' })
    expect((await entryOf(id))!.first_push_at).toBeUndefined()

    let mode: 'fail' | '5xx' | 'missing_parent' | 'ok' = 'fail'
    const seenAtSend: (number | undefined)[] = []
    installFetch({
      POST: async (l) => {
        seenAtSend.push((await entryOf(id))?.first_push_at)
        if (mode === 'fail') throw new TypeError('network down') // a lost response
        if (mode === '5xx') return jsonResponse({ error: 'boom' }, 502)
        if (mode === 'missing_parent') {
          return jsonResponse({
            applied: [],
            rejected: [{ kind: 'item', id, reason: 'missing_parent', row: null }],
            server_hlc: serverHlc(),
          })
        }
        return jsonResponse(echoApplied(l.body!))
      },
      GET: () => jsonResponse(emptyPull(0)),
    })

    const before = Date.now()
    expect(await syncOnce()).toBe('error')
    const first = (await entryOf(id))!.first_push_at!
    expect(first).toBeGreaterThanOrEqual(before)
    expect(seenAtSend[0]).toBe(first) // stamped BEFORE the request went out

    mode = '5xx' // may have been applied: kept, not re-stamped
    expect(await syncOnce()).toBe('error')
    expect((await entryOf(id))!.first_push_at).toBe(first)

    mode = 'missing_parent' // not applied: drops only its own stamp
    await syncOnce()
    const e = (await entryOf(id))!
    expect(e.attempts).toBe(1)
    expect(e.first_push_at).toBe(first) // the lost attempt's stamp stays

    mode = 'ok'
    expect(await syncOnce()).toBe('ok') // compare-and-clear ignores the field
    expect(await entryOf(id)).toBeUndefined()
  })

  it('a new version drops it, and the next push stamps that version', async () => {
    await signIn()
    const id = await mutate('item', { title: 'capture' })
    installFetch({
      POST: () => {
        throw new TypeError('network down')
      },
      GET: () => jsonResponse(emptyPull(0)),
    })
    await syncOnce()
    expect((await entryOf(id))!.first_push_at).toBeTypeOf('number')

    await mutate('item', { id, title: 'filed' }) // e.g. Clarify's `r`
    expect((await entryOf(id))!.first_push_at).toBeUndefined()

    await syncOnce()
    expect((await entryOf(id))!.first_push_at).toBeTypeOf('number')
  })

  it('an edit made while a push is in flight leaves the new version unstamped', async () => {
    await signIn()
    const id = await mutate('item', { title: 'v1' })
    installFetch({
      POST: async (l) => {
        await mutate('item', { id, title: 'v2' }) // mid-flight
        const pushed = (JSON.parse(l.body!) as { changes: ChangeEnvelope[] }).changes[0].row
        return jsonResponse({
          applied: [{ kind: 'item', row: { ...pushed, server_seq: 7 } }],
          rejected: [],
          server_hlc: serverHlc(),
        })
      },
      GET: () => jsonResponse(emptyPull(0)),
    })
    await syncOnce()
    // compare-and-clear kept the entry for v2, which no push has carried yet.
    const e = (await entryOf(id))!
    expect(e.updated_at).toBe((await db.items.get(id))!.updated_at)
    expect(e.first_push_at).toBeUndefined()
  })

  it.each([
    ['401', 401],
    ['413', 413],
    ['400 (a malformed batch, applied by nothing)', 400],
    ['422', 422],
  ])('a push refused with %s drops the stamp it set', async (_n, status) => {
    await signIn()
    const id = await mutate('item', { title: 'x' })
    installFetch({
      POST: () => jsonResponse({ error: 'no' }, status),
      GET: () => jsonResponse(emptyPull(0)),
    })
    await syncOnce()
    const e = (await entryOf(id))!
    expect(e).toBeDefined()
    expect(e.first_push_at).toBeUndefined()
  })

  it('a refusal keeps a stamp from an earlier attempt at the same version', async () => {
    await signIn()
    const id = await mutate('item', { title: 'x' })
    let status = 0
    installFetch({
      POST: () => {
        if (status === 0) throw new TypeError('lost') // may have been applied
        return jsonResponse({ error: 'no' }, status)
      },
      GET: () => jsonResponse(emptyPull(0)),
    })
    await syncOnce()
    const first = (await entryOf(id))!.first_push_at
    expect(first).toBeTypeOf('number')
    status = 413
    await syncOnce()
    expect((await entryOf(id))!.first_push_at).toBe(first)
  })

  it.each(['missing_parent', 'clock_drift', 'invalid'] as const)(
    'a %s rejection was not applied, so its own stamp comes off',
    async (reason) => {
      await signIn()
      const id = await mutate('item', { title: 'x' })
      installFetch({
        POST: () =>
          jsonResponse({
            applied: [],
            rejected: [{ kind: 'item', id, reason, row: null }],
            server_hlc: serverHlc(),
          }),
        GET: () => jsonResponse(emptyPull(0)),
      })
      await syncOnce()
      const e = (await entryOf(id))!
      expect(e.attempts).toBe(1)
      expect(e.last_error).toBe(reason)
      expect(e.first_push_at).toBeUndefined()
    },
  )

  it('an offline device never attempts, so nothing is stamped', async () => {
    await signIn()
    const id = await mutate('item', { title: 'x' })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(await syncOnce()).toBe('skipped')
    expect((await entryOf(id))!.first_push_at).toBeUndefined()
  })
})

describe('loop.test.ts / meta.reference_pushes keeps a reference version\'s first push', () => {
  const pushes = async () => (await getMeta<Record<string, number>>('reference_pushes')) ?? {}

  it('is written with the stamp, outlives compare-and-clear, and is pruned once the item is not a reference', async () => {
    await signIn()
    const ref = await mutate('item', { title: 'leaflet', status: 'reference' })
    const other = await mutate('item', { title: 'plain' })
    installFetch({
      POST: (l) => jsonResponse(echoApplied(l.body!)),
      GET: () => jsonResponse(emptyPull(0)),
    })
    const before = Date.now()
    expect(await syncOnce()).toBe('ok')
    expect(await db.outbox.count()).toBe(0) // both entries cleared

    const row = (await db.items.get(ref))!
    const p = await pushes()
    expect(Object.keys(p)).toEqual([`${ref}@${row.updated_at}`]) // only the reference
    expect(p[`${ref}@${row.updated_at}`]).toBeGreaterThanOrEqual(before)
    expect(Object.keys(p).some((k) => k.startsWith(other))).toBe(false)

    // Undone (or handed off): the next write prunes it.
    await mutate('item', { id: ref, status: 'inbox' })
    await syncOnce()
    expect(await getMeta('reference_pushes')).toBeUndefined()
  })

  it('a definite refusal removes the record it wrote; a lost response keeps it', async () => {
    await signIn()
    const ref = await mutate('item', { title: 'leaflet', status: 'reference' })
    let mode: 'refuse' | 'lost' = 'refuse'
    installFetch({
      POST: () => {
        if (mode === 'lost') throw new TypeError('lost')
        return jsonResponse({ error: 'no' }, 401)
      },
      GET: () => jsonResponse(emptyPull(0)),
    })
    await syncOnce()
    expect(await getMeta('reference_pushes')).toBeUndefined()

    await signIn('fresh-token')
    mode = 'lost'
    await syncOnce()
    const row = (await db.items.get(ref))!
    expect((await pushes())[`${ref}@${row.updated_at}`]).toBe(
      (await db.outbox.where('[kind+id]').equals(['item', ref]).first())!.first_push_at,
    )
  })

  it.each(['missing_parent', 'clock_drift', 'invalid'] as const)(
    'a %s rejection removes the record its attempt wrote',
    async (reason) => {
      await signIn()
      const id = await mutate('item', { title: 'leaflet', status: 'reference' })
      installFetch({
        POST: () =>
          jsonResponse({
            applied: [],
            rejected: [{ kind: 'item', id, reason, row: null }],
            server_hlc: serverHlc(),
          }),
        GET: () => jsonResponse(emptyPull(0)),
      })
      await syncOnce()
      expect(await getMeta('reference_pushes')).toBeUndefined()
    },
  )
})

describe('loop.test.ts / a queued syncSoon cuts a long pull short', () => {
  it('pushes the Undo before the running pull fetches its remaining pages', async () => {
    await signIn()
    const pages = [0, 1, 2].map((p) =>
      Array.from({ length: 3 }, (_, i) => ({
        kind: 'item' as const,
        row: wireItem({ title: `p${p}-${i}` }),
      })),
    )
    let undoId = ''
    const events: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    installFetch({
      POST: (l) => {
        events.push(l.body!.includes(undoId) && undoId ? 'POST undo' : 'POST')
        return jsonResponse(echoApplied(l.body!))
      },
      GET: async (_l, since) => {
        events.push(`GET ${since}`)
        if (since === 0) {
          await gate // the first page is in flight when Undo is pressed
          return jsonResponse(pullPage(pages[0], 3, true))
        }
        if (since === 3) return jsonResponse(pullPage(pages[1], 6, true))
        return jsonResponse(pullPage(pages[2], 9, false))
      },
    })

    const running = syncOnce()
    await vi.waitFor(() => expect(events).toContain('GET 0'))
    undoId = await mutate('item', { title: 'undo' })
    const soon = syncSoon()
    release()
    await running
    expect(await soon).toBe('ok')

    const undoAt = events.indexOf('POST undo')
    expect(undoAt).toBeGreaterThan(-1)
    expect(undoAt).toBeLessThan(events.indexOf('GET 3')) // before the rest of the pull
    // Nothing is lost: the queued cycle pulls on from the saved cursor.
    expect(await getMeta('cursor')).toBe(9)
    expect(await db.items.count()).toBe(10)
  })
})
