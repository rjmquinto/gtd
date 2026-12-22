// NumberField — a whole-number input the user can clear and retype (M38).
//
// The four repeat-number inputs in WhenFields used to clamp on every change
// (`Math.max(1, Number(v) || 1)`), so deleting the "1" snapped it straight
// back and getting to 7 meant typing "17" and deleting the 1. This keeps a
// local DRAFT string instead, so the field may be empty while typing:
//   - it stays type="number" (spinner, numeric keyboard); e E + - . , are
//     blocked at keydown, and any change that is not all digits is ignored
//     (which covers a paste);
//   - a draft that parses to a whole number in [min, max] is reported at
//     once through onChange, so Save works before the field loses focus;
//   - on blur, a blank, zero or out-of-range draft reverts to the last good
//     value, with no message;
//   - a new `value` from outside replaces the draft, unless the draft is a
//     half-typed form of the same number ("07" for 7).

import { useState, type InputHTMLAttributes } from 'react'

const BLOCKED_KEYS = new Set(['e', 'E', '+', '-', '.', ','])

type Passthrough = Pick<
  InputHTMLAttributes<HTMLInputElement>,
  'aria-label' | 'disabled' | 'className' | 'id'
>

export interface NumberFieldProps extends Passthrough {
  value: number
  min: number
  max: number
  onChange: (n: number) => void
}

export function NumberField({ value, min, max, onChange, ...rest }: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value))
  const [seen, setSeen] = useState(value)

  // Follow an outside change (a mode switch, a reseed) during render — the
  // React-recommended way to adjust state to a prop, with no effect pass.
  if (value !== seen) {
    setSeen(value)
    if (parse(draft, min, max) !== value) setDraft(String(value))
  }

  return (
    <input
      {...rest}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={draft}
      onKeyDown={(e) => {
        if (BLOCKED_KEYS.has(e.key)) e.preventDefault()
      }}
      onChange={(e) => {
        const next = e.target.value
        if (!/^\d*$/.test(next)) return
        setDraft(next)
        const n = parse(next, min, max)
        if (n !== null && n !== value) onChange(n)
      }}
      onBlur={() => {
        if (parse(draft, min, max) === null) setDraft(String(value))
      }}
    />
  )
}

// parse — the draft as a whole number in [min, max], or null.
function parse(draft: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(draft)) return null
  const n = Number(draft)
  return n >= min && n <= max ? n : null
}
