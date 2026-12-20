import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import { useHandoffExpiry, type ReferenceSighting } from './useHandoffUndo'
import { HANDOFF_UNDO_WINDOW_MS } from '../../db/handoff'
import type { UndoEntry } from '../../db/mutate'
import { db } from '../../db/schema'
import { syncSoon } from '../../sync/loop'
import { seedItem, settle, ts } from '../../test/seed'

vi.mock('../../sync/loop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../sync/loop')>()),
  syncSoon: vi.fn(),
}))

function entryFor(referenceIds: string[]): UndoEntry {
  return {
    sourceId: 'src',
    priorStatus: 'inbox',
    priorCompletedAt: null,
    spawnedIds: [],
    referenceIds,
  }
}

function sighting(over: Partial<ReferenceSighting> & { id: string }): ReferenceSighting {
  return {
    live: true,
    status: 'reference',
    outboxPresent: false,
    entryUpdatedAt: null,
    firstPushAt: null,
    ...over,
  }
}

// The hook's timer, without Dexie: every timer is fake, so the window can be
// walked to the millisecond.
describe('useHandoffExpiry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('expiresWhenTheWindowAfterTheAckEndsWithNoRerenderFromOutside', () => {
    const entry = entryFor(['r1'])
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      { initialProps: { s: [sighting({ id: 'r1', outboxPresent: true })] } },
    )
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.expired).toBe(false)

    rerender({ s: [sighting({ id: 'r1' })] }) // the push is acknowledged
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS - 100))
    expect(result.current.expired).toBe(false)
    expect(result.current.expiredNow(entry)).toBe(false)
    act(() => vi.advanceTimersByTime(100))
    expect(result.current.expired).toBe(true)
  })

  it('theFirstPushAttemptIsKeptAfterTheEntryIsClearedAndStartsTheWindow', () => {
    const entry = entryFor(['r1'])
    const attempt = Date.now()
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      { initialProps: { s: [sighting({ id: 'r1', outboxPresent: true })] } },
    )
    // The push is attempted; its response is slow.
    rerender({ s: [sighting({ id: 'r1', outboxPresent: true, firstPushAt: attempt })] })
    act(() => vi.advanceTimersByTime(8_000))
    // Acknowledged 8 s later: the entry (and its first_push_at) is gone.
    rerender({ s: [sighting({ id: 'r1' })] })
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS - 8_000 - 1))
    expect(result.current.expired).toBe(false)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.expired).toBe(true)
  })

  it('aStampRemovedAtTheSameVersionIsARefusalAndIsForgotten', () => {
    const entry = entryFor(['r1'])
    const at = { id: 'r1', outboxPresent: true, entryUpdatedAt: 'v1' }
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      { initialProps: { s: [sighting(at)] } },
    )
    rerender({ s: [sighting({ ...at, firstPushAt: Date.now() })] }) // stamped
    act(() => vi.advanceTimersByTime(1_000))
    rerender({ s: [sighting(at)] }) // 401: the stamp comes off, same version
    expect(result.current.expiredNow(entry)).toBe(false)
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current.expired).toBe(false)

    // The next attempt stamps again, and its window runs.
    rerender({ s: [sighting({ ...at, firstPushAt: Date.now() })] })
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS))
    expect(result.current.expired).toBe(true)
  })

  it('aStampClearedByANewVersionIsKept', () => {
    const entry = entryFor(['r1'])
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      {
        initialProps: {
          s: [sighting({ id: 'r1', outboxPresent: true, entryUpdatedAt: 'v1', firstPushAt: Date.now() })],
        },
      },
    )
    // An edit makes v2 and drops the stamp; v1 may have been applied.
    rerender({ s: [sighting({ id: 'r1', outboxPresent: true, entryUpdatedAt: 'v2' })] })
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS))
    expect(result.current.expired).toBe(true)
  })

  it('aLaterStampOnANewVersionNeverMovesTheWindowLater', () => {
    const entry = entryFor(['r1'])
    const a = Date.now()
    const v1 = { id: 'r1', outboxPresent: true, entryUpdatedAt: 'v1', firstPushAt: a }
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      { initialProps: { s: [sighting(v1)] } },
    )
    // v1's response is lost; an edit in another tab makes v2, unstamped.
    rerender({ s: [sighting({ id: 'r1', outboxPresent: true, entryUpdatedAt: 'v2' })] })
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS - 1_000))
    // v2 is stamped later, at B < A + 10 s: the window still ends at A + 10 s.
    const b = Date.now()
    rerender({
      s: [sighting({ id: 'r1', outboxPresent: true, entryUpdatedAt: 'v2', firstPushAt: b })],
    })
    expect(result.current.expired).toBe(false)
    act(() => vi.advanceTimersByTime(1_000))
    expect(result.current.expired).toBe(true)
    expect(Date.now()).toBe(a + HANDOFF_UNDO_WINDOW_MS)

    // And a v2 stamp after A + 10 s does not bring the Undo back.
    rerender({
      s: [
        sighting({ id: 'r1', outboxPresent: true, entryUpdatedAt: 'v2', firstPushAt: Date.now() }),
      ],
    })
    expect(result.current.expired).toBe(true)
    expect(result.current.expiredNow(entry)).toBe(true)
  })

  it('aTombstoneExpiresItAtOnce', () => {
    const entry = entryFor(['r1'])
    const { result, rerender } = renderHook(
      ({ s }: { s: ReferenceSighting[] }) => useHandoffExpiry(entry, s),
      { initialProps: { s: [sighting({ id: 'r1', outboxPresent: true })] } },
    )
    rerender({ s: [sighting({ id: 'r1', live: false, outboxPresent: true })] })
    expect(result.current.expired).toBe(true)
  })

  it('aNewEntryStartsWithNoAcks', () => {
    const first = entryFor(['r1'])
    const { result, rerender } = renderHook(
      ({ e, s }: { e: UndoEntry; s: ReferenceSighting[] }) => useHandoffExpiry(e, s),
      { initialProps: { e: first, s: [sighting({ id: 'r1' })] } },
    )
    act(() => vi.advanceTimersByTime(HANDOFF_UNDO_WINDOW_MS))
    expect(result.current.expired).toBe(true)

    // Same id, new entry (filed again after an undo): a fresh window.
    rerender({ e: entryFor(['r1']), s: [sighting({ id: 'r1' })] })
    expect(result.current.expired).toBe(false)
  })

  it('anotherEntrysSightingsCountAsLoadingAndKeepItOpen', () => {
    const entry = entryFor(['r2'])
    const { result } = renderHook(() =>
      useHandoffExpiry(entry, [sighting({ id: 'r1', live: false })]),
    )
    expect(result.current.expired).toBe(false)
    expect(result.current.expiredNow(entry)).toBe(false)
  })

  it('anEntryWithNoReferencesNeverExpires', () => {
    const { result } = renderHook(() => useHandoffExpiry(entryFor([]), []))
    act(() => vi.advanceTimersByTime(3600_000))
    expect(result.current.expired).toBe(false)
  })
})

// Clarify with the rule in place. Date and setTimeout are fake so the window
// can be jumped; shouldAdvanceTime keeps them moving with real time, so
// Dexie, Testing Library and user-event still run.
describe('Clarify — a reference Undo expires once handed off', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
    window.history.replaceState(null, '', '/clarify')
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function seedTwo() {
    await seedItem({ id: 'x', title: 'file me', created_at: ts(1) })
    await seedItem({ id: 'y', title: 'next one', created_at: ts(2) })
    render(<Clarify />)
    await screen.findByDisplayValue('file me')
  }

  async function fileReference() {
    await seedTwo()
    await userEvent.keyboard('r')
    await screen.findByDisplayValue('next one')
    expect((await db.items.get('x'))!.status).toBe('reference')
  }

  async function ack(id: string) {
    await act(async () => {
      await db.outbox.where('[kind+id]').equals(['item', id]).delete()
    })
    await settle() // the liveQuery sees it and the ack is recorded
  }

  async function jump(ms: number) {
    await act(async () => {
      vi.advanceTimersByTime(ms)
    })
  }

  const undoButton = () => screen.queryByRole('button', { name: 'Undo' })
  const sentLine = () => screen.queryByText('Undo expired — it may already be in Strata.')

  it('undoWhileTheFilingIsUnsyncedUnfilesItAndSyncsAtOnce', async () => {
    await fileReference()
    expect(undoButton()).not.toBeNull()
    await userEvent.keyboard('u')

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    await waitFor(() => expect(syncSoon).toHaveBeenCalled())
    await settle()
  })

  it('tenSecondsAfterTheAckUndoIsGoneAndNothingIsWritten', async () => {
    await fileReference()
    await ack('x')
    await jump(HANDOFF_UNDO_WINDOW_MS - 500)
    expect(undoButton()).not.toBeNull()
    await jump(500)

    await waitFor(() => expect(undoButton()).toBeNull())
    expect(screen.getByRole('status')).toHaveTextContent(
      'Undo expired — it may already be in Strata.',
    )
    await userEvent.keyboard('u')
    await userEvent.keyboard('{Escape}')
    await settle()
    expect((await db.items.get('x'))!.status).toBe('reference')
    expect(await db.outbox.count()).toBe(0)
    expect(syncSoon).not.toHaveBeenCalled()
    expect(sentLine()).not.toBeNull()
  })

  it('aPressBetweenTheWindowEndingAndTheTimerWritesNothing', async () => {
    await fileReference()
    await ack('x')
    // Move the clock without running the timer: only the press-time check
    // stands between this press and a write.
    vi.setSystemTime(Date.now() + HANDOFF_UNDO_WINDOW_MS)
    await userEvent.keyboard('u')
    await settle()
    expect((await db.items.get('x'))!.status).toBe('reference')
    expect(sentLine()).not.toBeNull()
  })

  it('aPushWhoseResponseIsLostExpiresTenSecondsAfterTheAttempt', async () => {
    await fileReference()
    // What pushPhase does before sending; the response never arrives, so
    // the entry stays.
    await act(async () => {
      await db.outbox
        .where('[kind+id]')
        .equals(['item', 'x'])
        .modify({ first_push_at: Date.now() })
    })
    await settle()
    await jump(HANDOFF_UNDO_WINDOW_MS - 500)
    expect(undoButton()).not.toBeNull()
    await jump(500)
    await waitFor(() => expect(undoButton()).toBeNull())
    expect(sentLine()).not.toBeNull()
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    await settle()
  })

  it('aCaptureWhosePushFailedEarlierKeepsUndoOpenUntilTheFilingIsPushed', async () => {
    // The capture's push was attempted long ago and its entry kept.
    await seedItem({ id: 'x', title: 'file me', created_at: ts(1), updated_at: ts(1) })
    await seedItem({ id: 'y', title: 'next one', created_at: ts(2) })
    await db.outbox.add({
      kind: 'item',
      id: 'x',
      updated_at: ts(1),
      attempts: 0,
      last_error: null,
      first_push_at: Date.now() - 5 * 60_000,
    })
    render(<Clarify />)
    await screen.findByDisplayValue('file me')
    await userEvent.keyboard('r')
    await screen.findByDisplayValue('next one')
    await settle()

    // The filing is a new version: the old attempt does not count.
    expect(sentLine()).toBeNull()
    await jump(60_000)
    expect(undoButton()).not.toBeNull()

    // Its own first push attempt starts the window.
    await act(async () => {
      await db.outbox
        .where('[kind+id]')
        .equals(['item', 'x'])
        .modify({ first_push_at: Date.now() })
    })
    await settle()
    await jump(HANDOFF_UNDO_WINDOW_MS)
    await waitFor(() => expect(undoButton()).toBeNull())
    expect(sentLine()).not.toBeNull()
    await settle()
  })

  it('aPushRefusedWith401AfterItsStampWasSeenKeepsUndoOpen', async () => {
    await fileReference()
    const entryX = () => db.outbox.where('[kind+id]').equals(['item', 'x'])
    await act(async () => {
      await entryX().modify({ first_push_at: Date.now() }) // pushPhase stamps
    })
    await settle() // the hook has seen the stamp
    await jump(HANDOFF_UNDO_WINDOW_MS)
    await waitFor(() => expect(undoButton()).toBeNull()) // the stamp counted
    await act(async () => {
      await entryX().modify((e) => {
        delete e.first_push_at // the 401's unstamp, entry kept at its version
      })
    })
    await waitFor(() => expect(undoButton()).not.toBeNull()) // forgotten
    await settle()
    await jump(60_000)
    expect(undoButton()).not.toBeNull()
    expect(sentLine()).toBeNull()
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    await settle()
  })

  it('aStampTheHookNeverSawStillStartsTheWindowAfterTheEntryIsCleared', async () => {
    await fileReference()
    // The page froze: the push was stamped 8 s ago and acknowledged, and the
    // entry cleared, all before the liveQuery ran again. Only the sync loop's
    // meta.reference_pushes record remains.
    const row = (await db.items.get('x'))!
    await act(async () => {
      await db.transaction('rw', db.outbox, db.meta, async () => {
        await db.meta.put({
          key: 'reference_pushes',
          value: { [`x@${row.updated_at}`]: Date.now() - 8_000 },
        })
        await db.outbox.where('[kind+id]').equals(['item', 'x']).delete()
      })
    })
    await settle()
    expect(undoButton()).not.toBeNull()
    // From the push, not from the late ack sighting: 2 s left, not 10.
    await jump(2_000)
    await waitFor(() => expect(undoButton()).toBeNull())
    expect(sentLine()).not.toBeNull()
    await settle()
  })

  it('aPulledTombstoneExpiresItAtOnce', async () => {
    await fileReference()
    await act(async () => {
      await db.items.update('x', { live: 0, deleted_at: ts(99) })
    })
    await waitFor(() => expect(undoButton()).toBeNull())
    expect(sentLine()).not.toBeNull()
    await settle()
  })

  it('whileOfflineTheUndoStaysForAsLongAsItTakes', async () => {
    await fileReference()
    await jump(60_000)
    expect(undoButton()).not.toBeNull()
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    await settle()
  })

  async function decompose(pieces: [string, string][]) {
    await seedTwo()
    await userEvent.keyboard('a')
    await userEvent.keyboard('x')
    await screen.findByLabelText('Decompose')
    const TYPE: Record<string, string> = { n: 'Next action', r: 'Reference' }
    for (const [type, title] of pieces) {
      await userEvent.selectOptions(screen.getByLabelText('Piece type'), TYPE[type])
      await userEvent.type(screen.getByLabelText('Piece title'), title)
      await userEvent.click(screen.getByRole('button', { name: 'Add piece' }))
    }
    await userEvent.click(screen.getByRole('button', { name: 'Done splitting' }))
    await screen.findByDisplayValue('next one')
  }

  it('aDecomposeWithAReferencePieceFollowsTheSameRule', async () => {
    await decompose([['r', 'leaflet']])
    const leaflet = (await db.items.toArray()).find((i) => i.title === 'leaflet')!
    expect(leaflet.status).toBe('reference')
    await jump(60_000)
    expect(undoButton()).not.toBeNull()

    await ack(leaflet.id)
    await jump(HANDOFF_UNDO_WINDOW_MS)
    await waitFor(() => expect(undoButton()).toBeNull())
    expect(sentLine()).not.toBeNull()
    await settle()
  })

  it('aDecomposeWithNoReferencePieceKeepsItsUndo', async () => {
    await decompose([['n', 'call']])
    await act(async () => {
      await db.outbox.clear()
    })
    await jump(60_000)
    expect(undoButton()).not.toBeNull()
    expect(sentLine()).toBeNull()
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    expect(syncSoon).not.toHaveBeenCalled()
    await settle()
  })

  // Every other decision: acknowledged and long past the window, Undo stays.
  const OTHERS: [string, () => Promise<void>][] = [
    ['someday', async () => { await userEvent.keyboard('s') }],
    ['trash', async () => { await userEvent.keyboard('t') }],
    [
      'next action',
      async () => {
        await userEvent.keyboard('a')
        await userEvent.keyboard('n')
        await userEvent.click(await screen.findByRole('button', { name: 'Skip' }))
      },
    ],
    [
      'delegate',
      async () => {
        await userEvent.keyboard('a')
        await userEvent.keyboard('w')
        await userEvent.type(await screen.findByLabelText('Who'), 'Alex{Enter}')
        await userEvent.click(await screen.findByRole('button', { name: 'Skip' }))
      },
    ],
    [
      'project',
      async () => {
        await userEvent.keyboard('a')
        await userEvent.keyboard('p')
        await userEvent.click(await screen.findByRole('button', { name: 'Create project' }))
      },
    ],
  ]

  it.each(OTHERS)('a %s decision keeps its undo with no expiry', async (_name, decide) => {
    await seedTwo()
    await decide()
    await screen.findByDisplayValue('next one')
    await act(async () => {
      await db.outbox.clear()
    })
    await jump(60_000)
    expect(undoButton()).not.toBeNull()
    expect(sentLine()).toBeNull()
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    expect(syncSoon).not.toHaveBeenCalled()
    await settle()
  })
})
