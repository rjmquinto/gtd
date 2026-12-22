import { describe, expect, it } from 'vitest'
import dateLabelSource from './dateLabel.ts?raw'
import dateBadgesSource from './DateBadges.tsx?raw'
import inboxSource from '../inbox/Inbox.tsx?raw'
import whenFieldsSource from './WhenFields.tsx?raw'
import { deferLabel, durationLabel, endTimeOfDay, formatOccurrence } from './dateLabel'

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('ui/dates/dateLabel', () => {
  // D6 — deferLabelIsFromPlusTheHouseDate
  it('deferLabelIsFromPlusTheHouseDate', () => {
    const cases: [string, string][] = [
      ['2026-06-20', 'From Sat 20 Jun'],
      ['2026-09-30', 'From Wed 30 Sep'],
      ['2027-09-20', 'From Mon 20 Sep'], // a year out — no year
      ['2028-02-29', 'From Tue 29 Feb'],
    ]
    for (const [d, want] of cases) {
      expect(deferLabel(d)).toBe(want)
      expect(deferLabel(d)).toBe('From ' + formatOccurrence(`${d}T00:00`))
    }
  })

  // C39 — rowsAndInboxShareOneDateFormatter
  it('rowsAndInboxShareOneDateFormatter', () => {
    const badges = stripComments(dateBadgesSource)
    const inbox = stripComments(inboxSource)
    const label = stripComments(dateLabelSource)

    expect(badges).toMatch(/import\s*\{[^}]*formatOccurrence[^}]*\}\s*from\s*'\.\/dateLabel'/)
    expect(badges).toMatch(/import\s*\{[^}]*deferLabel[^}]*\}\s*from\s*'\.\/dateLabel'/)
    expect(inbox).toMatch(/import\s*\{\s*deferLabel\s*\}\s*from\s*'\.\.\/dates\/dateLabel'/)

    expect(badges).not.toContain('Deferred until')
    expect(inbox).not.toContain('Deferred until')
    expect(badges).not.toContain("'Jan'")
    expect(inbox).not.toContain("'Jan'")
    expect(badges).not.toContain('getDay(')
    expect(inbox).not.toContain('getDay(')

    // dateLabel.ts itself has only type imports.
    expect(label).not.toMatch(/^import\s+(?!type\b)/m)
  })
})

describe('ui/dates/dateLabel — M17 end times', () => {
  // Y1
  it('formatOccurrenceIsUnchangedWithoutMinutes', () => {
    const cases: [string, string][] = [
      ['2026-03-09T00:00', 'Mon 9 Mar'],
      ['2026-03-09T14:00', 'Mon 9 Mar, 2pm'],
      ['2026-03-09T09:05', 'Mon 9 Mar, 9:05am'],
    ]
    for (const [occ, want] of cases) {
      expect(formatOccurrence(occ)).toBe(want)
      expect(formatOccurrence(occ, null)).toBe(want)
      expect(formatOccurrence(occ, undefined)).toBe(want)
    }
  })

  // Y2 (v1.34.0) — a T00:00 start WITH minutes is a real midnight start
  // (minutes are only written when a start time was chosen), so it renders
  // its window; T00:00 with no minutes stays date-only.
  it('formatOccurrenceRendersAMidnightStartWithMinutesAsAWindow', () => {
    expect(formatOccurrence('2026-03-09T00:00', 60)).toBe('Mon 9 Mar, 12–1am')
    expect(formatOccurrence('2026-03-09T00:00', 90)).toBe('Mon 9 Mar, 12–1:30am')
    expect(formatOccurrence('2026-03-09T00:00', 720)).toBe('Mon 9 Mar, 12am–12pm')
  })

  it('formatOccurrenceKeepsAMidnightStartWithNoMinutesDateOnly', () => {
    expect(formatOccurrence('2026-03-09T00:00')).toBe('Mon 9 Mar')
    expect(formatOccurrence('2026-03-09T00:00', null)).toBe('Mon 9 Mar')
    expect(formatOccurrence('2026-03-09T00:00', undefined)).toBe('Mon 9 Mar')
  })

  // Y3
  it('formatOccurrenceRendersARangeTable', () => {
    const cases: [string, number, string][] = [
      ['2026-03-09T14:00', 60, 'Mon 9 Mar, 2–3pm'],
      ['2026-03-09T09:00', 90, 'Mon 9 Mar, 9–10:30am'],
      ['2026-03-09T11:30', 90, 'Mon 9 Mar, 11:30am–1pm'],
      ['2026-03-09T12:00', 30, 'Mon 9 Mar, 12–12:30pm'],
      ['2026-03-09T23:30', 45, 'Mon 9 Mar, 11:30pm–12:15am+1'],
      ['2026-03-09T23:00', 1439, 'Mon 9 Mar, 11pm–10:59pm+1'],
    ]
    for (const [occ, minutes, want] of cases) {
      expect(formatOccurrence(occ, minutes)).toBe(want)
    }
  })

  // Y4
  it('theSharedMeridiemIsElidedOnlyWhenTheWindowDoesNotWrap', () => {
    expect(formatOccurrence('2026-03-09T14:00', 60)).toBe('Mon 9 Mar, 2–3pm')
    expect(formatOccurrence('2026-03-09T23:00', 1439)).toBe('Mon 9 Mar, 11pm–10:59pm+1')
  })

  // Y5 — written as an escape, not a literal: an en dash and a hyphen are
  // indistinguishable in most review fonts.
  it('theSeparatorIsAnEnDashWithNoSpaces', () => {
    const EN_DASH = '–'
    const got = formatOccurrence('2026-03-09T14:00', 60)
    expect(got).toContain(EN_DASH)
    expect(got).not.toContain(' - ')
    expect(got).not.toContain(` ${EN_DASH} `)
    expect(got).not.toContain('to')
  })

  // Y6 — the 00:00 boundary is the one a >=/> slip would mis-flag.
  it('endTimeOfDayWrapsAtMidnight', () => {
    expect(endTimeOfDay('2026-03-09T23:30', 45)).toEqual({ time: '00:15', nextDay: true })
    expect(endTimeOfDay('2026-03-09T14:00', 60)).toEqual({ time: '15:00', nextDay: false })
    expect(endTimeOfDay('2026-03-09T23:00', 60)).toEqual({ time: '00:00', nextDay: true })
  })

  // Y7
  it('durationLabelTable', () => {
    const cases: [number, string][] = [
      [1, '1 minute'],
      [45, '45 minutes'],
      [60, '1 hour'],
      [90, '1 hour 30 minutes'],
      [120, '2 hours'],
      [720, '12 hours'],
      [1439, '23 hours 59 minutes'],
    ]
    for (const [minutes, want] of cases) {
      expect(durationLabel(minutes)).toBe(want)
    }
  })

  // Y8 — the port surface is one integer bound; the arithmetic lives here only.
  it('dateLabelStillHasNoGoTwinObligation', () => {
    expect(dateLabelSource).toMatch(/export function formatOccurrence/)
    expect(dateLabelSource).toMatch(/export function endTimeOfDay/)
    expect(dateLabelSource).toMatch(/export function durationLabel/)
    expect(whenFieldsSource).not.toMatch(/function endTimeOfDay/)
    expect(whenFieldsSource).not.toMatch(/function durationLabel/)
  })
})
