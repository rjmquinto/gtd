// whenSeed — the two pure helpers every host of WhenFields needs, in their own
// module so they can be shared without exporting non-components from a
// component file.
//
// That matters for two reasons. It keeps react-refresh's fast-refresh boundary
// intact (a component file that also exports plain functions triggers
// `react-refresh/only-export-components`). And it keeps the chunk graph honest:
// OrganizePanel reuses these, and importing them from InlineDateEditor.tsx
// dragged that component's code into the clarify chunk just to reach two
// functions. Both imports below are type-only and erase at compile time, so
// this module has zero runtime imports.

import type { ItemRow } from '../../db/schema'
import type { WhenValue } from '../../db/mutate'

// seededWhen derives a panel's starting WhenValue from a row: 'repeat' when
// both rrule and occurrence_date are set, 'once' when only the occurrence
// is, 'none' otherwise. Shared with OrganizePanel so there is exactly one
// derivation of "what does this row's When control start at" — a second,
// independent one is exactly how gap 5's defect (an untouched panel wiping
// a real schedule) reappeared in the organize panel after being fixed here.
export function seededWhen(item: ItemRow): WhenValue {
  if (item.rrule !== null && item.occurrence_date !== null) {
    return {
      kind: 'repeat',
      rrule: item.rrule,
      occurrenceDate: item.occurrence_date,
      occurrenceMinutes: item.occurrence_minutes,
    }
  }
  if (item.occurrence_date !== null) {
    return {
      kind: 'once',
      occurrenceDate: item.occurrence_date,
      occurrenceMinutes: item.occurrence_minutes,
    }
  }
  return { kind: 'none' }
}

// sameWhen compares two WhenValues by shape. WhenFields re-emits its seeded
// value from a mount-time effect, so "onChange fired" is never sufficient to
// tell whether the user actually touched the control — this comparison is
// the only reliable signal, and every caller that seeds WhenFields from an
// existing row must use it before writing. occurrenceMinutes (M17) MUST be
// compared too: without it, an end-only edit would look unchanged and write
// nothing (E22).
export function sameWhen(a: WhenValue, b: WhenValue): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'none') return true
  if (a.kind === 'once') {
    const bb = b as typeof a
    return a.occurrenceDate === bb.occurrenceDate && a.occurrenceMinutes === bb.occurrenceMinutes
  }
  const bb = b as typeof a
  return (
    a.rrule === bb.rrule &&
    a.occurrenceDate === bb.occurrenceDate &&
    a.occurrenceMinutes === bb.occurrenceMinutes
  )
}
