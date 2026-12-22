// useUndo — the shared one-entry undo state. One hook, three screens (Engage,
// project detail, ItemList), one label format, one place the two inverses are
// dispatched. Its only imports are React and the two inverse functions from the
// write path; it reaches no read path and no network. `useUndoImportsOnlyMutate`
// pins it.
//
// The pending entry is plain component state owned by the screen that performed
// the mutation. It lives until the user undoes it, dismisses it, performs the
// next undoable mutation on that screen (record() replaces it), or navigates
// away (the screen unmounts and the state goes with it). No timer, no expiry,
// single level — like Clarify's undo, except that Clarify's Undo of a filed
// reference expires once gtdd hands it off (clarify/useHandoffUndo.ts); no
// screen using this hook files a reference.

import { useCallback, useState } from 'react'
import {
  undoComplete,
  undoDelete,
  type SpawnedRef,
  type UndoEntry,
} from '../db/mutate'

export type PendingUndo =
  | { kind: 'complete'; label: string; entry: UndoEntry }
  // repinId (M38): the deleted item, when it was the Next pin.
  | { kind: 'delete'; label: string; refs: SpawnedRef[]; repinId?: string | null }
  | { kind: 'status'; label: string; entry: UndoEntry }

export interface UseUndo {
  pending: PendingUndo | null
  record: (u: PendingUndo) => void
  clear: () => void
  run: () => void
}

export function useUndo(): UseUndo {
  const [pending, setPending] = useState<PendingUndo | null>(null)

  const record = useCallback((u: PendingUndo) => setPending(u), [])
  const clear = useCallback(() => setPending(null), [])

  // run dispatches the matching inverse — itself a NEW forward mutation, never a
  // rollback — then clears the bar. Matches Clarify's `doUndo` shape.
  const run = useCallback(() => {
    setPending((p) => {
      if (p?.kind === 'complete' || p?.kind === 'status') void undoComplete(p.entry)
      else if (p?.kind === 'delete') void undoDelete(p.refs, p.repinId)
      return null
    })
  }, [])

  return { pending, record, clear, run }
}
