import { useLiveQuery } from 'dexie-react-hooks'
import { inboxQueue } from '../../db/queries'
import type { ItemRow } from '../../db/schema'

// useClarifyQueue derives the clarify queue from Dexie — live items with status
// 'inbox', (created_at, id) ascending — minus a SESSION-ONLY skip set held in
// React state by the caller. A reload legitimately re-shows skipped items: the
// queue is derived, the position is not state.
//
// `today` (from useToday) is threaded through so a deferred inbox item is held
// back until its defer date arrives.
//
// Returns `undefined` until the underlying liveQuery resolves at least once —
// callers that redirect away on an empty queue (Clarify does, back to Inbox)
// must not treat "not loaded yet" as "empty," or a fresh mount with items
// still in flight bounces straight back out before they ever render.
export function useClarifyQueue(
  skip: ReadonlySet<string>,
  today: string,
): ItemRow[] | undefined {
  const all = useLiveQuery(() => inboxQueue(today), [today])
  return all?.filter((it) => !skip.has(it.id))
}
