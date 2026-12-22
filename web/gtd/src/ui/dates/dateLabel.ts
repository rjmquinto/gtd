// dateLabel — the ONE date-formatting module shared by DateBadges (rows) and
// the Inbox's Deferred group, so the two wordings can never drift (C39). A
// pure module, not a component, for the same react-refresh reason whenSeed.ts
// records — exporting it from DateBadges.tsx would also drag that component
// into the Inbox's chunk.
//
// Type-only import from ../../domain/dates: no runtime dependency.

import type { CivilDate, CivilDateTime } from '../../domain/dates'

export const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function ymd(d: string): [number, number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))]
}

// weekdayIndex — 0 = Sunday, via a local Date built from components (never a
// string parse, which would be UTC).
export function weekdayIndex(y: number, m: number, day: number): number {
  return new Date(y, m - 1, day).getDay()
}

// clock12 renders one HH:MM point as its 12-hour parts: the numeral (no
// meridiem) and the meridiem letter pair.
function clock12(hh: number, mm: number): { numeral: string; ampm: 'am' | 'pm' } {
  const ampm = hh < 12 ? 'am' : 'pm'
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  const numeral = mm === 0 ? `${h12}` : `${h12}:${String(mm).padStart(2, '0')}`
  return { numeral, ampm }
}

// formatClockTime renders one "HH:MM" wall time as its 12-hour house style
// ("2pm", "12:15am") — the same rendering formatOccurrence uses for each
// endpoint of a range. Used by the When control's live duration line ("45
// minutes — ends 12:15am the next day"), which is client-only presentation.
export function formatClockTime(hhmm: string): string {
  const hh = Number(hhmm.slice(0, 2))
  const mm = Number(hhmm.slice(3, 5))
  const { numeral, ampm } = clock12(hh, mm)
  return `${numeral}${ampm}`
}

// formatOccurrence — the house date style: "Mon 9 Mar", or "Mon 9 Mar, 2pm"
// when the time is not midnight. With minutes (M17, §3.4) it reads
// "Mon 9 Mar, 2–3pm": the shared meridiem is elided when the window does not
// cross midnight, and a crossing window appends "+1" and never elides. A
// T00:00 start WITH minutes is a real midnight start (minutes are only
// written when a start time was chosen), so it renders as a window too:
// "Mon 9 Mar, 12–1am" (v1.34.0). With no minutes the output is
// BYTE-IDENTICAL to the pre-M17 formatter, and T00:00 stays date-only.
export function formatOccurrence(occ: CivilDateTime, minutes?: number | null): string {
  const [y, m, d] = ymd(occ)
  const time = occ.slice(11, 16)
  const base = `${WEEKDAYS[weekdayIndex(y, m, d)]} ${d} ${MONTHS[m - 1]}`
  if (time === '00:00' && minutes == null) return base
  const [hh, mm] = [Number(time.slice(0, 2)), Number(time.slice(3, 5))]
  const start = clock12(hh, mm)
  if (minutes == null) {
    return `${base}, ${start.numeral}${start.ampm}`
  }
  const end = endTimeOfDay(occ, minutes)
  const [eh, em] = end.time.split(':').map(Number)
  const endClock = clock12(eh, em)
  const elideStart = !end.nextDay && start.ampm === endClock.ampm
  const startText = elideStart ? start.numeral : `${start.numeral}${start.ampm}`
  const endText = `${endClock.numeral}${endClock.ampm}`
  const suffix = end.nextDay ? '+1' : ''
  return `${base}, ${startText}–${endText}${suffix}`
}

// endTimeOfDay (M17) computes an occurrence's end clock time from its start
// and a duration in minutes: nextDay is true when the window crosses local
// midnight. Client-only arithmetic — Go never computes an end (§3.4).
export function endTimeOfDay(occ: CivilDateTime, minutes: number): { time: string; nextDay: boolean } {
  const time = occ.slice(11, 16)
  const hh = Number(time.slice(0, 2))
  const mm = Number(time.slice(3, 5))
  const total = hh * 60 + mm + minutes
  const endTotal = total % 1440
  const nextDay = total >= 1440
  const eh = Math.floor(endTotal / 60)
  const em = endTotal % 60
  return { time: `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`, nextDay }
}

// durationLabel (M17) renders a minute count in words: "1 hour 30 minutes",
// "45 minutes", "12 hours". Client-only — this is the live line in the When
// control's end-time editor.
export function durationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  const parts: string[] = []
  if (hours > 0) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`)
  if (mins > 0 || hours === 0) parts.push(`${mins} minute${mins === 1 ? '' : 's'}`)
  return parts.join(' ')
}

// deferLabel — the house style for a defer date: "From Sun 20 Sep". Used on
// row badges (DateBadges) and in the Inbox's Deferred group alike, so the two
// wordings cannot drift.
export function deferLabel(d: CivilDate): string {
  return 'From ' + formatOccurrence(`${d}T00:00`)
}
