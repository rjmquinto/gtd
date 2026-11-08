import { useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { navigate } from '../../nav'
import { projectSummaries, type ProjectSummary } from '../../db/queries'
import { createProject } from '../../db/mutate'
import { isBlank } from '../../domain/validate'
import { useRegisterPrimaryInput } from '../PrimaryInputContext'

const GROUPS: { status: string; label: string }[] = [
  { status: 'active', label: 'Active' },
  { status: 'someday', label: 'Someday' },
  { status: 'done', label: 'Done' },
  { status: 'dropped', label: 'Dropped' },
]

// byTitleThenId — the one deterministic order for every group (stalled section
// included), so two devices showing the same list agree on row order regardless
// of the order the mirror hands rows back. Exported for its own total-order test.
// eslint-disable-next-line react-refresh/only-export-components
export function byTitleThenId(a: ProjectSummary, b: ProjectSummary): number {
  return (
    a.title.localeCompare(b.title) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

// ProjectList: live projects. Stalled projects (active, no derived next action)
// are MOVED into a pinned "Needs a next action (N)" section at the top — never
// duplicated into their normal group — and the section is absent entirely when
// N === 0. Below it the normal groups: active / someday / done / dropped. Every
// group sorts by (title, id). Each row shows the derived next-action title or a
// "no next action" badge, plus the open-action count. Purely presentational —
// the stalled flag already comes from projectSummaries().
export function ProjectList() {
  const summaries = useLiveQuery(() => projectSummaries(), [], [])
  const items = useLiveQuery(() => db.items.toArray(), [], [])
  const titleOf = new Map(items.map((i) => [i.id, i.title]))
  const [newTitle, setNewTitle] = useState('')
  const [addError, setAddError] = useState('')
  const newTitleRef = useRef<HTMLInputElement>(null)
  useRegisterPrimaryInput(() => newTitleRef.current)

  async function add() {
    if (isBlank(newTitle)) return
    try {
      const id = (await createProject({ title: newTitle, outcome: '', note: '', actions: [] })).projectId
      setNewTitle('')
      setAddError('')
      navigate('/projects/' + id)
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err))
    }
  }

  const stalled = summaries.filter((s) => s.stalled).sort(byTitleThenId)

  const sections: { key: string; label: string; rows: ProjectSummary[] }[] = []
  if (stalled.length > 0) {
    sections.push({
      key: 'stalled',
      label: `Needs a next action (${stalled.length})`,
      rows: stalled,
    })
  }
  for (const { status, label } of GROUPS) {
    const rows = summaries
      .filter((s) => s.status === status && !s.stalled)
      .sort(byTitleThenId)
    if (rows.length > 0) sections.push({ key: status, label, rows })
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
          ref={newTitleRef}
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
      {addError && (
        <p role="alert" className="text-xs text-red-700">
          {addError}
        </p>
      )}

      {sections.map(({ key, label, rows }) => (
        <div key={key} className="space-y-1">
          <h2 className="text-xs uppercase tracking-wide text-gray-500">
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
                  <span className="text-xs text-gray-500">{s.openCount} open</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
