import { useLiveQuery } from 'dexie-react-hooks'
import { navigate } from '../../nav'
import { inboxDeferred, inboxQueue } from '../../db/queries'
import { useToday } from '../dates/useToday'
import { deferLabel } from '../dates/dateLabel'

// Inbox is a count plus a door. "Process inbox" -> /clarify is the ONLY way into
// the clarify flow. Deferred inbox items are held out of the count and out of
// "Process inbox" but stay VISIBLE in a collapsed "Deferred (N)" group — an item
// you cannot see anywhere is an item you will believe you lost.
export function Inbox() {
  const today = useToday()
  const items = useLiveQuery(() => inboxQueue(today), [today], [])
  const deferred = useLiveQuery(() => inboxDeferred(today), [today], [])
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
      {deferred.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-gray-500">
            Deferred ({deferred.length})
          </summary>
          <ul className="divide-y text-sm">
            {deferred.map((it) => (
              <li key={it.id} className="flex flex-wrap gap-2 py-2">
                <span className="flex-1">{it.title}</span>
                <span className="rounded bg-blue-100 px-1 text-xs text-blue-800">
                  {deferLabel(it.defer_date!)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
