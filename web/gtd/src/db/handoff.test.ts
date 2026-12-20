import { describe, expect, it } from 'vitest'
import {
  HANDOFF_UNDO_WINDOW_MS,
  handoffUndoState,
  type HandoffObservation,
} from './handoff'

const T = 1_800_000_000_000

function ref(over: Partial<HandoffObservation> = {}): HandoffObservation {
  return { outboxPresent: false, live: true, status: 'reference', ackedAt: T, ...over }
}

describe('handoffUndoState', () => {
  it('theWindowIsTheServersSettleDelayMinusAFiveSecondMargin', () => {
    expect(HANDOFF_UNDO_WINDOW_MS).toBe(15_000 - 5_000)
  })

  it('noReferencesIsAlwaysOpen', () => {
    expect(handoffUndoState(T, [])).toEqual({ state: 'open', changesAt: null })
  })

  it('staysOpenWhileTheOutboxEntryIsPresentWhateverTheTime', () => {
    const r = ref({ outboxPresent: true, ackedAt: null })
    expect(handoffUndoState(T, [r])).toEqual({ state: 'open', changesAt: null })
    expect(handoffUndoState(T + 24 * 3600_000, [r])).toEqual({
      state: 'open',
      changesAt: null,
    })
  })

  it('isOpenBeforeTheAckIsRecorded', () => {
    expect(handoffUndoState(T, [ref({ ackedAt: null })])).toEqual({
      state: 'open',
      changesAt: null,
    })
  })

  it('isOpenJustBeforeTheWindowEndsAndExpiredAtIt', () => {
    expect(handoffUndoState(T + 9_900, [ref()])).toEqual({
      state: 'open',
      changesAt: T + HANDOFF_UNDO_WINDOW_MS,
    })
    expect(handoffUndoState(T + 10_000, [ref()])).toEqual({
      state: 'expired',
      changesAt: null,
    })
  })

  it('expiresAtOnceWhenTheItemIsTombstoned', () => {
    expect(handoffUndoState(T, [ref({ live: false, outboxPresent: true })]).state).toBe(
      'expired',
    )
  })

  it('expiresAtOnceWhenTheStatusChangedRemotely', () => {
    expect(
      handoffUndoState(T, [ref({ status: 'next_action', outboxPresent: true })]).state,
    ).toBe('expired')
  })

  it('expiresWhenTheRowIsMissing', () => {
    expect(handoffUndoState(T, [ref({ live: false, status: null })]).state).toBe('expired')
  })

  it('withSeveralReferencesItExpiresWhenAnyOneDoes', () => {
    const early = ref({ ackedAt: T })
    const late = ref({ ackedAt: T + 4_000 })
    const pending = ref({ outboxPresent: true, ackedAt: null })
    expect(handoffUndoState(T + 1_000, [late, pending, early])).toEqual({
      state: 'open',
      changesAt: T + HANDOFF_UNDO_WINDOW_MS,
    })
    expect(handoffUndoState(T + 10_000, [late, pending, early]).state).toBe('expired')
    expect(handoffUndoState(T, [pending, ref({ live: false })]).state).toBe('expired')
  })
})
