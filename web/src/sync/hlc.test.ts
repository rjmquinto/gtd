import { describe, expect, it } from 'vitest'
import {
  Clock,
  ClockDriftError,
  HLC,
  HLC_LEN,
  MalformedHLCError,
  parseHLC,
} from './hlc'
import { initClock, getClock, setMeta } from '../db/meta'

const GOLDEN: Array<{ physical: number; logical: number; node: string; str: string }> = [
  { physical: 0, logical: 0, node: '0000000000000000', str: '000000000000-0000-0000000000000000' },
  { physical: 1, logical: 1, node: '00000000000000FF', str: '000000000001-0001-00000000000000FF' },
  { physical: 1767225600000, logical: 0, node: '7F3A9C21D4E5B608', str: '019B76DAA800-0000-7F3A9C21D4E5B608' },
  { physical: 1767225600000, logical: 65535, node: '7F3A9C21D4E5B608', str: '019B76DAA800-FFFF-7F3A9C21D4E5B608' },
  { physical: 281474976710655, logical: 65535, node: 'FFFFFFFFFFFFFFFF', str: 'FFFFFFFFFFFF-FFFF-FFFFFFFFFFFFFFFF' },
]

describe('E1 hlc.test.ts / matches the Go encoding', () => {
  it('round-trips the five golden vectors verbatim', () => {
    for (const g of GOLDEN) {
      const h = new HLC(g.physical, g.logical, g.node)
      expect(h.toString()).toBe(g.str)
      expect(h.toString().length).toBe(34)
      expect(HLC_LEN).toBe(34)

      const parsed = parseHLC(g.str)
      expect(parsed.physical).toBe(g.physical)
      expect(parsed.logical).toBe(g.logical)
      expect(parsed.node).toBe(g.node)
      expect(parsed.toString()).toBe(g.str)
    }
  })

  it('rejects malformed strings the way Go does', () => {
    const bad = [
      '',
      'abc',
      '000000000000-0000-000000000000000', // 33
      '000000000000-0000-00000000000000000', // 35
      '019b76daa800-0000-7f3a9c21d4e5b608', // lowercase
      '0000000000000-000-0000000000000000', // separators misplaced
      '00000000000G-0000-0000000000000000', // non-hex
      '2026-08-30T10:00:00Z', // M1 leftover
    ]
    for (const s of bad) {
      expect(() => parseHLC(s)).toThrow(MalformedHLCError)
    }
  })
})

describe('E2 hlc.test.ts / clock rules', () => {
  it('A6: now() is strictly increasing at a pinned physical ms', () => {
    const T = 1_700_000_000_000
    const c = new Clock('000000000000000A', { wall: () => T })
    let prev = ''
    for (let i = 0; i < 1000; i++) {
      const h = c.now()
      expect(h.physical).toBe(T)
      expect(h.logical).toBe(i)
      if (prev) expect(prev < h.toString()).toBe(true)
      prev = h.toString()
    }
  })

  it('A7: now() advances with the wall and resets logical to 0', () => {
    const T = 1_700_000_000_000
    let wall = T
    const c = new Clock('000000000000000A', { wall: () => wall })
    expect(c.now()).toMatchObject({ physical: T, logical: 0 })
    wall = T + 1
    expect(c.now()).toMatchObject({ physical: T + 1, logical: 0 })
  })

  it('A8: wall going backwards keeps the clock monotone', () => {
    const T = 1_700_000_000_000
    let wall = T + 100
    const c = new Clock('000000000000000A', { wall: () => wall })
    const first = c.now()
    expect(first).toMatchObject({ physical: T + 100, logical: 0 })
    wall = T
    const second = c.now()
    expect(second).toMatchObject({ physical: T + 100, logical: 1 })
    expect(first.toString() < second.toString()).toBe(true)
  })

  it('A11: update() at the same physical bumps max(logical)+1', () => {
    const node = '000000000000000A'
    const a = new Clock(node, { wall: () => 100, seed: new HLC(100, 7, node) })
    expect(a.update(new HLC(100, 3, node))).toMatchObject({ physical: 100, logical: 8 })

    const b = new Clock(node, { wall: () => 100, seed: new HLC(100, 3, node) })
    expect(b.update(new HLC(100, 7, node))).toMatchObject({ physical: 100, logical: 8 })
  })

  it('A13: update() rejects a far-future remote and does not advance', () => {
    const T = 1_700_000_000_000
    const node = '000000000000000A'
    const c = new Clock(node, { wall: () => T, maxDriftMs: 10 * 60 * 1000 })
    c.now()
    const before = c.get().toString()
    const remote = new HLC(T + 60 * 60 * 1000, 0, node)
    expect(() => c.update(remote)).toThrow(ClockDriftError)
    expect(c.get().toString()).toBe(before)
    expect(c.now().toString() < remote.toString()).toBe(true)
  })

  it('A16: two nodes at the same physical/logical order by node id', () => {
    const T = 1_700_000_000_000
    const a = new Clock('000000000000000A', { wall: () => T })
    const b = new Clock('000000000000000B', { wall: () => T })
    const ha = a.now()
    const hb = b.now()
    expect(ha.physical).toBe(hb.physical)
    expect(ha.logical).toBe(hb.logical)
    expect(ha.toString() < hb.toString()).toBe(true)
    expect(ha.compare(hb)).toBe(-1)
  })
})

describe('E3 hlc.test.ts / reseeds from meta', () => {
  it('a reload with an earlier wall still issues a greater HLC', async () => {
    let wall = 1_700_000_000_000
    const c1 = await initClock(() => wall)
    let last = ''
    for (let i = 0; i < 5; i++) last = c1.now().toString()
    await setMeta('hlc', last)

    // "reload" with the wall stepped back an hour
    wall = 1_700_000_000_000 - 60 * 60 * 1000
    await initClock(() => wall)
    const next = getClock().now().toString()
    expect(next > last).toBe(true)
  })
})
