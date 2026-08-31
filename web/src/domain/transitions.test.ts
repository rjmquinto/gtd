import { describe, expect, it } from 'vitest'
import { canTransitionTo, type ItemStatus } from './transitions'

// The 7x7 matrix, pulled verbatim from internal/domain/domain_test.go
// (TestStatusTransitions) and internal/domain/actions_test.go
// (TestTransitionMatrixUnchanged). Row = from, column order = allStatuses:
//   inbox next_action waiting_for someday reference done trash
const ALL: ItemStatus[] = [
  'inbox',
  'next_action',
  'waiting_for',
  'someday',
  'reference',
  'done',
  'trash',
]

const WANT: Record<ItemStatus, boolean[]> = {
  inbox: [true, true, true, true, true, true, true],
  next_action: [true, true, true, true, true, true, true],
  waiting_for: [true, true, true, true, true, true, true],
  someday: [true, true, true, true, true, true, true],
  reference: [true, true, true, true, true, true, true],
  done: [false, true, false, false, false, true, true],
  trash: [true, false, false, false, false, false, true],
}

describe('domain/transitions port', () => {
  it('transitionsMatchGoMatrix', () => {
    for (const from of ALL) {
      ALL.forEach((to, i) => {
        expect(canTransitionTo(from, to)).toBe(WANT[from][i])
      })
    }
  })

  it('rejects unknown statuses on either side', () => {
    expect(canTransitionTo('bogus', 'inbox')).toBe(false)
    expect(canTransitionTo('inbox', 'bogus')).toBe(false)
  })

  it('done -> inbox stays rejected (the undo path needs two hops)', () => {
    expect(canTransitionTo('done', 'inbox')).toBe(false)
    expect(canTransitionTo('done', 'next_action')).toBe(true)
    expect(canTransitionTo('next_action', 'inbox')).toBe(true)
  })
})
