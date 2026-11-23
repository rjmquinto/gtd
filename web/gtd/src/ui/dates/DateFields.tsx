// DateField — one civil-date picker (Defer-until). A native <input
// type="date"> is a large thumb target on Android, needs zero code, and
// yields exactly YYYY-MM-DD. class "text-base" is 16px so Android does not
// zoom on focus. One-tap chips cover the common cases.
//
// The value is a "YYYY-MM-DD" string or null (cleared). `today` is threaded in
// (never read from a clock here) so the chips can compute relative dates.
//
// M12 §3.2 — the earliest pick is tomorrow: Today and Next week are gone,
// replaced by Tomorrow and Next Monday (deduped to one chip on a Sunday, when
// they land on the same day). `min` greys out today and earlier on the native
// picker as a HINT ONLY — it does not stop a desktop user typing a date, so
// the real guard (deferError) lives in this field's hosts (OrganizePanel,
// InlineDateEditor), which own Save/Commit. This field renders no error of
// its own.

import { deferPicks, earliestDefer } from './deferChoice'

interface DateFieldProps {
  label: string
  value: string | null
  today: string
  onChange: (v: string | null) => void
  /** Optional id for the <input>, so a panel key can focus it. */
  inputId?: string
  inputRef?: React.Ref<HTMLInputElement>
}

export function DateField({
  label,
  value,
  today,
  onChange,
  inputId,
  inputRef,
}: DateFieldProps) {
  const chips: { label: string; date: string | null }[] = [
    ...deferPicks(today),
    { label: 'Clear', date: null },
  ]
  return (
    <div className="space-y-1">
      <label className="text-xs text-gray-500" htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        type="date"
        min={earliestDefer(today)}
        className="w-full rounded border px-2 py-2 text-base"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      />
      <div className="flex flex-wrap gap-1">
        {chips.map((c) => (
          <button
            key={c.label}
            type="button"
            className="min-h-[2rem] rounded-full border px-3 py-1 text-xs"
            onClick={() => onChange(c.date)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}
