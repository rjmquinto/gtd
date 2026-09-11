import { useLiveQuery } from 'dexie-react-hooks'
import { db, type ItemRow } from '../db/schema'
import { deleteItem } from '../db/mutate'
import { useUndo } from './useUndo'

// ItemList is the Capture tab's "recently captured" confirmation strip — the 10
// newest live inbox items, newest first. It is NOT the Inbox screen. The mirror
// keeps tombstones; the UI filters them. Each row carries an inert title, a
// status and pending/synced badge, and ONE control: delete, which is undoable.
// There is deliberately no "done" here — this strip confirms what you captured;
// deciding what an item IS happens in Clarify.
//
// COMPACT BY DESIGN, and a deliberate exception to the row contract in
// src/ui/DOX.md (a destructive verb is a named control of at least 44px). The
// contract exists mainly because a mis-tap used to be unrecoverable; here delete
// is undoable, and the compact look is the user's explicit preference.
//
// THE UNDO ROW IS THE SAME HEIGHT BY CONSTRUCTION, not by arithmetic. It is an
// <li> inside the list, built from the same ROW class string as an item row,
// with a base-size label — so the two are identical in height for any font or
// line-height, and there is no `space-y` gap between it and the list. (The
// shared UndoBar, used by Engage and Projects, is sized by arithmetic to a 60px
// row; it does not fit this 40px one, which is why it is not used here.) Both
// the label and every title truncate to one line: a wrapped title is a taller
// row, and a delete would then swap a two-line row for a one-line undo row.
const ROW = 'flex items-center gap-3 py-2'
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

  async function deleteRow(it: ItemRow) {
    const refs = await deleteItem(it.id)
    undo.record({ kind: 'delete', label: `Deleted “${it.title}”`, refs })
  }

  // The undo row lives INSIDE the list and shares ROW with the item rows; see
  // the header comment. It carries the live-region role so a screen reader
  // announces the deletion, and "Undo" as its accessible name.
  const undoRow = undo.pending && (
    <li className={ROW}>
      <span role="status" aria-live="polite" className="min-w-0 flex-1 truncate">
        {undo.pending.label}
      </span>
      <button type="button" className="shrink-0 text-xs underline" aria-label="Undo" onClick={undo.run}>
        undo
      </button>
      <button type="button" className="shrink-0 text-xs underline" aria-label="Dismiss" onClick={undo.clear}>
        ×
      </button>
    </li>
  )

  if (items.length === 0 && !undoRow) {
    return <p className="text-sm text-gray-500">Nothing captured yet.</p>
  }

  return (
    <ul className="divide-y">
      {undoRow}
      {items.map((it) => (
        <li key={it.id} className={ROW}>
          <span className="min-w-0 flex-1 truncate">{it.title}</span>
          <span className="shrink-0 text-xs uppercase text-gray-500">{it.status}</span>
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
            className="shrink-0 text-xs underline"
            aria-label={`Delete ${it.title}`}
            onClick={() => void deleteRow(it)}
          >
            delete
          </button>
        </li>
      ))}
    </ul>
  )
}
