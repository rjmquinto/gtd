// The client side of the reference hand-off: when Clarify's Undo for a filed
// reference expires. Pure — no Dexie, no clock read; the caller passes `now`.
//
// gtdd hands a reference off (writes its page into Strata, then tombstones it)
// once the version has sat SettleDelay (15 s) on gtdd's clock, counted from
// the pass that first sees it, which runs right after the push is applied —
// see SettleDelay in internal/gtd/notes/exporter.go. An Undo that reaches the
// server after that meets a handed-off item, so the Undo expires first.

// HANDOFF_UNDO_WINDOW_MS is how long after the device's push of a filed
// reference is acknowledged (its outbox entry cleared) Clarify still offers
// Undo: the server's SettleDelay (15 s) minus a 5 s margin for the Undo's own
// push. Tied to SettleDelay in internal/gtd/notes/exporter.go: change both.
export const HANDOFF_UNDO_WINDOW_MS = 10_000

// HandoffObservation is what the client knows about one filed reference.
export interface HandoffObservation {
  // The item still has an outbox entry: the server has not acknowledged the
  // filing (offline, or the push is in flight).
  outboxPresent: boolean
  // The local row exists and is not tombstoned.
  live: boolean
  // The local row's status, or null when the row is missing.
  status: string | null
  // When the client first saw the outbox entry gone (ms since the epoch), or
  // null while it has not.
  ackedAt: number | null
}

export interface HandoffUndoState {
  state: 'open' | 'expired'
  // When `state` next changes from open to expired (ms since the epoch), or
  // null when no timer can change it (expired already, or waiting on an ack).
  changesAt: number | null
}

// handoffUndoState: the Undo has expired when ANY reference has
//   - been handed off: its row is no longer live, or no longer `reference`
//     (the tombstone, or another device's change, arrived); or
//   - had its push acknowledged at least HANDOFF_UNDO_WINDOW_MS ago.
// While an outbox entry is present the server has not seen the filing, so that
// reference keeps the Undo open however long it takes.
export function handoffUndoState(
  now: number,
  refs: readonly HandoffObservation[],
): HandoffUndoState {
  let changesAt: number | null = null
  for (const r of refs) {
    if (!r.live || r.status !== 'reference') return { state: 'expired', changesAt: null }
    if (r.outboxPresent || r.ackedAt === null) continue
    const at = r.ackedAt + HANDOFF_UNDO_WINDOW_MS
    if (now >= at) return { state: 'expired', changesAt: null }
    changesAt = changesAt === null ? at : Math.min(changesAt, at)
  }
  return { state: 'open', changesAt }
}
