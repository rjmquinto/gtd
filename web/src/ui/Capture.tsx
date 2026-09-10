import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { captureItem } from '../db/mutate'
import { isBlank } from '../domain/validate'
import { removeBootShell } from '../boot'
import { useRegisterPrimaryInput } from './PrimaryInputContext'

export interface CaptureProps {
  initialValue?: string
  autoSubmit?: boolean
}

// Capture writes an inbox item to Dexie and returns immediately. It NEVER awaits
// the network — the background loop pushes later.
export function Capture({ initialValue = '', autoSubmit = false }: CaptureProps) {
  const [title, setTitle] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const autoSubmitted = useRef(false)
  useRegisterPrimaryInput(() => inputRef.current)

  // Same frame as the first paint: drop the boot shell and take the caret, so
  // there is no blank flicker and no lost focus across the swap.
  useLayoutEffect(() => {
    removeBootShell()
    inputRef.current?.focus()
  }, [])

  // Honour an unusually fast Enter pressed against the boot shell before React
  // mounted. The ref guard makes StrictMode's double-invoked effect capture once.
  useEffect(() => {
    if (!autoSubmit || autoSubmitted.current) return
    autoSubmitted.current = true
    if (isBlank(initialValue)) return
    void (async () => {
      await captureItem(initialValue)
      setTitle('')
    })()
  }, [autoSubmit, initialValue])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    // captureItem truncates an over-long paste and never throws except on a
    // blank value — which isBlank() has already screened out here. The field is
    // cleared synchronously (the latency budget forbids awaiting), so a throw
    // would destroy the user's text; the guard makes the throw unreachable.
    if (isBlank(title)) return
    void captureItem(title)
    setTitle('')
  }

  return (
    <form onSubmit={submit} className="flex gap-2">
      <input
        ref={inputRef}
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
