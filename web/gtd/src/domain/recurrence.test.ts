import { describe, expect, it } from 'vitest'
import recurrenceSource from './recurrence.ts?raw'
import datesSource from './dates.ts?raw'
import { nextOccurrence, parseRule, ruleMode, ruleToString } from './recurrence'

// These tables are the SAME rows as internal/domain/recurrence_test.go
// (mode1Fixture, mode2Fixture, and the grammar accept/reject tables). Change a
// row here and on the Go side or on neither.

type Row = [rule: string, from: string, today: string, want: string]

const mode1Fixture: Row[] = [
  ['FREQ=DAILY;INTERVAL=1', '2026-03-09T00:00', '2026-03-09', '2026-03-10T00:00'],
  ['FREQ=DAILY;INTERVAL=1', '2026-03-09T00:00', '2026-04-01', '2026-04-01T00:00'],
  ['FREQ=DAILY;INTERVAL=7', '2026-03-09T00:00', '2026-04-01', '2026-04-06T00:00'],
  ['FREQ=WEEKLY;INTERVAL=1;BYDAY=TU', '2026-03-03T14:00', '2026-03-03', '2026-03-10T14:00'],
  ['FREQ=WEEKLY;INTERVAL=1;BYDAY=TU', '2026-03-03T14:00', '2026-03-24', '2026-03-24T14:00'],
  ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR', '2026-03-02T00:00', '2026-03-02', '2026-03-04T00:00'],
  ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR', '2026-03-06T00:00', '2026-03-06', '2026-03-09T00:00'],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR', '2026-03-06T00:00', '2026-03-06', '2026-03-16T00:00'],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR', '2026-03-02T00:00', '2026-03-02', '2026-03-04T00:00'],
  ['FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', '2026-03-04T00:00', '2026-03-04', '2026-03-09T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1', '2026-03-01T00:00', '2026-03-01', '2026-04-01T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1', '2026-01-31T00:00', '2026-02-01', '2026-02-28T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1', '2026-02-28T00:00', '2026-03-01', '2026-03-31T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1', '2026-01-31T00:00', '2026-04-15', '2026-04-30T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31', '2026-01-31T09:30', '2026-02-01', '2026-02-28T09:30'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31', '2024-01-31T09:30', '2024-02-01', '2024-02-29T09:30'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31', '2026-02-28T09:30', '2026-03-01', '2026-03-31T09:30'],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31', '2026-01-31T09:30', '2026-03-15', '2026-03-31T09:30'],
  ['FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU', '2026-03-10T00:00', '2026-03-10', '2026-04-14T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU', '2026-03-10T00:00', '2026-06-01', '2026-06-09T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR', '2026-03-27T00:00', '2026-03-28', '2026-04-24T00:00'],
  ['FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR', '2026-06-26T00:00', '2026-06-27', '2026-07-31T00:00'],
  ['FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15', '2026-11-15T00:00', '2026-11-15', '2027-01-15T00:00'],
  // OFF-lattice anchor, `from` AFTER its month's lattice point (20th vs 15th):
  // k=0's candidate (2026-03-15) fails the `cand > from` guard, so both forms
  // land on 2026-04-15. Exercises the guard.
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15', '2026-03-20T09:00', '2026-03-01', '2026-04-15T09:00'],
  // OFF-lattice anchor, `from` BEFORE its month's lattice point (5th vs 15th):
  // k=0 returns 2026-03-15; a k=1 search would skip to 2026-04-15. This is the
  // row that actually distinguishes k=0+guard from k=1 — a k=1 port fails only
  // here. Must match internal/domain/recurrence_test.go exactly.
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15', '2026-03-05T09:00', '2026-03-01', '2026-03-15T09:00'],
  ['FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14', '2026-10-14T00:00', '2026-10-14', '2028-10-14T00:00'],
  ['FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29', '2024-02-29T00:00', '2025-01-01', '2025-02-28T00:00'],
  ['FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29', '2027-02-28T00:00', '2028-01-01', '2028-02-29T00:00'],
  ['FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=29', '2024-02-29T00:00', '2025-01-01', '2026-02-28T00:00'],
  ['FREQ=DAILY;INTERVAL=1', '2026-05-01T00:00', '2026-03-09', '2026-05-02T00:00'],
]

const mode2Fixture: Row[] = [
  ['AFTER=14;UNIT=DAY', '2026-03-09T08:00', '2026-03-09', '2026-03-23T08:00'],
  ['AFTER=14;UNIT=DAY', '2026-03-09T08:00', '2026-03-11', '2026-03-25T08:00'],
  ['AFTER=2;UNIT=WEEK', '2026-03-09T08:00', '2026-03-20', '2026-04-03T08:00'],
  ['AFTER=1;UNIT=MONTH', '2026-01-15T00:00', '2026-01-31', '2026-02-28T00:00'],
  ['AFTER=1;UNIT=MONTH', '2026-02-28T00:00', '2026-02-28', '2026-03-28T00:00'],
  ['AFTER=3;UNIT=DAY', '2026-05-01T00:00', '2026-03-09', '2026-03-12T00:00'],
  ['AFTER=14;UNIT=DAY', '2026-03-09T08:00', '2026-09-01', '2026-09-15T08:00'],
]

const calendarAccept = [
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=TU',
  'FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14',
  'FREQ=DAILY;INTERVAL=366',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=1MO',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=4TH',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=-1SU',
  'FREQ=YEARLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=29',
]

const calendarReject = [
  'freq=daily;interval=1',
  'INTERVAL=1;FREQ=DAILY',
  'FREQ=YEARLY;INTERVAL=1;BYMONTHDAY=1;BYMONTH=10',
  'FREQ=DAILY; INTERVAL=1',
  'FREQ=DAILY;INTERVAL=0',
  'FREQ=DAILY;INTERVAL=367',
  'FREQ=DAILY;INTERVAL=-1',
  'FREQ=DAILY;INTERVAL=01',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=+1',
  'FREQ=WEEKLY;INTERVAL=1',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=2TU',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=MO',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU,3WE',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=5TU',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU;BYMONTHDAY=1',
  'FREQ=MONTHLY;INTERVAL=1',
  'FREQ=DAILY;INTERVAL=1;BYDAY=MO',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=0',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-2',
  'FREQ=YEARLY;INTERVAL=1;BYMONTH=0;BYMONTHDAY=1',
  'FREQ=YEARLY;INTERVAL=1;BYMONTH=13;BYMONTHDAY=1',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTH=2;BYMONTHDAY=1',
  'FREQ=YEARLY;INTERVAL=1;BYMONTHDAY=1',
  'FREQ=YEARLY;INTERVAL=1;BYMONTH=11;BYDAY=-1TH',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,MO',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=XX',
  'FREQ=HOURLY;INTERVAL=1',
  'FREQ=DAILY;INTERVAL=1;COUNT=5',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20261231',
  'FREQ=DAILY;INTERVAL=1;BYSETPOS=1',
  'FREQ=DAILY;INTERVAL=1;',
  '',
]

const completionAccept = [
  'AFTER=1;UNIT=DAY',
  'AFTER=14;UNIT=DAY',
  'AFTER=6;UNIT=WEEK',
  'AFTER=3;UNIT=MONTH',
  'AFTER=366;UNIT=DAY',
]

const completionReject = [
  'AFTER=0;UNIT=DAY',
  'AFTER=367;UNIT=DAY',
  'AFTER=-1;UNIT=DAY',
  'AFTER=014;UNIT=DAY',
  'AFTER=14;UNIT=YEAR',
  'AFTER=14;UNIT=day',
  'AFTER=14',
  'UNIT=DAY;AFTER=14',
  'AFTER=14;UNIT=DAY;FROM=COMPLETION',
  'AFTER=14;UNIT=DAY;',
  'after=14;unit=day',
]

const mixedReject = [
  'FREQ=DAILY;INTERVAL=1;UNIT=DAY',
  'AFTER=14;UNIT=DAY;BYDAY=MO',
  'AFTER=14;FREQ=DAILY',
  'FREQ=DAILY;AFTER=14',
]

const roundTrip = [...calendarAccept, ...completionAccept]

describe('domain/recurrence port', () => {
  it('parseRuleMatchesGoFixture', () => {
    for (const s of [...calendarAccept, ...completionAccept]) {
      expect(() => parseRule(s)).not.toThrow()
    }
    for (const s of [...calendarReject, ...completionReject, ...mixedReject]) {
      expect(() => parseRule(s)).toThrow()
    }
  })

  it('ruleStringAndModeMatchGoFixture', () => {
    for (const s of roundTrip) {
      const r = parseRule(s)
      expect(ruleToString(r)).toBe(s)
      expect(ruleToString(parseRule(ruleToString(r)))).toBe(s)
      expect(r.mode).toBe(ruleMode(s))
    }
    expect(parseRule('FREQ=DAILY;INTERVAL=1').mode).toBe('calendar')
    expect(parseRule('AFTER=14;UNIT=DAY').mode).toBe('completion')
  })

  it('nextOccurrenceCalendarModeMatchesGoFixture', () => {
    for (const [rule, from, today, want] of mode1Fixture) {
      expect(nextOccurrence(parseRule(rule), from, today), `${rule} @ ${from} / ${today}`).toBe(want)
      // mode-1 invariant: next > from
      expect(nextOccurrence(parseRule(rule), from, today) > from).toBe(true)
    }
  })

  it('nextOccurrenceCompletionModeMatchesGoFixture', () => {
    for (const [rule, from, today, want] of mode2Fixture) {
      expect(nextOccurrence(parseRule(rule), from, today), `${rule} @ ${from} / ${today}`).toBe(want)
      // mode-2 invariant: dateOf(next) > today
      expect(nextOccurrence(parseRule(rule), from, today).slice(0, 10) > today).toBe(true)
    }
  })

  it('noSha1OrUuidV5InTheClient', () => {
    for (const src of [recurrenceSource, datesSource]) {
      for (const bad of ['sha1', 'sha-1', 'uuidv5', 'uuid5', 'crypto.subtle']) {
        expect(src.toLowerCase()).not.toContain(bad)
      }
      for (const bad of ['new Date', 'Date.now', 'toISOString', 'getTimezoneOffset']) {
        expect(src).not.toContain(bad)
      }
    }
  })
})
