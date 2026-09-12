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
// The container is `min-w-0 shrink … whitespace-nowrap`, NOT `flex-wrap`
// (M11 §2.9): both consumers (Engage, project rows) are now a fixed one-line
// meta row, so wrapping here would grow the row. `min-w-0` lets it actually
// shrink inside a flex meta line instead of forcing the row wider — a real
// browser measurement on an early R1 gap-1 fix (without this) showed dated
// rows losing every context chip at every width. Give-way order among the
// badges themselves: the primary (first) badge truncates last (`shrink`);
// every later badge (a repeat rule, the duplicate count) shrinks first
// (`shrink-[100]`). ContextChips' "+N" overflow (`shrink-0`) never shrinks —
// it yields before nothing here.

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

interface DateBadgesProps {
  row: ItemRow
  today: string
  /** open-instance count for this row's series, when > 1 (the duplicate flag). */
  duplicateCount?: number
}

export function DateBadges({ row, today, duplicateCount }: DateBadgesProps) {
  const badges: { key: string; text: string; className: string }[] = []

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
  return (
    <span className="flex min-w-0 shrink gap-1 overflow-hidden whitespace-nowrap">
      {badges.map((b, i) => (
        <span
          key={b.key}
          className={
            'rounded px-1 text-xs ' +
            b.className +
            // The primary (first) badge truncates rather than shrinks away —
            // it is the one that matters most, so it gives way LAST among the
            // date badges. Every later badge (a repeat rule, the duplicate
            // count) shrinks more eagerly, before the primary badge does.
            (i === 0 ? ' min-w-0 shrink truncate' : ' min-w-0 shrink-[100] truncate')
          }
        >
          {b.text}
        </span>
      ))}
    </span>
  )
}
