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

    // Not a test of the default view: ask for Next explicitly (1.6.1).
    renderAppAt('/engage?list=next')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByText('plain action')
    expect(screen.queryByText('deferred action')).toBeNull()

    await userEvent.click(await screen.findByRole('tab', { name: 'Scheduled' }))
    await screen.findByText('deferred action')
    expect(screen.getByText('From Thu 1 Jan')).toBeInTheDocument()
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

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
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

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('late one')

    expect(screen.queryByText(/overdue/i)).toBeNull()
  })

  it('engageInlineEditorHasNoDueField', async () => {
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: 'When mode' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Due')).toBeNull()
  })

  it('engageInlineEditorSetsAOneOff', async () => {
    await seedItem({ id: 'x', title: 'dentist', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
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
    // one write (setWhen); the untouched defer is no longer written (M12)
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
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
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
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('weekly report')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for weekly report/i }))
    // change ONLY the defer date
    const before = await db.items.get('x')
    const deferInput = screen.getByLabelText('Defer until')
    fireEvent.change(deferInput, { target: { value: '2099-03-08' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2099-03-08'),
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
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('dentist')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for dentist/i }))
    // change ONLY the defer date
    const deferInput = screen.getByLabelText('Defer until')
    fireEvent.change(deferInput, { target: { value: '2099-03-08' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2099-03-08'),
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

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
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

const HEADING_CLASS =
  'sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold'

// ===========================================================================
// M12 §3.1 — the task's name on top of the Engage dates panel
// ===========================================================================

describe('Engage — M12 the task name is on top', () => {
  // C16 — engageDatesPanelShowsTheTaskNameOnTop
  it('engageDatesPanelShowsTheTaskNameOnTop', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('Email Alex')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for email alex/i }))
    const panel = await screen.findByLabelText('Edit dates')
    const heading = panel.firstElementChild as HTMLElement
    expect(heading.tagName).toBe('H2')
    expect(heading.textContent).toBe('Email Alex')
    expect(heading.className).toBe(HEADING_CLASS)
  })

  // C18 — taskHeadingClampsALongTitle (the row-present integration case)
  it('taskHeadingClampsALongTitle', async () => {
    const long = 'x'.repeat(500)
    await seedItem({ id: 'x', title: long, status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    const rowTitleSpan = await screen.findByTitle(long)

    await userEvent.click(within(rowTitleSpan.closest('li')!).getByRole('button', { name: /edit dates for/i }))
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading.textContent).toBe(long)
    expect(heading.className).toContain('line-clamp-2')
    expect(heading.className).toContain('break-words')
    expect(heading.className).not.toMatch(/\btruncate\b/)
    expect(heading).not.toHaveAttribute('title')
    // Exactly one element carries the title attribute — the row's own span.
    expect(screen.getAllByTitle(long)).toHaveLength(1)
  })

  // C19 — taskHeadingFollowsAPulledTitle
  it('taskHeadingFollowsAPulledTitle', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('Email Alex')

    await userEvent.click(screen.getByRole('button', { name: /edit dates for email alex/i }))
    const deferInput = screen.getByLabelText<HTMLInputElement>('Defer until')
    fireEvent.change(deferInput, { target: { value: '2099-01-01' } })

    await db.items.update('x', { title: 'pulled' })

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('pulled'),
    )
    expect(deferInput.value).toBe('2099-01-01')
  })
})

// ===========================================================================
// M12 §3.2 — defer picks start tomorrow (the dates panel)
// ===========================================================================

describe('Engage — M12 defer picks start tomorrow', () => {
  // C4 — nextMondayChipSavesNextMondayFromTheDatesPanel
  it('nextMondayChipSavesNextMondayFromTheDatesPanel', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 17, 10, 0)) // Wed 2026-06-17
    await seedItem({ id: 'x', title: 'plan trip', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plan trip')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plan trip/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Next Monday' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2026-06-22'),
    )
    await waitFor(() => expect(screen.queryByText('plan trip')).toBeNull())
  })

  // C5 — aTypedTodayDeferIsRejectedAndWritesNothing
  it('aTypedTodayDeferIsRejectedAndWritesNothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })
    const before = await db.items.get('x')

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))

    const deferInput = screen.getByLabelText('Defer until')
    const txSpy = vi.spyOn(db, 'transaction')

    fireEvent.change(deferInput, { target: { value: '2026-06-15' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Defer to tomorrow or later.',
    )
    expect(deferInput).toHaveValue('2026-06-15')

    fireEvent.change(deferInput, { target: { value: '2026-06-14' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Defer to tomorrow or later.',
    )
    expect(deferInput).toHaveValue('2026-06-14')

    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
    expect(await db.items.get('x')).toEqual(before)
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
  })

  // C8 — theDeferAlertClearsWhenTheFieldChanges (continues C5's setup)
  it('theDeferAlertClearsWhenTheFieldChanges', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))

    const deferInput = screen.getByLabelText('Defer until')
    fireEvent.change(deferInput, { target: { value: '2026-06-15' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('alert')

    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    expect(screen.queryByRole('alert')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2026-06-16'),
    )
    expect(screen.queryByLabelText('Defer until')).toBeNull()
  })

  // C9 — aLegacyPastDeferSurvivesAnUntouchedDatesPanel
  it('aLegacyPastDeferSurvivesAnUntouchedDatesPanel', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    // A past defer means NOT deferred (isDeferred is strict), so this row is
    // a plain member of Next.
    await seedItem({ id: 'x', title: 'plain', status: 'next_action', defer_date: '2026-06-01' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))

    const deferInput = screen.getByLabelText<HTMLInputElement>('Defer until')
    expect(deferInput.value).toBe('2026-06-01')

    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    const onDateInput = screen.getByLabelText('On date')
    fireEvent.change(onDateInput, { target: { value: '2026-06-20' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.occurrence_date).toBe('2026-06-20T00:00'),
    )
    expect((await db.items.get('x'))!.defer_date).toBe('2026-06-01')
    expect(screen.queryAllByRole('alert')).toHaveLength(0)
  })

  // C10 — clearingALegacyPastDeferStillWorks
  it('clearingALegacyPastDeferStillWorks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    await seedItem({ id: 'x', title: 'plain', status: 'next_action', defer_date: '2026-06-01' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.defer_date).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // C11 — anUntouchedDatesPanelSaveWritesNothing
  it('anUntouchedDatesPanelSaveWritesNothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    await seedItem({
      id: 'x',
      title: 'plain',
      status: 'next_action',
      defer_date: '2026-06-01',
      occurrence_date: '2026-06-20T09:00',
    })
    const before = await db.items.get('x')

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
    expect(await db.items.get('x')).toEqual(before)
    expect(screen.queryByLabelText('Defer until')).toBeNull()
  })

  // C12 — aDeferPickedBeforeMidnightIsRejectedAfterIt
  it('aDeferPickedBeforeMidnightIsRejectedAfterIt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 21, 23, 59, 0)) // Sun 2026-06-21 23:59
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: /edit dates for plain/i }))
    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    expect(screen.getByLabelText('Defer until')).toHaveValue('2026-06-22')

    vi.setSystemTime(new Date(2026, 5, 22, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Tomorrow' })).toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Defer until')).toHaveAttribute('min', '2026-06-23')
    await screen.findByRole('button', { name: 'Next Monday' })

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Defer to tomorrow or later.',
    )
    expect((await db.items.get('x'))!.defer_date).toBeNull()
  })
})

// ===========================================================================
// M12 — Scheduled first, one tab per task, and the who / defer label
// ===========================================================================

describe('Engage — M12 Scheduled and one tab per task', () => {
  // C25 — aDatedRowMovesFromScheduledToNextAtMidnight
  it('aDatedRowMovesFromScheduledToNextAtMidnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 21, 23, 55, 0)) // Sun 2026-06-21 23:55

    await seedItem({
      id: 'one-off',
      title: 'trash day',
      status: 'next_action',
      occurrence_date: '2026-06-22T09:00',
    })
    await seedItem({ id: 'u', title: 'undated one', status: 'next_action', created_at: ts(1) })
    const before = await db.items.get('one-off')
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>

    // Not a test of the default view: ask for Next explicitly (1.6.1).
    renderAppAt('/engage?list=next')
    await screen.findByText('undated one')
    expect(screen.queryByText('trash day')).toBeNull()

    await userEvent.click(screen.getByRole('tab', { name: 'Scheduled' }))
    await screen.findByText('trash day')

    // cross local midnight, then fire useToday's visibilitychange trigger
    vi.setSystemTime(new Date(2026, 5, 22, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() => expect(screen.getByText('Nothing matches. Loosen a filter.')).toBeInTheDocument())

    await userEvent.click(screen.getByRole('tab', { name: 'Next' }))
    await screen.findByText('trash day')
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('trash day')
    expect(rows[1]).toHaveTextContent('undated one')

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('one-off'))!.updated_at).toBe(before!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // C26 — aDatedWaitingRowStaysInWaitingASnoozedOneIsInScheduled
  it('aDatedWaitingRowStaysInWaitingASnoozedOneIsInScheduled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15

    await seedItem({
      id: 'A',
      title: 'awaiting parts',
      status: 'waiting_for',
      delegated_to: 'Alex',
      occurrence_date: '2026-06-16T00:00',
    })
    await seedItem({
      id: 'C',
      title: 'weekly review',
      status: 'waiting_for',
      delegated_to: 'Cam',
      occurrence_date: '2026-06-22T00:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'C',
    })
    await seedItem({
      id: 'B',
      title: 'ping the vendor',
      status: 'waiting_for',
      delegated_to: 'Bea',
      defer_date: '2026-06-20',
    })

    renderAppAt('/engage?list=waiting')
    await screen.findByText('awaiting parts')
    await screen.findByText('weekly review')
    expect(screen.queryByText('ping the vendor')).toBeNull()

    const aRow = screen.getByText('awaiting parts').closest('li')!
    expect(within(aRow).getByText('On Tue 16 Jun')).toBeInTheDocument()
    const cRow = screen.getByText('weekly review').closest('li')!
    expect(within(cRow).getByRole('img')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Scheduled' }))
    await screen.findByText('ping the vendor')
    expect(screen.queryByText('awaiting parts')).toBeNull()
    expect(screen.queryByText('weekly review')).toBeNull()
    const bRow = screen.getByText('ping the vendor').closest('li')!
    expect(within(bRow).getByText('From Sat 20 Jun')).toBeInTheDocument()
    const bTitleLine = (await within(bRow).findByTitle('ping the vendor')).parentElement!
      .parentElement as HTMLElement
    expect(bTitleLine.lastElementChild!.textContent).toBe('Waiting for Bea')
  })

  // C29 — deferringAWaitingRowSnoozesItIntoScheduled
  it('deferringAWaitingRowSnoozesItIntoScheduled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15

    await seedItem({
      id: 'w',
      title: 'wait on Alex',
      status: 'waiting_for',
      delegated_to: 'Alex',
    })

    renderAppAt('/engage?list=waiting')
    await screen.findByText('wait on Alex')

    await userEvent.click(screen.getByRole('button', { name: 'Edit dates for wait on Alex' }))
    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('w'))!.defer_date).toBe('2026-06-16'),
    )
    await waitFor(() => expect(screen.queryByText('wait on Alex')).toBeNull())

    await userEvent.click(screen.getByRole('tab', { name: 'Scheduled' }))
    const row = (await screen.findByText('wait on Alex')).closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    const titleLine = (await within(row).findByTitle('wait on Alex')).parentElement!
      .parentElement as HTMLElement
    expect(titleLine.lastElementChild!.textContent).toBe('Waiting for Alex')
  })

  // C30 — aSnoozedWaitingRowReturnsToWaitingOnItsDeferDay
  it('aSnoozedWaitingRowReturnsToWaitingOnItsDeferDay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 23, 55, 0)) // Mon 2026-06-15 23:55

    await seedItem({
      id: 'w',
      title: 'wait on Alex',
      status: 'waiting_for',
      delegated_to: 'Alex',
      defer_date: '2026-06-16',
      occurrence_date: '2026-06-30T00:00',
    })
    const before = await db.items.get('w')
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>

    renderAppAt('/engage?list=scheduled')
    await screen.findByText('wait on Alex')

    vi.setSystemTime(new Date(2026, 5, 16, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() =>
      expect(screen.getByText('Nothing matches. Loosen a filter.')).toBeInTheDocument(),
    )

    await userEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    const row = (await screen.findByText('wait on Alex')).closest('li')!
    expect(within(row).getByText('On Tue 30 Jun')).toBeInTheDocument()

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('w'))!.updated_at).toBe(before!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
