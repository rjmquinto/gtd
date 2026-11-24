// InlineItemEditor — the ONE row-local panel covering title, note and
// contexts (M11 §2.1/§2.2/§4.7), mounted from Engage's `edit` expander and the
// project row's `⋯` menu. Everything is staged; Save writes ONCE, through the
// one entry point `editItem`; Cancel writes nothing (aside from any context
// the user explicitly created inline — §2.3, the same as Clarify's Skip).
//
// No autoFocus (the panel must not raise the phone's soft keyboard on open),
// no <form> (a form would make Enter in the context filter submit), and no
// Dexie import — every write goes through editItem.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { ItemRow } from '../../db/schema'
import { contextsForItems } from '../../db/queries'
import { editItem, type ItemEdit } from '../../db/mutate'
import { ContextPicker } from './ContextPicker'

interface InlineItemEditorProps {
  item: ItemRow
  onClose: () => void
}

export function InlineItemEditor({ item, onClose }: InlineItemEditorProps) {
  // Seeded ONCE, at mount — a pull that lands while the panel is open must not
  // clobber what the user is typing (E9). Re-seeding on every `item` prop
  // change (a background sync can produce one) would do exactly that.
  const [seedTitle] = useState(item.title)
  const [seedNote] = useState(item.note)
  const [title, setTitle] = useState(item.title)
  const [note, setNote] = useState(item.note)
  // Per-context intent: true = touched on, false = touched off. An id absent
  // from this map is untouched and follows the LIVE truth below.
  const [touched, setTouched] = useState<Map<string, boolean>>(new Map())
  const [error, setError] = useState('')

  const liveLinked = useLiveQuery(
    () => contextsForItems([item.id]).then((m) => m.get(item.id) ?? []),
    [item.id],
    [],
  )
  const liveLinkedIds = new Set(liveLinked.map((c) => c.id))

  // A chip renders pressed following the live truth unless the user touched
  // it — so an untouched chip follows a pull that lands while the panel is
  // open (E8).
  const selected = new Set<string>()
  for (const id of liveLinkedIds) selected.add(id)
  for (const [id, on] of touched) {
    if (on) selected.add(id)
    else selected.delete(id)
  }

  function toggle(id: string) {
    const current = touched.has(id) ? touched.get(id)! : liveLinkedIds.has(id)
    setTouched((prev) => {
      const next = new Map(prev)
      next.set(id, !current)
      return next
    })
  }

  async function save() {
    const edit: ItemEdit = {}
    if (title !== seedTitle) edit.title = title
    if (note !== seedNote) edit.note = note
    const add: string[] = []
    const remove: string[] = []
    for (const [id, on] of touched) (on ? add : remove).push(id)
    if (add.length > 0 || remove.length > 0) edit.contexts = { add, remove }

    try {
      await editItem(item.id, edit)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      role="group"
      aria-label={`Editing ${seedTitle}`}
      className="w-full space-y-3 rounded border p-3"
    >
      <label className="block space-y-1">
        <span className="text-xs text-gray-500">Title</span>
        <input
          className="w-full rounded border px-2 py-1 text-base"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void save()
            }
          }}
        />
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-gray-500">Note</span>
        <textarea
          className="w-full rounded border px-2 py-1 text-base"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <ContextPicker
        inputId={`edit-contexts-${item.id}`}
        selected={selected}
        onToggle={toggle}
        onCreated={(id) => toggle(id)}
      />
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded bg-black px-3 py-2 text-sm text-white"
          onClick={() => void save()}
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
    </div>
  )
}
