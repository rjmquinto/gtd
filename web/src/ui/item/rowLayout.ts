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
// ROW_META (R3.4) — a wrapping flex line that is exactly one line high
// (`h-4` = 16px, `text-xs`'s line height, declared rather than left to
// content). It wraps (`flex-wrap`) so an item that does not fit on line 1
// drops onto line 2, which the `h-4 overflow-hidden` never shows — a
// "droppable tail" with no ghost width, because line-breaking happens before
// shrinking. `relative` makes it the containing block for an absolutely
// positioned descendant (found in a real browser: the "+N" overflow's
// sr-only text, which Tailwind's `sr-only` sets to `position: absolute`);
// without it, `overflow-hidden` only clips descendants for which this
// element IS the containing block, and the sr-only box escapes to its
// static position past the clipped chips and widens the whole page.
export const ROW_META =
  'relative flex h-4 flex-wrap items-center gap-x-1 overflow-hidden whitespace-nowrap text-xs'
// ROW_HEAD (R3.4) — the first child of ROW_META. The first item on a flex
// line can never wrap, so the head (the primary date badge, the chip(s) and
// "+N") is always shown — a "protected head". `overflow-hidden` keeps `+N`'s
// `relative` sr-only child contained.
export const ROW_HEAD = 'flex min-w-0 items-center gap-1 overflow-hidden'
// ROW_STATUS (R3.4) — wraps <StatusBadge>, as a tail item. `basis-[3rem]`
// (48px) is its truncation floor; `max-w-max` stops it growing past its own
// content (so a short "someday" leaves no blank); `empty:hidden` removes it
// from layout entirely when StatusBadge renders null, so an empty wrapper
// claims no gap and no line slot.
export const ROW_STATUS = 'min-w-0 grow basis-[3rem] max-w-max truncate empty:hidden'
