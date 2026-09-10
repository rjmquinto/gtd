import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { liveContexts } from '../../db/queries'
import { createContext } from '../../db/mutate'
import { isBlank } from '../../domain/validate'
import { DateField } from '../dates/DateFields'
import { RepeatFields, type RecurrenceValue } from '../dates/RepeatFields'
import { isTyping } from '../keys'

export interface OrganizeSelection {
  contextIds: string[]
  projectId?: string
  deferDate: string | null
  dueDate: string | null
  recurrence: RecurrenceValue | null
}

interface OrganizePanelProps {
  today: string
  onCommit: (sel: OrganizeSelection) => void
  onSkip: () => void
}

// The optional organize panel — FIVE controls, all optional: contexts (multi,
// type-ahead that creates via mutate.createContext), project (attach to an
// existing one), Defer until, Due, and Repeat (with the mode toggle). NO minutes
// control, NO energy control — those were cut. Panel-local keys: c / j focus
// contexts / project, d / u / r focus defer / due / repeat, Enter commits, Esc
// skips (nothing written). The L2 key handler is not mounted here, so d/u/r are
// free.
export function OrganizePanel({ today, onCommit, onSkip }: OrganizePanelProps) {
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
  const [deferDate, setDeferDate] = useState<string | null>(null)
  const [dueDate, setDueDate] = useState<string | null>(null)
  const [recurrence, setRecurrence] = useState<RecurrenceValue | null>(null)
  const ctxRef = useRef<HTMLInputElement>(null)
  const projRef = useRef<HTMLSelectElement>(null)
  const deferRef = useRef<HTMLInputElement>(null)
  const dueRef = useRef<HTMLInputElement>(null)
  const repeatRef = useRef<HTMLDivElement>(null)

  const selRef = useRef({ selCtx, projectId, deferDate, dueDate, recurrence })
  selRef.current = { selCtx, projectId, deferDate, dueDate, recurrence }

  function commit() {
    onCommit({
      contextIds: selRef.current.selCtx,
      projectId: selRef.current.projectId || undefined,
      deferDate: selRef.current.deferDate,
      dueDate: selRef.current.dueDate,
      recurrence: selRef.current.recurrence,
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
      } else if (e.key === 'u') {
        e.preventDefault()
        dueRef.current?.focus()
      } else if (e.key === 'r') {
        e.preventDefault()
        repeatRef.current?.querySelector('button')?.focus()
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
      <DateField
        label="Due"
        inputId="organize-due"
        inputRef={dueRef}
        value={dueDate}
        today={today}
        onChange={setDueDate}
      />

      <div ref={repeatRef} className="space-y-1">
        <span className="text-xs text-gray-500">Repeat</span>
        <RepeatFields value={null} today={today} onChange={setRecurrence} />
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
