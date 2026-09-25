// WhenFields — the "when does this happen" editor: a one-off anchor, or a
// two-mode recurrence, or nothing. Four tabs:
//
//   "No date"               -> clears both the rule and the anchor
//   "On a date"             -> a one-off: sets the anchor, no rule
//   "On a schedule"         -> mode 1, calendar-anchored, emits FREQ=…
//   "After I complete it"   -> mode 2, completion-anchored, emits AFTER=…
//
// It NEVER hand-builds the rrule string: it assembles a Rule and serializes it
// through recurrence.ruleToString(). The anchor is built through
// dates.makeDateTime() — with no time chosen it is T00:00. Switching between
// the two repeat modes DISCARDS the other mode's qualifiers (there is no
// honest translation from "2nd Tuesday" to "every N days") and keeps the
// anchor. Switching to "On a date" from either repeat mode keeps the anchor
// and drops the rule; switching from "On a date" to a repeat mode keeps the
// anchor as the first occurrence.
//
// Output is reported up via onChange as a WhenValue (db/mutate.ts — this
// control is the only place in the client that constructs one). `today` is
// threaded in (no clock read here) to seed mode 2's "next due" and to default
// a fresh one-off's date.

import { useEffect, useMemo, useState } from 'react'
import { addDays, addMonths, makeDateTime } from '../../domain/dates'
import {
  parseRule,
  ruleToString,
  type Freq,
  type Rule,
  type Unit,
} from '../../domain/recurrence'
import type { WhenValue } from '../../db/mutate'

export type Mode = 'none' | 'once' | 'calendar' | 'completion'

interface WhenFieldsProps {
  value: WhenValue
  today: string
  onChange: (v: WhenValue) => void
  // modes — M15: restrict the visible tablist to a subset, in the existing
  // relative order. Undefined (every pre-M15 mount) renders all four,
  // byte-identical to before. A DISPLAY FILTER ONLY: it changes nothing about
  // the emitted WhenValue, the mount-time re-emit or the seeding rules — the
  // excluded tabs are simply absent from the DOM, never disabled or hidden.
  modes?: Mode[]
}

type MonthlyKind = 'day' | 'weekday'

const MODE_TABS: [Mode, string][] = [
  ['none', 'No date'],
  ['once', 'On a date'],
  ['calendar', 'On a schedule'],
  ['completion', 'After I complete it'],
]

const FREQS: Freq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']
const FREQ_LABEL: Record<Freq, string> = {
  DAILY: 'Daily',
  WEEKLY: 'Weekly',
  MONTHLY: 'Monthly',
  YEARLY: 'Yearly',
}
const UNIT_LABEL: Record<Unit, string> = {
  DAY: 'days',
  WEEK: 'weeks',
  MONTH: 'months',
}
const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
const ORDINALS: { value: number; label: string }[] = [
  { value: 1, label: '1st' },
  { value: 2, label: '2nd' },
  { value: 3, label: '3rd' },
  { value: 4, label: '4th' },
  { value: -1, label: 'Last' },
]

interface EditorState {
  mode: Mode
  freq: Freq
  interval: number
  weekDays: number[]
  monthlyKind: MonthlyKind
  monthDay: number
  monthLastDay: boolean
  ordinal: number
  ordWeekday: number
  yearMonth: number
  yearDay: number
  yearLastDay: boolean
  after: number
  unit: Unit
  anchorDate: string
  anchorTime: string | null
  anchorTouched: boolean
}

function initialState(value: WhenValue, today: string): EditorState {
  const base: EditorState = {
    mode: 'none',
    freq: 'WEEKLY',
    interval: 1,
    weekDays: [0],
    monthlyKind: 'day',
    monthDay: 1,
    monthLastDay: false,
    ordinal: 1,
    ordWeekday: 0,
    yearMonth: 1,
    yearDay: 1,
    yearLastDay: false,
    after: 1,
    unit: 'DAY',
    anchorDate: today,
    anchorTime: null,
    anchorTouched: false,
  }
  if (value.kind === 'none') return base
  if (value.kind === 'once') {
    const anchorDate = value.occurrenceDate.slice(0, 10)
    const t = value.occurrenceDate.slice(11, 16)
    const anchorTime = t === '00:00' ? null : t
    return { ...base, mode: 'once', anchorDate, anchorTime, anchorTouched: true }
  }
  let r: Rule
  try {
    r = parseRule(value.rrule)
  } catch {
    return base
  }
  const anchorDate = value.occurrenceDate.slice(0, 10)
  const t = value.occurrenceDate.slice(11, 16)
  const anchorTime = t === '00:00' ? null : t
  if (r.mode === 'completion') {
    return {
      ...base,
      mode: 'completion',
      after: r.after,
      unit: r.unit as Unit,
      anchorDate,
      anchorTime,
      anchorTouched: true,
    }
  }
  const s: EditorState = {
    ...base,
    mode: 'calendar',
    freq: r.freq as Freq,
    interval: r.interval,
    anchorDate,
    anchorTime,
    anchorTouched: true,
  }
  if (r.freq === 'WEEKLY') s.weekDays = [...r.byDay]
  if (r.freq === 'MONTHLY') {
    if (r.ordinal !== 0) {
      s.monthlyKind = 'weekday'
      s.ordinal = r.ordinal
      s.ordWeekday = r.ordDay
    } else {
      s.monthlyKind = 'day'
      if (r.byMonthDay === -1) s.monthLastDay = true
      else s.monthDay = r.byMonthDay
    }
  }
  if (r.freq === 'YEARLY') {
    s.yearMonth = r.byMonth
    if (r.byMonthDay === -1) s.yearLastDay = true
    else s.yearDay = r.byMonthDay
  }
  return s
}

// buildRule assembles the Rule for the current calendar/completion state. Returns
// null when the state cannot produce a valid rule (e.g. weekly with no day
// selected).
function buildRule(s: EditorState): Rule | null {
  const empty = {
    freq: '' as Freq | '',
    interval: 0,
    byMonth: 0,
    byDay: [] as number[],
    ordinal: 0,
    ordDay: 0,
    byMonthDay: 0,
    after: 0,
    unit: '' as Unit | '',
  }
  if (s.mode === 'completion') {
    return { ...empty, mode: 'completion', after: s.after, unit: s.unit }
  }
  if (s.mode !== 'calendar') return null
  const r: Rule = { ...empty, mode: 'calendar', freq: s.freq, interval: s.interval }
  switch (s.freq) {
    case 'DAILY':
      return r
    case 'WEEKLY': {
      if (s.weekDays.length === 0) return null
      r.byDay = [...s.weekDays].sort((a, b) => a - b)
      return r
    }
    case 'MONTHLY':
      if (s.monthlyKind === 'weekday') {
        r.ordinal = s.ordinal
        r.ordDay = s.ordWeekday
      } else {
        r.byMonthDay = s.monthLastDay ? -1 : s.monthDay
      }
      return r
    case 'YEARLY':
      r.byMonth = s.yearMonth
      r.byMonthDay = s.yearLastDay ? -1 : s.yearDay
      return r
    default:
      return null
  }
}

function seededCompletionDate(today: string, after: number, unit: Unit): string {
  switch (unit) {
    case 'DAY':
      return addDays(today, after)
    case 'WEEK':
      return addDays(today, after * 7)
    case 'MONTH':
      return addMonths(today, after)
  }
}

export function WhenFields({ value, today, onChange, modes }: WhenFieldsProps) {
  const [s, setS] = useState<EditorState>(() => initialState(value, today))
  const modeTabs = modes ? MODE_TABS.filter(([m]) => modes.includes(m)) : MODE_TABS
  const set = (patch: Partial<EditorState>): void =>
    setS((cur) => ({ ...cur, ...patch }))

  // The effective anchor date: in completion mode, until the user edits it, it
  // tracks today + N units (§5.5 "seeded to today + N units").
  const effAnchorDate =
    s.mode === 'completion' && !s.anchorTouched
      ? seededCompletionDate(today, s.after, s.unit)
      : s.anchorDate

  const result = useMemo<WhenValue>(() => {
    if (s.mode === 'none') return { kind: 'none' }
    if (s.mode === 'once') {
      return {
        kind: 'once',
        occurrenceDate: makeDateTime(effAnchorDate, s.anchorTime ?? '00:00'),
      }
    }
    const rule = buildRule(s)
    if (!rule) return { kind: 'none' }
    let rrule: string
    try {
      rrule = ruleToString(rule)
      parseRule(rrule) // canonical-only guard; never emit a string we cannot parse
    } catch {
      return { kind: 'none' }
    }
    return {
      kind: 'repeat',
      rrule,
      occurrenceDate: makeDateTime(effAnchorDate, s.anchorTime ?? '00:00'),
    }
  }, [s, effAnchorDate])

  const sig =
    result.kind === 'none'
      ? 'none'
      : result.kind === 'once'
        ? `once|${result.occurrenceDate}`
        : `${result.rrule}|${result.occurrenceDate}`
  useEffect(() => {
    onChange(result)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  const toggleDay = (w: number): void =>
    set({
      weekDays: s.weekDays.includes(w)
        ? s.weekDays.filter((x) => x !== w)
        : [...s.weekDays, w],
    })

  return (
    <div className="space-y-3" aria-label="When">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="When mode">
        {modeTabs.map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={s.mode === m}
            onClick={() => set({ mode: m })}
            className={
              'min-h-[2.75rem] flex-1 rounded border px-2 py-1 text-sm ' +
              (s.mode === m ? 'bg-black text-white' : '')
            }
          >
            {label}
          </button>
        ))}
      </div>

      {s.mode === 'once' && (
        <AnchorRow
          label="On"
          helper="The day — and, if you want, the time — this happens."
          date={effAnchorDate}
          time={s.anchorTime}
          onDate={(d) => set({ anchorDate: d, anchorTouched: true })}
          onTime={(t) => set({ anchorTime: t })}
        />
      )}

      {s.mode === 'calendar' && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1" aria-label="Frequency">
            {FREQS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={s.freq === f}
                onClick={() => set({ freq: f })}
                className={
                  'min-h-[2.75rem] rounded border px-3 py-1 text-sm ' +
                  (s.freq === f ? 'bg-black text-white' : '')
                }
              >
                {FREQ_LABEL[f]}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-sm">
            Every
            <input
              type="number"
              min={1}
              max={366}
              aria-label="Interval"
              className="w-20 rounded border px-2 py-2 text-base"
              value={s.interval}
              onChange={(e) =>
                set({ interval: Math.max(1, Number(e.target.value) || 1) })
              }
            />
            {s.freq === 'DAILY'
              ? 'day(s)'
              : s.freq === 'WEEKLY'
                ? 'week(s)'
                : s.freq === 'MONTHLY'
                  ? 'month(s)'
                  : 'year(s)'}
          </label>

          {s.freq === 'WEEKLY' && (
            <div className="flex flex-wrap gap-1" aria-label="Weekdays">
              {WEEKDAY_CODES.map((code, w) => (
                <button
                  key={code}
                  type="button"
                  aria-pressed={s.weekDays.includes(w)}
                  onClick={() => toggleDay(w)}
                  className={
                    'min-h-[2.75rem] w-11 rounded border text-sm ' +
                    (s.weekDays.includes(w) ? 'bg-black text-white' : '')
                  }
                >
                  {code}
                </button>
              ))}
            </div>
          )}

          {s.freq === 'MONTHLY' && (
            <div className="space-y-2">
              <div className="flex gap-2 text-sm">
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name="monthly-kind"
                    checked={s.monthlyKind === 'day'}
                    onChange={() => set({ monthlyKind: 'day' })}
                  />
                  Day of month
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name="monthly-kind"
                    checked={s.monthlyKind === 'weekday'}
                    onChange={() => set({ monthlyKind: 'weekday' })}
                  />
                  Day of week
                </label>
              </div>
              {s.monthlyKind === 'day' ? (
                <div className="flex items-center gap-2 text-sm">
                  <input
                    type="number"
                    min={1}
                    max={31}
                    aria-label="Day of month"
                    disabled={s.monthLastDay}
                    className="w-20 rounded border px-2 py-2 text-base disabled:opacity-40"
                    value={s.monthDay}
                    onChange={(e) =>
                      set({
                        monthDay: Math.min(
                          31,
                          Math.max(1, Number(e.target.value) || 1),
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    aria-pressed={s.monthLastDay}
                    onClick={() => set({ monthLastDay: !s.monthLastDay })}
                    className={
                      'min-h-[2.75rem] rounded border px-3 py-1 ' +
                      (s.monthLastDay ? 'bg-black text-white' : '')
                    }
                  >
                    Last day
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-1 text-sm">
                  <select
                    aria-label="Ordinal"
                    className="rounded border px-2 py-2 text-base"
                    value={s.ordinal}
                    onChange={(e) => set({ ordinal: Number(e.target.value) })}
                  >
                    {ORDINALS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Weekday"
                    className="rounded border px-2 py-2 text-base"
                    value={s.ordWeekday}
                    onChange={(e) => set({ ordWeekday: Number(e.target.value) })}
                  >
                    {WEEKDAY_CODES.map((code, w) => (
                      <option key={code} value={w}>
                        {code}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {s.freq === 'YEARLY' && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <select
                aria-label="Month"
                className="rounded border px-2 py-2 text-base"
                value={s.yearMonth}
                onChange={(e) => set({ yearMonth: Number(e.target.value) })}
              >
                {[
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
                ].map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={31}
                aria-label="Day of year"
                disabled={s.yearLastDay}
                className="w-20 rounded border px-2 py-2 text-base disabled:opacity-40"
                value={s.yearDay}
                onChange={(e) =>
                  set({
                    yearDay: Math.min(31, Math.max(1, Number(e.target.value) || 1)),
                  })
                }
              />
              <button
                type="button"
                aria-pressed={s.yearLastDay}
                onClick={() => set({ yearLastDay: !s.yearLastDay })}
                className={
                  'min-h-[2.75rem] rounded border px-3 py-1 ' +
                  (s.yearLastDay ? 'bg-black text-white' : '')
                }
              >
                Last day
              </button>
            </div>
          )}

          <AnchorRow
            label="Anchor"
            helper="This sets which day of the cycle it lands on."
            date={effAnchorDate}
            time={s.anchorTime}
            onDate={(d) => set({ anchorDate: d, anchorTouched: true })}
            onTime={(t) => set({ anchorTime: t })}
          />
        </div>
      )}

      {s.mode === 'completion' && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm">
            Repeat
            <input
              type="number"
              min={1}
              max={366}
              aria-label="After"
              className="w-20 rounded border px-2 py-2 text-base"
              value={s.after}
              onChange={(e) =>
                set({ after: Math.max(1, Number(e.target.value) || 1) })
              }
            />
            <select
              aria-label="Unit"
              className="rounded border px-2 py-2 text-base"
              value={s.unit}
              onChange={(e) => set({ unit: e.target.value as Unit })}
            >
              {(['DAY', 'WEEK', 'MONTH'] as Unit[]).map((u) => (
                <option key={u} value={u}>
                  {UNIT_LABEL[u]}
                </option>
              ))}
            </select>
            after completion
          </label>
          <AnchorRow
            label="Next due"
            helper={`Each time you finish it, the next one is ${s.after} ${UNIT_LABEL[s.unit].replace(/s$/, s.after === 1 ? '' : 's')} later.`}
            date={effAnchorDate}
            time={s.anchorTime}
            onDate={(d) => set({ anchorDate: d, anchorTouched: true })}
            onTime={(t) => set({ anchorTime: t })}
          />
        </div>
      )}
    </div>
  )
}

interface AnchorRowProps {
  label: string
  helper: string
  date: string
  time: string | null
  onDate: (d: string) => void
  onTime: (t: string | null) => void
}

function AnchorRow({ label, helper, date, time, onDate, onTime }: AnchorRowProps) {
  return (
    <div className="space-y-1">
      <label className="text-xs text-gray-500">{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="date"
          aria-label={`${label} date`}
          className="rounded border px-2 py-2 text-base"
          value={date}
          onChange={(e) => onDate(e.target.value || date)}
        />
        {time === null ? (
          <button
            type="button"
            className="min-h-[2.75rem] rounded border px-3 py-1 text-sm"
            onClick={() => onTime('09:00')}
          >
            add a time
          </button>
        ) : (
          <>
            <input
              type="time"
              aria-label={`${label} time`}
              className="rounded border px-2 py-2 text-base"
              value={time}
              onChange={(e) => onTime(e.target.value || '00:00')}
            />
            <button
              type="button"
              className="text-xs underline"
              onClick={() => onTime(null)}
            >
              remove time
            </button>
          </>
        )}
      </div>
      <p className="text-xs text-gray-500">{helper}</p>
    </div>
  )
}
