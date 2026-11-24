// UndoBar — the shared undo strip used by Engage and the project view. Moved
// here from ItemList.test.tsx when the capture strip stopped using UndoBar (it
// now renders its own compact, in-list undo row). The assertions are unchanged.
//
// UndoBar is sized by arithmetic to a 60px row: it must NOT be reused for a list
// whose rows are a different height. See ItemList.tsx for the capture strip's
// by-construction alternative.

import { describe, expect, it } from 'vitest'
import undoBarSource from './UndoBar.tsx?raw'

describe('UndoBar — the shared strip', () => {
  it('undoBarImportsOnlyReact', () => {
    const specifiers = [
      ...undoBarSource.matchAll(/from\s+["']([^"']+)["']/g),
    ].map((m) => m[1])
    expect(specifiers.every((s) => s === 'react')).toBe(true) // react, or none
    expect(undoBarSource).not.toMatch(/\.\.\/db\//)
    expect(undoBarSource).not.toMatch(/\bfetch\(/)
    expect(undoBarSource).not.toMatch(/setTimeout|setInterval|requestIdleCallback/)
  })

  // The bar takes the place of a row that has just left the list. If its box is
  // not exactly a row's, completing the first item shifts everything below it —
  // which is what makes ticking several rows in a row hard on a phone.
  //
  // A row is `py-2` (16px) around a 44px control = 60px, and every screen puts
  // the bar in a `space-y-2` container above the list, so the 8px gap leaves the
  // bar exactly 52px. These assert the arithmetic that produces that.
  // Scope the scans to the container's own className. Reading the whole source
  // would match the explanatory comment above the markup, which names the row's
  // `py-2` — a scan that passes on prose is a scan that asserts nothing.
  const undoBarRootClass = (undoBarSource.match(/aria-live="polite"\s*\n\s*className="([^"]+)"/) ?? [])[1] ?? ''

  it('undoBarIsExactlyOneRowTallMinusTheGap', () => {
    expect(undoBarRootClass).not.toBe('')
    // 3.25rem = 52px. 52 + the 8px space-y-2 gap = 60px = one row.
    expect(undoBarRootClass).toMatch(/h-\[3\.25rem\]/)
    // py-1 (8px) around the 44px buttons is what adds up to 52.
    expect(undoBarRootClass).toMatch(/\bpy-1\b/)
    expect(undoBarRootClass).not.toMatch(/\bpy-2\b/)
    // A border is +2px of height for decoration; the background carries it.
    expect(undoBarRootClass).not.toMatch(/\bborder\b/)
  })

  it('undoBarLabelCannotWrapToASecondLine', () => {
    // Without truncate + min-w-0 a long task title takes a second line and the
    // bar's height changes per task, so the list shifts by a different amount
    // on every completion. min-w-0 is required for truncate on a flex child.
    expect(undoBarSource).toMatch(/min-w-0[^"]*truncate|truncate[^"]*min-w-0/)
    expect(undoBarSource).toMatch(/overflow-hidden/)
  })

  it('undoBarButtonsKeepTheFortyFourPixelMinimum', () => {
    // The row contract in src/ui/DOX.md outranks the height arithmetic. 44 plus
    // py-1 is 52, so the two agree exactly — they are not in tension.
    const mins = undoBarSource.match(/min-h-\[2\.75rem\]/g) ?? []
    expect(mins).toHaveLength(2) // Undo and Dismiss
    expect(undoBarSource).toMatch(/shrink-0/) // never squeezed below it
  })
})
