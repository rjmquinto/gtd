// M5 §9.7 — deferred inbox items drop out of the count, out of "Process inbox"
// and out of the clarify queue, but stay visible in the "Deferred (N)" group.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Inbox } from './Inbox'
import { Clarify } from '../clarify/Clarify'
import { seedItem, ts } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

describe('Inbox / Clarify — deferred items', () => {
  it('inboxAndClarifySkipDeferredItems', async () => {
    await seedItem({ id: 'now', title: 'process me', status: 'inbox', created_at: ts(1) })
    await seedItem({ id: 'd1', title: 'later one', status: 'inbox', defer_date: '2099-01-01', created_at: ts(2) })
    await seedItem({ id: 'd2', title: 'later two', status: 'inbox', defer_date: '2099-02-01', created_at: ts(3) })
    await seedItem({ id: 'd3', title: 'later three', status: 'inbox', defer_date: '2099-03-01', created_at: ts(4) })

    const inbox = render(<Inbox />)
    await screen.findByText('1 unprocessed item')

    const group = await screen.findByText('Deferred (3)')
    await userEvent.click(group)
    expect(screen.getByText('later one')).toBeInTheDocument()
    expect(screen.getByText('later two')).toBeInTheDocument()
    expect(screen.getByText('later three')).toBeInTheDocument()
    // deferred items are not the main list
    expect(screen.getByRole('button', { name: 'Process inbox' })).toBeEnabled()
    inbox.unmount()

    render(<Clarify />)
    // Clarify's L1 title is a live field, not text content.
    await screen.findByDisplayValue('process me')
    expect(screen.queryByText('later one')).toBeNull()
    expect(screen.queryByText('later two')).toBeNull()
    expect(screen.queryByText('later three')).toBeNull()
  })
})
