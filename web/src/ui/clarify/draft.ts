// The decompose draft: an in-progress split staged in meta.clarify_draft,
// debounced 500 ms. Writing meta stamps NO HLC and enqueues NOTHING — it is not
// a mutation and must never be routed through writeOp. draft.ts owns the
// read/write/clear helpers so no screen touches the meta table directly.

import { db } from '../../db/schema'
import { getMeta, setMeta } from '../../db/meta'
import type { DecomposeChild } from '../../db/mutate'

export interface ClarifyDraft {
  source_id: string
  children: DecomposeChild[]
  at: number
}

export async function readDraft(): Promise<ClarifyDraft | undefined> {
  return getMeta<ClarifyDraft>('clarify_draft')
}

export async function writeDraft(
  sourceId: string,
  children: DecomposeChild[],
): Promise<void> {
  await setMeta('clarify_draft', {
    source_id: sourceId,
    children,
    at: Date.now(),
  } satisfies ClarifyDraft)
}

export async function clearDraft(): Promise<void> {
  await db.meta.delete('clarify_draft')
}
