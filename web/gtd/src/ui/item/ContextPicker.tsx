// ContextPicker — the context type-ahead + toggle-chip picker, extracted from
// the clarify organize panel (M11 §2.1/§4.6) so both the organize panel and
// the row Edit panel share ONE implementation. It is presentational plus one
// write: creating a new context inline.
//
// The "does this name already exist?" check uses the CANONICAL trimSpace, not
// String.prototype.trim — fixing a pre-existing path to a duplicate `@home` +
// U+0085 (M11 §2.3).

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts } from '../../db/queries'
import { createContext } from '../../db/mutate'
import { isBlank, trimSpace } from '../../domain/validate'

export interface ContextPickerProps {
  inputId: string
  inputRef?: React.Ref<HTMLInputElement>
  selected: ReadonlySet<string>
  onToggle: (contextId: string) => void
  onCreated: (contextId: string) => void
}

export function ContextPicker({
  inputId,
  inputRef,
  selected,
  onToggle,
  onCreated,
}: ContextPickerProps) {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  const trimmed = trimSpace(query)
  const matches = contexts.filter((c) =>
    c.name.toLowerCase().includes(trimmed.toLowerCase()),
  )
  const exact = contexts.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())

  async function createAndSelect() {
    if (isBlank(query)) return
    try {
      const id = await createContext(query)
      onCreated(id)
      setQuery('')
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="space-y-1">
      <label className="text-xs text-gray-500" htmlFor={inputId}>
        Contexts
      </label>
      <input
        id={inputId}
        ref={inputRef}
        className="w-full rounded border px-2 py-1 text-base"
        placeholder="Filter or create a context…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="flex flex-wrap gap-1">
        {matches.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={selected.has(c.id)}
            onClick={() => onToggle(c.id)}
            className={
              'min-h-[2.75rem] rounded-full border px-2 py-1 text-xs ' +
              (selected.has(c.id) ? 'bg-black text-white' : '')
            }
          >
            {c.name}
          </button>
        ))}
        {!isBlank(query) && !exact && (
          <button
            type="button"
            onClick={() => void createAndSelect()}
            className="min-h-[2.75rem] rounded-full border border-dashed px-2 py-1 text-xs"
          >
            Create “{trimmed}”
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  )
}
