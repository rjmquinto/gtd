import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ContextRow } from '../../db/schema'
import { contextsForItems, engageList } from '../../db/queries'
import { setItemStatus } from '../../db/mutate'
import type { EngageFilters } from '../../routes'

interface ActionListProps {
  filters: EngageFilters
  onClearFilters: () => void
}

function isTyping(): boolean {
  const el = document.activeElement
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
}

// ActionList renders queries.engageList(filters). Each row: title, project chip,
// context chips, pending/synced badge. Tap or Enter completes it; the row leaves
// on the next liveQuery tick.
export function ActionList({ filters, onClearFilters }: ActionListProps) {
  const key = JSON.stringify(filters)
  const rows = useLiveQuery(() => engageList(filters), [key], [])
  const ids = rows.map((r) => r.id)

  const projects = useLiveQuery(() => db.projects.toArray(), [], [])
  const projectTitle = new Map(projects.map((p) => [p.id, p.title]))

  const contexts = useLiveQuery<Map<string, ContextRow[]>, Map<string, ContextRow[]>>(
    () => contextsForItems(ids),
    [ids.join(',')],
    new Map<string, ContextRow[]>(),
  )

  const pending = useLiveQuery(
    async () => {
      const entries = await db.outbox.where('kind').equals('item').toArray()
      return new Set(entries.map((e) => e.id))
    },
    [],
    new Set<string>(),
  )

  const [focus, setFocus] = useState(0)
  useEffect(() => {
    if (focus > rows.length - 1) setFocus(Math.max(0, rows.length - 1))
  }, [rows.length, focus])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping()) return
      if (e.key === 'j') {
        e.preventDefault()
        setFocus((f) => Math.min(f + 1, rows.length - 1))
      } else if (e.key === 'k') {
        e.preventDefault()
        setFocus((f) => Math.max(f - 1, 0))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const row = rows[focus]
        if (row) void setItemStatus(row.id, 'done')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (rows.length === 0) {
    return (
      <div className="space-y-2 text-sm text-gray-600">
        <p>Nothing matches. Loosen a filter.</p>
        <button
          type="button"
          className="rounded border px-3 py-1"
          onClick={onClearFilters}
        >
          Clear all filters
        </button>
      </div>
    )
  }

  return (
    <ul className="divide-y">
      {rows.map((r, i) => (
        <li
          key={r.id}
          aria-current={i === focus ? 'true' : undefined}
          className={
            'flex flex-wrap items-center gap-2 py-2 ' +
            (i === focus ? 'bg-gray-100' : '')
          }
        >
          <button
            type="button"
            className="flex-1 text-left text-base"
            onClick={() => void setItemStatus(r.id, 'done')}
          >
            {r.title}
          </button>
          {r.project_id && (
            <span className="rounded bg-blue-100 px-1 text-xs">
              {projectTitle.get(r.project_id) ?? 'project'}
            </span>
          )}
          {(contexts.get(r.id) ?? []).map((c) => (
            <span key={c.id} className="rounded bg-gray-200 px-1 text-xs">
              {c.name}
            </span>
          ))}
          <span
            className={
              pending.has(r.id)
                ? 'text-xs text-amber-600'
                : 'text-xs text-green-600'
            }
          >
            {pending.has(r.id) ? 'pending' : 'synced'}
          </span>
        </li>
      ))}
    </ul>
  )
}
