// Behaviour-identical port of internal/domain/recurrence.go. BOTH grammars, and
// the mode-branching nextOccurrence. Must stay byte-identical to the Go original:
// same first-token dispatch, same canonical-only parsing, same lattice search
// form (k=0 with a `cand > from` guard for monthly/yearly, j=0 for weekly), same
// month-end anchor-preserve (mode 1) vs ratchet (mode 2).
//
// Instance ids are minted as plain time-ordered UUIDs elsewhere; this file
// contains no hashing and no deterministic-id scheme, and a source test pins it.
// Pure: no Dexie, no React, no fetch, and (via dates.ts) no Date.

import {
  addDays,
  addMonths,
  dateOf,
  dayOfMonth,
  isValidDate,
  isValidDateTime,
  makeDateTime,
  nthWeekdayOfMonth,
  timeOfDay,
  weekday,
  ymd,
  type CivilDate,
  type CivilDateTime,
} from './dates'

// Mode names the two genuinely different recurrence behaviours. The mode is a
// property of the rule string's first token, never a stored column.
export type Mode = 'calendar' | 'completion'

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
export type Unit = 'DAY' | 'WEEK' | 'MONTH'

// Rule is a parsed recurrence rule of either grammar. Fields not relevant to the
// parsed mode/frequency keep their zero value, matching the Go struct.
export interface Rule {
  mode: Mode
  // --- calendar only ---
  freq: Freq | ''
  interval: number // 1..366
  byMonth: number // YEARLY only: 1..12
  byDay: number[] // WEEKLY only: 1..7 distinct, Monday-first order
  ordinal: number // MONTHLY ordinal-weekday only: 1..4 or -1
  ordDay: number // MONTHLY ordinal-weekday only
  byMonthDay: number // MONTHLY/YEARLY day-of-month: 1..31 or -1 (last day)
  // --- completion only ---
  after: number // 1..366
  unit: Unit | ''
}

function emptyRule(mode: Mode): Rule {
  return {
    mode,
    freq: '',
    interval: 0,
    byMonth: 0,
    byDay: [],
    ordinal: 0,
    ordDay: 0,
    byMonthDay: 0,
    after: 0,
    unit: '',
  }
}

const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

function weekdayFromCode(c: string): number | null {
  const i = WEEKDAY_CODES.indexOf(c)
  return i === -1 ? null : i
}

function codeFromWeekday(w: number): string {
  return w >= 0 && w < WEEKDAY_CODES.length ? WEEKDAY_CODES[w] : '??'
}

// canonInt reports whether raw is the canonical decimal form of some int in
// [lo, hi] (also permitting -1 when allowNegOne). "01", "+1", " 1" are rejected.
function canonInt(
  raw: string,
  lo: number,
  hi: number,
  allowNegOne: boolean,
): number | null {
  const n = Number(raw)
  if (!Number.isInteger(n)) return null
  if (String(n) !== raw) return null
  if (allowNegOne && n === -1) return n
  if (n < lo || n > hi) return null
  return n
}

interface KV {
  k: string
  v: string
}

function splitTokens(s: string): KV[] | null {
  const parts = s.split(';')
  const out: KV[] = []
  for (const p of parts) {
    const eq = p.indexOf('=')
    if (eq <= 0 || eq === p.length - 1) return null
    if (p.indexOf('=', eq + 1) >= 0) return null
    out.push({ k: p.slice(0, eq), v: p.slice(eq + 1) })
  }
  return out
}

function badRule(s: string): never {
  throw new Error(`invalid: not a canonical rrule: ${JSON.stringify(s)}`)
}

// parseRule accepts ONLY the canonical form of EITHER grammar and dispatches on
// the first token: "FREQ=" -> calendar, "AFTER=" -> completion. Throws on any
// non-canonical or mixed input.
export function parseRule(s: string): Rule {
  if (s.startsWith('FREQ=')) return parseCalendarRule(s)
  if (s.startsWith('AFTER=')) return parseCompletionRule(s)
  throw new Error(
    `invalid: rrule must start with FREQ= or AFTER=, got ${JSON.stringify(s)}`,
  )
}

function parseCompletionRule(s: string): Rule {
  const toks = splitTokens(s)
  if (!toks || toks.length !== 2) badRule(s)
  const t = toks as KV[]
  if (t[0].k !== 'AFTER' || t[1].k !== 'UNIT') badRule(s)
  const n = canonInt(t[0].v, 1, 366, false)
  if (n === null) badRule(s)
  const u = t[1].v
  if (u !== 'DAY' && u !== 'WEEK' && u !== 'MONTH') badRule(s)
  const r = emptyRule('completion')
  r.after = n as number
  r.unit = u
  return r
}

function parseCalendarRule(s: string): Rule {
  const toks = splitTokens(s)
  if (!toks || toks.length < 2) badRule(s)
  const t = toks as KV[]
  if (t[0].k !== 'FREQ' || t[1].k !== 'INTERVAL') badRule(s)
  const freq = t[0].v
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
    badRule(s)
  }
  const iv = canonInt(t[1].v, 1, 366, false)
  if (iv === null) badRule(s)

  const r = emptyRule('calendar')
  r.freq = freq as Freq
  r.interval = iv as number

  const rest = t.slice(2)
  switch (freq) {
    case 'DAILY':
      if (rest.length !== 0) badRule(s)
      break
    case 'WEEKLY': {
      if (rest.length !== 1 || rest[0].k !== 'BYDAY') badRule(s)
      const days = parseWeeklyByDay(rest[0].v)
      if (days === null) badRule(s)
      r.byDay = days as number[]
      break
    }
    case 'MONTHLY': {
      if (rest.length !== 1) badRule(s)
      if (rest[0].k === 'BYDAY') {
        const od = parseOrdinalByDay(rest[0].v)
        if (od === null) badRule(s)
        r.ordinal = (od as [number, number])[0]
        r.ordDay = (od as [number, number])[1]
      } else if (rest[0].k === 'BYMONTHDAY') {
        const n = canonInt(rest[0].v, 1, 31, true)
        if (n === null) badRule(s)
        r.byMonthDay = n as number
      } else {
        badRule(s)
      }
      break
    }
    case 'YEARLY': {
      if (
        rest.length !== 2 ||
        rest[0].k !== 'BYMONTH' ||
        rest[1].k !== 'BYMONTHDAY'
      ) {
        badRule(s)
      }
      const bm = canonInt(rest[0].v, 1, 12, false)
      if (bm === null) badRule(s)
      const bmd = canonInt(rest[1].v, 1, 31, true)
      if (bmd === null) badRule(s)
      r.byMonth = bm as number
      r.byMonthDay = bmd as number
      break
    }
  }
  return r
}

// parseWeeklyByDay accepts 1..7 distinct plain weekday codes in Monday-first
// order; no ordinal prefix is permitted.
function parseWeeklyByDay(v: string): number[] | null {
  const fields = v.split(',')
  if (fields.length < 1 || fields.length > 7) return null
  const out: number[] = []
  let last = -1
  for (const f of fields) {
    const w = weekdayFromCode(f)
    if (w === null) return null
    if (w <= last) return null // distinct AND ascending Monday-first
    last = w
    out.push(w)
  }
  return out
}

// parseOrdinalByDay accepts exactly one entry with exactly one ordinal prefix:
// 1, 2, 3, 4 or -1, then a plain weekday code.
function parseOrdinalByDay(v: string): [number, number] | null {
  if (v.indexOf(',') >= 0 || v.length < 3) return null
  const code = v.slice(v.length - 2)
  const w = weekdayFromCode(code)
  if (w === null) return null
  const ord = canonInt(v.slice(0, v.length - 2), 1, 4, true)
  if (ord === null) return null
  return [ord, w]
}

// ruleToString is the canonical serialization. parseRule(ruleToString(r)) === r.
export function ruleToString(r: Rule): string {
  if (r.mode === 'completion') {
    return `AFTER=${r.after};UNIT=${r.unit}`
  }
  const base = `FREQ=${r.freq};INTERVAL=${r.interval}`
  switch (r.freq) {
    case 'WEEKLY':
      return base + ';BYDAY=' + r.byDay.map(codeFromWeekday).join(',')
    case 'MONTHLY':
      if (r.ordinal !== 0) {
        return base + ';BYDAY=' + String(r.ordinal) + codeFromWeekday(r.ordDay)
      }
      return base + ';BYMONTHDAY=' + String(r.byMonthDay)
    case 'YEARLY':
      return base + `;BYMONTH=${r.byMonth};BYMONTHDAY=${r.byMonthDay}`
    default: // DAILY
      return base
  }
}

// ruleMode dispatches on the first token, exactly as parseRule does, without a
// full parse.
export function ruleMode(s: string): Mode | null {
  if (s.startsWith('FREQ=')) return 'calendar'
  if (s.startsWith('AFTER=')) return 'completion'
  return null
}

// maxOccurrenceSteps bounds every forward search.
const MAX_OCCURRENCE_STEPS = 100000

// nextOccurrence returns the series' next occurrence. It BRANCHES on r.mode, and
// the two parameters mean different things in each branch:
//
//   calendar   — `from` is the completed instance's lattice point and `today`
//                is a FLOOR. Result: the earliest lattice point strictly after
//                `from` whose DATE is on or after `today`. Missed occurrences
//                are skipped. Invariant: next > from.
//
//   completion — `today` IS the completion date and is the sole date input;
//                `from`'s DATE IS IGNORED. Result: today + interval. There is no
//                floor and no lattice. Invariant: dateOf(next) > today. `next`
//                MAY be earlier than `from` — that is correct.
//
// In BOTH modes the time of day is carried verbatim from `from`.
export function nextOccurrence(
  r: Rule,
  from: CivilDateTime,
  today: CivilDate,
): CivilDateTime {
  if (!isValidDateTime(from)) {
    throw new Error(`invalid: nextOccurrence: bad from ${JSON.stringify(from)}`)
  }
  if (!isValidDate(today)) {
    throw new Error(`invalid: nextOccurrence: bad today ${JSON.stringify(today)}`)
  }
  const tod = timeOfDay(from)

  if (r.mode === 'completion') {
    let nd: CivilDate
    switch (r.unit) {
      case 'DAY':
        nd = addDays(today, r.after)
        break
      case 'WEEK':
        nd = addDays(today, r.after * 7)
        break
      case 'MONTH':
        nd = addMonths(today, r.after)
        break
      default:
        throw new Error(`invalid: nextOccurrence: bad unit ${JSON.stringify(r.unit)}`)
    }
    return makeDateTime(nd, tod)
  }

  const f = dateOf(from)
  const take = (cand: CivilDate | null): CivilDateTime | null => {
    if (cand !== null && cand > f && cand >= today) return makeDateTime(cand, tod)
    return null
  }

  switch (r.freq) {
    case 'DAILY':
      for (let k = 1; k <= MAX_OCCURRENCE_STEPS; k++) {
        const got = take(addDays(f, k * r.interval))
        if (got !== null) return got
      }
      break
    case 'WEEKLY': {
      const w0 = addDays(f, -weekday(f)) // Monday of f's week
      for (let j = 0; j <= MAX_OCCURRENCE_STEPS; j++) {
        const block = addDays(w0, j * r.interval * 7)
        for (const wd of r.byDay) {
          const got = take(addDays(block, wd))
          if (got !== null) return got
        }
      }
      break
    }
    case 'MONTHLY': {
      const [y, m] = ymd(f)
      const base = y * 12 + (m - 1)
      for (let k = 0; k <= MAX_OCCURRENCE_STEPS; k++) {
        const idx = base + k * r.interval
        const ny = Math.trunc(idx / 12)
        const nm = (idx % 12) + 1
        const cand =
          r.ordinal !== 0
            ? nthWeekdayOfMonth(ny, nm, r.ordDay, r.ordinal)
            : dayOfMonth(ny, nm, r.byMonthDay) // clamp the OUTPUT, never the anchor
        const got = take(cand)
        if (got !== null) return got
      }
      break
    }
    case 'YEARLY': {
      const [y] = ymd(f)
      for (let k = 0; k <= MAX_OCCURRENCE_STEPS; k++) {
        const cand = dayOfMonth(y + k * r.interval, r.byMonth, r.byMonthDay)
        const got = take(cand)
        if (got !== null) return got
      }
      break
    }
  }
  throw new Error(
    `invalid: nextOccurrence: no lattice point found for ${JSON.stringify(ruleToString(r))}`,
  )
}
