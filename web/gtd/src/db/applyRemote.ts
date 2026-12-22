// The ONLY remote-apply path. Per row:
//
//   local newer  (strictly) -> skip entirely; its outbox entry will push it
//   otherwise               -> adopt the remote row and delete any outbox entry
//
// M38: an item's pin marker (pin_at, pinned) merges apart from that rule, as
// a register — the greater pin_at wins either way (withNewerPin).
//
// A losing local row is adopted as-is, never re-stamped with a fresh HLC.
//
// applyRemote NEVER enqueues, with ONE narrow exception: during a `reset` pull
// (a restored server), pass `{ reenqueueLocalWins: true }`. Then a strictly-
// newer local row that would otherwise just be skipped is re-enqueued into the
// outbox AT ITS EXISTING updated_at — no fresh HLC, no re-stamp. After a restore
// the server rewinds server_seq, a client whose cursor is ahead gets reset:true
// and re-pulls the OLDER version of every row it wrote after the snapshot; those
// outbox entries were already cleared, so without this re-enqueue the client
// keeps the newer local row forever and never pushes it back. A locally-newer
// tombstone is re-enqueued the same way, so a post-snapshot deletion is pushed
// back rather than silently resurrected. Re-stamping instead would turn
// last-writer-wins into last-syncer-wins, which is the one rule that must not
// bend — so the re-enqueue carries the mirror row's own updated_at unchanged.
//
// The whole page — every row plus meta.cursor — is written in ONE Dexie
// transaction: if the tab dies mid-page both roll back and the page is
// re-fetched. Advancing the cursor outside that transaction silently loses a
// page forever.

import type { ChangeEnvelope } from '../sync/types'
import { compareHLC } from '../sync/hlc'
import {
  db,
  deleteOutboxEntry,
  type ItemRow,
  knownKind,
  type MirrorRow,
  pinMarkerNewer,
  tableFor,
  toMirrorRow,
  upsertOutboxEntry,
  withNewerPin,
} from './schema'
import { setMeta } from './meta'

export interface ApplyOpts {
  reenqueueLocalWins?: boolean
}

const ALL_TABLES = () => [
  db.items,
  db.projects,
  db.contexts,
  db.item_contexts,
  db.project_templates,
  db.outbox,
  db.meta,
]

// applyRemoteRow applies one pulled row. Must run inside a rw transaction.
export async function applyRemoteRow(
  env: ChangeEnvelope,
  opts?: ApplyOpts,
): Promise<void> {
  // A kind this client does not know (a newer server's) is skipped, so an
  // un-updated client keeps pulling instead of stalling on one row.
  if (!knownKind(env.kind)) return
  const table = tableFor(env.kind)
  const local = (await table.get(env.row.id)) as MirrorRow | undefined
  const remote = toMirrorRow(env.row)
  if (local && compareHLC(local.updated_at, env.row.updated_at) > 0) {
    // Strictly-newer local row: leave the mirror row untouched. Normally its
    // outbox entry wins and applyRemote enqueues nothing. During a reset pull
    // that entry may have been cleared before the restore rewound the cursor,
    // so re-enqueue the local row at its EXISTING updated_at (never a fresh HLC).
    if (opts?.reenqueueLocalWins) {
      await upsertOutboxEntry(env.kind, local.id, local.updated_at)
    }
    // M38: the pin marker merges on its own. A newer remote marker lands on
    // the local row (updated_at unchanged, so its outbox entry is untouched).
    if (env.kind === 'item' && pinMarkerNewer((remote as ItemRow).pin_at, (local as ItemRow).pin_at)) {
      await table.put(withNewerPin(env.kind, local, remote))
    }
    return
  }
  // M38: an adopted row never lowers the local pin marker. When the local
  // marker is newer and still waiting to push (an outbox entry exists), the
  // entry is kept, re-pointed at the adopted row's updated_at, so the
  // marker still reaches the server (which merges it on a duplicate too).
  const adopted = withNewerPin(env.kind, remote, local)
  await table.put(adopted)
  const localPinWins =
    env.kind === 'item' &&
    local !== undefined &&
    pinMarkerNewer((local as ItemRow).pin_at, (remote as ItemRow).pin_at)
  const entry = localPinWins
    ? await db.outbox.where('[kind+id]').equals([env.kind, env.row.id]).first()
    : undefined
  if (entry) {
    await db.outbox.put({ ...entry, updated_at: adopted.updated_at })
  } else {
    await deleteOutboxEntry(env.kind, env.row.id)
  }
}

// applyPage applies one feed page and advances meta.cursor, atomically.
export async function applyPage(
  changes: ChangeEnvelope[],
  cursor: number,
  opts?: ApplyOpts,
): Promise<void> {
  await db.transaction('rw', ALL_TABLES(), async () => {
    for (const env of changes) {
      await applyRemoteRow(env, opts)
    }
    await setMeta('cursor', cursor)
  })
}
