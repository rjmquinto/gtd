// Behaviour-identical port of internal/domain/dates.go. Civil calendar dates and
// wall-clock datetimes with NO timezone, NO offset, NO seconds. Arithmetic is
// hand-rolled over (y, m, d) integers and this file reads no JS clock at all — a
// source-level test pins that — so it stays a byte-identical port of the Go
// original. The client reads "now" in exactly one place, queries.localToday(),
// and threads the resulting string in as an argument everywhere else.
//
// Pure: no Dexie, no React, no fetch.

// CivilDate is a local calendar day, "YYYY-MM-DD".
export type CivilDate = string
// CivilDateTime is a local wall-clock datetime, "YYYY-MM-DDTHH:MM". Fixed width,
// so byte order === chronological order.
export type CivilDateTime = string

// Weekday: 0 = Monday … 6 = Sunday, matching BYDAY listing order.
export const Mon = 0
export const Tue = 1
export const Wed = 2
export const Thu = 3
export const Fri = 4
export const Sat = 5
export const Sun = 6

// idiv is Go integer division: truncation toward zero. JS `%` already matches
// Go's `%` for the sign of the dividend, so only division needs a helper.
function idiv(a: number, b: number): number {
  return Math.trunc(a / b)
}

// --- civil-day arithmetic (Hinnant's algorithms, no Date) -----------------

// daysFromCivil returns days since 1970-01-01 for the proleptic Gregorian date.
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y
  const era = idiv(yy >= 0 ? yy : yy - 399, 400)
  const yoe = yy - era * 400
  const mp = m > 2 ? m - 3 : m + 9
  const doy = idiv(153 * mp + 2, 5) + d - 1
  const doe = yoe * 365 + idiv(yoe, 4) - idiv(yoe, 100) + doy
  return era * 146097 + doe - 719468
}

// civilFromDays is the inverse of daysFromCivil.
function civilFromDays(z: number): [number, number, number] {
  z += 719468
  const era = idiv(z >= 0 ? z : z - 146096, 146097)
  const doe = z - era * 146097
  const yoe = idiv(doe - idiv(doe, 1460) + idiv(doe, 36524) - idiv(doe, 146096), 365)
  let y = yoe + era * 400
  const doy = doe - (365 * yoe + idiv(yoe, 4) - idiv(yoe, 100))
  const mp = idiv(5 * doy + 2, 153)
  const d = doy - idiv(153 * mp + 2, 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  if (m <= 2) y++
  return [y, m, d]
}

// daysInMonth is leap-year aware (full Gregorian rule: 2000 leap, 1900 not).
export function daysInMonth(y: number, m: number): number {
  switch (m) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    case 2:
      return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28
  }
  return 0
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

// makeDate builds a CivilDate from calendar components. It does not validate.
export function makeDate(y: number, m: number, d: number): CivilDate {
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`
}

// makeDateTime joins a CivilDate and an "HH:MM" wall time.
export function makeDateTime(d: CivilDate, hhmm: string): CivilDateTime {
  return `${d}T${hhmm}`
}

function isDigits(s: string): boolean {
  if (s === '') return false
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 48 || c > 57) return false
  }
  return true
}

// parseDate accepts ONLY the canonical form: exactly ten chars, dddd-dd-dd, a
// month in 1..12 and a day in 1..daysInMonth. Throws on anything else.
export function parseDate(s: string): CivilDate {
  if (s.length !== 10 || s[4] !== '-' || s[7] !== '-') {
    throw new Error(`invalid: date must be YYYY-MM-DD, got ${JSON.stringify(s)}`)
  }
  const ys = s.slice(0, 4)
  const ms = s.slice(5, 7)
  const ds = s.slice(8, 10)
  if (!isDigits(ys) || !isDigits(ms) || !isDigits(ds)) {
    throw new Error(`invalid: date must be YYYY-MM-DD, got ${JSON.stringify(s)}`)
  }
  const y = Number(ys)
  const m = Number(ms)
  const d = Number(ds)
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) {
    throw new Error(`invalid: not a real calendar date: ${JSON.stringify(s)}`)
  }
  return s
}

export function isValidDate(d: string): boolean {
  try {
    parseDate(d)
    return true
  } catch {
    return false
  }
}

// ymd splits a canonical CivilDate into calendar components.
export function ymd(d: CivilDate): [number, number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))]
}

// addDays returns the date n days after d (n may be negative).
export function addDays(d: CivilDate, n: number): CivilDate {
  const [y, m, day] = ymd(d)
  const [ny, nm, nd] = civilFromDays(daysFromCivil(y, m, day) + n)
  return makeDate(ny, nm, nd)
}

// addMonths returns the date n months after d, CLAMPING the day of month:
// 31 Jan + 1 month -> 28 Feb. The stored value is never used as a running anchor.
export function addMonths(d: CivilDate, n: number): CivilDate {
  const [y, m, day0] = ymd(d)
  const total = y * 12 + (m - 1) + n
  let ny = idiv(total, 12)
  let nm = total % 12
  if (nm < 0) {
    nm += 12
    ny--
  }
  nm++ // back to 1-based
  let day = day0
  const max = daysInMonth(ny, nm)
  if (day > max) day = max
  return makeDate(ny, nm, day)
}

// weekday returns d's weekday, Monday-first (0 = Monday).
export function weekday(d: CivilDate): number {
  const [y, m, day] = ymd(d)
  const z = daysFromCivil(y, m, day)
  // 1970-01-01 was a Thursday -> index 3 in a Monday-first week.
  return (((z + 3) % 7) + 7) % 7
}

// diffDays returns d - o in whole days.
export function diffDays(d: CivilDate, o: CivilDate): number {
  const [y1, m1, d1] = ymd(d)
  const [y2, m2, d2] = ymd(o)
  return daysFromCivil(y1, m1, d1) - daysFromCivil(y2, m2, d2)
}

// dayOfMonth resolves a day-of-month spec within one month. day is 1..31 or -1
// (last day). A day past the month's end CLAMPS to the last day.
export function dayOfMonth(y: number, m: number, day: number): CivilDate {
  const last = daysInMonth(y, m)
  if (day === -1 || day > last) day = last
  return makeDate(y, m, day)
}

// nthWeekdayOfMonth resolves an ordinal weekday within one month. ordinal is
// 1..4 or -1 (last). Returns null only when the month has no such occurrence
// (reachable only for a 5th, which the grammar forbids).
export function nthWeekdayOfMonth(
  y: number,
  m: number,
  w: number,
  ordinal: number,
): CivilDate | null {
  if (ordinal === -1) {
    const last = makeDate(y, m, daysInMonth(y, m))
    const back = (weekday(last) - w + 7) % 7
    return addDays(last, -back)
  }
  const first = makeDate(y, m, 1)
  const fwd = (w - weekday(first) + 7) % 7
  const day = 1 + fwd + (ordinal - 1) * 7
  if (day > daysInMonth(y, m)) return null
  return makeDate(y, m, day)
}

// --- civil datetime ------------------------------------------------------

// parseDateTime accepts ONLY the canonical form: exactly sixteen chars, a valid
// CivilDate, then 'T', then HH:MM (00..23 : 00..59). A bare YYYY-MM-DD is
// REJECTED — a date-only value stores T00:00. Throws on anything else.
export function parseDateTime(s: string): CivilDateTime {
  if (s.length !== 16 || s[10] !== 'T' || s[13] !== ':') {
    throw new Error(
      `invalid: datetime must be YYYY-MM-DDTHH:MM, got ${JSON.stringify(s)}`,
    )
  }
  if (!isValidDate(s.slice(0, 10))) {
    throw new Error(`invalid: datetime has a bad date part: ${JSON.stringify(s)}`)
  }
  const hs = s.slice(11, 13)
  const ms = s.slice(14, 16)
  if (!isDigits(hs) || !isDigits(ms)) {
    throw new Error(
      `invalid: datetime must be YYYY-MM-DDTHH:MM, got ${JSON.stringify(s)}`,
    )
  }
  if (Number(hs) > 23 || Number(ms) > 59) {
    throw new Error(`invalid: datetime has a bad time part: ${JSON.stringify(s)}`)
  }
  return s
}

export function isValidDateTime(t: string): boolean {
  try {
    parseDateTime(t)
    return true
  } catch {
    return false
  }
}

// dateOf returns the date half of a canonical CivilDateTime.
export function dateOf(t: CivilDateTime): CivilDate {
  return t.slice(0, 10)
}

// timeOfDay returns the "HH:MM" half of a canonical CivilDateTime.
export function timeOfDay(t: CivilDateTime): string {
  return t.slice(11, 16)
}

// withDate returns the same wall time on a different day.
export function withDate(t: CivilDateTime, d: CivilDate): CivilDateTime {
  return d + t.slice(10)
}

// --- occurrence length (M17) -----------------------------------------------

// MAX_OCCURRENCE_MINUTES is the largest legal occurrence length: 1439
// minutes, i.e. strictly less than 24 hours. Multi-day spans are out of the
// model.
export const MAX_OCCURRENCE_MINUTES = 1439

// validOccurrenceMinutes reports whether n is a legal occurrence length:
// 0 < n < 1440. NULL/absent is handled by the caller.
export function validOccurrenceMinutes(n: number): boolean {
  return n > 0 && n <= MAX_OCCURRENCE_MINUTES
}

// checkOccurrenceMinutes is the one-directional extra the TS side always has
// over the Go original (§ the validate pair): it THROWS on anything that is
// not a whole number in range, and returns the canonical value to store —
// null passes through unchanged. This is what keeps the whole-batch-400
// surface (a non-integer occurrence_minutes) unreachable from the client: the
// only producer is this function.
export function checkOccurrenceMinutes(n: number | null): number | null {
  if (n === null) return null
  if (!Number.isInteger(n) || !validOccurrenceMinutes(n)) {
    throw new Error(`invalid: occurrence_minutes must be a whole number between 1 and 1439, got ${n}`)
  }
  return n
}
