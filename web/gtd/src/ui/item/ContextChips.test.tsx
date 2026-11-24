// M11 §4.5/§7.7 — ContextChips: the inert, sorted chip strip shared by Engage
// and project rows, capped by `max` (fixed per screen, not by layout) with an
// exact "+N" overflow. There is no wrapper element — every chip and "+N" are
// direct children of the caller's meta line (the architect's R1 gap-1
// ruling). jsdom cannot measure real layout (shrinking, the 44px floor, the
// give-way order against DateBadges), so these tests pin DOM structure and
// class strings only; the browser measurement is M-25 (docs/operations.md).

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import contextChipsSource from './ContextChips.tsx?raw'
import { ContextChips } from './ContextChips'
import type { ContextRow } from '../../db/schema'

function ctx(id: string, name: string): ContextRow {
  return {
    id,
    name,
    created_at: '',
    updated_at: '',
    deleted_at: null,
    server_seq: 0,
    live: 1,
  }
}

function namedChips(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('span')).filter(
    (s) => s.textContent?.startsWith('@'),
  )
}

describe('ContextChips', () => {
  it('chipsAreSortedByNameThenId', () => {
    // Full sort order is @a (id "a1", lower), @a (id "z9"), @b — name first,
    // id as the tiebreak. max=2: both @a's show, @b is the overflow — proving
    // the sort put both @a's ahead of @b regardless of insertion order.
    const contexts = [ctx('b', '@b'), ctx('z9', '@a'), ctx('a1', '@a')]
    const { container } = render(<ContextChips contexts={contexts} max={2} />)
    const shown = namedChips(container)
    expect(shown.map((s) => s.textContent)).toEqual(['@a', '@a'])
    expect(screen.getByText('+1').querySelector('.sr-only')!.textContent).toBe(
      ' and 1 more: @b',
    )
  })

  it('chipsCapAtTwoWithAnAccessibleOverflow', () => {
    const contexts = [
      ctx('1', '@a'),
      ctx('2', '@b'),
      ctx('3', '@c'),
      ctx('4', '@d'),
      ctx('5', '@e'),
    ]
    const { container, rerender } = render(<ContextChips contexts={contexts} max={2} />)
    const chipSpans = namedChips(container)
    expect(chipSpans).toHaveLength(2)
    expect(chipSpans.map((s) => s.textContent)).toEqual(['@a', '@b'])

    const overflow = screen.getByText('+3')
    expect(overflow.querySelector('.sr-only')!.textContent).toBe(
      ' and 3 more: @c, @d, @e',
    )

    rerender(<ContextChips contexts={[]} max={2} />)
    expect(container.firstChild).toBeNull()
  })

  it('chipsAreInertSpans', () => {
    const contexts = [ctx('1', '@a'), ctx('2', '@b'), ctx('3', '@c')]
    const { container } = render(<ContextChips contexts={contexts} max={2} />)
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('[role]')).toBeNull()
    expect(container.querySelector('[tabindex]')).toBeNull()
    expect(contextChipsSource).not.toMatch(/\bon[A-Z]\w*=/)
  })

  it('chipsHonourTheCapAndKeepAReadableFloor', () => {
    const five = [
      ctx('1', '@a'),
      ctx('2', '@b'),
      ctx('3', '@c'),
      ctx('4', '@d'),
      ctx('5', '@e'),
    ]

    const one = render(<ContextChips contexts={five} max={1} />)
    const oneChips = namedChips(one.container)
    expect(oneChips.map((c) => c.textContent)).toEqual(['@a'])
    expect(screen.getByText('+4')).toBeInTheDocument()
    one.unmount()

    const two = render(<ContextChips contexts={five} max={2} />)
    const twoChips = namedChips(two.container)
    expect(twoChips.map((c) => c.textContent)).toEqual(['@a', '@b'])
    const overflow = screen.getByText('+3')

    for (const chip of twoChips) {
      expect(chip.className).toMatch(/\bmin-w-\[2\.75rem\]/)
      expect(chip.className).toMatch(/\btruncate\b/)
      expect(chip.className).not.toMatch(/\bshrink-0\b/)
    }
    expect(overflow.className).toMatch(/\bshrink-0\b/)
    expect(overflow.className).toMatch(/\brelative\b/)

    // No wrapper: every chip and "+N" are direct children of the container,
    // in order, with nothing else between them.
    const children = Array.from(two.container.children)
    expect(children).toEqual([...twoChips, overflow])
  })

  // R4.4 — the chip's shrink factor is 100000, not 100: jsdom cannot measure
  // a sub-pixel ellipsis, so this pins the literal class only; M-25 (browser
  // measurement) proves it keeps the primary date whole until the chip is at
  // its 44px floor.
  it('chipShrinkFactorKeepsTheDateWholeUntilTheFloor', () => {
    const five = [
      ctx('1', '@a'),
      ctx('2', '@b'),
      ctx('3', '@c'),
      ctx('4', '@d'),
      ctx('5', '@e'),
    ]
    const { container } = render(<ContextChips contexts={five} max={2} />)
    for (const chip of namedChips(container)) {
      expect(chip.className).toMatch(/\bshrink-\[100000\]/)
      expect(chip.className).not.toContain('shrink-[100] ')
    }
  })
})
