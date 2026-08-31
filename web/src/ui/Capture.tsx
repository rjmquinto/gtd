import { useState } from 'react'
import { captureItem } from '../db/mutate'

// Capture writes an inbox item to Dexie and returns immediately. It NEVER awaits
// the network — the background loop pushes later.
export function Capture() {
  const [title, setTitle] = useState('')

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const t = title.trim()
    if (!t) return
    void captureItem(t)
    setTitle('')
  }

  return (
    <form onSubmit={submit} className="flex gap-2">
      <input
        className="flex-1 rounded border px-3 py-2"
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Capture a thought…"
        aria-label="Capture"
        autoFocus
      />
      <button type="submit" className="rounded bg-black px-4 py-2 text-white">
        Add
      </button>
    </form>
  )
}
