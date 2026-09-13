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
// Engage project chip (ROW_STATUS, in rowLayout.ts); each chip down to a
// `min-w-[2.75rem]` (44px) floor — never below it; DateBadges' secondary
// (tail) badges; DateBadges' primary (head) badge, which truncates only once
// every chip is at its floor. "+N" never shrinks.
//
// R4.4 — the chip's flex-shrink is `shrink-[100000]`, not `shrink-[100]`.
// Flex shrinking is proportional and `text-overflow: ellipsis` fires on ANY
// overflow, including a fraction of a pixel: measured in a real browser, a
// `shrink-[100]` chip let the primary date give up 0.2px and truncate while
// still above its own floor (R3 as built, `f3260de`; 114.797 of a 115px date
// at 390px). At `shrink-[100000]` the date's share of any deficit is at most
// (its own width ÷ 100000) — under a layout unit (1/64px) for any date up to
// 150px, so it resolves to zero. A date factor below 1 was rejected: once the
// chip is at its floor, the remaining flex factors sum to less than 1, so the
// spec distributes only that fraction of the deficit to the date, and the
// head overflows and clips "+N" instead.
// jsdom cannot measure real layout or a sub-pixel ellipsis, so this file only
// pins DOM structure and class strings; the actual give-way order and the
// whole-date guarantee are a browser measurement (M-25, docs/operations.md).

import type { ContextRow } from '../../db/schema'

export interface ContextChipsProps {
  contexts: ContextRow[]
  max: 1 | 2
}

const CHIP_CLASS =
  'min-w-[2.75rem] shrink-[100000] truncate rounded bg-gray-200 px-1 text-center text-xs'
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
