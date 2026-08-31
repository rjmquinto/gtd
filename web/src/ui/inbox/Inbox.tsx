import { useLiveQuery } from 'dexie-react-hooks'
import { navigate } from '../../nav'
import { inboxQueue } from '../../db/queries'

// Inbox is a count plus a door. "Process inbox" -> /clarify is the ONLY way into
// the clarify flow.
export function Inbox() {
  const items = useLiveQuery(() => inboxQueue(), [], [])
  const count = items.length

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">Inbox</h1>
      <p className="text-sm text-gray-600">
        {count === 0
          ? 'Nothing to process.'
          : `${count} unprocessed ${count === 1 ? 'item' : 'items'}`}
      </p>
      <button
        type="button"
        className="w-full rounded bg-black px-4 py-3 text-white disabled:opacity-40"
        disabled={count === 0}
        onClick={() => navigate('/clarify')}
      >
        Process inbox
      </button>
      <ul className="divide-y text-sm">
        {items.map((it) => (
          <li key={it.id} className="py-2">
            {it.title}
          </li>
        ))}
      </ul>
    </section>
  )
}
