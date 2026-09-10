import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ItemRow } from '../db/schema'
import { completeItem, deleteItem } from '../db/mutate'
import { UndoBar } from './UndoBar'
import { useUndo } from './useUndo'

// ItemList is the Capture tab's "recently captured" confirmation strip — the 10
// newest live inbox items, newest first. It is NOT the Inbox screen. The mirror
// keeps tombstones; the UI filters them. Each row carries a pending/synced badge
// derived from the outbox, an inert title, and two NAMED controls — Complete and
// Delete — both undoable through the screen-local UndoBar.
export function ItemList() {
  const undo = useUndo()

  const items = useLiveQuery<ItemRow[], ItemRow[]>(
    async () => {
      const rows = await db.items
        .where('[live+status]')
        .equals([1, 'inbox'])
        .sortBy('created_at')
      return rows.reverse().slice(0, 10)
    },
    [],
    [],
  )

  const pending = useLiveQuery<Set<string>, Set<string>>(
    async () => {
      const entries = await db.outbox.where('kind').equals('item').toArray()
      return new Set(entries.map((e) => e.id))
    },
    [],
    new Set<string>(),
  )

  async function completeRow(it: ItemRow) {
    const { spawned } = await completeItem(it.id)
    undo.record({
      kind: 'complete',
      label: `Completed “${it.title}”`,
      entry: {
        sourceId: it.id,
        priorStatus: it.status,
        priorCompletedAt: it.completed_at ?? null,
        spawnedIds: spawned,
      },
    })
  }

  async function deleteRow(it: ItemRow) {
    const refs = await deleteItem(it.id)
    undo.record({ kind: 'delete', label: `Deleted “${it.title}”`, refs })
  }

  const bar = undo.pending && (
    <UndoBar
      label={undo.pending.label}
      onUndo={undo.run}
      onDismiss={undo.clear}
    />
  )

  if (items.length === 0) {
    return (
      <div className="space-y-2">
        {bar}
        <p className="text-sm text-gray-500">Nothing captured yet.</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {bar}
      <ul className="divide-y">
        {items.map((it) => (
          <li key={it.id} className="flex items-center gap-2 py-2">
            <span className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center">
              <input
                type="checkbox"
                className="h-6 w-6"
                aria-label={`Complete ${it.title}`}
                checked={false}
                onChange={() => void completeRow(it)}
              />
            </span>
            <span className="min-w-0 flex-1 truncate">{it.title}</span>
            <span
              className={
                pending.has(it.id)
                  ? 'shrink-0 text-xs text-amber-600'
                  : 'shrink-0 text-xs text-green-600'
              }
            >
              {pending.has(it.id) ? 'pending' : 'synced'}
            </span>
            <button
              type="button"
              className="min-h-[2.75rem] shrink-0 rounded border px-3 text-sm"
              aria-label={`Delete ${it.title}`}
              onClick={() => void deleteRow(it)}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
