import { describe, expect, it } from 'vitest'
import {
  HANDOFF_UNDO_WINDOW_MS,
  handoffUndoState,
  type HandoffObservation,
} from './handoff'

const T = 1_800_000_000_000

function ref(over: Partial<HandoffObservation> = {}): HandoffObservation {
  return { live: true, status: 'reference', firstPushAt: null, ackedAt: T, ...over }
}

describe('handoffUndoState', () => {
  it('theWindowIsTheServersSettleDelayMinusAFiveSecondMargin', () => {
    expect(HANDOFF_UNDO_WINDOW_MS).toBe(15_000 - 5_000)
  })

  it('noReferencesIsAlwaysOpen', () => {
    expect(handoffUndoState(T, [])).toEqual({ state: 'open', changesAt: null })
  })

  it('staysOpenWhileNothingWasPushedWhateverTheTime', () => {
    const r = ref({ firstPushAt: null, ackedAt: null })
    expect(handoffUndoState(T, [r])).toEqual({ state: 'open', changesAt: null })
    expect(handoffUndoState(T + 24 * 3600_000, [r])).toEqual({
      state: 'open',
      changesAt: null,
    })
  })

  it('isOpenJustBeforeTenSecondsAfterTheAckAndExpiredAtIt', () => {
    expect(handoffUndoState(T + 9_900, [ref()])).toEqual({
      state: 'open',
      changesAt: T + HANDOFF_UNDO_WINDOW_MS,
    })
    expect(handoffUndoState(T + 10_000, [ref()])).toEqual({
      state: 'expired',
      changesAt: null,
    })
  })

  it('aLostResponseExpiresTenSecondsAfterThePushAttempt', () => {
    const r = ref({ firstPushAt: T, ackedAt: null }) // entry kept, never acked
    expect(handoffUndoState(T + 9_900, [r])).toEqual({
      state: 'open',
      changesAt: T + HANDOFF_UNDO_WINDOW_MS,
    })
    expect(handoffUndoState(T + 10_000, [r]).state).toBe('expired')
  })

  it('countsFromTheEarlierOfTheAttemptAndTheAck', () => {
    // A slow push: attempted at T, acknowledged 8 s later.
    const r = ref({ firstPushAt: T, ackedAt: T + 8_000 })
    expect(handoffUndoState(T + 10_000, [r]).state).toBe('expired')
    // An ack seen before the recorded attempt cannot happen, but the rule is
    // symmetric: the earlier time wins.
    expect(handoffUndoState(T + 10_000, [ref({ firstPushAt: T + 5_000, ackedAt: T })]).state).toBe(
      'expired',
    )
  })

  it('expiresAtOnceWhenTheItemIsTombstoned', () => {
    expect(handoffUndoState(T, [ref({ live: false, ackedAt: null })]).state).toBe('expired')
  })

  it('expiresAtOnceWhenTheStatusChangedRemotely', () => {
    expect(handoffUndoState(T, [ref({ status: 'next_action', ackedAt: null })]).state).toBe(
      'expired',
    )
  })

  it('expiresWhenTheRowIsMissing', () => {
    expect(handoffUndoState(T, [ref({ live: false, status: null })]).state).toBe('expired')
  })

  it('withSeveralReferencesItExpiresWhenAnyOneDoes', () => {
    const early = ref({ ackedAt: T })
    const late = ref({ firstPushAt: T + 4_000, ackedAt: null })
    const unpushed = ref({ ackedAt: null })
    expect(handoffUndoState(T + 1_000, [late, unpushed, early])).toEqual({
      state: 'open',
      changesAt: T + HANDOFF_UNDO_WINDOW_MS,
    })
    expect(handoffUndoState(T + 10_000, [late, unpushed, early]).state).toBe('expired')
    expect(handoffUndoState(T, [unpushed, ref({ live: false })]).state).toBe('expired')
  })
})
