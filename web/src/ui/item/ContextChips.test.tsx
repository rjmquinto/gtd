// M11 §4.5/§7.7 — ContextChips: the inert, capped, sorted chip strip shared by
// Engage and project rows.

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

describe('ContextChips', () => {
  it('chipsAreSortedByNameThenId', () => {
    // Full sort order is @a (id "a1", lower), @a (id "z9"), @b — name first,
    // id as the tiebreak. Capped at two: both @a's show, @b is the overflow —
    // proving the sort put both @a's ahead of @b regardless of insertion order.
    const contexts = [ctx('b', '@b'), ctx('z9', '@a'), ctx('a1', '@a')]
    const { container } = render(<ContextChips contexts={contexts} />)
    const shown = Array.from(container.querySelectorAll('span')).filter(
      (s) => !s.classList.contains('sr-only') && s.textContent?.startsWith('@'),
    )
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
    const { container, rerender } = render(<ContextChips contexts={contexts} />)
    const chipSpans = Array.from(container.querySelectorAll('span')).filter(
      (s) => !s.classList.contains('sr-only') && s.textContent?.startsWith('@'),
    )
    expect(chipSpans).toHaveLength(2)
    expect(chipSpans.map((s) => s.textContent)).toEqual(['@a', '@b'])

    const overflow = screen.getByText('+3')
    expect(overflow.querySelector('.sr-only')!.textContent).toBe(
      ' and 3 more: @c, @d, @e',
    )

    rerender(<ContextChips contexts={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('chipsAreInertSpans', () => {
    const contexts = [ctx('1', '@a'), ctx('2', '@b'), ctx('3', '@c')]
    const { container } = render(<ContextChips contexts={contexts} />)
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('[role]')).toBeNull()
    expect(container.querySelector('[tabindex]')).toBeNull()
    expect(contextChipsSource).not.toMatch(/\bon[A-Z]\w*=/)
  })
})
