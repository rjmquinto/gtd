// WhoChip (M12 §3.5/§4.11) — the who of a waiting-for row, on the title line.
// Inert, with one hourglass mark and a contained sr-only prefix.

import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { WhoChip } from './WhoChip'
import whoChipSource from './WhoChip.tsx?raw'
import { emptyRow, type ItemRow } from '../../db/schema'

function item(over: Partial<ItemRow>): ItemRow {
  return { ...(emptyRow('item', 'x') as ItemRow), ...over }
}

describe('item/WhoChip', () => {
  // C33 — aBlankWhoShowsWaiting
  it('aBlankWhoShowsWaiting', () => {
    for (const delegated_to of ['', '   ']) {
      const { container, unmount } = render(
        <WhoChip item={item({ status: 'waiting_for', delegated_to })} />,
      )
      const chip = container.firstElementChild!
      expect(chip.textContent).toBe('waiting')
      expect(chip.querySelector('.sr-only')).toBeNull()
      unmount()
    }
  })

  // C34 — whoChipIsInertWithOneMarkAndAContainedSrOnly
  it('whoChipIsInertWithOneMarkAndAContainedSrOnly', () => {
    const { container } = render(
      <WhoChip item={item({ status: 'waiting_for', delegated_to: 'Alex' })} />,
    )
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(1)
    expect(svgs[0]).toHaveAttribute('aria-hidden', 'true')
    expect(svgs[0]).toHaveAttribute('focusable', 'false')
    expect(svgs[0].className.baseVal).toBe('h-3 w-3 shrink-0')

    const chip = container.firstElementChild!
    const srOnly = chip.querySelector('.sr-only')!
    expect(chip.contains(srOnly)).toBe(true)
    expect(chip.className).toMatch(/\brelative\b/)
    expect(chip).not.toHaveAttribute('title')
    expect(chip).not.toHaveAttribute('role')
    expect(chip).not.toHaveAttribute('tabindex')

    const code = whoChipSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/\bon[A-Z]\w*=/)
    // Only the ItemRow type is imported.
    expect(code).toMatch(/^import type \{ ItemRow \} from '\.\.\/\.\.\/db\/schema'$/m)
  })
})
