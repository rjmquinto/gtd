// StatusBadge — the tiny chip that makes a project action's status visible in
// a list. Purely presentational: no Dexie, no mutate, no fetch, no hooks.
//
//   someday              ->  "someday"
//   every other status   ->  null
//
// The waiting_for branch (and the "who") moved to item/WhoChip.tsx, on the
// row's title line (M12 §3.5) — WhoChip is now the only place delegated_to is
// rendered.
//
// It lives at src/ui/ top level (not in dates/) because it is not a date
// control, and it is not a new DOX boundary.

import type { ItemRow } from '../db/schema'

export function StatusBadge({ item }: { item: ItemRow }): JSX.Element | null {
  if (item.status === 'someday') {
    return <span className="rounded bg-gray-200 px-1 text-xs">someday</span>
  }
  return null
}
