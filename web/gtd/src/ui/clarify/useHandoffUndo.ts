// useHandoffUndo — whether Clarify's Undo has expired because the references
// it would un-file have been (or are about to be) handed off to Strata. The
// rule itself is the pure handoffUndoState (src/db/handoff.ts); this hook
// feeds it: a liveQuery over the entry's reference items and their outbox
// entries, the moment each outbox entry was first seen gone (component state,
// like the undo entry itself), and one timer for the moment it expires.
//
// An entry with no referenceIds never expires, and costs no query.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { referenceHandoffs } from '../../db/queries'
import { handoffUndoState, type HandoffObservation } from '../../db/handoff'
import type { UndoEntry } from '../../db/mutate'

export interface ReferenceSighting {
  id: string
  live: boolean
  status: string | null
  outboxPresent: boolean
}

export interface HandoffUndo {
  // As of the last render: the Undo has expired.
  expired: boolean
  // Re-checks with the latest sightings and the current time — for the moment
  // Undo is pressed, which can fall between the window ending and the timer's
  // re-render. Re-renders when it finds the Undo expired.
  expiredNow: () => boolean
}

const NO_ACKS: Readonly<Record<string, number>> = {}

export function useHandoffUndo(entry: UndoEntry | null): HandoffUndo {
  const sightings = useLiveQuery(
    () => {
      const ids = entry?.referenceIds ?? []
      return ids.length === 0 ? Promise.resolve([]) : referenceHandoffs(ids)
    },
    [entry],
  )
  return useHandoffExpiry(entry, sightings)
}

// useHandoffExpiry is the Dexie-free half of useHandoffUndo, exported for its
// timer tests. `sightings` is undefined while the query is loading; a result
// that does not cover exactly the entry's referenceIds (the previous entry's,
// still showing) counts as loading too, and loading keeps the Undo open.
export function useHandoffExpiry(
  entry: UndoEntry | null,
  sightings: readonly ReferenceSighting[] | undefined,
): HandoffUndo {
  const ids = entry?.referenceIds ?? []
  const current =
    sightings !== undefined &&
    sightings.length === ids.length &&
    sightings.every((s, i) => s.id === ids[i])
      ? sightings
      : undefined

  // When each outbox entry was first seen gone, per entry: a new entry starts
  // with none. The first sighting with no entry counts as the ack — at most a
  // few milliseconds late, which only shortens the window.
  const [acks, setAcks] = useState<{ entry: UndoEntry | null; at: Record<string, number> }>({
    entry: null,
    at: NO_ACKS,
  })
  const at = acks.entry === entry ? acks.at : NO_ACKS
  useEffect(() => {
    if (!entry || !current) return
    const fresh = current.filter((s) => !s.outboxPresent && at[s.id] === undefined)
    if (fresh.length === 0) return
    const now = Date.now()
    setAcks((prev) => {
      const next = { ...(prev.entry === entry ? prev.at : NO_ACKS) }
      for (const s of fresh) next[s.id] ??= now
      return { entry, at: next }
    })
  }, [entry, current, at])

  const observations: HandoffObservation[] = (current ?? []).map((s) => ({
    outboxPresent: s.outboxPresent,
    live: s.live,
    status: s.status,
    ackedAt: at[s.id] ?? null,
  }))
  const latest = useRef(observations)
  latest.current = observations

  const [, setTick] = useState(0)
  const state = handoffUndoState(Date.now(), observations)

  // One timer, for the moment the open Undo expires. Cleared on unmount and
  // whenever the inputs change, so it can never fire after unmount.
  const { changesAt } = state
  useEffect(() => {
    if (changesAt === null) return
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, changesAt - Date.now()))
    return () => clearTimeout(t)
  }, [changesAt])

  const expiredNow = useCallback(() => {
    const expired = handoffUndoState(Date.now(), latest.current).state === 'expired'
    if (expired) setTick((n) => n + 1)
    return expired
  }, [])

  return { expired: state.state === 'expired', expiredNow }
}
