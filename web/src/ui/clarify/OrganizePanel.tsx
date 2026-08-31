import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { liveContexts } from '../../db/queries'
import { createContext } from '../../db/mutate'

export interface OrganizeSelection {
  contextIds: string[]
  projectId?: string
}

interface OrganizePanelProps {
  onCommit: (sel: OrganizeSelection) => void
  onSkip: () => void
}

// The optional organize panel — TWO fields only: contexts (multi, type-ahead
// that creates via mutate.createContext) and project (attach to an existing
// one). NO minutes control, NO energy control — those were cut. Enter commits,
// Esc skips (nothing written).
export function OrganizePanel({ onCommit, onSkip }: OrganizePanelProps) {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const projects = useLiveQuery(
    () => db.projects.where('[live+status]').equals([1, 'active']).toArray(),
    [],
    [],
  )
  const [selCtx, setSelCtx] = useState<string[]>([])
  const [projectId, setProjectId] = useState('')
  const [query, setQuery] = useState('')
  const ctxRef = useRef<HTMLInputElement>(null)
  const projRef = useRef<HTMLSelectElement>(null)

  const selRef = useRef({ selCtx, projectId })
  selRef.current = { selCtx, projectId }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        onCommit({
          contextIds: selRef.current.selCtx,
          projectId: selRef.current.projectId || undefined,
        })
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onSkip()
      } else if (e.key === 'c') {
        e.preventDefault()
        ctxRef.current?.focus()
      } else if (e.key === 'j') {
        e.preventDefault()
        projRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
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
    const name = query.trim()
    if (!name) return
    const id = await createContext(name)
    setSelCtx((s) => [...s, id])
    setQuery('')
  }

  return (
    <div className="space-y-3 rounded border p-3" aria-label="Organize">
      <p className="text-sm font-medium">Organize</p>

      <div className="space-y-1">
        <label className="text-xs text-gray-500">Contexts</label>
        <input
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

      <div className="flex gap-2">
        <button
          type="button"
          className="rounded bg-black px-3 py-2 text-sm text-white"
          onClick={() =>
            onCommit({ contextIds: selCtx, projectId: projectId || undefined })
          }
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
