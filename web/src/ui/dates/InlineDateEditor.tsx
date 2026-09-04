// InlineDateEditor — the Defer / Due / Repeat editor as an inline panel, mounted
// from an Engage row's "⋯" expander and from a project action row. Same
// DateField + RepeatFields as the clarify organize panel; it writes through the
// same mutate.ts entries (setItemDates, setRecurrence). It never opens a Dexie
// transaction itself.

import { useState } from 'react'
import type { ItemRow } from '../../db/schema'
import { setItemDates, setRecurrence } from '../../db/mutate'
import { DateField } from './DateFields'
import { RepeatFields, type RecurrenceValue } from './RepeatFields'

interface InlineDateEditorProps {
  item: ItemRow
  today: string
  onClose: () => void
}

export function InlineDateEditor({ item, today, onClose }: InlineDateEditorProps) {
  const [deferDate, setDeferDate] = useState<string | null>(item.defer_date)
  const [dueDate, setDueDate] = useState<string | null>(item.due_date)
  const initialRule: RecurrenceValue | null =
    item.rrule !== null && item.occurrence_date !== null
      ? { rrule: item.rrule, occurrenceDate: item.occurrence_date }
      : null
  const [recurrence, setRec] = useState<RecurrenceValue | null>(initialRule)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    try {
      await setItemDates(item.id, { deferDate, dueDate })
      // Only write recurrence when it actually changed shape, so an untouched
      // panel does not clear an existing rule.
      const changed =
        (recurrence?.rrule ?? null) !== (initialRule?.rrule ?? null) ||
        (recurrence?.occurrenceDate ?? null) !==
          (initialRule?.occurrenceDate ?? null)
      if (changed) await setRecurrence(item.id, recurrence)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="w-full space-y-3 rounded border p-3" aria-label="Edit dates">
      <DateField
        label="Defer until"
        inputId={`inline-defer-${item.id}`}
        value={deferDate}
        today={today}
        onChange={setDeferDate}
      />
      <DateField
        label="Due"
        inputId={`inline-due-${item.id}`}
        value={dueDate}
        today={today}
        onChange={setDueDate}
      />
      <div className="space-y-1">
        <span className="text-xs text-gray-500">Repeat</span>
        <RepeatFields value={initialRule} today={today} onChange={setRec} />
      </div>
      {error && <p className="text-xs text-red-700">{error}</p>}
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
