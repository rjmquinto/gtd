// AddTask — the permanent one-line add field above every Engage list (M15).
// It creates the item with THIS tab's status and inherits the active context
// filter (§3.1/§3.3). `role="group"`, not a `<form>`: the disclosure holds
// ContextPicker, whose filter input would submit a real `<form>` on Enter —
// the same reason InlineItemEditor is not one. Enter saves from the title
// field only; Enter in the context filter (and the who field) does nothing.
//
// One value, two editors, no second owner (§3.3): Scheduled's collapsed date
// input and the More… When control both edit the SAME `when` state. The
// collapsed input writes into `when` directly (keeping any time or rule
// already chosen); WhenFields owns an UNCONTROLLED internal state seeded only
// at mount, so `whenGen` is bumped whenever `when` changes from OUTSIDE
// WhenFields (the collapsed input, a tab switch, a successful add) to force
// a remount that re-seeds it — never bumped by WhenFields' own onChange,
// which would otherwise reset the control the user is mid-typing into.
//
// No `fetch`, no Dexie transaction (addTask owns the one write), no
// `autoFocus` (Engage is a reading screen — see ../../DOX.md), no defer
// field anywhere (§3.3 — a defer is an edit, never a create).
//
// The collapsed layout is DECLARED, not emergent (M16, docs/
// m16-add-form-two-rows-design.md §2.2/§3.1). Scheduled renders two rows —
// the title alone at full width, then the date and the submit button
// together — because a native date input plus a label-sized button cannot
// share a line with a typed field at phone widths without squeezing the
// title to nothing; Next, Waiting and Someday stay one row. `flex-wrap` is
// never used here: with the title at `min-w-0 flex-1` (single-row tabs) or
// `w-full` (Scheduled) and the date at `min-w-0 flex-1`, nothing can
// overflow sideways, so a wrap safety valve would only reintroduce a layout
// nobody chose. `min-w-0` belongs on text that may truncate, never on a
// field the user must type into — every other `min-w-0 flex-1` in this
// codebase is on a truncating `<span>`; this file's title input is the only
// one on an `<input>`, which is why it alone needs `w-full` on Scheduled
// rather than sharing a flex line with a fixed-width sibling.

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { addTask, type NewTask, type WhenValue } from '../../db/mutate'
import { liveContexts } from '../../db/queries'
import { isBlank } from '../../domain/validate'
import { ContextPicker } from '../item/ContextPicker'
import { WhenFields } from '../dates/WhenFields'
import { DateField } from '../dates/DateFields'
import { deferError } from '../dates/deferChoice'
import { formatOccurrence } from '../dates/dateLabel'
import type { EngageFilters, EngageList } from '../../routes'

interface AddTaskProps {
  filters: EngageFilters
  today: string
  inputRef?: React.RefObject<HTMLInputElement>
}

// Duplicated from FilterBar.tsx on purpose — FilterBar changes by zero lines
// this milestone (§4.6), so its labels are not exported for reuse here.
const TAB_LABEL: Record<EngageList, string> = {
  next: 'Next',
  waiting: 'Waiting',
  someday: 'Someday',
  scheduled: 'Scheduled',
}

// Scheduled must not offer a mode that would move the created row off
// Scheduled — a chore lands in Next, a dateless task lands in Next (§3.5,
// forced by the invariant, not a choice).
const SCHEDULED_MODES = ['once', 'calendar'] as const

// Next's chore modes (M17, U6-reopened): restricted to the two that keep the
// row on Next. `On a date` / `On a schedule` are forced absent — either would
// move the created row to Scheduled (engageTab's occurrence_date !== null &&
// !isChore(r) rule) and break the invariant that an add lands in the list
// you are looking at.
const NEXT_MODES = ['none', 'completion'] as const

function statusFor(list: EngageList): NewTask['status'] {
  if (list === 'waiting') return 'waiting_for'
  if (list === 'someday') return 'someday'
  return 'next_action' // next AND scheduled both create a next_action
}

function defaultWhenFor(list: EngageList, today: string): WhenValue {
  return list === 'scheduled'
    ? { kind: 'once', occurrenceDate: `${today}T00:00`, occurrenceMinutes: null }
    : { kind: 'none' }
}

const SCHEDULED_EMPTY_DATE_ERROR =
  'Scheduled holds work that happens on a date — pick one.'

export function AddTask({ filters, today, inputRef }: AddTaskProps) {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const [title, setTitle] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [selCtx, setSelCtx] = useState<string[]>(filters.contextIds)
  const [who, setWho] = useState('')
  const [when, setWhen] = useState<WhenValue>(() => defaultWhenFor(filters.list, today))
  // defer (M17, U5) — Next's add-form-only defer field. The seed is always
  // null, so any set value counts as changed (E40).
  const [defer, setDefer] = useState<string | null>(null)
  // whenGen forces WhenFields to remount (re-seed) on an EXTERNAL change to
  // `when` — see the module comment. Bumped, never read for its value.
  const [whenGen, setWhenGen] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

  const tabLabel = TAB_LABEL[filters.list]

  // Re-seed the picker from the active filter on mount and on every change of
  // filters.contextIds (§3.6). A manual choice made in More… is discarded —
  // accepted (E10).
  useEffect(() => {
    setSelCtx(filters.contextIds)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.contextIds.join(',')])

  // Switching tabs KEEPS the typed title and resets everything tab-specific
  // (E9). This also seeds the initial `when`/`who` on first mount.
  useEffect(() => {
    setWho('')
    setWhen(defaultWhenFor(filters.list, today))
    setWhenGen((g) => g + 1)
    setDefer(null)
    setError(null)
    setAdded(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.list])

  function toggleCtx(id: string): void {
    setSelCtx((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  }

  function onContextCreated(id: string): void {
    setSelCtx((cur) => (cur.includes(id) ? cur : [...cur, id]))
  }

  // updateAnchorDate — the collapsed "On date" input's own writer. It edits
  // ONLY the date part of `when`, keeping any time or rule already chosen
  // (§3.3): the anchor's date, not a fresh WhenValue.
  function updateAnchorDate(d: string): void {
    setError(null)
    setWhen((cur) => {
      if (d === '') return { kind: 'none' }
      const time = cur.kind !== 'none' ? cur.occurrenceDate.slice(11, 16) : '00:00'
      // M17: preserve the end (occurrenceMinutes) when the collapsed date
      // input rewrites only the anchor's date — E24.
      const minutes = cur.kind !== 'none' ? cur.occurrenceMinutes : null
      return cur.kind === 'repeat'
        ? { kind: 'repeat', rrule: cur.rrule, occurrenceDate: `${d}T${time}`, occurrenceMinutes: minutes }
        : { kind: 'once', occurrenceDate: `${d}T${time}`, occurrenceMinutes: minutes }
    })
    setWhenGen((g) => g + 1)
  }

  async function doSubmit(): Promise<void> {
    if (isBlank(title)) return
    if (filters.list === 'scheduled' && when.kind === 'none') {
      setError(SCHEDULED_EMPTY_DATE_ERROR)
      return
    }
    if (filters.list === 'next' && defer !== null) {
      // The seed is always null, so any set value counts as changed (E40).
      const err = deferError(defer, null, today)
      if (err) {
        setError(err)
        return
      }
    }
    try {
      await addTask({
        title,
        status: statusFor(filters.list),
        contextIds: selCtx,
        delegatedTo: filters.list === 'waiting' ? who : undefined,
        when,
        deferDate: filters.list === 'next' ? defer : undefined,
      })
      const justAdded = title
      setTitle('')
      setWho('')
      setDefer(null)
      setError(null)
      setAdded(justAdded)
      setSelCtx(filters.contextIds)
      setWhen(defaultWhenFor(filters.list, today))
      setWhenGen((g) => g + 1)
      // More… stays open across a successful add (E11) — `expanded` untouched.
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function onTitleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void doSubmit()
    }
  }

  function onTitleChange(e: React.ChangeEvent<HTMLInputElement>): void {
    setTitle(e.target.value)
    setAdded(null)
  }

  const hintNames = contexts
    .filter((c) => selCtx.includes(c.id))
    .map((c) => c.name)

  const anchorDate = when.kind !== 'none' ? when.occurrenceDate.slice(0, 10) : ''

  return (
    <div
      role="group"
      aria-label={`Add to ${tabLabel}`}
      className="space-y-2 rounded border p-2"
    >
      <div
        className={
          filters.list === 'scheduled' ? 'space-y-2' : 'flex items-center gap-2'
        }
      >
        <input
          ref={inputRef}
          aria-label={`Add a task to ${tabLabel}`}
          className={
            'min-h-[2.75rem] rounded border px-2 py-2 text-base ' +
            (filters.list === 'scheduled' ? 'w-full' : 'min-w-0 flex-1')
          }
          placeholder={`Add a task to ${tabLabel}…`}
          value={title}
          onChange={onTitleChange}
          onKeyDown={onTitleKeyDown}
        />
        <div className="flex shrink-0 items-center justify-between gap-2">
          {filters.list === 'scheduled' && (
            <input
              type="date"
              id="add-when-date"
              aria-label="On date"
              className="min-h-[2.75rem] min-w-0 max-w-[14rem] flex-1 rounded border px-2 py-2 text-base"
              value={anchorDate}
              onChange={(e) => updateAnchorDate(e.target.value)}
            />
          )}
          <button
            type="button"
            className="min-h-[2.75rem] shrink-0 rounded bg-black px-3 py-2 text-sm text-white"
            onClick={() => void doSubmit()}
          >
            {`Add to ${tabLabel}`}
          </button>
        </div>
      </div>

      {hintNames.length > 0 && (
        <p className="text-xs text-gray-500">{`New tasks get ${hintNames.join(', ')}`}</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      {added !== null && (
        <p role="status" className="text-xs text-gray-600">{`Added “${added}”`}</p>
      )}

      <button
        type="button"
        aria-expanded={expanded}
        aria-label="More options for the new task"
        className="text-xs underline"
        onClick={() => setExpanded((v) => !v)}
      >
        More…
      </button>

      {expanded && (
        <div className="space-y-3">
          <ContextPicker
            inputId="add-contexts"
            selected={new Set(selCtx)}
            onToggle={toggleCtx}
            onCreated={onContextCreated}
          />
          {filters.list === 'waiting' && (
            <label className="block text-xs text-gray-500">
              Waiting for who?
              <input
                aria-label="Waiting for who (new task)"
                className="mt-1 w-full rounded border px-2 py-1 text-base"
                value={who}
                onChange={(e) => setWho(e.target.value)}
              />
            </label>
          )}
          {filters.list === 'scheduled' && (
            <div className="space-y-1">
              <span className="text-xs text-gray-500">When</span>
              <WhenFields
                key={whenGen}
                value={when}
                today={today}
                onChange={setWhen}
                modes={[...SCHEDULED_MODES]}
              />
            </div>
          )}
          {filters.list === 'next' && (
            <>
              <div className="space-y-1">
                <span className="text-xs text-gray-500">When</span>
                <WhenFields
                  key={whenGen}
                  value={when}
                  today={today}
                  onChange={setWhen}
                  modes={[...NEXT_MODES]}
                />
              </div>
              <DateField
                label="Defer until"
                inputId="add-defer"
                value={defer}
                today={today}
                onChange={(v) => {
                  setError(null)
                  setDefer(v)
                }}
              />
              {defer !== null && (
                <p className="text-xs text-gray-500">
                  {`Starts ${formatOccurrence(`${defer}T00:00`)} — it will sit at the bottom of Next until then.`}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
