// Shared editing state for one screen (M30): which block should take focus
// and where its caret goes, and which editor is active — the toolbar sends its
// commands there. Not a store: plain React state and a ref.

import { createContext, useContext } from 'react'

export type Command =
  | { type: 'split' }
  | { type: 'indent' }
  | { type: 'outdent' }
  | { type: 'mergeUp' }
  | { type: 'mergeDown' }
  | { type: 'up'; column: number }
  | { type: 'down'; column: number }
  | { type: 'moveUp' }
  | { type: 'moveDown' }
  | { type: 'collapse' }
  | { type: 'expand' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'paste'; text: string }

export interface FocusRequest {
  id: string
  caret: number // clamped to the text; Infinity means the end
  n: number // bumps so the same block can be asked twice
}

export interface ActiveEditor {
  id: string
  run: (cmd: Command) => void
}

export interface Editing {
  focus: FocusRequest | null
  requestFocus: (id: string, caret: number) => void
  // consumeFocus clears a request once its editor has acted on it, so a later
  // remount of that block cannot replay it and steal focus.
  consumeFocus: (n: number) => void
  activeId: string | null
  setActive: (e: ActiveEditor | null) => void
  runActive: (cmd: Command) => void
}

export const EditingContext = createContext<Editing | null>(null)

export function useEditing(): Editing {
  const e = useContext(EditingContext)
  if (!e) throw new Error('useEditing outside EditingProvider')
  return e
}
