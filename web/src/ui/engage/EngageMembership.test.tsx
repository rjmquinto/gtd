// M14 §7.3 — the new Engage membership model on screen: a dated row is
// always in Scheduled, a future defer greys a Next row instead of hiding it,
// waiting always wins, and a chore (a completion-anchored repeat) lives in
// Next while a schedule repeat lives in Scheduled. Every case pins the clock
// at Mon 2026-06-15 10:00 (idiom 3): TODAY = 2026-06-15, Y = 2026-06-14,
// T = 2026-06-16, F = 2026-07-15.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import {
  editorClosed,
  openEditor,
  renderEngage,
  showList,
  tabOf as tabOfRoute,
} from '../../test/engageHarness'
import { db } from '../../db/schema'
import { applyPage } from '../../db/applyRemote'
import { signIn, wireItem } from '../../test/helpers'
import { seedItem, settle, ts } from '../../test/seed'
import type { EngageFilters, EngageList } from '../../routes'

const TODAY = '2026-06-15' // Mon
const T = '2026-06-16' // Tue
const Y = '2026-06-14' // Sun
const F = '2026-07-15' // Wed

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  await signIn()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

function filters(list: EngageList): EngageFilters {
  return { list, contextIds: [], untagged: false }
}

async function openMenu(title: string) {
  const row = screen.getByRole('checkbox', { name: `Complete ${title}` }).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: `Actions for ${title}` }))
  return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
}

// M18: dates are edited in the full-screen editor, opened from the row title
// (no longer the `⋯` menu's Dates entry). Cases that use it render through the
// harness and read the landing tab with the harness's tabOf.
async function openDates(title: string) {
  await openEditor(title)
}

// tabOf — idiom 2: assert the tab a row landed in by switching the SAME
// render's filters across all four tabs, not merely that it left one.
async function tabOf(view: ReturnType<typeof render>, title: string): Promise<EngageList | null> {
  for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
    view.rerender(<Engage filters={filters(list)} />)
    await settle()
    if (screen.queryByTitle(title)) return list
  }
  return null
}

// ===========================================================================
// C1-C4 — a future defer greys and demotes a Next row; it is never Scheduled
// ===========================================================================

describe('EngageMembership — C1-C4 the future defer greys and demotes', () => {
  async function seedFixture() {
    await seedItem({ id: 'now', title: 'now', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'later',
      title: 'later',
      status: 'next_action',
      defer_date: T,
      created_at: ts(2),
    })
    await seedItem({ id: 'alsoNow', title: 'alsoNow', status: 'next_action', created_at: ts(3) })
  }

  it('aFutureDeferredRowIsListedInNextGreyedAndLast', async () => {
    await seedFixture()
    render(<Engage filters={filters('next')} />)
    await screen.findByText('now')
    await screen.findByText('later')
    await screen.findByText('alsoNow')

    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('now')).toBeInTheDocument()
    expect(within(rows[1]).getByTitle('alsoNow')).toBeInTheDocument()
    expect(within(rows[2]).getByTitle('later')).toBeInTheDocument()

    expect(screen.getByTitle('later').className).toContain('text-gray-500')
    expect(screen.getByTitle('now').className).not.toContain('text-gray-500')
    expect(screen.getByTitle('alsoNow').className).not.toContain('text-gray-500')

    const laterRow = screen.getByTitle('later').closest('li')!
    expect(within(laterRow).getByText('From Tue 16 Jun')).toBeInTheDocument()
  })

  it('aDeferOfTodayOrEarlierIsNeitherGreyedNorDemoted', async () => {
    await seedItem({ id: 'u', title: 'u', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'dToday',
      title: 'dToday',
      status: 'next_action',
      defer_date: TODAY,
      created_at: ts(2),
    })
    await seedItem({
      id: 'dPast',
      title: 'dPast',
      status: 'next_action',
      defer_date: Y,
      created_at: ts(3),
    })

    render(<Engage filters={filters('next')} />)
    await screen.findByText('u')
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('u')).toBeInTheDocument()
    expect(within(rows[1]).getByTitle('dToday')).toBeInTheDocument()
    expect(within(rows[2]).getByTitle('dPast')).toBeInTheDocument()

    for (const title of ['u', 'dToday', 'dPast']) {
      expect(screen.getByTitle(title).className).not.toContain('text-gray-500')
    }
    expect(screen.queryByText(/^From /)).toBeNull()
  })

  it('theGreyAndTheOrderClearAtMidnightWithNoWrite', async () => {
    vi.setSystemTime(new Date(2026, 5, 15, 23, 55, 0))
    await seedItem({ id: 'u', title: 'u', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'later',
      title: 'later',
      status: 'next_action',
      defer_date: T,
      created_at: ts(2),
    })
    const before = await db.items.get('later')

    render(<Engage filters={filters('next')} />)
    await screen.findByText('u')
    await screen.findByText('later')
    expect(screen.getByTitle('later').className).toContain('text-gray-500')
    let rows = screen.getAllByRole('listitem')
    expect(within(rows[rows.length - 1]).getByTitle('later')).toBeInTheDocument()

    vi.setSystemTime(new Date(2026, 5, 16, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() => {
      expect(screen.getByTitle('later').className).not.toContain('text-gray-500')
    })
    rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('u')).toBeInTheDocument()
    expect(within(rows[1]).getByTitle('later')).toBeInTheDocument()

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('later'))!.updated_at).toBe(before!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aDeferredRowIsNeverInScheduled', async () => {
    await seedFixture()
    render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('Nothing matches. Loosen a filter.')
    expect(screen.getByRole('button', { name: 'Clear all filters' })).toBeInTheDocument()
  })
})

// ===========================================================================
// C5-C7 — Scheduled holds every dated row, missed work first
// ===========================================================================

describe('EngageMembership — C5-C7 Scheduled holds every dated row', () => {
  async function seedC5() {
    await seedItem({
      id: 'past',
      title: 'past',
      status: 'next_action',
      occurrence_date: `${Y}T09:00`,
      created_at: ts(1),
    })
    await seedItem({
      id: 'todayEarly',
      title: 'todayEarly',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      created_at: ts(2),
    })
    await seedItem({
      id: 'todayLate',
      title: 'todayLate',
      status: 'next_action',
      occurrence_date: `${TODAY}T14:00`,
      created_at: ts(3),
    })
    await seedItem({
      id: 'soon',
      title: 'soon',
      status: 'next_action',
      occurrence_date: `${T}T09:00`,
      created_at: ts(4),
    })
    await seedItem({ id: 'u', title: 'u', status: 'next_action', created_at: ts(5) })
  }

  it('everyDatedRowIsInScheduledIncludingTodaysAndYesterdays', async () => {
    await seedC5()
    const scheduledView = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('past')
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(4)
    expect(within(rows[0]).getByTitle('past')).toBeInTheDocument()
    expect(within(rows[1]).getByTitle('todayEarly')).toBeInTheDocument()
    expect(within(rows[2]).getByTitle('todayLate')).toBeInTheDocument()
    expect(within(rows[3]).getByTitle('soon')).toBeInTheDocument()

    const todayLateRow = screen.getByTitle('todayLate').closest('li')!
    expect(within(todayLateRow).getByText('On Mon 15 Jun, 2pm')).toBeInTheDocument()
    scheduledView.unmount()

    render(<Engage filters={filters('next')} />)
    await screen.findByText('u')
    expect(screen.queryByTitle('past')).toBeNull()
  })

  it('missedWorkIsAtTheTopOfScheduledWithNoOverdueStyling', async () => {
    await seedC5()
    render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('past')

    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('past')).toBeInTheDocument()
    expect(screen.queryByText(/\boverdue\b|\bdue\b|\blate\b/i)).toBeNull()

    const pastBadge = within(screen.getByTitle('past').closest('li')!).getByText(/^On /)
    const soonBadge = within(screen.getByTitle('soon').closest('li')!).getByText(/^On /)
    expect(pastBadge.className).toBe(soonBadge.className)
  })

  it('aDatedRowDoesNotLeaveScheduledAtMidnight', async () => {
    vi.setSystemTime(new Date(2026, 5, 15, 23, 55, 0))
    await seedItem({ id: 'x', title: 'x', status: 'next_action', occurrence_date: `${T}T09:00` })
    const before = await db.items.get('x')

    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('x')

    vi.setSystemTime(new Date(2026, 5, 16, 0, 0, 30))
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() => {
      expect(screen.getByTitle('x')).toBeInTheDocument()
    })
    expect(await tabOf(view, 'x')).toBe('scheduled')

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('x'))!.updated_at).toBe(before!.updated_at)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// C8-C9 — waiting always wins
// ===========================================================================

describe('EngageMembership — C8-C9 waiting always wins', () => {
  it('aWaitingRowWithAnyDatesStaysInWaiting', async () => {
    await seedItem({
      id: 'A',
      title: 'A',
      status: 'waiting_for',
      delegated_to: 'Alex',
      occurrence_date: `${T}T00:00`,
    })
    await seedItem({
      id: 'B',
      title: 'B',
      status: 'waiting_for',
      delegated_to: 'Bea',
      defer_date: '2026-06-20',
    })
    await seedItem({
      id: 'C',
      title: 'C',
      status: 'waiting_for',
      delegated_to: 'Cam',
      occurrence_date: '2026-06-22T00:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'C',
    })

    const waitingView = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('A')
    await screen.findByText('B')
    await screen.findByText('C')
    for (const title of ['A', 'B', 'C']) {
      const row = screen.getByTitle(title).closest('li')!
      expect(within(row).getByText(/Waiting for/)).toBeInTheDocument()
    }
    const bRow = screen.getByTitle('B').closest('li')!
    expect(within(bRow).getByText('From Sat 20 Jun')).toBeInTheDocument()
    waitingView.unmount()

    render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('Nothing matches. Loosen a filter.')
  })

  it('deferringAWaitingRowFromTheRowMenuKeepsItInWaiting', async () => {
    await seedItem({ id: 'w', title: 'w', status: 'waiting_for', delegated_to: 'Alex' })
    renderEngage(filters('waiting'))
    await screen.findByText('w')

    await openDates('w')
    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => {
      const row = screen.getByTitle('w').closest('li')!
      expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    })
    const titleSpan = screen.getByTitle('w')
    const titleLine = titleSpan.parentElement!.parentElement as HTMLElement
    expect(titleLine.lastElementChild!.textContent).toBe('Waiting for Alex')
    expect(await tabOfRoute('w')).toBe('waiting')
    expect((await db.items.get('w'))!.defer_date).toBe(T)
  })
})

// ===========================================================================
// C10-C13 — dating, clearing and pulling a row moves it between tabs
// ===========================================================================

describe('EngageMembership — C10-C13 dating, clearing and pulling', () => {
  it('datingATaskFromTheRowMenuMovesItFromNextToScheduled', async () => {
    await seedItem({ id: 'x', title: 'x', status: 'next_action' })
    renderEngage(filters('next'))
    await screen.findByText('x')

    await openDates('x')
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    const dateInput = screen.getByLabelText('On date')
    fireEvent.change(dateInput, { target: { value: T } })
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    const timeInput = screen.getByLabelText('On time')
    fireEvent.change(timeInput, { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => expect(screen.queryByTitle('x')).toBeNull())
    expect(await tabOfRoute('x')).toBe('scheduled')
    const row = screen.getByTitle('x').closest('li')!
    expect(within(row).getByText('On Tue 16 Jun, 2pm')).toBeInTheDocument()
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clearingTheDateReturnsARowToNext', async () => {
    await seedItem({ id: 'x', title: 'x', status: 'next_action', occurrence_date: `${T}T14:00` })
    renderEngage(filters('scheduled'))
    await screen.findByText('x')

    await openDates('x')
    await userEvent.click(screen.getByRole('tab', { name: 'No date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => expect(screen.queryByTitle('x')).toBeNull())
    expect(await tabOfRoute('x')).toBe('next')
    const titleSpan = screen.getByTitle('x')
    expect(titleSpan.className).not.toContain('text-gray-500')
    expect(titleSpan.closest('li')!.textContent).not.toMatch(/On |From /)
  })

  it('clearingTheDateOfADeferredRowReturnsItToNextGreyed', async () => {
    const seed = await seedItem({
      id: 'x',
      title: 'x',
      status: 'next_action',
      occurrence_date: `${T}T14:00`,
      defer_date: F,
    })
    renderEngage(filters('scheduled'))
    await screen.findByText('x')
    const rowBefore = screen.getByTitle('x').closest('li')!
    expect(within(rowBefore).getByText('On Tue 16 Jun, 2pm')).toBeInTheDocument()

    await openDates('x')
    await userEvent.click(screen.getByRole('tab', { name: 'No date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => expect(screen.queryByTitle('x')).toBeNull())
    expect(await tabOfRoute('x')).toBe('next')
    const titleSpan = screen.getByTitle('x')
    expect(titleSpan.className).toContain('text-gray-500')
    const row = titleSpan.closest('li')!
    expect(within(row).getByText('From Wed 15 Jul')).toBeInTheDocument()
    expect((await db.items.get('x'))!.defer_date).toBe(seed.defer_date)
  })

  it('aPullThatDatesARowMovesItBetweenTabsWithNoLocalWrite', async () => {
    const local = await seedItem({ id: 'x', title: 'x', status: 'next_action', created_at: ts(1) })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('x')

    const remote = wireItem({
      id: 'x',
      title: 'x',
      status: 'next_action',
      created_at: local.created_at,
      updated_at: ts(999),
      occurrence_date: `${T}T09:00`,
    })
    await applyPage([{ kind: 'item', row: remote }], 1)

    await waitFor(() => expect(screen.queryByTitle('x')).toBeNull())
    expect(await tabOf(view, 'x')).toBe('scheduled')
    expect(await db.outbox.count()).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// C14-C15 — the grey is not the only signal, and does not reach the controls
// ===========================================================================

describe('EngageMembership — C14-C15 the grey does not reach the controls', () => {
  async function seedGreyed() {
    await seedItem({ id: 'now', title: 'now', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'later',
      title: 'later',
      status: 'next_action',
      defer_date: T,
      created_at: ts(2),
    })
    await seedItem({ id: 'alsoNow', title: 'alsoNow', status: 'next_action', created_at: ts(3) })
  }

  it('theGreyIsNotTheOnlySignalAndDoesNotReachTheControls', async () => {
    await seedGreyed()
    render(<Engage filters={filters('next')} />)
    await screen.findByText('later')

    const row = screen.getByTitle('later').closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    const menuBtn = within(row).getByRole('button', { name: 'Actions for later' })
    expect(menuBtn.className).not.toContain('text-gray-500')
    const checkbox = within(row).getByRole('checkbox', { name: 'Complete later' })
    expect(checkbox).toBeEnabled()

    await userEvent.click(checkbox)
    await waitFor(async () => expect((await db.items.get('later'))!.status).toBe('done'))
    expect(await screen.findByRole('status')).toHaveTextContent('Completed “later”')
  })

  it('undoOfACompletionRestoresAGreyedRowToNextStillGreyed', async () => {
    await seedGreyed()
    render(<Engage filters={filters('next')} />)
    await screen.findByText('later')

    const checkbox = screen.getByRole('checkbox', { name: 'Complete later' })
    await userEvent.click(checkbox)
    await waitFor(async () => expect((await db.items.get('later'))!.status).toBe('done'))

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    await waitFor(() => {
      expect(screen.getByTitle('later').className).toContain('text-gray-500')
    })
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[rows.length - 1]).getByTitle('later')).toBeInTheDocument()
    const restored = await db.items.get('later')
    expect(restored!.status).toBe('next_action')
    expect(restored!.completed_at).toBeNull()
    expect(restored!.defer_date).toBe(T)
  })
})

// ===========================================================================
// C16 — the row menu verbs land where the new model says
// ===========================================================================

describe('EngageMembership — C16 the row menu verbs land where the new model says', () => {
  // (a) Next greyed (defer T) -> Waiting for... -> waiting
  it('theRowMenuVerbsLandWhereTheNewModelSays: nextGreyedWaitingForLandsOnWaiting', async () => {
    await seedItem({ id: 'a', title: 'rowA', status: 'next_action', defer_date: T })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('rowA')
    const menu = await openMenu('rowA')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('waiting_for'))
    expect(await tabOf(view, 'rowA')).toBe('waiting')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowA')).toBe('next')
  })

  // (b) Next greyed -> Someday -> someday
  it('theRowMenuVerbsLandWhereTheNewModelSays: nextGreyedSomedayLandsOnSomeday', async () => {
    await seedItem({ id: 'b', title: 'rowB', status: 'next_action', defer_date: T })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('rowB')
    const menu = await openMenu('rowB')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('someday'))
    expect(await tabOf(view, 'rowB')).toBe('someday')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowB')).toBe('next')
  })

  // (c) Scheduled (occ T) -> Waiting for... -> waiting
  it('theRowMenuVerbsLandWhereTheNewModelSays: scheduledWaitingForLandsOnWaiting', async () => {
    await seedItem({ id: 'c', title: 'rowC', status: 'next_action', occurrence_date: `${T}T00:00` })
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('rowC')
    const menu = await openMenu('rowC')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('c'))!.status).toBe('waiting_for'))
    expect(await tabOf(view, 'rowC')).toBe('waiting')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('c'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowC')).toBe('scheduled')
  })

  // (d) Someday with defer T -> Make it a next action -> next, greyed
  it('theRowMenuVerbsLandWhereTheNewModelSays: somedayDeferredMakeNextLandsOnNextGreyed', async () => {
    await seedItem({ id: 'd', title: 'rowD', status: 'someday', defer_date: T })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('rowD')
    const menu = await openMenu('rowD')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('d'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowD')).toBe('next')
    expect(screen.getByTitle('rowD').className).toContain('text-gray-500')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('d'))!.status).toBe('someday'))
    expect(await tabOf(view, 'rowD')).toBe('someday')
  })

  // (e) Someday with occ Y -> Make it a next action -> scheduled, first
  it('theRowMenuVerbsLandWhereTheNewModelSays: somedayDatedMakeNextLandsOnScheduledFirst', async () => {
    await seedItem({
      id: 'decoy',
      title: 'decoy',
      status: 'next_action',
      occurrence_date: `${F}T00:00`,
    })
    await seedItem({ id: 'e', title: 'rowE', status: 'someday', occurrence_date: `${Y}T00:00` })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('rowE')
    const menu = await openMenu('rowE')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('e'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowE')).toBe('scheduled')
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('rowE')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('e'))!.status).toBe('someday'))
    expect(await tabOf(view, 'rowE')).toBe('someday')
  })

  // (f) Waiting with defer T -> Make it a next action -> next, greyed
  it('theRowMenuVerbsLandWhereTheNewModelSays: waitingDeferredMakeNextLandsOnNextGreyed', async () => {
    await seedItem({
      id: 'f',
      title: 'rowF',
      status: 'waiting_for',
      delegated_to: 'Alex',
      defer_date: T,
    })
    const view = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('rowF')
    const menu = await openMenu('rowF')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('f'))!.status).toBe('next_action'))
    expect(await tabOf(view, 'rowF')).toBe('next')
    expect(screen.getByTitle('rowF').className).toContain('text-gray-500')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('f'))!.status).toBe('waiting_for'))
    expect(await tabOf(view, 'rowF')).toBe('waiting')
  })
})

// ===========================================================================
// C17 — zero fetches
// ===========================================================================

describe('EngageMembership — C17 zero fetches', () => {
  it('engageMembershipIssuesZeroFetches', async () => {
    await seedItem({ id: 'now', title: 'now', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'later',
      title: 'later',
      status: 'next_action',
      defer_date: T,
      created_at: ts(2),
    })
    await seedItem({
      id: 'past',
      title: 'past',
      status: 'next_action',
      occurrence_date: `${Y}T00:00`,
      created_at: ts(3),
    })
    await seedItem({
      id: 'A',
      title: 'A',
      status: 'waiting_for',
      delegated_to: 'Alex',
      occurrence_date: `${T}T00:00`,
    })

    for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      view.unmount()
    }

    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('now')
    const checkbox = screen.getByRole('checkbox', { name: 'Complete now' })
    await userEvent.click(checkbox)
    await waitFor(async () => expect((await db.items.get('now'))!.status).toBe('done'))
    view.unmount()

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// C18-C21 — chores: the mode split (R3, §3.8)
// ===========================================================================

describe('EngageMembership — C18-C21 chores split by rule mode', () => {
  it('aChoreIsInNextGreyedUntilItsDueDay', async () => {
    await seedItem({ id: 'u', title: 'u', status: 'next_action', created_at: ts(1) })
    await seedItem({
      id: 'chore',
      title: 'chore',
      status: 'next_action',
      occurrence_date: `${T}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'chore',
      created_at: ts(2),
    })

    render(<Engage filters={filters('next')} />)
    await screen.findByText('u')
    await screen.findByText('chore')

    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('u')).toBeInTheDocument()
    expect(within(rows[1]).getByTitle('chore')).toBeInTheDocument()
    expect(screen.getByTitle('chore').className).toContain('text-gray-500')

    const choreRow = screen.getByTitle('chore').closest('li')!
    expect(within(choreRow).getByRole('img')).toBeInTheDocument()
    expect(within(choreRow).getByText('Tue 16 Jun, 9am')).toBeInTheDocument()
    expect(within(choreRow).queryByText(/^On /)).toBeNull()

    const scheduledView = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('Nothing matches. Loosen a filter.')
    scheduledView.unmount()

    vi.setSystemTime(new Date(2026, 5, 16, 10, 0))
    document.dispatchEvent(new Event('visibilitychange'))

    await waitFor(() => {
      expect(screen.getByTitle('chore').className).not.toContain('text-gray-500')
    })
    const rowsAfter = screen.getAllByRole('listitem')
    expect(within(rowsAfter[0]).getByTitle('u')).toBeInTheDocument()
    expect(within(rowsAfter[1]).getByTitle('chore')).toBeInTheDocument()
  })

  it('completingAChoreKeepsTheSeriesInNext', async () => {
    await seedItem({
      id: 'chore',
      title: 'chore',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'chore',
    })

    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('chore')
    const checkbox = screen.getByRole('checkbox', { name: 'Complete chore' })
    await userEvent.click(checkbox)

    await waitFor(async () => expect((await db.items.get('chore'))!.status).toBe('done'))

    // The minted successor carries the same title forward (mintOps), so it
    // is the SAME title span — poll the DOM re-resolving the row (idiom 1)
    // and assert on its new due date, not on the title disappearing.
    const seriesRows = await db.items.where('series_id').equals('chore').toArray()
    const minted = seriesRows.find((r) => r.id !== 'chore')!
    expect(minted.occurrence_date).toBe('2026-06-29T09:00')

    await waitFor(() => {
      const row = screen.getByTitle('chore').closest('li')!
      expect(within(row).getByText('Mon 29 Jun, 9am')).toBeInTheDocument()
    })
    const mintedSpan = screen.getByTitle('chore')
    expect(mintedSpan.className).toContain('text-gray-500')
    const mintedRow = mintedSpan.closest('li')!
    expect(within(mintedRow).getByRole('img')).toBeInTheDocument()

    view.rerender(<Engage filters={filters('scheduled')} />)
    await settle()
    expect(screen.queryByTitle('chore')).toBeNull()
    view.rerender(<Engage filters={filters('next')} />)
    await screen.findByTitle('chore')

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('chore'))!.status).toBe('next_action'))
    expect((await db.items.get(minted.id))!.live).toBe(0)
  })

  it('aScheduleRepeatAndAChoreWithTheSameDateLandInDifferentTabs', async () => {
    await seedItem({
      id: 'bill',
      title: 'bill',
      status: 'next_action',
      occurrence_date: '2026-06-19T09:00',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=1',
      series_id: 'bill',
    })
    await seedItem({
      id: 'plants',
      title: 'plants',
      status: 'next_action',
      occurrence_date: '2026-06-19T09:00',
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'plants',
    })

    const scheduledView = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('bill')
    expect(screen.queryByTitle('plants')).toBeNull()
    scheduledView.unmount()

    render(<Engage filters={filters('next')} />)
    await screen.findByText('plants')
    expect(screen.queryByTitle('bill')).toBeNull()
  })

  it('switchingARepeatBetweenModesMovesItBetweenTabs', async () => {
    const seed = await seedItem({
      id: 'plants',
      title: 'plants',
      status: 'next_action',
      occurrence_date: '2026-06-19T09:00',
      rrule: 'AFTER=14;UNIT=DAY',
      series_id: 'plants',
    })

    renderEngage(filters('next'))
    await screen.findByText('plants')

    await openDates('plants')
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => expect(screen.queryByTitle('plants')).toBeNull())
    expect(await tabOfRoute('plants')).toBe('scheduled')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'plants']).count()).toBe(1)

    await showList(filters('scheduled'))
    await screen.findByText('plants')
    await openDates('plants')
    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await editorClosed()

    await waitFor(() => expect(screen.queryByTitle('plants')).toBeNull())
    expect(await tabOfRoute('plants')).toBe('next')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'plants']).count()).toBe(1)

    const final = await db.items.get('plants')
    expect(final!.occurrence_date).toBe(seed.occurrence_date)
    expect(final!.series_id).toBe(seed.series_id)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
