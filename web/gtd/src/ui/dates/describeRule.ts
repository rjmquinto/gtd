// describeRule renders a parsed recurrence Rule as human wording for a badge or
// a panel helper line. TypeScript-only: Go never renders a rule, so this is
// deliberately NOT part of the Go<->TS port and NOT fixture-shared. Only the
// machine grammar (recurrence.ts) is shared, so the two languages can never
// disagree about behaviour while wording things however they like.

import { parseRule, type Rule } from '../../domain/recurrence'

const WEEKDAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

const MONTH_NAMES = [
  '',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const ORDINALS: Record<number, string> = {
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
  [-1]: 'last',
}

function every(interval: number, unit: string): string {
  return interval === 1 ? `every ${unit}` : `every ${interval} ${unit}s`
}

function describeParsed(r: Rule): string {
  if (r.mode === 'completion') {
    const unit = r.unit.toLowerCase()
    const n = r.after
    return `${n} ${unit}${n === 1 ? '' : 's'} after completion`
  }
  switch (r.freq) {
    case 'DAILY':
      return r.interval === 1 ? 'every day' : `every ${r.interval} days`
    case 'WEEKLY': {
      const days = r.byDay.map((w) => WEEKDAY_NAMES[w]).join(', ')
      return `${every(r.interval, 'week')} on ${days}`
    }
    case 'MONTHLY': {
      if (r.ordinal !== 0) {
        const ord = ORDINALS[r.ordinal] ?? `${r.ordinal}th`
        return `the ${ord} ${WEEKDAY_NAMES[r.ordDay]} of ${every(r.interval, 'month')}`
      }
      const day =
        r.byMonthDay === -1 ? 'the last day' : `day ${r.byMonthDay}`
      return `${day} of ${every(r.interval, 'month')}`
    }
    case 'YEARLY': {
      const day = r.byMonthDay === -1 ? 'the last day' : String(r.byMonthDay)
      return `${MONTH_NAMES[r.byMonth]} ${day}, ${every(r.interval, 'year')}`
    }
    default:
      return 'repeats'
  }
}

// describeRule takes the canonical rrule string. An unparseable string (should
// never reach a badge) falls back to a neutral word rather than throwing into a
// render.
export function describeRule(rrule: string): string {
  try {
    return describeParsed(parseRule(rrule))
  } catch {
    return 'repeats'
  }
}
