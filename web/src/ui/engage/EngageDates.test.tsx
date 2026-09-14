// M5 §9.7 / M10 §8.5 — Engage: the scheduled tab, the date badges, the
// past-occurrence sort (which replaced the overdue sort/count), the inline
// date editor's When control, and the deferred row that reappears when the
// local day rolls over.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

  // Replaces engageBadgesOverdueDueTodayAndOccurrenceTime (M5): the overdue /
  // due-today badges are gone (M10, §3.9) and nothing replaces them. A past
  // one-off sorts to the top instead, and the occurrence chip still renders
  // date-only at midnight and with the time otherwise.
  it('engagePastOccurrenceSortsFirstAndRendersOccurrenceTime', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0, 0)) // local 2026-06-15

    await seedItem({ id: 'o1', title: 'late one', status: 'next_action', occurrence_date: '2026-06-10T00:00' })
    await seedItem({ id: 'o2', title: 'late two', status: 'next_action', occurrence_date: '2026-06-14T00:00' })
    await seedItem({ id: 'plain', title: 'no date', status: 'next_action', created_at: ts(1) })
    // Today's own date — a future occurrence would now be in Scheduled, not
    // Next (M12).
    await seedItem({ id: 'occ0', title: 'occ midnight', status: 'next_action', occurrence_date: '2026-06-15T00:00', created_at: ts(2) })
    await seedItem({ id: 'occ14', title: 'occ afternoon', status: 'next_action', occurrence_date: '2026-06-15T14:00', created_at: ts(3) })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('late one')

    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('late one') // occurrence 06-10, sorts first
    expect(rows[1]).toHaveTextContent('late two') // occurrence 06-14
    expect(rows[2]).toHaveTextContent('occ midnight') // occurrence 06-15 00:00
    expect(rows[3]).toHaveTextContent('occ afternoon') // occurrence 06-15 14:00
    expect(rows[4]).toHaveTextContent('no date')

    const occ0Row = screen.getByText('occ midnight').closest('li')!
    expect(within(occ0Row).getByText(/15 Jun$/)).toBeInTheDocument()
    const occ14Row = screen.getByText('occ afternoon').closest('li')!
    expect(within(occ14Row).getByText(/15 Jun, 2pm$/)).toBeInTheDocument()
  })

  it('engageHeaderShowsNoOverdueCount', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0, 0)) // local 2026-06-15

    await seedItem({ id: 'o1', title: 'late one', status: 'next_action', occurrence_date: '2026-06-10T00:00' })
    await seedItem({ id: 'o2', title: 'late two', status: 'next_action', occurrence_date: '2026-06-14T00:00' })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('late one')

    expect(screen.queryByText(/overdue/i)).toBeNull()
  })

  it('engageInlineEditorHasNoDueField', async () => {
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('plain')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: 'When mode' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Due')).toBeNull()
  })

  it('engageInlineEditorSetsAOneOff', async () => {
    await seedItem({ id: 'x', title: 'dentist', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('dentist')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for dentist/i }))
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    const dateInput = screen.getByLabelText('On date')
    fireEvent.change(dateInput, { target: { value: '2026-03-09' } })
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    const timeInput = screen.getByLabelText('On time')
    fireEvent.change(timeInput, { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.occurrence_date).toBe('2026-03-09T14:00'),
    )
    const row = await db.items.get('x')
    expect(row!.rrule).toBeNull()
    // one coalesced outbox entry for the two writes (setItemDates, setWhen)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    await screen.findByText('On Mon 9 Mar, 2pm')
  })

  it('engageInlineEditorClearsAOneOff', async () => {
    await seedItem({
      id: 'x',
      title: 'dentist',
      status: 'next_action',
      occurrence_date: '2026-03-09T14:00',
    })
    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('dentist')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for dentist/i }))
    await userEvent.click(screen.getByRole('tab', { name: 'No date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.occurrence_date).toBeNull(),
    )
    expect((await db.items.get('x'))!.rrule).toBeNull()
    await screen.findByText('dentist') // still in next
  })

  it('anUntouchedPanelDoesNotClearAnExistingSchedule', async () => {
    await seedItem({
      id: 'x',
      title: 'weekly report',
      status: 'next_action',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
      occurrence_date: '2026-03-09T14:00',
    })
    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('weekly report')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for weekly report/i }))
    // change ONLY the defer date
    const before = await db.items.get('x')
    const deferInput = screen.getByLabelText('Defer until')
    fireEvent.change(deferInput, { target: { value: '2026-03-08' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2026-03-08'),
    )
    const row = await db.items.get('x')
    expect(row!.rrule).toBe(before!.rrule)
    expect(row!.occurrence_date).toBe(before!.occurrence_date)
  })

  it('anUntouchedPanelDoesNotClearAOneOff', async () => {
    // The recurring-row version above round-trips faithfully even under a
    // WhenFields regression that seeded a `once` value into mode 'none' —
    // buildRule('none') and the repeat branches would still reconstruct the
    // same rrule/occurrence_date pair on mount. A one-off (no rrule) is the
    // one shape that regression actually breaks: seeded as mode 'none' it
    // would emit { kind: 'none' } on mount, "changed" would be true even
    // though the user touched nothing, and Save would clear the schedule.
    await seedItem({
      id: 'x',
      title: 'dentist',
      status: 'next_action',
      occurrence_date: '2026-03-09T14:00',
    })
    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('dentist')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for dentist/i }))
    // change ONLY the defer date
    const deferInput = screen.getByLabelText('Defer until')
    fireEvent.change(deferInput, { target: { value: '2026-03-08' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2026-03-08'),
    )
    const row = await db.items.get('x')
    expect(row!.occurrence_date).toBe('2026-03-09T14:00')
    expect(row!.rrule).toBeNull()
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
