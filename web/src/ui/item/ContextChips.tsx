// ContextChips — the inert context-chip strip both Engage and project rows
// render (M11 §2.9/§4.5). Presentational only: spans, no role, no handler, no
// tab stop — a row chip is display, never a control (the row contract in
// ../DOX.md). Capped at two chips plus a "+N" overflow, whose hidden names are
// listed in an sr-only span so nothing is lost to a sighted user's glance.
//
// Sorted by (name, id) rather than link/creation order: that keeps a chip's
// position stable when another is added, and makes both screens and both
// devices agree on what the first two visible chips are.

import type { ContextRow } from '../../db/schema'

export interface ContextChipsProps {
  contexts: ContextRow[]
}

const CHIP_CLASS = 'rounded bg-gray-200 px-1 text-xs shrink-0'

export function ContextChips({ contexts }: ContextChipsProps): JSX.Element | null {
  if (contexts.length === 0) return null

  const sorted = [...contexts].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const shown = sorted.slice(0, 2)
  const hidden = sorted.slice(2)

  return (
    <>
      {shown.map((c) => (
        <span key={c.id} className={CHIP_CLASS}>
          {c.name}
        </span>
      ))}
      {hidden.length > 0 && (
        <span className={CHIP_CLASS}>
          {`+${hidden.length}`}
          <span className="sr-only">
            {` and ${hidden.length} more: ${hidden.map((c) => c.name).join(', ')}`}
          </span>
        </span>
      )}
    </>
  )
}
