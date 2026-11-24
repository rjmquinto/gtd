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
//
// HEIGHT IS A CONTRACT, not styling. The bar replaces a row that has just left
// the list, and every screen that renders it does so inside a `space-y-2`
// container directly above the list. A row is `py-2` (16px) around a 44px
// control = 60px; the 8px `space-y-2` gap therefore leaves the bar exactly
// 52px — `h-[3.25rem]` around a 44px control with `py-1`. Get this wrong and the whole
// list jumps the moment the first row is completed, which makes ticking several
// rows in a row genuinely difficult on a phone. Two rules follow:
//
//   1. No border. A 1px border top and bottom is +2px of height for decoration;
//      the background and rounding carry the affordance instead.
//   2. The label NEVER wraps (`truncate` + `min-w-0`). A long task title would
//      otherwise take a second line and change the bar's height per task, so
//      the list would shift by a different amount on every completion.
//
// The buttons keep their >=44px minimum — that is the row contract in
// `src/ui/DOX.md` and it outranks the height arithmetic. 44 + `py-1` = 52,
// so the two agree exactly; they are not in tension.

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
      className="flex h-[3.25rem] items-center gap-2 overflow-hidden rounded bg-gray-100 px-3 py-1 text-sm"
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <button
        type="button"
        className="min-h-[2.75rem] min-w-[2.75rem] shrink-0 rounded border px-3 font-medium"
        onClick={onUndo}
      >
        Undo
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="min-h-[2.75rem] min-w-[2.75rem] shrink-0 rounded border px-3"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  )
}
