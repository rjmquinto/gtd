// UndoBar — the shared, purely presentational undo strip. It takes a string and
// two callbacks and knows nothing else: zero Dexie, zero mutate, zero queries,
// zero fetch, zero hooks, zero timers. Its only import is React (implicit via
// the JSX transform). `ItemList` is a static import in `App.tsx`, so this module
// lands in the entry chunk — keeping it a pure leaf is the condition on which
// that is free. `undoBarImportsOnlyReact` pins it.
//
// There is deliberately NO timer and no expiry (design §3.5): the owning screen
// clears the entry on the next undoable mutation, on Dismiss, on Undo, or on
// unmount (navigation away).

export interface UndoBarProps {
  label: string
  onUndo: () => void
  onDismiss: () => void
}

export function UndoBar({ label, onUndo, onDismiss }: UndoBarProps): JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 rounded border border-gray-300 bg-gray-50 px-3 py-2 text-sm"
    >
      <span className="flex-1">{label}</span>
      <button
        type="button"
        className="min-h-[2.75rem] min-w-[2.75rem] rounded border px-3 font-medium"
        onClick={onUndo}
      >
        Undo
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="min-h-[2.75rem] min-w-[2.75rem] rounded border px-3"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  )
}
