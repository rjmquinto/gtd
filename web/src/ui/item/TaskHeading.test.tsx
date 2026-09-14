// TaskHeading (M12 §3.1/§4.9) — the sticky task-name heading. Presentational
// only: zero imports beyond React's JSX, no handler, no tab stop.

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TaskHeading } from './TaskHeading'
import taskHeadingSource from './TaskHeading.tsx?raw'

const CLASS =
  'sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold'

describe('item/TaskHeading', () => {
  // The clamp/break-words/no-title shape, in isolation. The full C18 case
  // (with the row's own title span present, so getAllByTitle(title) has
  // length 1) is an integration test in engage/EngageDates.test.tsx, because
  // it needs a rendered row alongside the panel.
  it('taskHeadingClampsALongTitleInIsolation', () => {
    const long = 'x'.repeat(500)
    render(<TaskHeading title={long} />)
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading.textContent).toBe(long)
    expect(heading.className).toContain('line-clamp-2')
    expect(heading.className).toContain('break-words')
    expect(heading.className).not.toMatch(/\btruncate\b/)
    expect(heading).not.toHaveAttribute('title')
    expect(screen.queryAllByTitle(long)).toHaveLength(0)
  })

  it('taskHeadingUsesTheExactLiteralClass', () => {
    render(<TaskHeading title="branch" />)
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading.className).toBe(CLASS)
    expect(heading.tagName).toBe('H2')
  })

  // C21 — taskHeadingIsPresentational
  it('taskHeadingIsPresentational', () => {
    const code = taskHeadingSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    const imports = [...code.matchAll(/^import .*$/gm)].map((m) => m[0])
    // No import other than a React type, if any.
    for (const imp of imports) {
      expect(imp).toMatch(/react/i)
    }
    expect(code).not.toMatch(/\bon[A-Z]\w*=/)
    expect(code).not.toMatch(/\btabIndex\b/)
    expect(code).not.toMatch(/\brole=/)
  })
})
