import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ContextRow } from '../../db/schema'
import {
  contextsForItems,
  engageList,
  notYet,
  pendingItemIds,
  pinnedNextId,
  seriesOpenCounts,
} from '../../db/queries'
import { pinItem, setItemStatus, unpinItem } from '../../db/mutate'
import type { ItemRow } from '../../db/schema'
import { engageItemPath, engageProjectPath, type EngageFilters } from '../../routes'
import { navigate } from '../../nav'
import { DateBadges } from '../dates/DateBadges'
import { StatusBadge } from '../StatusBadge'
import { UndoBar } from '../UndoBar'
import { useUndo } from '../useUndo'
import { isControl, isTyping } from '../keys'
import { ContextChips } from '../item/ContextChips'
import { WhoChip } from '../item/WhoChip'
import { WhoPanel } from '../item/WhoPanel'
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

// ROW_MUTED — the Next list's one de-emphasis class, title-only (§3.5). This
// is the darkest-permitted muted tone (4.8:1 on white, above the 4.5:1
// floor) — the lighter gray one shade down is under that floor and is
// banned by a source scan (theme.test.ts). Never applied to anything but the
// title span, so it cannot reach the context chips, the checkbox or the ⋯
// button.
const ROW_MUTED = 'text-gray-500'

type ExpandedPanel = { id: string; panel: 'menu' | 'waiting' } | null

// ActionList renders queries.engageList(filters, today). Each row: a leading
// completion checkbox, a title area that OPENS THE TASK EDITOR (M18 — it
// navigates and never writes), a fixed one-line meta row (a
// protected head — the primary date badge, context chips — then a droppable
// tail — the status chip, the project chip, secondary date badges), an
// optional `pending` word (R3: synced is the default, unmarked state — no
// "synced" text anywhere on the row), and one `⋯` action menu (M13, replacing
// the M11 `edit` + `dates` expanders — see ../../DOX.md §3.2 for the width
// arithmetic). Completion is the checkbox (and `Enter` on the focused row),
// both through one `completeRow` helper — never the title. Editing moved off
// the row to the full-screen editor (M18), so no row panel holds unsaved text
// any more and the checkbox is never disabled. Completing
// raises the screen-local UndoBar, and so (M13) does every status verb in the
// row menu — Someday, Make it a next action and Waiting for… — because on
// Engage the row leaves the list (U3). There is no overdue count anywhere —
// M10 removed it and nothing replaces it; a past-dated row sorts to the top
// of the Next list instead (queries does that).
export function ActionList({ filters, today, onClearFilters }: ActionListProps) {
  const key = JSON.stringify(filters)
  const rows = useLiveQuery(() => engageList(filters, today), [key, today], [])
  const ids = rows.map((r) => r.id)
  const undo = useUndo()

  // M38: the one task pinned to the top of Next (null on the other tabs). The
  // marker and the menu's Pin / Unpin read this, never a row's own marker,
  // so a stale second pin from another device never shows as pinned. Each
  // undo record below carries wasPinned from this render's value: leaving
  // Next unpins the row, and the undo re-pins it.
  const pinnedId = useLiveQuery(
    () => (filters.list === 'next' ? pinnedNextId() : Promise.resolve(null)),
    [filters.list],
    null,
  )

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
        referenceIds: [],
        wasPinned: row.id === pinnedId,
      },
    })
  }

  function recordStatusUndo(row: ItemRow, label: string) {
    undo.record({
      kind: 'status',
      label,
      entry: {
        sourceId: row.id,
        priorStatus: row.status,
        priorCompletedAt: row.completed_at ?? null,
        spawnedIds: [],
        referenceIds: [],
        wasPinned: row.id === pinnedId,
      },
    })
  }

  // Someday / Make it a next action, from the menu. Closes the menu
  // SYNCHRONOUSLY (the caller does that before invoking this), so there is no
  // flash of an open menu on a row that is about to leave the list.
  async function moveRow(row: ItemRow, status: 'next_action' | 'someday') {
    const label =
      status === 'someday'
        ? `Moved “${row.title}” to Someday`
        : `Made “${row.title}” a next action`
    await setItemStatus(row.id, status)
    recordStatusUndo(row, label)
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
  const [menuError, setMenuError] = useState<{ id: string; message: string } | null>(null)

  // Pin to top / Unpin, from the Next menu. pinItem throws when the row has
  // left Next under the open menu (a pull); the menu stays open with the
  // message, per the await/try/catch + role="alert" rule.
  async function togglePin(row: ItemRow, pin: boolean) {
    try {
      if (pin) await pinItem(row.id)
      else await unpinItem(row.id)
      setMenuError(null)
      setExpanded(null)
    } catch (e) {
      setMenuError({ id: row.id, message: e instanceof Error ? e.message : String(e) })
    }
  }
  // Set by the who panel's onSaved, read by its onClose: a successful delegate
  // closes the WHOLE panel (menu included), even when the row stays in the
  // same tab (a snoozed delegate that stays in Scheduled); Cancel returns to
  // the menu (W6). One instance is ever open list-wide, so one ref suffices.
  const whoPanelSaved = useRef(false)

  useEffect(() => {
    if (focus > rows.length - 1) setFocus(Math.max(0, rows.length - 1))
  }, [rows.length, focus])

  // A row that leaves the list (a pull, a filter no longer matching, or one of
  // this row's own status verbs) takes its panel with it, so a returning row
  // never reopens with a panel showing (E23).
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
        // A focused button (the `⋯` menu, a menu entry, a filter tab…) owns
        // its own Enter — completing the highlighted row instead is the
        // pre-existing bug this guard closes (M11 §2.7).
        if (isControl(document.activeElement)) return
        e.preventDefault()
        const row = rows[focus]
        if (row) void completeRow(row)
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
        {rows.map((r, i) => {
          const muted = filters.list === 'next' && notYet(r, today)
          return (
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
                  onChange={() => void completeRow(r)}
                />
              </span>
              <button
                type="button"
                aria-label={`Edit ${r.title}`}
                className={ROW_MAIN + ' text-left'}
                onClick={() =>
                  navigate(engageItemPath(r.id, filters), { state: { fromList: true } })
                }
              >
                <span className={ROW_TITLE_LINE}>
                  {filters.list === 'next' && r.id === pinnedId && (
                    <span role="img" aria-label="Pinned" title="Pinned" className="shrink-0 text-xs">
                      📌
                    </span>
                  )}
                  <span className={ROW_TITLE_BOX}>
                    <span className={ROW_TITLE + (muted ? ' ' + ROW_MUTED : '')} title={r.title}>
                      {r.title}
                    </span>
                  </span>
                  <WhoChip item={r} />
                </span>
                <span className={ROW_META}>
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
                </span>
              </button>
              {pending.has(r.id) && (
                <span className="shrink-0 text-xs text-amber-600">pending</span>
              )}
              <button
                type="button"
                aria-label={`Actions for ${r.title}`}
                className="min-h-[2rem] min-w-[2rem] shrink-0 rounded border px-2 text-xs"
                onClick={() => {
                  setMenuError(null)
                  setExpanded((cur) =>
                    cur?.id === r.id && cur.panel === 'menu'
                      ? null
                      : { id: r.id, panel: 'menu' },
                  )
                }}
              >
                ⋯
              </button>
            </div>

            {expanded?.id === r.id && expanded.panel === 'menu' && (
              <div
                role="group"
                aria-label={`Action menu for ${r.title}`}
                className="flex w-full flex-col gap-1 rounded border p-2"
              >
                {/* M38: at most one pin, and only on Next. */}
                {filters.list === 'next' && (
                  <RowMenuButton onClick={() => void togglePin(r, r.id !== pinnedId)}>
                    {r.id === pinnedId ? 'Unpin' : 'Pin to top'}
                  </RowMenuButton>
                )}
                {menuError?.id === r.id && (
                  <p role="alert" className="text-sm text-red-700">
                    {menuError.message}
                  </p>
                )}
                {r.status !== 'next_action' && (
                  <RowMenuButton
                    onClick={() => {
                      setExpanded(null)
                      void moveRow(r, 'next_action')
                    }}
                  >
                    Make it a next action
                  </RowMenuButton>
                )}
                <RowMenuButton
                  onClick={() => setExpanded({ id: r.id, panel: 'waiting' })}
                >
                  Waiting for…
                </RowMenuButton>
                {r.status !== 'someday' && (
                  <RowMenuButton
                    onClick={() => {
                      setExpanded(null)
                      void moveRow(r, 'someday')
                    }}
                  >
                    Someday
                  </RowMenuButton>
                )}
                {/* M21: the task is bigger than one action. Opens Clarify's
                    Project step for it; it writes nothing until Create. */}
                <RowMenuButton
                  onClick={() => {
                    setExpanded(null)
                    navigate(engageProjectPath(r.id, filters), {
                      state: { fromList: true },
                    })
                  }}
                >
                  Make it a project…
                </RowMenuButton>
              </div>
            )}

            {expanded?.id === r.id && expanded.panel === 'waiting' && (
              <WhoPanel
                item={r}
                onSaved={() => {
                  whoPanelSaved.current = true
                  recordStatusUndo(r, `Delegated “${r.title}”`)
                }}
                onClose={() => {
                  setExpanded(
                    whoPanelSaved.current ? null : { id: r.id, panel: 'menu' },
                  )
                  whoPanelSaved.current = false
                }}
              />
            )}

          </li>
          )
        })}
      </ul>
    </div>
  )
}

function RowMenuButton({
  onClick,
  children,
}: {
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className="min-h-[2.5rem] w-full rounded border px-2 text-left text-sm"
      onClick={onClick}
    >
      {children}
    </button>
  )
}
