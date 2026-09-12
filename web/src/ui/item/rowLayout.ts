// rowLayout — the ONE shared row-line class-string set for Engage and the
// project view (M11 §2.9). A module, not a component, for the same
// react-refresh reason as ../dates/whenSeed.ts. Zero imports.
//
// The height is constant BY CONSTRUCTION: a 24px title line plus a 16px meta
// line is 40px, which fits inside the 44px line the leading checkbox sets;
// with the row's own `py-2`, every CLOSED row is exactly 60px whatever its
// title length or chip count — the height the shared UndoBar is sized to.
// Editing a task (a longer title, more chips) can never move any row, because
// these class strings never change with content.
export const ROW_LINE = 'flex min-h-[2.75rem] items-center gap-2'
export const ROW_MAIN = 'flex min-w-0 flex-1 flex-col'
export const ROW_TITLE = 'block truncate text-base'
// `relative` makes ROW_META the containing block for an absolutely
// positioned descendant (found in a real browser: the "+N" overflow's
// sr-only text, which Tailwind's `sr-only` sets to `position: absolute`).
// Without it, `overflow-hidden` only clips descendants for which this
// element IS the containing block; an unpositioned ROW_META lets the
// sr-only box escape to its static position past the clipped chips and
// widen the whole page — the whole document then scrolls sideways on a
// phone. This did not exist before M11: the sr-only overflow text is new.
export const ROW_META =
  'relative flex items-center gap-1 overflow-hidden whitespace-nowrap text-xs'
// ROW_YIELD — for a meta-line item that must shrink far more eagerly than
// ContextChips' "+N" overflow (R1 gap 1): the status chip and the Engage
// project chip both wrap in a span carrying this class, so "+N" is never the
// thing that gives way first on a narrow phone.
export const ROW_YIELD = 'min-w-0 shrink-[10000] truncate'
