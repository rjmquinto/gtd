import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ItemRow } from '../../db/schema'
import { liveContexts } from '../../db/queries'
import { createContext, type WhenValue } from '../../db/mutate'
import { isBlank } from '../../domain/validate'
import { DateField } from '../dates/DateFields'
import { WhenFields } from '../dates/WhenFields'
import { sameWhen, seededWhen } from '../dates/whenSeed'
import { isTyping } from '../keys'

export interface OrganizeSelection {
  contextIds: string[]
  projectId?: string
  // Present only when the user actually changed the defer field. An untouched
  // field must write nothing: undoClarify returns an item to the inbox with its
  // defer_date intact, and re-clarifying it without touching this field used to
  // commit `null` and silently clear that date (pre-existing since M5, fixed in
  // M10 alongside the identical When-control defect below).
  deferDate?: string | null
  // Present only when the user actually changed the When control — an
  // untouched control must never overwrite an existing schedule (the same
  // rule InlineDateEditor's sameWhen enforces). clarifyToNextAction and
  // commitOrganize's delegate branch already gate on `when` being present.
  when?: WhenValue
}

interface OrganizePanelProps {
  item: ItemRow
  today: string
  onCommit: (sel: OrganizeSelection) => void
  onSkip: () => void
}

// The optional organize panel — FOUR controls, all optional: contexts (multi,
// type-ahead that creates via mutate.createContext), project (attach to an
// existing one), Defer until, and When (the four-mode date/repeat control). NO
// minutes control, NO energy control — those were cut. Panel-local keys: c / j
// focus contexts / project, d / r focus defer / when, Enter commits, Esc skips
// (nothing written). The L2 key handler is not mounted here, so d/r are free.
export function OrganizePanel({ item, today, onCommit, onSkip }: OrganizePanelProps) {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const projects = useLiveQuery(
    () => db.projects.where('[live+status]').equals([1, 'active']).toArray(),
    [],
    [],
  )
  const [selCtx, setSelCtx] = useState<string[]>([])
  const [projectId, setProjectId] = useState('')
  const [query, setQuery] = useState('')
  const [ctxError, setCtxError] = useState('')
  // Seeded from the row, for the same reason as the When control below: the
  // field must show what the item actually has, and `commit` compares against
  // this seed so an untouched field writes nothing.
  const initialDefer = item.defer_date
  const [deferDate, setDeferDate] = useState<string | null>(initialDefer)
  // Seeded from the row's actual schedule — reusing InlineDateEditor's
  // derivation — not an unconditional { kind: 'none' }. WhenFields re-emits
  // this seed from a mount-time effect, so `commit` below must compare
  // against it rather than trust that onChange having fired means the user
  // touched the control.
  const initialWhen = seededWhen(item)
  const [when, setWhenValue] = useState<WhenValue>(initialWhen)
  const ctxRef = useRef<HTMLInputElement>(null)
  const projRef = useRef<HTMLSelectElement>(null)
  const deferRef = useRef<HTMLInputElement>(null)
  const whenRef = useRef<HTMLDivElement>(null)

  const selRef = useRef({ selCtx, projectId, deferDate, when })
  selRef.current = { selCtx, projectId, deferDate, when }

  function commit() {
    const w = selRef.current.when
    onCommit({
      contextIds: selRef.current.selCtx,
      projectId: selRef.current.projectId || undefined,
      // Omit deferDate when it matches the row — the same rule as `when`.
      deferDate:
        selRef.current.deferDate === initialDefer ? undefined : selRef.current.deferDate,
      // Omit `when` entirely when it matches what the row already had — an
      // untouched control must write nothing, matching the pre-M10
      // behaviour of writing recurrence only when it was actually touched.
      when: sameWhen(w, initialWhen) ? undefined : w,
    })
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      if (e.key === 'Enter') {
        e.preventDefault()
        commit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onSkip()
      } else if (e.key === 'c') {
        e.preventDefault()
        ctxRef.current?.focus()
      } else if (e.key === 'j') {
        e.preventDefault()
        projRef.current?.focus()
      } else if (e.key === 'd') {
        e.preventDefault()
        deferRef.current?.focus()
      } else if (e.key === 'r') {
        e.preventDefault()
        whenRef.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCommit, onSkip])

  const matches = contexts.filter((c) =>
    c.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const exact = contexts.some(
    (c) => c.name.toLowerCase() === query.trim().toLowerCase(),
  )

  function toggle(id: string) {
    setSelCtx((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  }

  async function createAndSelect() {
    if (isBlank(query)) return
    try {
      const id = await createContext(query)
      setSelCtx((s) => [...s, id])
      setQuery('')
      setCtxError('')
    } catch (err) {
      setCtxError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="space-y-3 rounded border p-3" aria-label="Organize">
      <p className="text-sm font-medium">Organize</p>

      <div className="space-y-1">
        <label className="text-xs text-gray-500" htmlFor="organize-contexts">
          Contexts
        </label>
        <input
          id="organize-contexts"
          ref={ctxRef}
          className="w-full rounded border px-2 py-1 text-base"
          placeholder="Filter or create a context…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex flex-wrap gap-1">
          {matches.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={selCtx.includes(c.id)}
              onClick={() => toggle(c.id)}
              className={
                'rounded-full border px-2 py-1 text-xs ' +
                (selCtx.includes(c.id) ? 'bg-black text-white' : '')
              }
            >
              {c.name}
            </button>
          ))}
          {query.trim() !== '' && !exact && (
            <button
              type="button"
              onClick={() => void createAndSelect()}
              className="rounded-full border border-dashed px-2 py-1 text-xs"
            >
              Create “{query.trim()}”
            </button>
          )}
        </div>
        {ctxError && (
          <p role="alert" className="text-xs text-red-700">
            {ctxError}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label className="text-xs text-gray-500" htmlFor="organize-project">
          Project
        </label>
        <select
          id="organize-project"
          ref={projRef}
          className="w-full rounded border px-2 py-1 text-base"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </div>

      <DateField
        label="Defer until"
        inputId="organize-defer"
        inputRef={deferRef}
        value={deferDate}
        today={today}
        onChange={setDeferDate}
      />
      <div ref={whenRef} className="space-y-1">
        <span className="text-xs text-gray-500">When</span>
        <WhenFields value={initialWhen} today={today} onChange={setWhenValue} />
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          className="rounded bg-black px-3 py-2 text-sm text-white"
          onClick={commit}
        >
          Commit
        </button>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={onSkip}
        >
          Skip
        </button>
      </div>
    </div>
  )
}
