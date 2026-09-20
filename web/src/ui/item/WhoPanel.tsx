// WhoPanel — the shared "waiting for who" panel (M13, extracted from the
// project row's private WaitingPanel so Engage's row menu can reuse it
// byte-identically). An inline, row-local form. The input takes focus
// (autoFocus), so isTyping() is true and every screen key handler goes quiet
// on its own — no handler needs to know the panel exists. The "who" is
// optional — Save with an empty field writes delegated_to: ''. On throw (over
// 200 scalars) the message renders inline and the panel stays open.
//
// `onSaved` is called only after a successful write, before `onClose()` —
// it lets Engage record its undo entry. The project row does not pass it:
// M8's scope kept the project view's `w` undo-free, because there the row
// stays on screen.

import { useState } from 'react'
import type { ItemRow } from '../../db/schema'
import { delegateItem } from '../../db/mutate'

interface WhoPanelProps {
  item: ItemRow
  onClose: () => void
  onSaved?: () => void
}

export function WhoPanel({ item, onClose, onSaved }: WhoPanelProps) {
  const [who, setWho] = useState(item.delegated_to)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    try {
      await delegateItem(item.id, who.trim())
      onSaved?.()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form
      aria-label="Waiting for"
      className="w-full space-y-2 rounded border p-3"
      onSubmit={(e) => void submit(e)}
    >
      <label className="block text-xs text-gray-500">
        Waiting for who?
        <input
          aria-label="Waiting for who"
          className="mt-1 w-full rounded border px-2 py-1 text-base"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          autoFocus
        />
      </label>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded bg-black px-3 py-2 text-sm text-white"
        >
          Save
        </button>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
