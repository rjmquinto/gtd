import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ContextRow, type ItemRow } from '../../db/schema'
import { navigate } from '../../nav'
import {
  contextsForItems,
  leadingNextActionId,
  pinnedNextId,
  projectActions,
  seriesOpenCounts,
} from '../../db/queries'
import {
  deleteItem,
  deleteProject,
  moveAction,
  promoteNextAction,
  setItemStatus,
  updateProject,
} from '../../db/mutate'
import { ActionRow, type RowPanel } from './ActionRow'
import { AddAction } from './AddAction'
import { UndoBar } from '../UndoBar'
import { useUndo } from '../useUndo'
import { useToday } from '../dates/useToday'
import { isControl, isTyping } from '../keys'
import { useRegisterPrimaryInput } from '../PrimaryInputContext'

const STATUSES = ['active', 'someday', 'done', 'dropped']
const H2 = 'text-xs uppercase tracking-wide text-gray-500'

export function ProjectDetail({ projectId }: { projectId: string }) {
  const project = useLiveQuery(() => db.projects.get(projectId), [projectId])
  const actions = useLiveQuery(() => projectActions(projectId), [projectId], [])
  const leadingId = useLiveQuery(
    () => leadingNextActionId(projectId),
    [projectId],
    null,
  )
  const today = useToday()
  const seriesCounts = useLiveQuery<Map<string, number>, Map<string, number>>(
    () => seriesOpenCounts(),
    [],
    new Map<string, number>(),
  )
  const dupCount = (row: { series_id: string | null }): number | undefined =>
    row.series_id !== null ? seriesCounts.get(row.series_id) : undefined

  // Every action's context chips (§2.9) — completed ones included, so a
  // reopened row's chips are already warm.
  const actionIds = actions.map((a) => a.id)
  const contextsByItem = useLiveQuery<Map<string, ContextRow[]>, Map<string, ContextRow[]>>(
    () => contextsForItems(actionIds),
    [actionIds.join(',')],
    new Map<string, ContextRow[]>(),
  )
  const chipsFor = (id: string): ContextRow[] => contextsByItem.get(id) ?? []

  const {
    pending: pendingUndo,
    record: recordUndo,
    clear: clearUndo,
    run: runUndo,
  } = useUndo()

  const [title, setTitle] = useState('')
  const [outcome, setOutcome] = useState('')
  const [note, setNote] = useState('')
  const [headerError, setHeaderError] = useState('')
  const [confirmDone, setConfirmDone] = useState(false)

  // updateProject is a field edit — it throws on a blank or over-long title.
  // Surface it inline; a void-ed rejecting promise is a bug (see ui/DOX.md).
  function saveHeader(patch: { title?: string; outcome?: string; note?: string }): void {
    void (async () => {
      try {
        await updateProject(projectId, patch)
        setHeaderError('')
      } catch (err) {
        setHeaderError(err instanceof Error ? err.message : String(err))
      }
    })()
  }
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false)

  // M38: an undo re-pins a row that was the Next pin (leaving Next unpinned
  // it), so each record reads the pin before the write.
  async function completeRow(item: ItemRow) {
    const wasPinned = (await pinnedNextId()) === item.id
    const { spawned } = await setItemStatus(item.id, 'done')
    recordUndo({
      kind: 'complete',
      label: `Completed “${item.title}”`,
      entry: {
        sourceId: item.id,
        priorStatus: item.status,
        priorCompletedAt: item.completed_at ?? null,
        spawnedIds: spawned,
        referenceIds: [],
        wasPinned,
      },
    })
  }

  async function deleteRow(item: ItemRow) {
    const repinId = (await pinnedNextId()) === item.id ? item.id : null
    const refs = await deleteItem(item.id)
    recordUndo({ kind: 'delete', label: `Deleted “${item.title}”`, refs, repinId })
  }
  // Focus is id-based, not index-based (§4.4): a status change reorders the list
  // under the cursor, so an index would delete/park the wrong row.
  const [focusId, setFocusId] = useState<string | null>(null)
  // At most one row panel is open list-wide (the same single-id discipline as
  // Engage's `expanded`).
  const [openRow, setOpenRow] = useState<{ id: string; panel: RowPanel } | null>(
    null,
  )
  const addRef = useRef<HTMLInputElement>(null)
  useRegisterPrimaryInput(() => addRef.current)

  const pTitle = project?.title
  const pOutcome = project?.outcome
  // `?? ''`: a row pulled before the server carried `note` lacks the key.
  const pNote = project ? (project.note ?? '') : undefined
  useEffect(() => {
    if (pTitle !== undefined) setTitle(pTitle)
    if (pOutcome !== undefined) setOutcome(pOutcome)
    if (pNote !== undefined) setNote(pNote)
  }, [pTitle, pOutcome, pNote])

  // Route change (a different project) clears the transient view state.
  useEffect(() => {
    setFocusId(null)
    setOpenRow(null)
    setConfirmDeleteProject(false)
    clearUndo()
  }, [projectId, clearUndo])

  const { completed, leader, otherNext, waiting, someday, open, ordered } =
    useMemo(() => {
      const open = actions.filter(
        (a) => a.status !== 'done' && a.status !== 'trash',
      )
      const completed = actions.filter((a) => a.status === 'done')
      const leader = leadingId
        ? open.find((a) => a.id === leadingId) ?? null
        : null
      const otherNext = open.filter(
        (a) => a.status === 'next_action' && a.id !== leader?.id,
      )
      const waiting = open.filter((a) => a.status === 'waiting_for')
      const someday = open.filter((a) => a.status === 'someday')
      // The focus ring: completed rows stay out of it, exactly as before.
      const ordered = [
        ...(leader ? [leader] : []),
        ...otherNext,
        ...waiting,
        ...someday,
      ]
      return { completed, leader, otherNext, waiting, someday, open, ordered }
    }, [actions, leadingId])

  const rawIdx =
    focusId === null ? 0 : ordered.findIndex((o) => o.id === focusId)
  const lastIdxRef = useRef(0)
  useEffect(() => {
    if (rawIdx >= 0) lastIdxRef.current = rawIdx
  })
  const effIdx =
    rawIdx >= 0
      ? rawIdx
      : Math.min(lastIdxRef.current, Math.max(0, ordered.length - 1))
  const focusedId = ordered[effIdx]?.id ?? null

  // When the focused row leaves `ordered` (completed, deleted, parked past the
  // end), fall focus back to the nearest remaining row.
  useEffect(() => {
    if (ordered.length === 0) {
      if (focusId !== null) setFocusId(null)
      return
    }
    if (focusId !== null && !ordered.some((o) => o.id === focusId)) {
      setFocusId(ordered[Math.min(lastIdxRef.current, ordered.length - 1)].id)
    }
  }, [ordered, focusId])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      const idx =
        rawIdx >= 0
          ? rawIdx
          : Math.min(lastIdxRef.current, Math.max(0, ordered.length - 1))
      const target = ordered[idx]
      switch (e.key) {
        case 'a':
          e.preventDefault()
          addRef.current?.focus()
          break
        case 'j':
          e.preventDefault()
          setOpenRow(null)
          setFocusId(
            ordered[Math.min(idx + 1, ordered.length - 1)]?.id ?? null,
          )
          break
        case 'k':
          e.preventDefault()
          setOpenRow(null)
          setFocusId(ordered[Math.max(idx - 1, 0)]?.id ?? null)
          break
        case '[':
          if (target) void moveAction(target.id, 'up')
          break
        case ']':
          if (target) void moveAction(target.id, 'down')
          break
        case 'Enter':
          // A focused button (⋯, a menu entry, a panel chip…) owns its own
          // Enter — promoting the focused row instead is the pre-existing bug
          // this guard closes (M11 §2.7).
          if (isControl(document.activeElement)) return
          if (target) void promoteNextAction(target.id)
          break
        case ' ':
          // Same guard for Space — a focused button's own activation must not
          // also complete the focused row.
          if (isControl(document.activeElement)) return
          e.preventDefault()
          // A row whose Edit panel is open is skipped — its checkbox is
          // disabled for the same reason (M11 §2.12).
          if (
            target &&
            !(openRow?.id === target.id && openRow.panel === 'edit')
          ) {
            void completeRow(target)
          }
          break
        case '#':
          if (target) void deleteRow(target)
          break
        case 'w':
          e.preventDefault()
          if (target) {
            setFocusId(target.id)
            setOpenRow({ id: target.id, panel: 'waiting' })
          }
          break
        case 's':
          e.preventDefault()
          if (
            target &&
            (target.status === 'next_action' ||
              target.status === 'waiting_for')
          ) {
            setFocusId(target.id)
            void setItemStatus(target.id, 'someday')
          }
          break
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (!project || project.live === 0) {
    return <p className="text-sm text-gray-500">Project not found.</p>
  }

  function commitStatus(next: string) {
    if (next === 'done' && open.length > 0) {
      setConfirmDone(true)
      return
    }
    void updateProject(projectId, { status: next })
  }

  // completeAll completes only next_action and waiting_for rows — `done` stamps
  // completed_at, and stamping it on a parked idea is a false record. Someday
  // rows are left alone and are named in the dialog (§4.5).
  const willComplete = open.filter(
    (a) => a.status === 'next_action' || a.status === 'waiting_for',
  )
  async function completeAll() {
    for (const a of willComplete) await setItemStatus(a.id, 'done')
    await updateProject(projectId, { status: 'done' })
    setConfirmDone(false)
  }

  function rowPanel(id: string): RowPanel | null {
    return openRow?.id === id ? openRow.panel : null
  }
  function onRowPanel(id: string): (p: RowPanel | null) => void {
    return (p) => setOpenRow(p === null ? null : { id, panel: p })
  }

  return (
    <section className="space-y-4">
      <div className="space-y-2">
        <input
          aria-label="Project title"
          className="w-full rounded border px-2 py-1 text-lg font-semibold"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (title !== project.title) saveHeader({ title })
          }}
        />
        <input
          aria-label="Outcome"
          className="w-full rounded border px-2 py-1 text-sm"
          placeholder="Outcome…"
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          onBlur={() => {
            if (outcome !== project.outcome) saveHeader({ outcome })
          }}
        />
        {/* M20: the project description — planning notes, kept apart from
            the short outcome. Saved on blur, like the two fields above. */}
        <textarea
          aria-label="Project description"
          className="w-full rounded border px-2 py-1 text-sm"
          placeholder="Description…"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => {
            if (note !== (project.note ?? '')) saveHeader({ note })
          }}
        />
        {headerError && (
          <p role="alert" className="text-xs text-red-700">
            {headerError}
          </p>
        )}
        <select
          aria-label="Project status"
          className="rounded border px-2 py-1 text-sm"
          value={project.status}
          onChange={(e) => commitStatus(e.target.value)}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="ml-2 rounded border px-2 py-1 text-sm text-red-700"
          onClick={() => setConfirmDeleteProject(true)}
        >
          Delete project
        </button>
      </div>

      {confirmDeleteProject && (
        <div
          className="space-y-2 rounded border border-red-400 p-3"
          role="dialog"
          aria-label="Delete project"
        >
          <p className="text-sm">
            Delete this project and all of its actions? This can’t be undone.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded bg-red-700 px-3 py-2 text-sm text-white"
              onClick={() => {
                void deleteProject(projectId)
                navigate('/projects')
              }}
            >
              Delete project
            </button>
            <button
              type="button"
              className="rounded border px-3 py-2 text-sm"
              onClick={() => setConfirmDeleteProject(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {pendingUndo && (
        <UndoBar
          label={pendingUndo.label}
          onUndo={runUndo}
          onDismiss={clearUndo}
        />
      )}

      {confirmDone && (
        <div
          className="space-y-2 rounded border border-amber-400 p-3"
          role="dialog"
          aria-label="Complete project"
        >
          {willComplete.length > 0 && (
            <>
              <p className="text-sm font-semibold">Will be completed:</p>
              <ul className="list-disc pl-5 text-sm">
                {willComplete.map((a) => (
                  <li key={a.id}>{a.title}</li>
                ))}
              </ul>
            </>
          )}
          {someday.length > 0 && (
            <>
              <p className="text-sm font-semibold">Left as someday:</p>
              <ul className="list-disc pl-5 text-sm">
                {someday.map((a) => (
                  <li key={a.id}>{a.title}</li>
                ))}
              </ul>
            </>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded border px-3 py-2 text-sm"
              onClick={() => {
                void updateProject(projectId, { status: 'done' })
                setConfirmDone(false)
              }}
            >
              Just the project
            </button>
            <button
              type="button"
              className="rounded bg-black px-3 py-2 text-sm text-white"
              onClick={() => void completeAll()}
            >
              Complete all
            </button>
          </div>
        </div>
      )}

      <div className="space-y-1">
        <h2 className={H2}>Next action</h2>
        {leader ? (
          <ul aria-label="Current next action" className="rounded bg-gray-50">
            <ActionRow
              item={leader}
              focused={focusedId === leader.id}
              isLeader
              today={today}
              duplicateCount={dupCount(leader)}
              contexts={chipsFor(leader.id)}
              panel={rowPanel(leader.id)}
              onPanel={onRowPanel(leader.id)}
              onFocus={() => setFocusId(leader.id)}
              onComplete={() => void completeRow(leader)}
              onDelete={() => void deleteRow(leader)}
            />
          </ul>
        ) : (
          <div className="space-y-1">
            {project.status === 'active' && (
              <>
                <p className="text-xs font-semibold text-amber-700">
                  STALLED — no next action
                </p>
                {waiting.length > 0 && (
                  <p className="text-xs text-amber-700">
                    {`${waiting.length} waiting on someone else`}
                  </p>
                )}
              </>
            )}
            <AddAction
              projectId={projectId}
              autoFocus
              label="Add the next action"
              inputRef={addRef}
            />
          </div>
        )}
      </div>

      {otherNext.length > 0 && (
        <div className="space-y-1">
          <h2 className={H2}>Other actions</h2>
          <ul className="divide-y">
            {otherNext.map((a) => (
              <ActionRow
                key={a.id}
                item={a}
                focused={focusedId === a.id}
                isLeader={false}
                today={today}
                duplicateCount={dupCount(a)}
                contexts={chipsFor(a.id)}
                panel={rowPanel(a.id)}
                onPanel={onRowPanel(a.id)}
                onFocus={() => setFocusId(a.id)}
                onComplete={() => void completeRow(a)}
                onDelete={() => void deleteRow(a)}
              />
            ))}
          </ul>
        </div>
      )}

      {waiting.length > 0 && (
        <div className="space-y-1">
          <h2 className={H2}>Waiting for</h2>
          <ul className="divide-y">
            {waiting.map((a) => (
              <ActionRow
                key={a.id}
                item={a}
                focused={focusedId === a.id}
                isLeader={false}
                today={today}
                duplicateCount={dupCount(a)}
                contexts={chipsFor(a.id)}
                panel={rowPanel(a.id)}
                onPanel={onRowPanel(a.id)}
                onFocus={() => setFocusId(a.id)}
                onComplete={() => void completeRow(a)}
                onDelete={() => void deleteRow(a)}
              />
            ))}
          </ul>
        </div>
      )}

      {someday.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs uppercase tracking-wide text-gray-500">
            Someday
          </summary>
          <ul className="divide-y">
            {someday.map((a) => (
              <ActionRow
                key={a.id}
                item={a}
                focused={focusedId === a.id}
                isLeader={false}
                today={today}
                duplicateCount={dupCount(a)}
                contexts={chipsFor(a.id)}
                panel={rowPanel(a.id)}
                onPanel={onRowPanel(a.id)}
                onFocus={() => setFocusId(a.id)}
                onComplete={() => void completeRow(a)}
                onDelete={() => void deleteRow(a)}
              />
            ))}
          </ul>
        </details>
      )}

      {leader && (
        <div>
          <AddAction projectId={projectId} inputRef={addRef} />
        </div>
      )}

      {completed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-500">
            {completed.length} completed
          </summary>
          <ul className="divide-y opacity-60">
            {completed.map((a) => (
              <ActionRow
                key={a.id}
                item={a}
                focused={false}
                isLeader={false}
                today={today}
                contexts={chipsFor(a.id)}
                panel={rowPanel(a.id)}
                onPanel={onRowPanel(a.id)}
                onFocus={() => {}}
                onComplete={() => void completeRow(a)}
                onDelete={() => void deleteRow(a)}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
