// StatusBadge — the tiny chip that makes a project action's status (and, for a
// delegated one, the "who") visible in a list. Purely presentational: no Dexie,
// no mutate, no fetch, no hooks.
//
//   waiting_for + delegated_to  ->  "waiting · <delegated_to>"
//   waiting_for, no delegate    ->  "waiting"
//   someday                     ->  "someday"
//   every other status          ->  null
//
// It lives at src/ui/ top level (not in dates/) because it is not a date
// control, and it is not a new DOX boundary.

import type { ItemRow } from '../db/schema'

export function StatusBadge({ item }: { item: ItemRow }): JSX.Element | null {
  if (item.status === 'waiting_for') {
    const who = item.delegated_to.trim()
    return (
      <span className="rounded bg-gray-200 px-1 text-xs">
        {who ? `waiting · ${who}` : 'waiting'}
      </span>
    )
  }
  if (item.status === 'someday') {
    return <span className="rounded bg-gray-200 px-1 text-xs">someday</span>
  }
  return null
}
