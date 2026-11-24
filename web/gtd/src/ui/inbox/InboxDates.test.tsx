// M5 §9.7 — deferred inbox items drop out of the count, out of "Process inbox"
// and out of the clarify queue, but stay visible in the "Deferred (N)" group.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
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

// M12 §3.5/§4.14 — the Inbox's Deferred group reads the same "From <date>"
// label as the rows, through the shared dateLabel helper.
describe('Inbox — M12 deferred label', () => {
  it('inboxDeferredGroupReadsFromAndTheHouseDate', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15

    await seedItem({ id: 'now', title: 'process me', status: 'inbox', created_at: ts(1) })
    await seedItem({ id: 'a', title: 'a item', status: 'inbox', defer_date: '2026-06-20', created_at: ts(2) })
    await seedItem({ id: 'b', title: 'b item', status: 'inbox', defer_date: '2027-09-20', created_at: ts(3) })

    render(<Inbox />)
    const group = await screen.findByText('Deferred (2)')
    await userEvent.click(group)

    const aRow = (await screen.findByText('a item')).closest('li')!
    expect(within(aRow).getByText('From Sat 20 Jun')).toBeInTheDocument()
    const bRow = screen.getByText('b item').closest('li')!
    const bBadge = within(bRow).getByText('From Mon 20 Sep')
    expect(bBadge).toBeInTheDocument()
    expect(bBadge.className).toBe('rounded bg-blue-100 px-1 text-xs text-blue-800')

    const groupEl = group.closest('details')!
    expect(groupEl.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(groupEl.textContent).not.toContain('Deferred until')

    vi.useRealTimers()
  })
})
