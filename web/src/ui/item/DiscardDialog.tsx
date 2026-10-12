// DiscardDialog — the task editor's "leave without saving?" confirm (M18). An
// in-app alertdialog, not window.confirm: it is testable, it looks like the app,
// and it works the same inside an installed PWA. "Keep editing" is the safe
// default — it takes focus on open, and Escape picks it.

import { useEffect, useRef } from 'react'

interface DiscardDialogProps {
  onKeep: () => void
  onDiscard: () => void
}

export function DiscardDialog({ onKeep, onDiscard }: DiscardDialogProps) {
  const keepRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    keepRef.current?.focus()
  }, [])

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="discard-title"
        className="w-full max-w-sm space-y-4 rounded bg-white p-4 shadow-lg"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onKeep()
          }
        }}
      >
        <p id="discard-title" className="text-base font-medium">
          Discard your changes?
        </p>
        <div className="flex justify-end gap-2">
          <button
            ref={keepRef}
            type="button"
            className="min-h-[2.75rem] rounded border px-3 text-sm"
            onClick={onKeep}
          >
            Keep editing
          </button>
          <button
            type="button"
            className="min-h-[2.75rem] rounded bg-red-700 px-3 text-sm text-white"
            onClick={onDiscard}
          >
            Discard
          </button>
        </div>
      </div>
    </div>
  )
}
