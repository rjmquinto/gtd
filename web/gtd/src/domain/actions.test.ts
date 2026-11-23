import { describe, expect, it } from 'vitest'
import { HLC } from '../sync/hlc'
import {
  actionLess,
  isStalled,
  leadingNextActionId,
  type ActionItem,
} from './actions'

// hlcAt / nextAction mirror the Go helpers in internal/domain/actions_test.go
// byte-for-byte: HLC{Physical: ms, Logical: 0, Node: "00000000000000AA"}.
function hlcAt(ms: number): string {
  return new HLC(ms, 0, '00000000000000AA').toString()
}

function nextAction(id: string, key: number, createdMS: number): ActionItem {
  return { id, status: 'next_action', sort_key: key, created_at: hlcAt(createdMS) }
}

// actionOrderFixture and actionOrderExpected are the SAME rows and the SAME
// expected sequence as internal/domain/actions_test.go's actionOrderFixture /
// actionOrderExpected.
const actionOrderFixture: ActionItem[] = [
  nextAction('z-i1', 2.0, 100),
  nextAction('z-i2', 1.0, 100),
  nextAction('z-i3', 2.0, 50),
  nextAction('a-i4', 2.0, 100),
  nextAction('z-i5', 3.0, 50),
  nextAction('z-i6', 1.0, 200),
]
const actionOrderExpected = ['z-i2', 'z-i6', 'z-i3', 'a-i4', 'z-i1', 'z-i5']

function sortedIds(items: ActionItem[]): string[] {
  return items
    .slice()
    .sort((a, b) => (actionLess(a, b) ? -1 : actionLess(b, a) ? 1 : 0))
    .map((it) => it.id)
}

describe('domain/actions port', () => {
  it('actionLessMatchesGoFixture', () => {
    // strict weak ordering: never a < a, and a < b implies !(b < a)
    for (const a of actionOrderFixture) {
      expect(actionLess(a, a)).toBe(false)
      for (const b of actionOrderFixture) {
        if (actionLess(a, b) && actionLess(b, a)) {
          throw new Error(`actionLess not antisymmetric for ${a.id} / ${b.id}`)
        }
      }
    }

    // two different shuffles must sort to the identical sequence
    const shuffleA = [
      actionOrderFixture[3],
      actionOrderFixture[0],
      actionOrderFixture[5],
      actionOrderFixture[2],
      actionOrderFixture[4],
      actionOrderFixture[1],
    ]
    const shuffleB = [
      actionOrderFixture[5],
      actionOrderFixture[4],
      actionOrderFixture[3],
      actionOrderFixture[2],
      actionOrderFixture[1],
      actionOrderFixture[0],
    ]
    expect(sortedIds(shuffleA)).toEqual(actionOrderExpected)
    expect(sortedIds(shuffleB)).toEqual(actionOrderExpected)
  })

  it('leadingNextActionMatchesGoFixture', () => {
    // TestLeadingNextActionPicksLowestSortKey
    expect(
      leadingNextActionId([
        nextAction('b', 2.0, 100),
        nextAction('a', 1.0, 100),
        nextAction('c', 3.0, 100),
      ]),
    ).toBe('a')

    // TestLeadingNextActionTieBreaksByCreatedThenId
    expect(
      leadingNextActionId([
        { id: '0189-BBB', status: 'next_action', sort_key: 1.0, created_at: hlcAt(100) },
        { id: '0189-AAA', status: 'next_action', sort_key: 1.0, created_at: hlcAt(100) },
      ]),
    ).toBe('0189-AAA')

    // TestLeadingNextActionSkipsTombstonesAndOtherStatuses
    expect(
      leadingNextActionId([
        { id: 'dead', status: 'next_action', sort_key: 0.0, created_at: hlcAt(1), deleted_at: hlcAt(1) },
        { id: 'waiting', status: 'waiting_for', sort_key: 0.5, created_at: hlcAt(1) },
        { id: 'live', status: 'next_action', sort_key: 9.0, created_at: hlcAt(1) },
      ]),
    ).toBe('live')

    // TestLeadingNextActionEmptyIsStalled
    const stalledItems: ActionItem[] = [
      { id: 'd', status: 'done', sort_key: 0, created_at: hlcAt(1) },
      { id: 'w', status: 'waiting_for', sort_key: 0, created_at: hlcAt(1) },
    ]
    expect(leadingNextActionId(stalledItems)).toBeNull()
    expect(isStalled({ status: 'active' }, stalledItems)).toBe(true)
  })

  it('isStalled only applies to active projects', () => {
    const items: ActionItem[] = [
      { id: 'd', status: 'done', sort_key: 0, created_at: hlcAt(1) },
    ]
    for (const status of ['someday', 'done', 'dropped']) {
      expect(isStalled({ status }, items)).toBe(false)
    }
  })
})
