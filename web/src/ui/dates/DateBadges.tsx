// DateBadges — the per-row scheduling badges shared by Engage, project detail
// and Inbox.
//
//   Overdue · due <date>          red   (due_date strictly before today)
//   Due today                     amber (due_date === today — NOT overdue)
//   Due <date>                    gray  (due_date after today)
//   Deferred until <date>         blue  (defer_date strictly after today)
//   <occurrence chip>             gray  ("Mon 9 Mar" or "Mon 9 Mar, 2pm")
//   Repeats <describeRule(rule)>  gray
//   Repeating: N open — keep one  amber (every member of a duplicated series)
//
// Display rule for the occurrence chip: a T00:00 time renders date-only; any
// other time renders with it. The occurrence time NEVER affects the overdue
// badge — that is due_date only, against local today.

import type { ItemRow } from '../../db/schema'
import { isDeferred, isDueToday, isOverdue } from '../../db/queries'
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

  if (row.due_date !== null) {
    if (isOverdue(row, today)) {
      badges.push({
        key: 'overdue',
        text: `Overdue · due ${row.due_date}`,
        className: 'bg-red-100 text-red-800',
      })
    } else if (isDueToday(row, today)) {
      badges.push({
        key: 'due',
        text: 'Due today',
        className: 'bg-amber-100 text-amber-800',
      })
    } else {
      badges.push({
        key: 'due',
        text: `Due ${row.due_date}`,
        className: 'bg-gray-100 text-gray-700',
      })
    }
  }

  if (isDeferred(row, today)) {
    badges.push({
      key: 'deferred',
      text: `Deferred until ${row.defer_date}`,
      className: 'bg-blue-100 text-blue-800',
    })
  }

  if (row.occurrence_date !== null) {
    badges.push({
      key: 'occ',
      text: formatOccurrence(row.occurrence_date),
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
    <span className="flex flex-wrap gap-1">
      {badges.map((b) => (
        <span key={b.key} className={'rounded px-1 text-xs ' + b.className}>
          {b.text}
        </span>
      ))}
    </span>
  )
}
