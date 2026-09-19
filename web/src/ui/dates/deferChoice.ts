// deferChoice — the defer picker's rules (M12 §3.2): the earliest pick is
// tomorrow, the quick picks are Tomorrow and Next Monday (deduped on a
// Sunday), and the guard that rejects a typed today-or-past value.
//
// A pure module, not a component, for the same react-refresh reason
// whenSeed.ts records. Its only import is the civil-date port — no React, no
// Dexie and no Date anywhere in this file.

import { addDays, weekday, type CivilDate } from '../../domain/dates'

export const DEFER_TOO_EARLY = 'Defer to tomorrow or later.'

// earliestDefer — the earliest legal pick: tomorrow.
export function earliestDefer(today: CivilDate): CivilDate {
  return addDays(today, 1)
}

// nextMonday — the first Monday STRICTLY after today, in the domain's
// Monday-first week (weekday(): Mon = 0 … Sun = 6).
export function nextMonday(today: CivilDate): CivilDate {
  return addDays(today, 7 - weekday(today))
}

export interface DeferPick {
  label: 'Tomorrow' | 'Next Monday'
  date: CivilDate
}

// deferPicks — [Tomorrow, Next Monday], or just [Tomorrow] when they land on
// the same day (Sunday — U5, decided: two chips that write the same value
// are noise).
export function deferPicks(today: CivilDate): DeferPick[] {
  const tomorrow = earliestDefer(today)
  const monday = nextMonday(today)
  if (monday === tomorrow) return [{ label: 'Tomorrow', date: tomorrow }]
  return [
    { label: 'Tomorrow', date: tomorrow },
    { label: 'Next Monday', date: monday },
  ]
}

// deferError — §3.2's guard. null when the value is untouched (equals its
// seed, even a legacy today-or-past value), null when it is null (Clear),
// null when it is after today; otherwise the rejection message.
export function deferError(
  value: CivilDate | null,
  seed: CivilDate | null,
  today: CivilDate,
): string | null {
  if (value === seed) return null
  if (value === null) return null
  if (value > today) return null
  return DEFER_TOO_EARLY
}
