// The ONLY remote-apply path. It NEVER enqueues — it only ever deletes an
// outbox entry it has superseded. Per row:
//
//   local newer  (strictly) -> skip entirely; its outbox entry will push it
//   otherwise               -> adopt the remote row and delete any outbox entry
//
// A losing local row is adopted as-is, never re-stamped with a fresh HLC.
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
  type MirrorRow,
  tableFor,
  toMirrorRow,
} from './schema'
import { setMeta } from './meta'

const ALL_TABLES = () => [
  db.items,
  db.projects,
  db.contexts,
  db.item_contexts,
  db.outbox,
  db.meta,
]

// applyRemoteRow applies one pulled row. Must run inside a rw transaction.
export async function applyRemoteRow(env: ChangeEnvelope): Promise<void> {
  const table = tableFor(env.kind)
  const local = (await table.get(env.row.id)) as MirrorRow | undefined
  if (local && compareHLC(local.updated_at, env.row.updated_at) > 0) {
    return // strictly-newer local row: leave it, its outbox entry wins
  }
  await table.put(toMirrorRow(env.row))
  await deleteOutboxEntry(env.kind, env.row.id)
}

// applyPage applies one feed page and advances meta.cursor, atomically.
export async function applyPage(
  changes: ChangeEnvelope[],
  cursor: number,
): Promise<void> {
  await db.transaction('rw', ALL_TABLES(), async () => {
    for (const env of changes) {
      await applyRemoteRow(env)
    }
    await setMeta('cursor', cursor)
  })
}
