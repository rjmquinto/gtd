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
export function useClarifyQueue(
  skip: ReadonlySet<string>,
  today: string,
): ItemRow[] {
  const all = useLiveQuery(() => inboxQueue(today), [today], [])
  return all.filter((it) => !skip.has(it.id))
}
