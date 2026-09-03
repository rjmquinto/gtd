import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { navigate } from '../../nav'
import {
  leadingNextActionId,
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
import { ActionRow } from './ActionRow'
import { AddAction } from './AddAction'
import { useToday } from '../dates/useToday'
import { isTyping } from '../keys'
import { useRegisterPrimaryInput } from '../PrimaryInputContext'

const STATUSES = ['active', 'someday', 'done', 'dropped']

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

  const [title, setTitle] = useState('')
  const [outcome, setOutcome] = useState('')
  const [confirmDone, setConfirmDone] = useState(false)
  const [focus, setFocus] = useState(0)
  const addRef = useRef<HTMLInputElement>(null)
  useRegisterPrimaryInput(() => addRef.current)

  const pTitle = project?.title
  const pOutcome = project?.outcome
  useEffect(() => {
    if (pTitle !== undefined) setTitle(pTitle)
    if (pOutcome !== undefined) setOutcome(pOutcome)
  }, [pTitle, pOutcome])

  const open = actions.filter(
    (a) => a.status !== 'done' && a.status !== 'trash',
  )
  const completed = actions.filter((a) => a.status === 'done')
  const leader = leadingId ? open.find((a) => a.id === leadingId) ?? null : null
  const rest = open.filter((a) => a.id !== leader?.id)
  const ordered = leader ? [leader, ...rest] : rest

  useEffect(() => {
    if (focus > ordered.length - 1) setFocus(Math.max(0, ordered.length - 1))
  }, [ordered.length, focus])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      const target = ordered[focus]
      switch (e.key) {
        case 'a':
          e.preventDefault()
          addRef.current?.focus()
          break
        case 'j':
          e.preventDefault()
          setFocus((f) => Math.min(f + 1, ordered.length - 1))
          break
        case 'k':
          e.preventDefault()
          setFocus((f) => Math.max(f - 1, 0))
          break
        case '[':
          if (target) void moveAction(target.id, 'up')
          break
        case ']':
          if (target) void moveAction(target.id, 'down')
          break
        case 'Enter':
          if (target) void promoteNextAction(target.id)
          break
        case ' ':
          e.preventDefault()
          if (target) void setItemStatus(target.id, 'done')
          break
        case '#':
          if (target) void deleteItem(target.id)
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

  async function completeAll() {
    for (const a of open) await setItemStatus(a.id, 'done')
    await updateProject(projectId, { status: 'done' })
    setConfirmDone(false)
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
            if (title.trim() && title !== project.title)
              void updateProject(projectId, { title: title.trim() })
          }}
        />
        <input
          aria-label="Outcome"
          className="w-full rounded border px-2 py-1 text-sm"
          placeholder="Outcome…"
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          onBlur={() => {
            if (outcome !== project.outcome)
              void updateProject(projectId, { outcome })
          }}
        />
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
          onClick={() => {
            void deleteProject(projectId)
            navigate('/projects')
          }}
        >
          Delete project
        </button>
      </div>

      {confirmDone && (
        <div className="space-y-2 rounded border border-amber-400 p-3" role="dialog" aria-label="Complete project">
          <p className="text-sm">This project has open actions:</p>
          <ul className="list-disc pl-5 text-sm">
            {open.map((a) => (
              <li key={a.id}>{a.title}</li>
            ))}
          </ul>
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
        <h2 className="text-xs uppercase tracking-wide text-gray-400">
          Next action
        </h2>
        {leader ? (
          <ul aria-label="Current next action" className="rounded bg-gray-50">
            <ActionRow
              item={leader}
              focused={ordered[focus]?.id === leader.id}
              isLeader
              today={today}
              duplicateCount={dupCount(leader)}
              onFocus={() => setFocus(0)}
            />
          </ul>
        ) : (
          <div className="space-y-1">
            {project.status === 'active' && (
              <p className="text-xs font-semibold text-amber-700">STALLED</p>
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

      {ordered.length > (leader ? 1 : 0) && (
        <ul className="divide-y">
          {rest.map((a) => (
            <ActionRow
              key={a.id}
              item={a}
              focused={ordered[focus]?.id === a.id}
              isLeader={false}
              today={today}
              duplicateCount={dupCount(a)}
              onFocus={() => setFocus(ordered.findIndex((o) => o.id === a.id))}
            />
          ))}
        </ul>
      )}

      {leader && (
        <div>
          <AddAction projectId={projectId} inputRef={addRef} />
        </div>
      )}

      {completed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-400">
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
                onFocus={() => {}}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
