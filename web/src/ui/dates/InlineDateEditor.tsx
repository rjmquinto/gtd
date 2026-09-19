// InlineDateEditor — the Defer / When editor as an inline panel, mounted from
// an Engage row's "⋯" expander and from a project action row. Same DateField
// + WhenFields as the clarify organize panel; it writes through the same
// mutate.ts entries (setItemDates, setWhen). It never opens a Dexie
// transaction itself.
//
// M12 §3.2 — the defer field is now seed-gated, like OrganizePanel already
// is: `save()` runs the R2 guard (deferError) BEFORE writing anything, and
// writes defer_date only when it differs from its seed — so an untouched
// Save writes nothing at all, and the guard can ignore a legacy
// today-or-past value that the user never touched.

import { useState } from 'react'
import type { ItemRow } from '../../db/schema'
import { setItemDates, setWhen, type WhenValue } from '../../db/mutate'
import { DateField } from './DateFields'
import { WhenFields } from './WhenFields'
import { sameWhen, seededWhen } from './whenSeed'
import { deferError } from './deferChoice'
import { TaskHeading } from '../item/TaskHeading'

interface InlineDateEditorProps {
  item: ItemRow
  today: string
  onClose: () => void
}

export function InlineDateEditor({ item, today, onClose }: InlineDateEditorProps) {
  const [seedDefer] = useState<string | null>(item.defer_date)
  const [deferDate, setDeferDate] = useState<string | null>(item.defer_date)
  const initialWhen = seededWhen(item)
  const [when, setW] = useState<WhenValue>(initialWhen)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    const err = deferError(deferDate, seedDefer, today)
    if (err) {
      setError(err)
      return
    }
    try {
      if (deferDate !== seedDefer) await setItemDates(item.id, { deferDate })
      // Only write "when" when it actually changed shape, so an untouched
      // panel does not clear an existing schedule.
      if (!sameWhen(when, initialWhen)) await setWhen(item.id, when)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="w-full space-y-3 rounded border p-3" aria-label="Edit dates">
      <TaskHeading title={item.title} />
      <DateField
        label="Defer until"
        inputId={`inline-defer-${item.id}`}
        value={deferDate}
        today={today}
        onChange={(v) => {
          setError(null)
          setDeferDate(v)
        }}
      />
      <div className="space-y-1">
        <span className="text-xs text-gray-500">When</span>
        <WhenFields value={initialWhen} today={today} onChange={setW} />
      </div>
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
