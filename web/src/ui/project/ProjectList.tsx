import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { navigate } from '../../nav'
import { projectSummaries, type ProjectSummary } from '../../db/queries'
import { createProject } from '../../db/mutate'

const GROUPS: { status: string; label: string }[] = [
  { status: 'active', label: 'Active' },
  { status: 'someday', label: 'Someday' },
  { status: 'done', label: 'Done' },
  { status: 'dropped', label: 'Dropped' },
]

// ProjectList: live projects grouped active (stalled first) / someday / done /
// dropped. Each row shows the derived next-action title or a "no next action"
// badge, plus the open-action count.
export function ProjectList() {
  const summaries = useLiveQuery(() => projectSummaries(), [], [])
  const items = useLiveQuery(() => db.items.toArray(), [], [])
  const titleOf = new Map(items.map((i) => [i.id, i.title]))
  const [newTitle, setNewTitle] = useState('')

  async function add() {
    const t = newTitle.trim()
    if (!t) return
    const id = await createProject({ title: t })
    setNewTitle('')
    navigate('/projects/' + id)
  }

  function group(status: string): ProjectSummary[] {
    const rows = summaries.filter((s) => s.status === status)
    if (status === 'active') {
      return [...rows].sort(
        (a, b) => Number(b.stalled) - Number(a.stalled),
      )
    }
    return rows
  }

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">Projects</h1>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input
          aria-label="New project title"
          className="flex-1 rounded border px-2 py-1 text-base"
          placeholder="New project…"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <button type="submit" className="rounded bg-black px-3 py-1 text-sm text-white">
          + New project
        </button>
      </form>

      {GROUPS.map(({ status, label }) => {
        const rows = group(status)
        if (rows.length === 0) return null
        return (
          <div key={status} className="space-y-1">
            <h2 className="text-xs uppercase tracking-wide text-gray-400">
              {label}
            </h2>
            <ul className="divide-y">
              {rows.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center gap-2 py-2 text-left"
                    onClick={() => navigate('/projects/' + s.id)}
                  >
                    <span className="flex-1 font-medium">{s.title}</span>
                    {s.stalled ? (
                      <span className="rounded bg-amber-100 px-1 text-xs text-amber-800">
                        no next action
                      </span>
                    ) : (
                      s.nextActionId && (
                        <span className="text-xs text-gray-500">
                          {titleOf.get(s.nextActionId)}
                        </span>
                      )
                    )}
                    <span className="text-xs text-gray-400">
                      {s.openCount} open
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </section>
  )
}
