// Behaviour-identical port of internal/domain/transitions.go. The 7x7 item-status
// transition matrix is a settled contract; both suites assert it against the same
// table. mutate.ts calls canTransitionTo() before every status write and throws
// on an illegal move — store.Apply performs no such check, so an illegal
// transition written offline would otherwise sync cleanly and permanently.

export type ItemStatus =
  | 'inbox'
  | 'next_action'
  | 'waiting_for'
  | 'someday'
  | 'reference'
  | 'done'
  | 'trash'

// The "live" states an item flows between freely.
const ACTIVE: ReadonlySet<string> = new Set([
  'inbox',
  'next_action',
  'waiting_for',
  'someday',
  'reference',
])

const ALL: ReadonlySet<string> = new Set([...ACTIVE, 'done', 'trash'])

// canTransitionTo reports whether an item may move from status `from` to `to`.
//
//   - from === to is always allowed (no-op).
//   - any active state -> any other active state is allowed.
//   - any state -> trash is allowed.
//   - trash -> inbox is allowed; trash -> anything else is rejected.
//   - any active state -> done is allowed.
//   - done -> next_action (reopen) is allowed; done -> trash is allowed via the
//     "-> trash" rule above; done -> anything else is rejected.
export function canTransitionTo(from: string, to: string): boolean {
  if (!ALL.has(from) || !ALL.has(to)) return false
  if (from === to) return true
  if (to === 'trash') return true
  if (from === 'trash') return to === 'inbox'
  if (from === 'done') return to === 'next_action'
  return ACTIVE.has(to) || to === 'done'
}
