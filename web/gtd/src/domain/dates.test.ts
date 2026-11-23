import { describe, expect, it } from 'vitest'
import datesSource from './dates.ts?raw'
import {
  Fri,
  Mon,
  Sat,
  Sun,
  Thu,
  Tue,
  addDays,
  addMonths,
  checkOccurrenceMinutes,
  dateOf,
  dayOfMonth,
  daysInMonth,
  diffDays,
  isValidDate,
  makeDateTime,
  nthWeekdayOfMonth,
  parseDate,
  parseDateTime,
  timeOfDay,
  validOccurrenceMinutes,
  weekday,
  withDate,
} from './dates'

// occurrenceMinutesFixture is the shared M17 port fixture (design §6.1). It
// must be MECHANICALLY IDENTICAL to internal/domain/dates_test.go's
// occurrenceMinutesFixture — edited on both sides or on neither.
const occurrenceMinutesFixture: { minutes: number; accept: boolean }[] = [
  { minutes: -1440, accept: false },
  { minutes: -1, accept: false },
  { minutes: 0, accept: false }, // the lower edge
  { minutes: 1, accept: true }, // the lower edge
  { minutes: 45, accept: true },
  { minutes: 60, accept: true },
  { minutes: 720, accept: true },
  { minutes: 1439, accept: true }, // the upper edge
  { minutes: 1440, accept: false }, // the upper edge — exactly 24h
  { minutes: 1441, accept: false },
  { minutes: 100000, accept: false },
]

// These tables are the SAME rows as internal/domain/dates_test.go. Change a row
// here and on the Go side or on neither — a silent divergence means two devices
// disagree about a calendar day.

describe('domain/dates port', () => {
  it('parseDateMatchesGoFixture', () => {
    for (const s of [
      '2026-01-01',
      '2026-12-31',
      '2024-02-29',
      '2000-02-29',
      '0001-01-01',
      '9999-12-31',
    ]) {
      expect(parseDate(s)).toBe(s)
      expect(isValidDate(s)).toBe(true)
    }
    for (const s of [
      '2026-1-1',
      '20260101',
      '2026-13-01',
      '2026-00-05',
      '2026-02-30',
      '2027-02-29',
      '1900-02-29',
      '2026-01-32',
      '',
      ' 2026-01-01',
      '2026-01-01T00:00:00Z',
      'abcd-ef-gh',
    ]) {
      expect(() => parseDate(s)).toThrow()
      expect(isValidDate(s)).toBe(false)
    }
  })

  it('dateArithmeticMatchesGoFixture', () => {
    // addDays — crosses month / leap day
    const addDaysCases: Array<[string, number, string]> = [
      ['2026-01-31', 1, '2026-02-01'],
      ['2026-03-01', -1, '2026-02-28'],
      ['2026-12-31', 1, '2027-01-01'],
      ['2026-01-01', -1, '2025-12-31'],
      ['2024-02-28', 1, '2024-02-29'],
      ['2024-02-28', 2, '2024-03-01'],
      ['2025-02-28', 1, '2025-03-01'],
      ['2024-02-28', 0, '2024-02-28'],
    ]
    for (const [d, n, want] of addDaysCases) {
      expect(addDays(d, n)).toBe(want)
    }

    // addMonths — the day clamp
    const addMonthsCases: Array<[string, number, string]> = [
      ['2026-01-31', 1, '2026-02-28'],
      ['2024-01-31', 1, '2024-02-29'],
      ['2026-01-31', 3, '2026-04-30'],
      ['2026-11-30', 2, '2027-01-30'],
      ['2026-01-15', 12, '2027-01-15'],
      ['2026-03-31', -1, '2026-02-28'],
      ['2026-01-15', -1, '2025-12-15'],
      ['2026-06-10', 0, '2026-06-10'],
    ]
    for (const [d, n, want] of addMonthsCases) {
      expect(addMonths(d, n)).toBe(want)
    }

    // weekday golden vectors
    const weekdayCases: Array<[string, number]> = [
      ['2026-03-02', Mon],
      ['2026-03-03', Tue],
      ['2000-01-01', Sat],
      ['2024-02-29', Thu],
      ['1999-12-31', Fri],
      ['2026-01-01', Thu],
      ['2026-12-25', Fri],
      ['2027-02-28', Sun],
      ['1900-03-01', Thu],
      ['2100-01-01', Fri],
      ['2026-07-31', Fri],
      ['2026-06-26', Fri],
      ['2026-11-15', Sun],
      ['0001-01-01', Mon],
    ]
    for (const [d, w] of weekdayCases) {
      expect(weekday(d)).toBe(w)
    }

    // diffDays
    expect(diffDays('2026-03-09', '2026-03-06')).toBe(3)
    expect(diffDays('2026-03-01', '2026-02-28')).toBe(1) // common year
    expect(diffDays('2024-03-01', '2024-02-28')).toBe(2) // leap year
    expect(diffDays('2026-03-09', '2026-03-09')).toBe(0)
    const diffFixture = ['2020-01-01', '2024-02-29', '2026-03-09', '2026-03-10', '2030-12-31']
    for (const a of diffFixture) {
      for (const b of diffFixture) {
        expect(diffDays(a, b) === -diffDays(b, a)).toBe(true)
      }
    }

    // daysInMonth — leap rule
    const feb: Record<number, number> = { 1900: 28, 2000: 29, 2024: 29, 2026: 28 }
    const lengths = [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    for (const y of [1900, 2000, 2024, 2026]) {
      for (let m = 1; m <= 12; m++) {
        const want = m === 2 ? feb[y] : lengths[m - 1]
        expect(daysInMonth(y, m)).toBe(want)
      }
    }
  })

  it('dayOfMonthAndNthWeekdayMatchGoFixture', () => {
    const domCases: Array<[number, number, number, string]> = [
      [2026, 2, 31, '2026-02-28'],
      [2024, 2, 31, '2024-02-29'],
      [2026, 4, 31, '2026-04-30'],
      [2026, 3, 31, '2026-03-31'],
      [2026, 3, 1, '2026-03-01'],
    ]
    for (const [y, m, d, want] of domCases) {
      expect(dayOfMonth(y, m, d)).toBe(want)
    }
    const lastCases: Array<[number, number, string]> = [
      [2026, 2, '2026-02-28'],
      [2024, 2, '2024-02-29'],
      [2026, 4, '2026-04-30'],
      [2026, 12, '2026-12-31'],
    ]
    for (const [y, m, want] of lastCases) {
      expect(dayOfMonth(y, m, -1)).toBe(want)
    }

    const nthCases: Array<[number, number, number, number, string]> = [
      [2026, 3, Tue, 2, '2026-03-10'],
      [2026, 4, Tue, 2, '2026-04-14'],
      [2026, 3, Fri, 1, '2026-03-06'],
      [2026, 6, Mon, 4, '2026-06-22'],
    ]
    for (const [y, m, w, ord, want] of nthCases) {
      expect(nthWeekdayOfMonth(y, m, w, ord)).toBe(want)
    }
    // last ordinal, incl. 4-Friday vs 5-Friday months
    expect(nthWeekdayOfMonth(2026, 3, Fri, -1)).toBe('2026-03-27')
    expect(nthWeekdayOfMonth(2026, 7, Fri, -1)).toBe('2026-07-31')
    expect(nthWeekdayOfMonth(2024, 2, Sun, -1)).toBe('2024-02-25')
  })

  it('parseDateTimeMatchesGoFixture', () => {
    for (const s of [
      '2026-03-09T00:00',
      '2026-03-09T14:00',
      '2026-03-09T23:59',
      '2024-02-29T09:05',
    ]) {
      expect(parseDateTime(s)).toBe(s)
    }
    for (const s of [
      '2026-03-09', // the bare-date rejection pins the single-form decision
      '2026-03-09T14:00:00',
      '2026-03-09T14:00Z',
      '2026-03-09T14:00+08:00',
      '2026-03-09t14:00',
      '2026-03-09 14:00',
      '2026-03-09T24:00',
      '2026-03-09T14:60',
      '2026-03-09T4:00',
      '2026-02-30T00:00',
      '',
    ]) {
      expect(() => parseDateTime(s)).toThrow()
    }

    // accessors
    expect(dateOf('2026-03-09T14:05')).toBe('2026-03-09')
    expect(timeOfDay('2026-03-09T14:05')).toBe('14:05')
    expect(withDate('2026-03-09T14:05', '2026-04-01')).toBe('2026-04-01T14:05')
    expect(makeDateTime('2026-04-01', '14:05')).toBe('2026-04-01T14:05')

    // fixed width => byte sort is chronological
    const shuffled = [
      '2026-03-09T14:05',
      '2026-03-09T09:00',
      '2025-12-31T23:59',
      '2026-03-10T00:00',
      '2026-03-09T00:00',
      '2027-01-01T00:00',
      '2026-03-09T14:04',
      '2026-04-01T14:05',
    ]
    expect([...shuffled].sort()).toEqual([
      '2025-12-31T23:59',
      '2026-03-09T00:00',
      '2026-03-09T09:00',
      '2026-03-09T14:04',
      '2026-03-09T14:05',
      '2026-03-10T00:00',
      '2026-04-01T14:05',
      '2027-01-01T00:00',
    ])
  })

  it('datesModuleDoesNotUseJsDate', () => {
    for (const bad of ['new Date', 'Date.now', 'toISOString', 'getTimezoneOffset']) {
      expect(datesSource).not.toContain(bad)
    }
  })

  // W1
  it('occurrenceMinutesFixtureClientAgrees', () => {
    for (const c of occurrenceMinutesFixture) {
      expect(validOccurrenceMinutes(c.minutes)).toBe(c.accept)
    }
  })

  // W2
  it('checkOccurrenceMinutesReturnsTheValueToStore', () => {
    expect(checkOccurrenceMinutes(60)).toBe(60)
    expect(checkOccurrenceMinutes(null)).toBe(null)
  })

  // W3 — the guard that keeps the whole-batch 400 unreachable.
  it('checkOccurrenceMinutesThrowsOnANonWholeNumber', () => {
    for (const bad of [90.5, NaN, Infinity, '60' as unknown as number]) {
      expect(() => checkOccurrenceMinutes(bad)).toThrow()
    }
  })

  // W4
  it('datesPortStillHasNoDateOrHash', () => {
    for (const bad of [
      'new Date',
      'Date.now',
      'toISOString',
      'getTimezoneOffset',
      'uuidv5',
      'sha1',
    ]) {
      expect(datesSource).not.toContain(bad)
    }
  })
})

