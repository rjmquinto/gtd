// The client side of the reference hand-off: when Clarify's Undo for a filed
// reference expires. Pure — no Dexie, no clock read; the caller passes `now`.
//
// gtdd hands a reference off (writes its page into Strata, then tombstones it)
// once the version has sat SettleDelay (15 s) on gtdd's clock, counted from
// the pass that first sees it, which runs right after the push is applied —
// see SettleDelay in internal/gtd/notes/exporter.go. An Undo that reaches the
// server after that meets a handed-off item, so the Undo expires first.

// HANDOFF_UNDO_WINDOW_MS is how long after the device first tries to push a
// filed reference (or sees the push acknowledged, if that is earlier as the
// client sees it) Clarify still offers Undo: the server's SettleDelay (15 s)
// minus a 5 s margin for the Undo's own push. Tied to SettleDelay in
// internal/gtd/notes/exporter.go: change both.
export const HANDOFF_UNDO_WINDOW_MS = 10_000

// HandoffObservation is what the client knows about one filed reference.
export interface HandoffObservation {
  // The local row exists and is not tombstoned.
  live: boolean
  // The local row's status, or null when the row is missing.
  status: string | null
  // When the sync loop first tried to push the filing (the outbox entry's
  // first_push_at, ms since the epoch), or null while it has not tried. The
  // server may have applied that push even if its response never arrived.
  firstPushAt: number | null
  // When the client first saw the outbox entry gone (the push acknowledged,
  // ms since the epoch), or null while it has not.
  ackedAt: number | null
}

export interface HandoffUndoState {
  state: 'open' | 'expired'
  // When `state` next changes from open to expired (ms since the epoch), or
  // null when no timer can change it (expired already, or nothing pushed).
  changesAt: number | null
}

// handoffUndoState: the Undo has expired when ANY reference has
//   - been handed off: its row is no longer live, or no longer `reference`
//     (the tombstone, or another device's change, arrived); or
//   - reached HANDOFF_UNDO_WINDOW_MS after the earlier of its first push
//     attempt and its ack. The attempt, not the ack, is when the server may
//     first have seen the filing: a push it applied can lose its response
//     (timeout, the phone slept, the tab froze), which keeps the outbox entry.
// A reference never pushed (offline) keeps the Undo open however long it takes.
export function handoffUndoState(
  now: number,
  refs: readonly HandoffObservation[],
): HandoffUndoState {
  let changesAt: number | null = null
  for (const r of refs) {
    if (!r.live || r.status !== 'reference') return { state: 'expired', changesAt: null }
    const since =
      r.firstPushAt === null
        ? r.ackedAt
        : r.ackedAt === null
          ? r.firstPushAt
          : Math.min(r.firstPushAt, r.ackedAt)
    if (since === null) continue
    const at = since + HANDOFF_UNDO_WINDOW_MS
    if (now >= at) return { state: 'expired', changesAt: null }
    changesAt = changesAt === null ? at : Math.min(changesAt, at)
  }
  return { state: 'open', changesAt }
}
