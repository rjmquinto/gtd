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
  // The outbox entry's version (`updated_at`), or null with no entry.
  entryUpdatedAt: string | null
  firstPushAt: number | null
}

// windowStart: the first push attempt the window counts from — the earlier
// of the entry's current stamp and the one the hook saved, so a later
// version's later stamp never moves it. The only way it moves later is a
// refusal of the saved stamp's own version, which counts from this render,
// before the effect forgets the mark.
function windowStart(s: ReferenceSighting, m: Marks | undefined): number | null {
  const saved = refused(s, m) ? undefined : m?.firstPushAt
  if (s.firstPushAt === null) return saved ?? null
  return saved === undefined ? s.firstPushAt : Math.min(s.firstPushAt, saved)
}

export interface HandoffUndo {
  // As of the last render: the Undo has expired.
  expired: boolean
  // Re-checks `entry` with the latest sightings and the current time — for
  // the moment Undo is pressed, which can fall between the window ending and
  // the timer's re-render. Re-renders when it finds the Undo expired. An entry
  // the hook has not rendered with yet (recorded by a decision a moment ago)
  // is open: nothing it filed can have been pushed yet.
  expiredNow: (entry: UndoEntry) => boolean
}

// What the hook has seen of one reference: its outbox entry's first push
// attempt and the entry version it was stamped on, and when it first saw the
// entry gone.
interface Marks {
  firstPushAt?: number
  stampedAt?: string
  ackedAt?: number
}

// refused: the saved stamp came off while the entry stayed at the version it
// was stamped on, which the sync loop does only when the server definitely
// did not apply that push (401, 413, a per-row rejection). A new version
// clearing it is not a refusal: the old version may have been applied.
function refused(s: ReferenceSighting, m: Marks | undefined): boolean {
  return (
    m?.firstPushAt !== undefined &&
    s.outboxPresent &&
    s.firstPushAt === null &&
    s.entryUpdatedAt === m.stampedAt
  )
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
  // attempt, kept once seen because clearing the entry (the ack, or a new
  // version) loses it, and forgotten when refused(); and when its outbox entry
  // was first seen gone. The first sighting with no entry counts as the ack —
  // at most a few milliseconds late, which lengthens the window by that much.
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
        refused(s, of[s.id]) ||
        (!s.outboxPresent && of[s.id]?.ackedAt === undefined),
    )
    if (fresh.length === 0) return
    const now = Date.now()
    setMarks((prev) => {
      const next = { ...(prev.entry === entry ? prev.of : NO_MARKS) }
      for (const s of fresh) {
        const m = { ...next[s.id] }
        if (refused(s, m)) {
          delete m.firstPushAt
          delete m.stampedAt
        }
        if (s.firstPushAt !== null && m.firstPushAt === undefined) {
          m.firstPushAt = s.firstPushAt
          m.stampedAt = s.entryUpdatedAt ?? undefined
        }
        if (!s.outboxPresent) m.ackedAt ??= now
        next[s.id] = m
      }
      return { entry, of: next }
    })
  }, [entry, current, of])

  const observations: HandoffObservation[] = (current ?? []).map((s) => ({
    live: s.live,
    status: s.status,
    firstPushAt: windowStart(s, of[s.id]),
    ackedAt: of[s.id]?.ackedAt ?? null,
  }))
  const latest = useRef({ entry, observations })
  latest.current = { entry, observations }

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

  const expiredNow = useCallback((e: UndoEntry) => {
    if (e !== latest.current.entry) return false
    const expired =
      handoffUndoState(Date.now(), latest.current.observations).state === 'expired'
    if (expired) setTick((n) => n + 1)
    return expired
  }, [])

  return { expired: state.state === 'expired', expiredNow }
}
