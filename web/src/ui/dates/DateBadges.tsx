// DateBadges — the per-row scheduling badges shared by Engage, project detail
// and Inbox.
//
//   Deferred until <date>         blue  (defer_date strictly after today)
//   On <date>[, <time>]           gray  (occurrence chip, rrule === null — a
//                                        one-off; "On " prefix is the at-a-
//                                        glance tell)
//   <date>[, <time>]              gray  (occurrence chip, rrule !== null —
//                                        the first occurrence of a repeat)
//   Repeats <describeRule(rule)>  gray
//   Repeating: N open — keep one  amber (every member of a duplicated series)
//
// Display rule for the occurrence chip: a T00:00 time renders date-only; any
// other time renders with it. There is no overdue or due-today badge — M10
// retired the deadline field entirely and nothing replaces it. A past
// occurrence is not styled differently; the date itself is the signal, and
// sortNext floats it to the top of the Next list.
//
// R3.4 — `part` splits the badges for the protected-head/droppable-tail row
// (rowLayout.ts's ROW_HEAD / ROW_META). Neither part renders a container
// element: this always returns bare badge spans (a Fragment) or null, so the
// caller places them directly. `'head'` is the primary badge — the deferral
// if the row is deferred, otherwise the occurrence — and it TRUNCATES
// (`min-w-0 shrink truncate`) rather than disappearing, because it is the
// most useful item on the row. `'tail'` is every later badge (a repeat rule,
// the duplicate count); each is `shrink-0` — whole or dropped by ROW_META's
// line-wrap, never partially shown, because a wrapped-away badge would
// otherwise still claim its flex-basis width (a "ghost" gap) if it were
// merely shrunk instead. `'all'` (the default) renders every badge in one
// fragment, head classes on the first and tail classes on the rest, so
// existing non-row consumers (and the M10 tests) are unchanged.
import type { ItemRow } from '../../db/schema'
import { isDeferred } from '../../db/queries'
import { describeRule } from './describeRule'

const MONTHS = [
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
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function ymd(d: string): [number, number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))]
}

// weekdayIndex — 0 = Sunday, via a local Date built from components (never a
// string parse, which would be UTC).
function weekdayIndex(y: number, m: number, day: number): number {
  return new Date(y, m - 1, day).getDay()
}

function formatOccurrence(occ: string): string {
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

interface Badge {
  key: string
  text: string
  className: string
}

const HEAD_SUFFIX = ' min-w-0 shrink truncate'
const TAIL_SUFFIX = ' shrink-0'

function badgeSpan(b: Badge, suffix: string): JSX.Element {
  return (
    <span key={b.key} className={'rounded px-1 text-xs ' + b.className + suffix}>
      {b.text}
    </span>
  )
}

interface DateBadgesProps {
  row: ItemRow
  today: string
  /** open-instance count for this row's series, when > 1 (the duplicate flag). */
  duplicateCount?: number
  part?: 'head' | 'tail' | 'all'
}

export function DateBadges({
  row,
  today,
  duplicateCount,
  part = 'all',
}: DateBadgesProps): JSX.Element | null {
  const badges: Badge[] = []

  if (isDeferred(row, today)) {
    badges.push({
      key: 'deferred',
      text: `Deferred until ${row.defer_date}`,
      className: 'bg-blue-100 text-blue-800',
    })
  }

  if (row.occurrence_date !== null) {
    const formatted = formatOccurrence(row.occurrence_date)
    badges.push({
      key: 'occ',
      text: row.rrule === null ? `On ${formatted}` : formatted,
      className: 'bg-gray-100 text-gray-700',
    })
  }

  if (row.rrule !== null) {
    badges.push({
      key: 'rrule',
      text: `Repeats ${describeRule(row.rrule)}`,
      className: 'bg-gray-100 text-gray-700',
    })
  }

  if (duplicateCount !== undefined && duplicateCount > 1) {
    badges.push({
      key: 'dup',
      text: `Repeating: ${duplicateCount} open — keep one`,
      className: 'bg-amber-100 text-amber-800',
    })
  }

  if (badges.length === 0) return null

  if (part === 'head') {
    return badgeSpan(badges[0], HEAD_SUFFIX)
  }
  if (part === 'tail') {
    const tail = badges.slice(1)
    if (tail.length === 0) return null
    return <>{tail.map((b) => badgeSpan(b, TAIL_SUFFIX))}</>
  }
  return (
    <>
      {badges.map((b, i) => badgeSpan(b, i === 0 ? HEAD_SUFFIX : TAIL_SUFFIX))}
    </>
  )
}
