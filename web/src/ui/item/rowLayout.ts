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
export const ROW_META =
  'flex items-center gap-1 overflow-hidden whitespace-nowrap text-xs'
