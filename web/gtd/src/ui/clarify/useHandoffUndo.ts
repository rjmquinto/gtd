// useHandoffUndo — whether Clarify's Undo has expired because the references
// it would un-file have been (or are about to be) handed off to Strata. The
// rule itself is the pure handoffUndoState (src/db/handoff.ts); this hook
// feeds it: a liveQuery over the entry's reference items and their outbox
// entries, what it has seen of each (the entry's first push attempt, which is
// lost when the entry is cleared, and the moment the entry was first seen
// gone; component state, like the undo entry itself), and one timer for the
// moment it expires.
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
  firstPushAt: number | null
}

export interface HandoffUndo {
  // As of the last render: the Undo has expired.
  expired: boolean
  // Re-checks with the latest sightings and the current time — for the moment
  // Undo is pressed, which can fall between the window ending and the timer's
  // re-render. Re-renders when it finds the Undo expired.
  expiredNow: () => boolean
}

// What the hook has seen of one reference: its outbox entry's first push
// attempt, and when it first saw the entry gone.
interface Marks {
  firstPushAt?: number
  ackedAt?: number
}
const NO_MARKS: Readonly<Record<string, Marks>> = {}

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

  // Per entry (a new entry starts with none): each reference's first push
  // attempt, kept once seen because clearing the entry loses it, and when its
  // outbox entry was first seen gone. The first sighting with no entry counts
  // as the ack — at most a few milliseconds late, which only shortens the
  // window.
  const [marks, setMarks] = useState<{ entry: UndoEntry | null; of: Record<string, Marks> }>({
    entry: null,
    of: NO_MARKS,
  })
  const of = marks.entry === entry ? marks.of : NO_MARKS
  useEffect(() => {
    if (!entry || !current) return
    const fresh = current.filter(
      (s) =>
        (s.firstPushAt !== null && of[s.id]?.firstPushAt === undefined) ||
        (!s.outboxPresent && of[s.id]?.ackedAt === undefined),
    )
    if (fresh.length === 0) return
    const now = Date.now()
    setMarks((prev) => {
      const next = { ...(prev.entry === entry ? prev.of : NO_MARKS) }
      for (const s of fresh) {
        const m = { ...next[s.id] }
        if (s.firstPushAt !== null) m.firstPushAt ??= s.firstPushAt
        if (!s.outboxPresent) m.ackedAt ??= now
        next[s.id] = m
      }
      return { entry, of: next }
    })
  }, [entry, current, of])

  const observations: HandoffObservation[] = (current ?? []).map((s) => ({
    live: s.live,
    status: s.status,
    firstPushAt: s.firstPushAt ?? of[s.id]?.firstPushAt ?? null,
    ackedAt: of[s.id]?.ackedAt ?? null,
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
