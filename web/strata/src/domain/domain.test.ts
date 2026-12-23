import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { between, compareKeys, DIGITS, MAX_SORT_KEY_LEN } from './sortKey'
import { buildTree, flatten } from './tree'
import { validateBlock, validatePage } from './validate'
import { dailyId, friendlyDay, localToday, parseFriendlyDay } from './dates'
import type { WireBlock, WirePage } from '../sync/types'

describe('hlc', () => {
  it('hlcCopyIsIdenticalToGtds', () => {
    // web/strata/src/sync/hlc.ts is a byte-for-byte copy of gtd's port of
    // internal/platform/hlc. A change goes into both or neither.
    expect(readFileSync('src/sync/hlc.ts', 'utf8')).toBe(readFileSync('../gtd/src/sync/hlc.ts', 'utf8'))
  })
})

describe('sortKey', () => {
  it('sortKeyBetweenIsStrictlyBetween', () => {
    const pairs: [string | null, string | null][] = [
      [null, null], [null, 'V'], ['V', null], ['V', 'W'], ['V', 'V1'], ['a', 'b'], ['0V', '1'], ['zz', null], [null, '01'],
    ]
    for (const [a, b] of pairs) {
      const k = between(a, b)
      if (a !== null) expect(k > a).toBe(true)
      if (b !== null) expect(k < b).toBe(true)
      expect(k.endsWith('0')).toBe(false)
      for (const c of k) expect(DIGITS.includes(c)).toBe(true)
    }
    expect(() => between('b', 'a')).toThrow()
  })

  it('sortKeyRepeatedInsertsAtOneSpotStayOrdered', () => {
    // Insert 150 blocks, each right after the same first block: every key
    // stays strictly ordered and inside the server's 64-character bound.
    const keys = [between(null, null)]
    for (let i = 0; i < 150; i++) {
      keys.splice(1, 0, between(keys[0], keys[1] ?? null))
    }
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1] < keys[i]).toBe(true)
    for (const k of keys) expect(k.length).toBeLessThanOrEqual(MAX_SORT_KEY_LEN)
    // Appending at the end, as Enter on the last block does, stays short.
    let last = keys[keys.length - 1]
    for (let i = 0; i < 500; i++) last = between(last, null)
    expect(last.length).toBeLessThan(20)
  })

  it('equal keys order by id', () => {
    expect(compareKeys({ sort_key: 'V', id: 'b' }, { sort_key: 'V', id: 'a' })).toBe(1)
  })

  it('sortKeyOrdersTheImportsKeys', () => {
    // The SilverBullet import (internal/strata/importsb SortKeys) mints n
    // sibling keys at once; Go asserts the same fixture
    // (TestSortKeysMatchTheClientFixture). The client must order them as
    // generated and be able to insert around and between them.
    const fx = JSON.parse(readFileSync('../../internal/strata/importsb/testdata/sortkeys_fixture.json', 'utf8')) as {
      n: number
      keys: string[]
    }[]
    expect(fx.length).toBeGreaterThan(4)
    for (const { n, keys } of fx) {
      expect(keys.length).toBe(n)
      const rows = keys.map((k, i) => ({ sort_key: k, id: String(n - i).padStart(4, '0') }))
      expect([...rows].reverse().sort(compareKeys).map((r) => r.sort_key)).toEqual(keys)
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]
        expect(k.length).toBeLessThanOrEqual(MAX_SORT_KEY_LEN)
        expect(k.endsWith('0')).toBe(false)
        for (const c of k) expect(DIGITS.includes(c)).toBe(true)
        const next = keys[i + 1] ?? null
        const mid = between(k, next)
        expect(mid > k).toBe(true)
        if (next !== null) expect(mid < next).toBe(true)
      }
      expect(between(null, keys[0]) < keys[0]).toBe(true)
    }
  })

  it('appendMatchesTheGoKeyAfterFixture', () => {
    // The M40 hand-off appends a block after a day's last one with Go's
    // importsb.KeyAfter; TestKeyAfterMatchesTheClientFixture asserts the
    // same pairs there, so the two appends cannot drift.
    const fx = JSON.parse(readFileSync('../../internal/strata/importsb/testdata/keyafter_fixture.json', 'utf8')) as {
      after: [string, string][]
    }
    expect(fx.after.length).toBeGreaterThan(9)
    for (const [a, want] of fx.after) expect({ a, key: between(a, null) }).toEqual({ a, key: want })
  })
})

describe('validate', () => {
  it('validateMatchesTheGoFixtures', () => {
    const cases = JSON.parse(readFileSync('../../internal/strata/store/testdata/validate_fixture.json', 'utf8')) as {
      name: string
      kind: 'page' | 'block'
      row: WirePage | WireBlock
      ok: boolean
    }[]
    expect(cases.length).toBeGreaterThan(20)
    for (const c of cases) {
      const why = c.kind === 'page' ? validatePage(c.row as WirePage) : validateBlock(c.row as WireBlock)
      expect({ name: c.name, valid: why === '' }).toEqual({ name: c.name, valid: c.ok })
    }
  })
})

describe('tree', () => {
  it('treeOrderMatchesTheGoExportFixture', () => {
    // internal/strata/export draws the outline with a Go copy of buildTree;
    // both must give this order (TestTreeOrderMatchesTheClientFixture).
    const fx = JSON.parse(readFileSync('../../internal/strata/export/testdata/tree_fixture.json', 'utf8')) as {
      page: string
      blocks: { id: string; page_id: string; parent_id: string | null; sort_key: string }[]
      order: { id: string; depth: number }[]
    }
    const got: { id: string; depth: number }[] = []
    const walk = (ns: ReturnType<typeof buildTree<(typeof fx.blocks)[number]>>, depth: number) => {
      for (const n of ns) {
        got.push({ id: n.block.id, depth })
        walk(n.children, depth + 1)
      }
    }
    walk(buildTree(fx.page, fx.blocks), 0)
    expect(got).toEqual(fx.order)
  })

  const b = (id: string, parent: string | null, key: string, page = 'p') => ({ id, page_id: page, parent_id: parent, sort_key: key })
  it('treeRendersOrphansAndCyclesAtTopLevel', () => {
    const blocks = [
      b('a', null, 'V'),
      b('a1', 'a', 'V'),
      b('orphan', 'gone', 'W'),
      b('x', 'y', 'X'), // x and y point at each other
      b('y', 'x', 'Y'),
      b('elsewhere', 'a', 'Z', 'other-page'),
    ]
    const ids = flatten(buildTree('p', blocks)).map((n) => n.id)
    expect(ids).toEqual(['a', 'a1', 'orphan', 'x', 'y'].filter((id) => ids.includes(id)))
    expect(ids).toContain('orphan')
    expect(ids).toContain('x')
    expect(ids).toContain('y')
    expect(ids).not.toContain('elsewhere')
    const roots = buildTree('p', blocks).map((n) => n.block.id)
    expect(roots).toContain('orphan')
    expect(roots.includes('x') || roots.includes('y')).toBe(true)
  })
})

describe('dates', () => {
  it('dailyTitleIsIsoAndHeadingIsFriendly', () => {
    expect(localToday(new Date(2026, 10, 24, 23, 59))).toBe('2026-11-24')
    expect(dailyId('2026-11-24')).toBe('daily-2026-11-24')
    expect(friendlyDay('2026-11-24')).toBe('Tuesday, 24 November 2026')
    expect(friendlyDay('2027-01-01')).toBe('Friday, 1 January 2027')
    expect(parseFriendlyDay('tuesday,  24 november 2026')).toBe('2026-11-24')
    expect(parseFriendlyDay('Wednesday, 24 November 2026')).toBeNull() // wrong weekday
    expect(parseFriendlyDay('Monday, 31 February 2026')).toBeNull()
    expect(parseFriendlyDay('Deep Learning')).toBeNull()
  })
})
