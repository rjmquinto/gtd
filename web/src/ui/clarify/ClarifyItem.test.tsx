import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ClarifyItem } from './ClarifyItem'

describe('ClarifyItem (M26)', () => {
  it('clarifyReferenceHintSaysSendToNotes', () => {
    render(<ClarifyItem level="l1" canUndo={false} onVerb={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Reference' })
    expect(btn).toHaveAccessibleDescription('Send to notes')
    expect(btn).toHaveTextContent('ReferenceSend to notes')
    // No other verb grew a hint.
    expect(screen.getByRole('button', { name: 'Someday' })).not.toHaveAttribute('aria-describedby')
  })
})
