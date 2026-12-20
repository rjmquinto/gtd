// Typed access to the Dexie `meta` table and the process-wide client clock.
//
// meta keys:
//   node_id            16 hex chars, this device's causal identity (stable)
//   hlc                last issued HLC string, persisted inside the mutation tx
//   cursor             server_seq the client has pulled through
//   reset_pending      true while a `reset` re-pull is in progress, so a tab
//                      death mid-reset resumes in re-enqueue mode. Set in the
//                      same tx that drops the cursor to 0; cleared in the same
//                      tx that commits the reset pull's final page.
//   token              bearer token for /api/sync
//   last_sync          ms epoch of the last successful sync
//   auth_state         'active' | 'signed_out'
//   sync_state         'ok' | 'clock_blocked'
//   persist_requested  true once persist() has been asked in BROWSER mode
//   persist_requested_installed
//                      true once persist() has been asked while running as an
//                      installed app. Two keys because the answer genuinely
//                      differs: Chrome grants on heuristics that installation
//                      satisfies, so the pre-install `false` must not be final.
//   persist_granted    true | false | null (null = API absent / errored)
//   last_share         { key, id, at } — the last shared payload ingested, for
//                      the 60 s share-dedupe window (see mutate.captureShared)
//   clarify_draft      { source_id, children, at } — the in-progress decompose
//                      split, debounced; cleared inside the commit transaction.
//                      Writing it stamps no HLC and enqueues nothing — it is not
//                      a mutation and must not be routed through writeOp.
//   reference_pushes   { "itemId@updated_at": ms } — the first push attempt of
//                      each live reference version, written by the sync loop
//                      with the outbox entry's first_push_at and kept after
//                      compare-and-clear deletes the entry; pruned to live
//                      references on every write. Read by referenceHandoffs.

import { Clock, HLC, newNodeId, parseHLC } from '../sync/hlc'
import { db } from './schema'

export type MetaKey =
  | 'node_id'
  | 'hlc'
  | 'cursor'
  | 'reset_pending'
  | 'token'
  | 'last_sync'
  | 'auth_state'
  | 'sync_state'
  | 'persist_requested'
  | 'persist_requested_installed'
  | 'persist_granted'
  | 'last_share'
  | 'clarify_draft'
  | 'reference_pushes'

export async function getMeta<T = unknown>(key: MetaKey): Promise<T | undefined> {
  const row = await db.meta.get(key)
  return row === undefined ? undefined : (row.value as T)
}

// setMeta writes one meta key. When called inside a rw transaction that includes
// db.meta it participates in that transaction (Dexie zone-scoped).
export async function setMeta(key: MetaKey, value: unknown): Promise<void> {
  await db.meta.put({ key, value })
}

// deleteMeta removes one meta key. Like setMeta it participates in an enclosing
// rw transaction that includes db.meta (Dexie zone-scoped).
export async function deleteMeta(key: MetaKey): Promise<void> {
  await db.meta.delete(key)
}

// --- the client clock -----------------------------------------------------

let clock: Clock | null = null

// initClock reads (or mints) the device node id and seeds the clock from the
// last persisted HLC, so a reload can never re-issue a lower HLC than one
// already written.
export async function initClock(wall?: () => number): Promise<Clock> {
  let nodeId = await getMeta<string>('node_id')
  if (!nodeId) {
    nodeId = newNodeId()
    await setMeta('node_id', nodeId)
  }
  let seed: HLC | undefined
  const stored = await getMeta<string>('hlc')
  if (stored) {
    try {
      seed = parseHLC(stored)
    } catch {
      seed = undefined
    }
  }
  clock = new Clock(nodeId, { wall, seed })
  return clock
}

export function getClock(): Clock {
  if (!clock) {
    throw new Error('clock not initialised — call initClock() first')
  }
  return clock
}

// ensureClock memoises initClock(). The write path (mutate.ts) awaits it BEFORE
// opening its Dexie transaction — the clock is deliberately not on the boot path
// (main.tsx must not block first paint on an IndexedDB open), so the first local
// write is where it gets initialised.
let clockReady: Promise<Clock> | null = null

export function ensureClock(wall?: () => number): Promise<Clock> {
  if (clock) return Promise.resolve(clock)
  if (!clockReady) clockReady = initClock(wall)
  return clockReady
}

// setClock is test-only.
export function setClock(c: Clock): void {
  clock = c
}

// __resetClockForTests clears both the singleton and the ensureClock memo.
export function __resetClockForTests(): void {
  clock = null
  clockReady = null
}
