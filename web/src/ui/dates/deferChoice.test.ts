import { describe, expect, it } from 'vitest'
import deferChoiceSource from './deferChoice.ts?raw'
import {
  DEFER_TOO_EARLY,
  deferError,
  deferPicks,
  earliestDefer,
  nextMonday,
} from './deferChoice'

describe('ui/dates/deferChoice', () => {
  // D1 — nextMondayForEveryWeekday
  it('nextMondayForEveryWeekday', () => {
    const days = [
      '2026-06-15', // Mon
      '2026-06-16', // Tue
      '2026-06-17', // Wed
      '2026-06-18', // Thu
      '2026-06-19', // Fri
      '2026-06-20', // Sat
      '2026-06-21', // Sun
    ]
    for (const d of days) {
      expect(nextMonday(d)).toBe('2026-06-22')
    }
  })

  // D2 — deferPicksTable
  it('deferPicksTable', () => {
    const weekdays = [
      ['2026-06-15', '2026-06-16'], // Mon -> +1
      ['2026-06-16', '2026-06-17'], // Tue -> +1
      ['2026-06-17', '2026-06-18'], // Wed -> +1
      ['2026-06-18', '2026-06-19'], // Thu -> +1
      ['2026-06-19', '2026-06-20'], // Fri -> +1
      ['2026-06-20', '2026-06-21'], // Sat -> +1
    ]
    for (const [today, tomorrow] of weekdays) {
      expect(deferPicks(today)).toEqual([
        { label: 'Tomorrow', date: tomorrow },
        { label: 'Next Monday', date: '2026-06-22' },
      ])
    }

    // Sunday — the two picks coincide, so exactly one chip.
    expect(deferPicks('2026-06-21')).toEqual([
      { label: 'Tomorrow', date: '2026-06-22' },
    ])

    // Month/year crossing.
    expect(deferPicks('2026-12-31')).toEqual([
      { label: 'Tomorrow', date: '2027-01-01' },
      { label: 'Next Monday', date: '2027-01-04' },
    ])

    // Leap crossing.
    expect(deferPicks('2028-02-28')).toEqual([
      { label: 'Tomorrow', date: '2028-02-29' },
      { label: 'Next Monday', date: '2028-03-06' },
    ])
  })

  // D3 — earliestDeferIsTomorrow
  it('earliestDeferIsTomorrow', () => {
    expect(earliestDefer('2026-06-15')).toBe('2026-06-16')
    expect(earliestDefer('2026-12-31')).toBe('2027-01-01')
    expect(earliestDefer('2028-02-28')).toBe('2028-02-29')
  })

  // D4 — deferErrorTable
  it('deferErrorTable', () => {
    const today = '2026-06-15'
    const rows: [string | null, string | null, string | null][] = [
      ['2026-06-01', '2026-06-01', null],
      ['2026-06-15', '2026-06-15', null],
      [null, '2026-06-01', null],
      [null, null, null],
      ['2026-06-16', null, null],
      ['2026-06-15', null, DEFER_TOO_EARLY],
      ['2026-06-14', '2026-06-20', DEFER_TOO_EARLY],
      ['2026-06-10', '2026-06-01', DEFER_TOO_EARLY],
      ['2099-01-01', '2026-06-01', null],
    ]
    for (const [value, seed, want] of rows) {
      expect(deferError(value, seed, today)).toBe(want)
    }
    expect(DEFER_TOO_EARLY).toBe('Defer to tomorrow or later.')
  })

  // D5 — deferChoiceIsPureAndDateFree
  it('deferChoiceIsPureAndDateFree', () => {
    const src = deferChoiceSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    const imports = [...src.matchAll(/^import .*$/gm)].map((m) => m[0])
    expect(imports).toHaveLength(1)
    expect(imports[0]).toContain('../../domain/dates')
    expect(src).not.toContain('new Date')
    expect(src).not.toContain('Date.now')
    expect(src).not.toContain('dexie')
    expect(src).not.toMatch(/\breact\b/i)
    expect(src).not.toContain('db/')
  })
})
