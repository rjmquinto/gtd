// M5 §9.7 — Engage: the scheduled tab, the date badges, the overdue sort/count,
// and the deferred row that reappears when the local day rolls over.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { readRoute } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedItem, ts } from '../../test/seed'
import type { BootState } from '../../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.useRealTimers()
})

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

describe('Engage — M5 dates', () => {
  it('engageDeferredItemAbsentFromNextPresentInScheduled', async () => {
    await seedItem({
      id: 'd',
      title: 'deferred action',
      status: 'next_action',
      defer_date: '2099-01-01',
    })
    await seedItem({ id: 'n', title: 'plain action', status: 'next_action' })

    renderAppAt('/engage')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByText('plain action')
    expect(screen.queryByText('deferred action')).toBeNull()

    await userEvent.click(await screen.findByRole('tab', { name: 'Scheduled' }))
    await screen.findByText('deferred action')
    expect(screen.getByText('Deferred until 2099-01-01')).toBeInTheDocument()
    expect(screen.queryByText('plain action')).toBeNull()
  })

  it('engageScheduledTabListsTickler', async () => {
    await seedItem({
      id: 'd',
      title: 'tickler item',
      status: 'next_action',
      defer_date: '2099-06-01',
    })

    renderAppAt('/engage')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await userEvent.click(await screen.findByRole('tab', { name: 'Scheduled' }))
    await waitFor(() =>
      expect(window.location.search).toBe('?list=scheduled'),
    )
    await screen.findByText('tickler item')

    // reload at that URL — the tab survives the round trip
    renderAppAt('/engage?list=scheduled')
    expect(
      (await screen.findAllByRole('tab', { name: 'Scheduled' }))[0],
    ).toHaveAttribute('aria-selected', 'true')
  })

  it('engageBadgesOverdueDueTodayAndOccurrenceTime', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0, 0)) // local 2026-06-15

    await seedItem({ id: 'o1', title: 'late one', status: 'next_action', due_date: '2026-06-10' })
    await seedItem({ id: 'o2', title: 'late two', status: 'next_action', due_date: '2026-06-14' })
    await seedItem({ id: 'tod', title: 'today one', status: 'next_action', due_date: '2026-06-15' })
    await seedItem({ id: 'plain', title: 'no date', status: 'next_action', created_at: ts(1) })
    await seedItem({ id: 'occ0', title: 'occ midnight', status: 'next_action', occurrence_date: '2026-06-20T00:00', created_at: ts(2) })
    await seedItem({ id: 'occ14', title: 'occ afternoon', status: 'next_action', occurrence_date: '2026-06-20T14:00', created_at: ts(3) })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('late one')
    await screen.findByText('2 overdue')

    expect(screen.getAllByText(/^Overdue · due/)).toHaveLength(2)
    expect(screen.getByText('Due today')).toBeInTheDocument()

    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('late one') // due 06-10, sorts first
    expect(rows[1]).toHaveTextContent('late two') // due 06-14

    const occ0Row = screen.getByText('occ midnight').closest('li')!
    expect(within(occ0Row).getByText(/20 Jun$/)).toBeInTheDocument()
    const occ14Row = screen.getByText('occ afternoon').closest('li')!
    expect(within(occ14Row).getByText(/20 Jun, 2pm$/)).toBeInTheDocument()
  })

  it('engageDeferredRowAppearsAfterMidnight', async () => {
    // Fake only Date, so useToday()'s real re-read paths still run. Crossing
    // local midnight and firing useToday's visibility trigger must surface the
    // row with ZERO writes and ZERO fetches — no job, nothing syncs.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 23, 55, 0)) // local 2026-06-15

    await seedItem({
      id: 'x',
      title: 'wakes tomorrow',
      status: 'next_action',
      defer_date: '2026-06-16',
    })
    const before = await db.items.get('x')
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Engage' })).toBeInTheDocument(),
    )
    expect(screen.queryByText('wakes tomorrow')).toBeNull()

    // cross local midnight, then fire useToday's visibilitychange trigger
    vi.setSystemTime(new Date(2026, 5, 16, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))

    // the row surfaces from the today bump alone — no write, no fetch
    await screen.findByText('wakes tomorrow')
    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('x'))!.updated_at).toBe(before!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
