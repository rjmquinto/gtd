// ContextChips — the inert context-chip strip both Engage and project rows
// render (M11 §2.9/§4.5). Presentational only: spans, no role, no handler, no
// tab stop — a row chip is display, never a control (the row contract in
// ../DOX.md). `max` fixes the number of visible chips PER SCREEN, never by
// layout, so "+N" is always exact: Engage passes 1 (one chip plus "+(n-1)"),
// the project view passes 2 (two chips plus "+(n-2)").
//
// Sorted by (name, id) rather than link/creation order: that keeps a chip's
// position stable when another is added, and makes both screens and both
// devices agree on which chips are the visible ones.
//
// Every chip and "+N" are direct children of ROW_META — there is NO wrapper
// element (the architect's R1 gap-1 ruling, superseding an earlier shrinking
// names-group design that could squeeze a chip's name away entirely). The
// give-way order on a narrow phone, first to last: the status badge and the
// Engage project chip (ROW_YIELD, in rowLayout.ts); each chip down to a
// `min-w-[2.75rem]` (44px) floor — never below it; DateBadges' secondary
// badges; DateBadges' primary badge, which truncates. "+N" never shrinks.
// jsdom cannot measure real layout, so this file only pins DOM structure and
// class strings; the actual give-way order is a browser measurement (M-25,
// docs/operations.md).

import type { ContextRow } from '../../db/schema'

export interface ContextChipsProps {
  contexts: ContextRow[]
  max: 1 | 2
}

const CHIP_CLASS =
  'min-w-[2.75rem] shrink-[100] truncate rounded bg-gray-200 px-1 text-center text-xs'
const OVERFLOW_CLASS = 'relative shrink-0 rounded bg-gray-200 px-1 text-xs'

export function ContextChips({ contexts, max }: ContextChipsProps): JSX.Element | null {
  if (contexts.length === 0) return null

  const sorted = [...contexts].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const shown = sorted.slice(0, max)
  const hidden = sorted.slice(max)

  return (
    <>
      {shown.map((c) => (
        <span key={c.id} className={CHIP_CLASS}>
          {c.name}
        </span>
      ))}
      {hidden.length > 0 && (
        <span className={OVERFLOW_CLASS}>
          {`+${hidden.length}`}
          <span className="sr-only">
            {` and ${hidden.length} more: ${hidden.map((c) => c.name).join(', ')}`}
          </span>
        </span>
      )}
    </>
  )
}
