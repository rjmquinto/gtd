import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts } from '../../db/queries'
import {
  createContext,
  deleteContext,
  renameContext,
} from '../../db/mutate'
import { isBlank } from '../../domain/validate'

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ContextManager: the live contexts, alphabetical. Create / rename / delete via
// mutate.*. deleteContext cascades to every live link client-side. A create that
// duplicates an existing name (case-insensitive) is warned about but still
// permitted — the server's lower-id-wins resolver is authoritative. An over-long
// name is a FIELD EDIT and THROWS (§3.4): the error surfaces inline, the field
// keeps what the user typed, and nothing is written.
export function ContextManager() {
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const [name, setName] = useState('')
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (isBlank(name)) return
    const dup = contexts.some((c) => c.name.toLowerCase() === name.trim().toLowerCase())
    setWarning(dup ? `A context named “${name.trim()}” already exists.` : '')
    try {
      await createContext(name)
      setName('') // only clear on success — a throw keeps the typed name
      setError('')
    } catch (err) {
      setError(messageOf(err))
    }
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
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      {warning && (
        <p role="alert" className="text-xs text-amber-700">
          {warning}
        </p>
      )}

      <ul className="divide-y">
        {contexts.map((c) => (
          <li key={c.id} className="flex items-center gap-2 py-2">
            <RenameField context={c} />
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

function RenameField({ context: c }: { context: { id: string; name: string } }) {
  const [error, setError] = useState('')
  return (
    <span className="flex flex-1 flex-col gap-1">
      <input
        aria-label={`Rename ${c.name}`}
        defaultValue={c.name}
        className="w-full rounded border px-2 py-1 text-sm"
        onBlur={(e) => {
          const v = e.target.value
          if (isBlank(v) || v === c.name) return
          void (async () => {
            try {
              await renameContext(c.id, v)
              setError('')
            } catch (err) {
              setError(messageOf(err))
            }
          })()
        }}
      />
      {error && (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      )}
    </span>
  )
}
