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

// formatOccurrence — the house date style: "Mon 9 Mar", or "Mon 9 Mar, 2pm"
// when the time is not midnight. Moved verbatim from DateBadges.tsx.
export function formatOccurrence(occ: CivilDateTime): string {
  const [y, m, d] = ymd(occ)
  const time = occ.slice(11, 16)
  const base = `${WEEKDAYS[weekdayIndex(y, m, d)]} ${d} ${MONTHS[m - 1]}`
  if (time === '00:00') return base
  const [hh, mm] = [Number(time.slice(0, 2)), Number(time.slice(3, 5))]
  const ampm = hh < 12 ? 'am' : 'pm'
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  const t = mm === 0 ? `${h12}${ampm}` : `${h12}:${String(mm).padStart(2, '0')}${ampm}`
  return `${base}, ${t}`
}

// deferLabel — the house style for a defer date: "From Sun 20 Sep". Used on
// row badges (DateBadges) and in the Inbox's Deferred group alike, so the two
// wordings cannot drift.
export function deferLabel(d: CivilDate): string {
  return 'From ' + formatOccurrence(`${d}T00:00`)
}
