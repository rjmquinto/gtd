import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ItemRow } from '../db/schema'
import { completeItem, deleteItem } from '../db/mutate'

// ItemList is the Capture tab's "recently captured" confirmation strip — the 10
// newest live inbox items, newest first. It is NOT the Inbox screen. The mirror
// keeps tombstones; the UI filters them. Each row carries a pending/synced badge
// derived from the outbox.
export function ItemList() {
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

  if (items.length === 0) {
    return <p className="text-sm text-gray-500">Nothing captured yet.</p>
  }

  return (
    <ul className="divide-y">
      {items.map((it) => (
        <li key={it.id} className="flex items-center gap-3 py-2">
          <span className="flex-1">{it.title}</span>
          <span className="text-xs uppercase text-gray-500">{it.status}</span>
          <span
            className={
              pending.has(it.id)
                ? 'text-xs text-amber-600'
                : 'text-xs text-green-600'
            }
          >
            {pending.has(it.id) ? 'pending' : 'synced'}
          </span>
          <button
            className="text-xs underline"
            onClick={() => void completeItem(it.id)}
            disabled={it.status === 'done'}
          >
            done
          </button>
          <button
            className="text-xs underline"
            onClick={() => void deleteItem(it.id)}
          >
            delete
          </button>
        </li>
      ))}
    </ul>
  )
}
