import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ContextRow } from '../../db/schema'
import {
  contextsForItems,
  engageList,
  overdueCount,
  seriesOpenCounts,
} from '../../db/queries'
import { setItemStatus } from '../../db/mutate'
import type { EngageFilters } from '../../routes'
import { DateBadges } from '../dates/DateBadges'
import { InlineDateEditor } from '../dates/InlineDateEditor'

interface ActionListProps {
  filters: EngageFilters
  today: string
  onClearFilters: () => void
}

function isTyping(): boolean {
  const el = document.activeElement
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
}

// ActionList renders queries.engageList(filters, today). Each row: title, project
// chip, context chips, the M5 date badges (incl. the duplicate-series flag),
// pending/synced badge, and a "⋯" expander for the inline date/repeat editor.
// Tapping the title still COMPLETES the row — the expander must not steal the
// primary tap. Overdue rows sort to the top (queries does that) and the header
// shows an overdue count.
export function ActionList({ filters, today, onClearFilters }: ActionListProps) {
  const key = JSON.stringify(filters)
  const rows = useLiveQuery(() => engageList(filters, today), [key, today], [])
  const ids = rows.map((r) => r.id)

  const overdue = useLiveQuery(() => overdueCount(today), [today], 0)

  const seriesCounts = useLiveQuery<Map<string, number>, Map<string, number>>(
    () => seriesOpenCounts(),
    [],
    new Map<string, number>(),
  )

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
  const [expanded, setExpanded] = useState<string | null>(null)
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
        {overdue > 0 && (
          <p className="font-medium text-red-700">{`${overdue} overdue`}</p>
        )}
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
    <div className="space-y-2">
      {overdue > 0 && (
        <p className="text-sm font-medium text-red-700">{`${overdue} overdue`}</p>
      )}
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
            <DateBadges
              row={r}
              today={today}
              duplicateCount={
                r.series_id !== null ? seriesCounts.get(r.series_id) : undefined
              }
            />
            <span
              className={
                pending.has(r.id)
                  ? 'text-xs text-amber-600'
                  : 'text-xs text-green-600'
              }
            >
              {pending.has(r.id) ? 'pending' : 'synced'}
            </span>
            <button
              type="button"
              aria-label={`Edit dates for ${r.title}`}
              className="min-h-[2rem] rounded border px-2 text-xs"
              onClick={() =>
                setExpanded((cur) => (cur === r.id ? null : r.id))
              }
            >
              ⋯
            </button>
            {expanded === r.id && (
              <InlineDateEditor
                item={r}
                today={today}
                onClose={() => setExpanded(null)}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
