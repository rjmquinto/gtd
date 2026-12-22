// The background sync loop: push -> pull -> clear, in that order, behind a
// single-flight guard.
//
//   push first  so the server has merged this device's edits before the pull,
//               and the pull returns the already-resolved state (one cycle).
//   compare-and-clear  an outbox entry is cleared only if the mirror row's
//               current updated_at still equals what was pushed. A row edited
//               again mid-flight keeps its entry and is pushed next cycle.
//   a losing local row is adopted, never re-stamped with a fresh HLC.
//   reset pull  a restored server sends reset:true; the re-pull runs in
//               re-enqueue mode (meta.reset_pending) so a locally-newer row is
//               pushed back at its existing updated_at, never re-stamped.
//
// Triggers (all funnel through syncOnce's single-flight guard):
//   window 'online'            -> immediate
//   after any mutate()         -> 2 s debounce
//   visibilitychange -> visible -> immediate
//   setInterval 60 s           -> backstop

import {
  db,
  deleteOutboxEntry,
  type ItemRow,
  type MirrorRow,
  type OutboxEntry,
  tableFor,
  toMirrorRow,
  toWireRow,
  withNewerPin,
} from '../db/schema'
import { deleteMeta, getClock, getMeta, setMeta } from '../db/meta'
import { applyPage } from '../db/applyRemote'
import { AuthError, HttpError, pull, push } from './client'
import { ClockDriftError, MAX_DRIFT_MS, parseHLC } from './hlc'
import type {
  ChangeEnvelope,
  GetSyncResponse,
  Kind,
  PostSyncResponse,
  WireRow,
} from './types'

export type SyncOutcome =
  | 'ok'
  | 'skipped'
  | 'signed_out'
  | 'error'
  | 'clock_blocked'

const BACKOFF_BASE_MS = 2000
const BACKOFF_CAP_MS = 5 * 60 * 1000
const DEBOUNCE_MS = 2000
const BACKSTOP_MS = 60_000
const PUSH_LIMIT_DEFAULT = 500

let inFlight: Promise<SyncOutcome> | null = null
let queued: Promise<SyncOutcome> | null = null
let backoffMs = BACKOFF_BASE_MS
let retryTimer: ReturnType<typeof setTimeout> | undefined
let debounceTimer: ReturnType<typeof setTimeout> | undefined
let started = false
let pushLimit = PUSH_LIMIT_DEFAULT

const allTables = () => [
  db.items,
  db.projects,
  db.contexts,
  db.item_contexts,
  db.project_templates,
  db.outbox,
  db.meta,
]

function mapKey(kind: Kind, id: string): string {
  return `${kind} ${id}`
}

// syncOnce runs at most one cycle at a time. Concurrent callers get the same
// in-flight promise.
export function syncOnce(): Promise<SyncOutcome> {
  if (inFlight) return inFlight
  inFlight = doSync().finally(() => {
    inFlight = null
  })
  return inFlight
}

// syncSoon is syncOnce for a write that must reach the server promptly
// (Clarify's Undo of a filed reference). With no cycle running it starts one.
// With one running, whose push may have read the outbox before the write, it
// queues ONE more cycle to start as soon as that one ends; further calls while
// it is queued share it. Unlike scheduleSync's debounce, which every mutation
// restarts, it waits only for the running cycle to end, and that cycle's pull
// stops after its current page when one is queued (however long a single
// request takes: fetch has no timeout here).
export function syncSoon(): Promise<SyncOutcome> {
  if (!inFlight) return syncOnce()
  if (!queued) {
    queued = inFlight
      .catch(() => undefined)
      .then(() => {
        queued = null
        return syncOnce()
      })
  }
  return queued
}

async function doSync(): Promise<SyncOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'skipped'
  }
  if ((await getMeta('auth_state')) === 'signed_out') {
    return 'signed_out'
  }
  const token = await getMeta<string>('token')
  if (!token) return 'skipped'

  // Returns a terminal SyncOutcome on failure, or null to carry on.
  const runPush = async (): Promise<SyncOutcome | null> => {
    let r: PushOutcome
    try {
      r = await pushPhase()
    } catch (err) {
      console.error('sync: push phase failed', err)
      scheduleRetry()
      return 'error'
    }
    if (r === 'signed_out') {
      await setMeta('auth_state', 'signed_out')
      return 'signed_out'
    }
    if (r === 'retry') {
      scheduleRetry()
      return 'error'
    }
    return null
  }
  const runPull = async (): Promise<SyncOutcome | null> => {
    let p: PullOutcome
    try {
      p = await pullPhase()
    } catch (err) {
      console.error('sync: pull phase failed', err)
      scheduleRetry()
      return 'error'
    }
    if (p === 'signed_out') {
      await setMeta('auth_state', 'signed_out')
      return 'signed_out'
    }
    if (p === 'retry') {
      scheduleRetry()
      return 'error'
    }
    return null
  }

  if ((await getMeta('sync_state')) === 'clock_blocked') {
    // Push is blocked because this device's clock is fast. Pull first — its
    // server_hlc may show the server has caught up, which unblocks the push.
    const le = await runPull()
    if (le) return le
    if ((await getMeta('sync_state')) !== 'clock_blocked') {
      const pe = await runPush()
      if (pe) return pe
    }
  } else {
    // Normal path: push first so the pull returns the already-merged state.
    const pe = await runPush()
    if (pe) return pe
    const le = await runPull()
    if (le) return le
  }

  resetBackoff()
  await setMeta('last_sync', Date.now())
  return (await getMeta('sync_state')) === 'clock_blocked' ? 'clock_blocked' : 'ok'
}

// --- push ---------------------------------------------------------------

type PushOutcome = 'ok' | 'empty' | 'retry' | 'signed_out'

async function pushPhase(): Promise<PushOutcome> {
  const entries = await db.outbox.orderBy('seq').toArray()
  if (entries.length === 0) return 'empty'

  const batch: ChangeEnvelope[] = []
  const pushedAt = new Map<string, string>()
  const references = new Set<string>() // item ids pushed as `reference`
  for (const e of entries.slice(0, pushLimit)) {
    const row = (await tableFor(e.kind).get(e.id)) as MirrorRow | undefined
    if (!row) {
      // Mirror row vanished (should not happen — tombstones are kept). Drop the
      // dangling reference.
      await db.outbox.delete(e.seq as number)
      continue
    }
    batch.push({ kind: e.kind, row: toWireRow(row) })
    pushedAt.set(mapKey(e.kind, e.id), row.updated_at)
    if (e.kind === 'item' && (row as ItemRow).status === 'reference') references.add(e.id)
  }
  if (batch.length === 0) return 'ok'

  // Stamp each entry's first push attempt of its current version (wall ms)
  // before sending, so it survives a failed push or a lost response: the
  // server may have applied it. Only an entry still at the version this batch
  // carries is stamped (an edit since then is a version not yet sent). A later
  // attempt keeps it; a new version (upsertOutboxEntry) and a definite refusal
  // (401, 413, or a missing_parent/clock_drift/invalid rejection) drop the
  // stamp this attempt set; compare-and-clear
  // ignores it. Clarify's hand-off Undo counts its window from here
  // (src/db/handoff.ts).
  //
  // A reference's stamp is also kept in meta.reference_pushes, keyed by item
  // version, because compare-and-clear deletes the outbox entry: the Undo
  // must still know when that version was first pushed even if it never saw
  // the entry's stamp (src/db/queries.ts, referenceHandoffs).
  const attempt = Date.now()
  const stamped: number[] = []
  const stampedRefs: string[] = [] // reference_pushes keys this attempt set
  await db.transaction('rw', db.outbox, db.meta, db.items, async () => {
    await db.outbox
      .where('seq')
      .anyOf(entries.slice(0, pushLimit).map((e) => e.seq as number))
      .modify((e) => {
        if (
          e.first_push_at === undefined &&
          pushedAt.get(mapKey(e.kind, e.id)) === e.updated_at
        ) {
          e.first_push_at = attempt
          stamped.push(e.seq as number)
          if (e.kind === 'item' && references.has(e.id)) {
            stampedRefs.push(referencePushKey(e.id, e.updated_at))
          }
        }
      })
    await recordReferencePushes(stampedRefs, attempt)
  })
  // A push refused outright (any 4xx: 401, 413, a malformed batch) was not
  // applied: undo this attempt's stamps. A network error or 5xx may have been
  // applied, so those keep them. Per-row rejections the server did not apply
  // are undone in reconcile.
  const unstamp = () =>
    db.transaction('rw', db.outbox, db.meta, async () => {
      await db.outbox
        .where('seq')
        .anyOf(stamped)
        .modify((e) => {
          if (e.first_push_at === attempt) delete e.first_push_at
        })
      await forgetReferencePushes(stampedRefs, attempt)
    })

  let resp: PostSyncResponse
  try {
    resp = await push({ changes: batch })
  } catch (err) {
    if (err instanceof AuthError) {
      await unstamp()
      return 'signed_out'
    }
    if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
      await unstamp()
      if (err.status === 413) pushLimit = Math.max(50, Math.floor(pushLimit / 2))
      return 'retry'
    }
    return 'retry'
  }

  await absorbServerHlc(resp.server_hlc)
  await reconcile(resp, pushedAt, attempt)
  return 'ok'
}

// reconcile applies a push response. `attempt` is this push's first_push_at
// stamp: a missing_parent, clock_drift or invalid rejection means the server
// did not apply that row, so the stamp this attempt set comes off again (an
// earlier attempt's stamp stays: that push may have been applied).
async function reconcile(
  resp: PostSyncResponse,
  pushedAt: Map<string, string>,
  attempt: number,
): Promise<void> {
  await db.transaction('rw', allTables(), async () => {
    for (const env of resp.applied) {
      await compareAndClear(env.kind, env.row, pushedAt)
    }
    for (const rej of resp.rejected) {
      switch (rej.reason) {
        case 'stale':
        case 'duplicate':
          if (rej.row) {
            await compareAndClear(rej.kind, rej.row, pushedAt)
          } else {
            await deleteOutboxEntry(rej.kind, rej.id)
          }
          break
        case 'missing_parent':
          await bumpAttempts(rej.kind, rej.id, 'missing_parent', attempt)
          break
        case 'clock_drift':
          await setMeta('sync_state', 'clock_blocked')
          await bumpAttempts(rej.kind, rej.id, 'clock_drift', attempt)
          break
        case 'invalid':
          await bumpAttempts(rej.kind, rej.id, 'invalid', attempt)
          break
      }
    }
  })
}

// compareAndClear: adopt the authoritative row and clear the entry only if the
// mirror row was NOT edited while the push was in flight. A newer local row is
// left untouched and its entry kept for the next cycle. The loser is never
// re-stamped.
async function compareAndClear(
  kind: Kind,
  serverRow: WireRow,
  pushedAt: Map<string, string>,
): Promise<void> {
  const table = tableFor(kind)
  const local = (await table.get(serverRow.id)) as MirrorRow | undefined
  if (!local) {
    await deleteOutboxEntry(kind, serverRow.id)
    return
  }
  const pushed = pushedAt.get(mapKey(kind, serverRow.id))
  if (pushed !== undefined && local.updated_at === pushed) {
    // M38: the pin marker never moves backwards (the server's row is
    // already merged; this only guards the register rule).
    await table.put(withNewerPin(kind, toMirrorRow(serverRow), local))
    await deleteOutboxEntry(kind, serverRow.id)
  } else {
    // Edited again mid-flight: keep the entry, refresh its updated_at, and do
    // NOT clobber the newer local row.
    const entry = await db.outbox.where('[kind+id]').equals([kind, serverRow.id]).first()
    if (entry) {
      await db.outbox.put({ ...entry, updated_at: local.updated_at })
    }
  }
}

// bumpAttempts records a rejection the server did not apply, and removes the
// rejected attempt's own first_push_at stamp.
async function bumpAttempts(
  kind: Kind,
  id: string,
  err: string,
  attempt: number,
): Promise<void> {
  const entry = await db.outbox.where('[kind+id]').equals([kind, id]).first()
  if (entry) {
    const next: OutboxEntry = { ...entry, attempts: entry.attempts + 1, last_error: err }
    if (next.first_push_at === attempt) delete next.first_push_at
    await db.outbox.put(next)
    if (kind === 'item') await forgetReferencePushes([referencePushKey(id, entry.updated_at)], attempt)
  }
}

// --- reference_pushes ------------------------------------------------------
//
// meta.reference_pushes maps "itemId@updated_at" to the wall ms of that
// reference version's first push attempt. It outlives the outbox entry so
// Clarify's hand-off Undo can count from the push even when it only sees the
// item after compare-and-clear. Each write prunes it to live references, so
// it stays as small as the set of references not yet handed off.

function referencePushKey(id: string, updatedAt: string): string {
  return `${id}@${updatedAt}`
}

async function recordReferencePushes(keys: string[], attempt: number): Promise<void> {
  const cur = (await getMeta<Record<string, number>>('reference_pushes')) ?? {}
  const next: Record<string, number> = {}
  for (const [k, v] of Object.entries(cur)) {
    const row = await db.items.get(k.slice(0, k.indexOf('@')))
    if (row?.live === 1 && row.status === 'reference') next[k] = v
  }
  for (const k of keys) next[k] ??= attempt
  if (Object.keys(next).length === 0) await deleteMeta('reference_pushes')
  else await setMeta('reference_pushes', next)
}

async function forgetReferencePushes(keys: string[], attempt: number): Promise<void> {
  const cur = await getMeta<Record<string, number>>('reference_pushes')
  if (!cur) return
  const next = { ...cur }
  let changed = false
  for (const k of keys) {
    if (next[k] === attempt) {
      delete next[k]
      changed = true
    }
  }
  if (!changed) return
  if (Object.keys(next).length === 0) await deleteMeta('reference_pushes')
  else await setMeta('reference_pushes', next)
}

// --- pull --------------------------------------------------------------

type PullOutcome = 'ok' | 'retry' | 'signed_out'

async function pullPhase(): Promise<PullOutcome> {
  for (let guard = 0; guard < 10_000; guard++) {
    const since = Number((await getMeta<number>('cursor')) ?? 0)
    let resp: GetSyncResponse
    try {
      resp = await pull(since)
    } catch (err) {
      if (err instanceof AuthError) return 'signed_out'
      return 'retry'
    }
    await absorbServerHlc(resp.server_hlc)

    if (resp.reset) {
      // A restored server. Drop the cursor AND arm reset-recovery in ONE
      // transaction: every page pulled while reset_pending is set re-enqueues a
      // strictly-newer local row (or tombstone) at its existing updated_at, so a
      // tab death mid-reset still resumes in re-enqueue mode.
      await db.transaction('rw', db.meta, async () => {
        await setMeta('cursor', 0)
        await setMeta('reset_pending', true)
      })
      continue
    }

    const resetPending = (await getMeta<boolean>('reset_pending')) === true
    const opts = { reenqueueLocalWins: resetPending }
    if (resetPending && !resp.has_more) {
      // Clear the flag in the SAME transaction that commits the final page's
      // cursor write (Dexie nests applyPage's rw tx into this one).
      await db.transaction('rw', allTables(), async () => {
        await applyPage(resp.changes, resp.cursor, opts)
        await deleteMeta('reset_pending')
      })
    } else {
      await applyPage(resp.changes, resp.cursor, opts)
    }
    await maybeUnblockClock(resp.server_hlc)

    if (!resp.has_more) return 'ok'
    // A syncSoon() is waiting to push (Clarify's Undo of a reference): stop
    // here, after a committed page, so its cycle starts now. That cycle, or
    // the next, pulls the rest from the saved cursor.
    if (queued) return 'ok'
  }
  return 'ok'
}

// maybeUnblockClock lifts a clock_blocked state once the server's real time has
// advanced to within the drift window of this (fast) device's clock — i.e. once
// the server would accept the device's next push. This is the server's own
// admission test (incoming.physical <= server_wall + MAX_DRIFT) rearranged as a
// gap, compared on physical components only (node ids differ). Self-healing: if
// the estimate is early, the next push is simply re-rejected and re-blocks.
async function maybeUnblockClock(serverHlc: string): Promise<void> {
  if ((await getMeta('sync_state')) !== 'clock_blocked') return
  try {
    const remote = parseHLC(serverHlc)
    if (remote.physical >= getClock().get().physical - MAX_DRIFT_MS) {
      await setMeta('sync_state', 'ok')
    }
  } catch {
    // clock not ready / server_hlc unparseable — leave the block in place
  }
}

// --- clock ------------------------------------------------------------

async function absorbServerHlc(s: string): Promise<void> {
  let remote
  try {
    remote = parseHLC(s)
  } catch {
    return
  }
  try {
    getClock().update(remote)
  } catch (err) {
    if (err instanceof ClockDriftError) {
      // Server is >10 min ahead of this device. A slow client only loses LWW
      // ties — it poisons nothing — so warn and keep syncing. Pushes are NOT
      // blocked in this direction.
      console.warn('sync: server clock is far ahead of this device')
    }
    return
  }
  await setMeta('hlc', getClock().get().toString())
}

// --- backoff & triggers ----------------------------------------------

function scheduleRetry(): void {
  if (retryTimer) clearTimeout(retryTimer)
  const delay = backoffMs
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    void syncOnce()
  }, delay)
  backoffMs = Math.min(backoffMs * 2, BACKOFF_CAP_MS)
}

function resetBackoff(): void {
  backoffMs = BACKOFF_BASE_MS
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }
}

// scheduleSync debounces a post-mutate sync. No-op until startSync() has wired
// the loop, so unit tests that never start the loop stay quiet.
export function scheduleSync(): void {
  if (!started) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined
    void syncOnce()
  }, DEBOUNCE_MS)
}

export function startSync(): void {
  if (started) return
  started = true
  const trigger = () => {
    void syncOnce()
  }
  window.addEventListener('online', trigger)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') trigger()
  })
  window.setInterval(trigger, BACKSTOP_MS)
  trigger()
}

// __resetSyncStateForTests clears all module-level loop state between tests.
export function __resetSyncStateForTests(): void {
  inFlight = null
  queued = null
  backoffMs = BACKOFF_BASE_MS
  pushLimit = PUSH_LIMIT_DEFAULT
  started = false
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = undefined
  }
}
