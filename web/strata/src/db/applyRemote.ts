// The ONLY remote-apply path (copied from web/gtd, M29). Per row:
//
//   local newer (strictly) -> skip; its outbox entry will push it
//   otherwise              -> adopt the remote row, delete any outbox entry
//
// A losing local row is adopted as-is, never re-stamped. During a `reset` pull
// (a restored server) a strictly-newer local row is re-enqueued AT ITS EXISTING
// updated_at, so post-snapshot work is pushed back instead of lost.
// A whole page — every row plus meta.cursor — is ONE Dexie transaction.

import type { ChangeEnvelope } from '../sync/types'
import { compareHLC } from '../sync/hlc'
import {
  ALL_TABLES,
  db,
  deleteOutboxEntry,
  knownKind,
  type MirrorRow,
  tableFor,
  toMirrorRow,
  upsertOutboxEntry,
} from './schema'
import { setMeta } from './meta'

export interface ApplyOpts {
  reenqueueLocalWins?: boolean
}

export async function applyRemoteRow(env: ChangeEnvelope, opts?: ApplyOpts): Promise<void> {
  // A kind this client does not know (a newer server's) is skipped, so an old
  // client keeps pulling instead of stalling on one row.
  if (!knownKind(env.kind)) return
  const table = tableFor(env.kind)
  const local = (await table.get(env.row.id)) as MirrorRow | undefined
  if (local && compareHLC(local.updated_at, env.row.updated_at) > 0) {
    if (opts?.reenqueueLocalWins) {
      await upsertOutboxEntry(env.kind, local.id, local.updated_at)
    }
    return
  }
  await table.put(toMirrorRow(env.kind, env.row))
  await deleteOutboxEntry(env.kind, env.row.id)
}

export async function applyPage(changes: ChangeEnvelope[], cursor: number, opts?: ApplyOpts): Promise<void> {
  await db.transaction('rw', ALL_TABLES(), async () => {
    for (const env of changes) await applyRemoteRow(env, opts)
    await setMeta('cursor', cursor)
  })
}
