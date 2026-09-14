import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ContextRow } from '../../db/schema'
import {
  contextsForItems,
  engageList,
  pendingItemIds,
  seriesOpenCounts,
} from '../../db/queries'
import { setItemStatus } from '../../db/mutate'
import type { ItemRow } from '../../db/schema'
import type { EngageFilters } from '../../routes'
import { DateBadges } from '../dates/DateBadges'
import { InlineDateEditor } from '../dates/InlineDateEditor'
import { StatusBadge } from '../StatusBadge'
import { UndoBar } from '../UndoBar'
import { useUndo } from '../useUndo'
import { isControl, isTyping } from '../keys'
import { ContextChips } from '../item/ContextChips'
import { InlineItemEditor } from '../item/InlineItemEditor'
import { WhoChip } from '../item/WhoChip'
import {
  ROW_HEAD,
  ROW_LINE,
  ROW_MAIN,
  ROW_META,
  ROW_STATUS,
  ROW_TITLE,
  ROW_TITLE_BOX,
  ROW_TITLE_LINE,
} from '../item/rowLayout'

interface ActionListProps {
  filters: EngageFilters
  today: string
  onClearFilters: () => void
}

type ExpandedPanel = { id: string; panel: 'dates' | 'edit' } | null

// ActionList renders queries.engageList(filters, today). Each row: a leading
// completion checkbox, an INERT title, a fixed one-line meta row (a
// protected head — the primary date badge, context chips — then a droppable
// tail — the status chip, the project chip, secondary date badges), an
// optional `pending` word (R3: synced is the default, unmarked state — no
// "synced" text anywhere on the row), and `edit` + `dates` expanders. The
// title is not a control — completion is the checkbox (and `Enter` on the
// focused row), both through one `completeRow` helper, and both are
// disabled/skipped while that row's Edit panel is open (M11 §2.12) so an
// accidental completion can never take unsaved text with it. Completing
// raises the screen-local UndoBar. There is no overdue count anywhere — M10
// removed it and nothing replaces it; a past-dated row sorts to the top of
// the Next list instead (queries does that).
export function ActionList({ filters, today, onClearFilters }: ActionListProps) {
  const key = JSON.stringify(filters)
  const rows = useLiveQuery(() => engageList(filters, today), [key, today], [])
  const ids = rows.map((r) => r.id)
  const undo = useUndo()

  async function completeRow(row: ItemRow) {
    const { spawned } = await setItemStatus(row.id, 'done')
    undo.record({
      kind: 'complete',
      label: `Completed “${row.title}”`,
      entry: {
        sourceId: row.id,
        priorStatus: row.status,
        priorCompletedAt: row.completed_at ?? null,
        spawnedIds: spawned,
      },
    })
  }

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

  // pendingItemIds (not an inline outbox query) so a context-only edit — which
  // writes no `item` outbox entry — still flips this badge (M11 §2.8).
  const pending = useLiveQuery(pendingItemIds, [], new Set<string>())

  const [focus, setFocus] = useState(0)
  const [expanded, setExpanded] = useState<ExpandedPanel>(null)
  useEffect(() => {
    if (focus > rows.length - 1) setFocus(Math.max(0, rows.length - 1))
  }, [rows.length, focus])

  // A row that leaves the list (a pull, a filter no longer matching) takes its
  // panel with it, so a returning row never reopens with a panel showing
  // (E23).
  useEffect(() => {
    if (expanded !== null && !rows.some((r) => r.id === expanded.id)) {
      setExpanded(null)
    }
  }, [rows, expanded])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      if (e.key === 'j') {
        e.preventDefault()
        setFocus((f) => Math.min(f + 1, rows.length - 1))
      } else if (e.key === 'k') {
        e.preventDefault()
        setFocus((f) => Math.max(f - 1, 0))
      } else if (e.key === 'Enter') {
        // A focused button (a `dates`/`edit` expander, a filter tab, a menu
        // item…) owns its own Enter — completing the highlighted row instead
        // is the pre-existing bug this guard closes (M11 §2.7).
        if (isControl(document.activeElement)) return
        e.preventDefault()
        const row = rows[focus]
        // A row whose Edit panel is open is skipped — its checkbox is
        // disabled for the same reason (M11 §2.12).
        if (row && !(expanded?.id === row.id && expanded.panel === 'edit')) {
          void completeRow(row)
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (rows.length === 0) {
    return (
      <div className="space-y-2 text-sm text-gray-600">
        {undo.pending && (
          <UndoBar
            label={undo.pending.label}
            onUndo={undo.run}
            onDismiss={undo.clear}
          />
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
      {undo.pending && (
        <UndoBar
          label={undo.pending.label}
          onUndo={undo.run}
          onDismiss={undo.clear}
        />
      )}
      <ul className="divide-y">
        {rows.map((r, i) => (
          <li
            key={r.id}
            aria-current={i === focus ? 'true' : undefined}
            className={'py-2 ' + (i === focus ? 'bg-gray-100' : '')}
          >
            <div className={ROW_LINE}>
              <span className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center">
                <input
                  type="checkbox"
                  className="h-6 w-6"
                  aria-label={`Complete ${r.title}`}
                  checked={false}
                  disabled={expanded?.id === r.id && expanded.panel === 'edit'}
                  onChange={() => void completeRow(r)}
                />
              </span>
              <div className={ROW_MAIN}>
                <div className={ROW_TITLE_LINE}>
                  <div className={ROW_TITLE_BOX}>
                    <span className={ROW_TITLE} title={r.title}>
                      {r.title}
                    </span>
                  </div>
                  <WhoChip item={r} />
                </div>
                <div className={ROW_META}>
                  <span className={ROW_HEAD}>
                    <DateBadges
                      row={r}
                      today={today}
                      duplicateCount={
                        r.series_id !== null ? seriesCounts.get(r.series_id) : undefined
                      }
                      part="head"
                    />
                    <ContextChips contexts={contexts.get(r.id) ?? []} max={1} />
                  </span>
                  <span className={ROW_STATUS}>
                    <StatusBadge item={r} />
                  </span>
                  {r.project_id && (
                    <span className="max-w-[8rem] shrink-0 truncate rounded bg-blue-100 px-1 text-xs">
                      {projectTitle.get(r.project_id) ?? 'project'}
                    </span>
                  )}
                  <DateBadges
                    row={r}
                    today={today}
                    duplicateCount={
                      r.series_id !== null ? seriesCounts.get(r.series_id) : undefined
                    }
                    part="tail"
                  />
                </div>
              </div>
              {pending.has(r.id) && (
                <span className="shrink-0 text-xs text-amber-600">pending</span>
              )}
              <button
                type="button"
                aria-label={`Edit ${r.title}`}
                className="min-h-[2rem] shrink-0 rounded border px-2 text-xs"
                onClick={() =>
                  setExpanded((cur) =>
                    cur?.id === r.id && cur.panel === 'edit'
                      ? null
                      : { id: r.id, panel: 'edit' },
                  )
                }
              >
                edit
              </button>
              <button
                type="button"
                aria-label={`Edit dates for ${r.title}`}
                className="min-h-[2rem] shrink-0 rounded border px-2 text-xs"
                onClick={() =>
                  setExpanded((cur) =>
                    cur?.id === r.id && cur.panel === 'dates'
                      ? null
                      : { id: r.id, panel: 'dates' },
                  )
                }
              >
                dates
              </button>
            </div>
            {expanded?.id === r.id && expanded.panel === 'edit' && (
              <InlineItemEditor item={r} onClose={() => setExpanded(null)} />
            )}
            {expanded?.id === r.id && expanded.panel === 'dates' && (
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
