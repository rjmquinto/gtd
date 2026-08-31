import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts } from '../../db/queries'
import {
  createContext,
  deleteContext,
  renameContext,
} from '../../db/mutate'

// ContextManager: the live contexts, alphabetical. Create / rename / delete via
// mutate.*. deleteContext cascades to every live link client-side. A create that
// duplicates an existing name (case-insensitive) is warned about but still
// permitted — the server's lower-id-wins resolver is authoritative.
export function ContextManager() {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const [name, setName] = useState('')
  const [warning, setWarning] = useState('')

  async function create(e: React.FormEvent) {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    const dup = contexts.some((c) => c.name.toLowerCase() === n.toLowerCase())
    setWarning(dup ? `A context named “${n}” already exists.` : '')
    setName('')
    await createContext(n)
  }

  return (
    <section className="space-y-3">
      <h2 className="font-semibold">Contexts</h2>

      <form className="flex gap-2" onSubmit={create}>
        <input
          aria-label="New context name"
          className="flex-1 rounded border px-2 py-1 text-base"
          placeholder="@errands"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="rounded border px-3 py-1 text-sm">
          Add
        </button>
      </form>
      {warning && (
        <p role="alert" className="text-xs text-amber-700">
          {warning}
        </p>
      )}

      <ul className="divide-y">
        {contexts.map((c) => (
          <li key={c.id} className="flex items-center gap-2 py-2">
            <input
              aria-label={`Rename ${c.name}`}
              defaultValue={c.name}
              className="flex-1 rounded border px-2 py-1 text-sm"
              onBlur={(e) => {
                const v = e.target.value.trim()
                if (v && v !== c.name) void renameContext(c.id, v)
              }}
            />
            <button
              type="button"
              aria-label={`Delete ${c.name}`}
              className="text-xs text-red-700 underline"
              onClick={() => void deleteContext(c.id)}
            >
              delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
