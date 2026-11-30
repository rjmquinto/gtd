// The session's undo and redo stacks (M30). An entry is the state of every
// row an edit touched, read BEFORE the edit inside its transaction. Undoing
// writes those states back as a NEW edit at fresh HLCs — never a rollback —
// so an undo syncs like any edit and last-writer-wins holds across devices
// (gtd's rule). In memory only: a reload or a sign-out starts afresh.

import type { Kind } from '../sync/types'

// A snapshot holds only the fields the edit wrote (plus deleted_at when it
// tombstoned or created the row), so undoing it never reverts a field the
// edit did not touch — such as text changed meanwhile on another device.
export interface Snapshot {
  kind: Kind
  id: string
  fields: Record<string, unknown> | null // null: the row did not exist before the edit
}

export interface Entry {
  label: string
  before: Snapshot[]
}

export const MAX_UNDO = 200

const undoStack: Entry[] = []
const redoStack: Entry[] = []

export function pushUndo(e: Entry, clearRedo: boolean): void {
  undoStack.push(e)
  if (undoStack.length > MAX_UNDO) undoStack.shift()
  if (clearRedo) redoStack.length = 0
}

export function pushRedo(e: Entry): void {
  redoStack.push(e)
  if (redoStack.length > MAX_UNDO) redoStack.shift()
}

export const takeUndo = (): Entry | undefined => undoStack.pop()
export const takeRedo = (): Entry | undefined => redoStack.pop()
export const undoDepth = (): number => undoStack.length
export const redoDepth = (): number => redoStack.length

export function clearUndo(): void {
  undoStack.length = 0
  redoStack.length = 0
}
