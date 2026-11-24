// M5 §9.7 — the clarify organize panel's date and recurrence controls, driven
// end to end through <Clarify> to Dexie.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import { Engage } from '../engage/Engage'
import { db } from '../../db/schema'
import { localToday } from '../../db/queries'
import { describeRule } from '../dates/describeRule'
import { seedContext, seedItem, settle, ts } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  // commit() below waits for a navigation to '/inbox', and window.location
  // persists across tests in this file — without this reset a later test's
  // wait would pass vacuously on a PRIOR test's leftover pathname.
  window.history.replaceState(null, '', '/clarify')
})

async function openOrganize(): Promise<void> {
  // Title is a LIVE field at L1 (no separate "Edit" mode), so its value is a
  // form-control value, not text content — findByDisplayValue, not findByText.
  await screen.findByDisplayValue('branch')
  await userEvent.keyboard('a')
  await userEvent.keyboard('n')
  await screen.findByLabelText('Organize')
}

async function commit(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
  await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
  await settle()
}

function setDate(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('clarify organize panel — dates & recurrence', () => {
  it('organizePanelHasFourControls', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    expect(screen.getByLabelText('Contexts')).toBeInTheDocument()
    expect(screen.getByLabelText('Project')).toBeInTheDocument()
    const defer = screen.getByLabelText('Defer until')
    expect(defer).toHaveAttribute('type', 'date')
    expect(defer.className).toContain('text-base')
    expect(screen.queryByLabelText('Due')).toBeNull()
    expect(
      screen.getByRole('tab', { name: 'On a schedule' }),
    ).toBeInTheDocument()

    expect(screen.queryByText(/minute/i)).toBeNull()
    expect(screen.queryByText(/energy/i)).toBeNull()
  })

  it('clarifyDeferBranchWritesDeferDate', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    setDate('Defer until', '2099-04-01')
    await commit()

    const r = await db.items.get('x')
    expect(r!.status).toBe('next_action')
    expect(r!.defer_date).toBe('2099-04-01')
    expect(r!.rrule).toBeNull()
    expect(await db.outbox.where('id').equals('x').count()).toBe(1)
  })

  it('repeatControlDefaultsToNoRepeat', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    expect(
      screen.getByRole('tab', { name: 'On a schedule' }),
    ).toHaveAttribute('aria-selected', 'false')
    expect(
      screen.getByRole('tab', { name: 'After I complete it' }),
    ).toHaveAttribute('aria-selected', 'false')

    await commit()
    const r = await db.items.get('x')
    expect(r!.rrule).toBeNull()
    expect(r!.series_id).toBeNull()
  })

  it('repeatModeToggleSwitchesEditors', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    expect(screen.getByRole('button', { name: 'Weekly' })).toBeInTheDocument()
    expect(screen.getByLabelText('Interval')).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('tab', { name: 'After I complete it' }),
    )
    expect(screen.queryByRole('button', { name: 'Weekly' })).toBeNull()
    expect(screen.queryByLabelText('Interval')).toBeNull()
    expect(screen.getByLabelText('After')).toBeInTheDocument()
  })

  it('repeatModeToggleDiscardsOtherModeQualifiers', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.selectOptions(screen.getByLabelText('Ordinal'), '2')
    await userEvent.selectOptions(screen.getByLabelText('Weekday'), 'TU')
    // keep an explicit anchor across the switch
    setDate('Anchor date', '2026-03-02')

    await userEvent.click(
      screen.getByRole('tab', { name: 'After I complete it' }),
    )
    await commit()

    const r = await db.items.get('x')
    expect(r!.rrule).toBe('AFTER=1;UNIT=DAY')
    expect(r!.rrule).not.toMatch(/BYDAY/)
    expect(r!.occurrence_date).toBe('2026-03-02T00:00')
  })

  it('calendarModeWritesCanonicalWeeklyRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: '2' } })
    await userEvent.click(screen.getByRole('button', { name: 'TH' })) // MO on by default
    setDate('Anchor date', '2026-03-02')
    await commit()

    const r = await db.items.get('x')
    expect(r!.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH')
    expect(r!.series_id).toBe('x')
    expect(r!.occurrence_date).toBe('2026-03-02T00:00')
  })

  it('calendarModeWritesOrdinalWeekdayRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.selectOptions(screen.getByLabelText('Ordinal'), '2')
    await userEvent.selectOptions(screen.getByLabelText('Weekday'), 'TU')
    await commit()
    expect((await db.items.get('x'))!.rrule).toBe(
      'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU',
    )
  })

  it('calendarModeWritesLastWeekdayRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.selectOptions(screen.getByLabelText('Ordinal'), '-1')
    await userEvent.selectOptions(screen.getByLabelText('Weekday'), 'FR')
    await commit()
    expect((await db.items.get('x'))!.rrule).toBe(
      'FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR',
    )
  })

  it('calendarModeWritesLastDayOfMonthRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByRole('button', { name: 'Last day' }))
    await commit()
    expect((await db.items.get('x'))!.rrule).toBe(
      'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1',
    )
  })

  it('calendarModeWritesYearlyRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Yearly' }))
    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: '2' } })
    await userEvent.selectOptions(screen.getByLabelText('Month'), '10')
    fireEvent.change(screen.getByLabelText('Day of year'), {
      target: { value: '14' },
    })
    await commit()
    expect((await db.items.get('x'))!.rrule).toBe(
      'FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14',
    )
  })

  it('completionModeWritesCanonicalRuleAndSeedsAnchor', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(
      screen.getByRole('tab', { name: 'After I complete it' }),
    )
    fireEvent.change(screen.getByLabelText('After'), { target: { value: '14' } })

    // U4: a fresh completion-mode anchor seeds to TODAY, not today + N — the
    // "N after completion" arithmetic only ever runs at completion time.
    const seeded = localToday()
    expect(screen.getByLabelText('Next due date')).toHaveValue(seeded)

    await commit()
    const r = await db.items.get('x')
    expect(r!.rrule).toBe('AFTER=14;UNIT=DAY')
    expect(r!.occurrence_date).toBe(`${seeded}T00:00`)
  })

  it('repeatWithTimeWritesTheAnchorTimeAndNotTheRule', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    setDate('Anchor date', '2026-03-02')
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('Anchor time'), {
      target: { value: '14:00' },
    })
    await commit()

    const r = await db.items.get('x')
    expect(r!.occurrence_date).toBe('2026-03-02T14:00')
    expect(r!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
  })

  it('describeRuleRendersBothModes', () => {
    expect(describeRule('FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU')).toMatch(/tuesday/i)
    expect(describeRule('AFTER=14;UNIT=DAY')).toMatch(
      /14 days after completion/i,
    )
  })

  it('clarifyOrganizeKeysFocusDateControls', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    await seedContext('c1', '@home')
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByText('Organize'))
    await userEvent.keyboard('d')
    expect(screen.getByLabelText('Defer until')).toHaveFocus()

    await userEvent.click(screen.getByText('Organize'))
    await userEvent.keyboard('r')
    expect(screen.getByRole('tab', { name: 'No date' })).toHaveFocus()

    // a literal 'd' typed into the focused date input does nothing else
    screen.getByLabelText('Defer until').focus()
    await userEvent.keyboard('d')
    expect((await db.items.get('x'))!.status).toBe('inbox')
  })

  it('organizePanelRFocusesTheWhenControl', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByText('Organize'))
    await userEvent.keyboard('r')
    expect(screen.getByRole('tab', { name: 'No date' })).toHaveFocus()
  })

  it('organizePanelHasNoUKey', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    await userEvent.click(screen.getByText('Organize'))
    const before = document.activeElement
    await userEvent.keyboard('u')
    // nothing happens: no focus move, no write
    expect(document.activeElement).toBe(before)
    expect((await db.items.get('x'))!.status).toBe('inbox')
  })
})

// ===========================================================================
// M12 §3.2 — defer picks start tomorrow
// ===========================================================================

describe('clarify organize panel — M12 defer picks start tomorrow', () => {
  // C1 — deferFieldOffersTomorrowNextMondayAndClear
  it('deferFieldOffersTomorrowNextMondayAndClear', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({ id: 'x', title: 'branch' })
      render(<Clarify />)
      await openOrganize()

      const deferInput = screen.getByLabelText('Defer until')
      const chipsDiv = deferInput.nextElementSibling as HTMLElement
      const chipNames = Array.from(chipsDiv.querySelectorAll('button')).map(
        (b) => b.textContent,
      )
      expect(chipNames).toEqual(['Tomorrow', 'Next Monday', 'Clear'])
      expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Next week' })).toBeNull()
      expect(deferInput).toHaveAttribute('min', '2026-06-16')
    } finally {
      vi.useRealTimers()
    }
  })

  // C2 — deferFieldOnSundayOffersTomorrowAndClear
  it('deferFieldOnSundayOffersTomorrowAndClear', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 21, 10, 0)) // Sun 2026-06-21
    try {
      await seedItem({ id: 'x', title: 'branch' })
      render(<Clarify />)
      await openOrganize()

      const deferInput = screen.getByLabelText('Defer until')
      const chipsDiv = deferInput.nextElementSibling as HTMLElement
      const chipNames = Array.from(chipsDiv.querySelectorAll('button')).map(
        (b) => b.textContent,
      )
      expect(chipNames).toEqual(['Tomorrow', 'Clear'])
      expect(deferInput).toHaveAttribute('min', '2026-06-22')
    } finally {
      vi.useRealTimers()
    }
  })

  // C3 — tomorrowChipCommitsTomorrowFromOrganize
  it('tomorrowChipCommitsTomorrowFromOrganize', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({ id: 'x', title: 'branch' })
      render(<Clarify />)
      await openOrganize()

      await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
      await commit()

      const row = await db.items.get('x')
      expect(row!.defer_date).toBe('2026-06-16')
      expect(row!.status).toBe('next_action')
      expect(await db.outbox.where('id').equals('x').count()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // C6 — aTypedPastDeferInOrganizeCommitsNothing
  it('aTypedPastDeferInOrganizeCommitsNothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({ id: 'x', title: 'branch' })
      await seedContext('c1', '@home')
      const before = await db.items.get('x')

      render(<Clarify />)
      await openOrganize()
      await userEvent.click(screen.getByRole('button', { name: '@home' }))
      setDate('Defer until', '2026-06-14')
      await userEvent.click(screen.getByRole('button', { name: 'Commit' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Defer to tomorrow or later.',
      )
      await userEvent.keyboard('{Enter}')
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Defer to tomorrow or later.',
      )

      expect(await db.items.get('x')).toEqual(before)
      expect(await db.item_contexts.where('item_id').equals('x').count()).toBe(0)
      expect(await db.outbox.count()).toBe(0)
      expect(screen.getByLabelText('Organize')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  // C7 — organizeDelegateBranchHonoursTheDeferGuard
  it('organizeDelegateBranchHonoursTheDeferGuard', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({ id: 'x', title: 'branch' })
      render(<Clarify />)
      await screen.findByDisplayValue('branch')
      await userEvent.keyboard('a')
      await userEvent.keyboard('w')
      await userEvent.type(screen.getByLabelText('Who'), 'Alex')
      await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByLabelText('Organize')

      setDate('Defer until', '2026-06-15')
      await userEvent.click(screen.getByRole('button', { name: 'Commit' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Defer to tomorrow or later.',
      )
      const row = await db.items.get('x')
      expect(row!.status).toBe('inbox')
      expect(row!.delegated_to).toBe('')
      expect(await db.outbox.count()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  // M14: waiting always wins (R1) — a delegated task with a future defer
  // stays in Waiting, never Scheduled. Renamed from delegateRouteSnoozesIntoScheduled.
  it('delegateRouteWithADeferStaysInWaiting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({ id: 'x', title: 'branch' })
      await seedContext('c1', '@home')

      const clarify = render(<Clarify />)
      await screen.findByDisplayValue('branch')
      await userEvent.keyboard('a')
      await userEvent.keyboard('w')
      await userEvent.type(screen.getByLabelText('Who'), 'Sam')
      await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByLabelText('Organize')

      await userEvent.click(screen.getByRole('button', { name: '@home' }))
      setDate('Defer until', '2026-06-18')
      await commit()

      const row = await db.items.get('x')
      expect(row!.status).toBe('waiting_for')
      expect(row!.delegated_to).toBe('Sam')
      expect(row!.defer_date).toBe('2026-06-18')
      const links = (await db.item_contexts.where('item_id').equals('x').toArray())
        .filter((l) => l.live === 1)
      expect(links).toHaveLength(1)
      clarify.unmount()

      // Not in Scheduled — waiting always wins (R1).
      const scheduled = render(<Engage filters={{ list: 'scheduled', contextIds: [], untagged: false }} />)
      await settle()
      expect(screen.queryByText('branch')).toBeNull()
      scheduled.unmount()

      // In Waiting, showing the defer label and the who.
      render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
      const titleSpan = await screen.findByTitle('branch')
      const row2 = titleSpan.closest('li')!
      expect(within(row2).getByText('From Thu 18 Jun')).toBeInTheDocument()
      const titleLine = titleSpan.parentElement!.parentElement as HTMLElement
      expect(titleLine.lastElementChild!.textContent).toBe('Waiting for Sam')
    } finally {
      vi.useRealTimers()
    }
  })
})

// M10 regression: an untouched When control used to seed unconditionally at
// { kind: 'none' } and commitOrganize wrote it unconditionally too, so
// re-clarifying an item that cycled back to inbox (via undoClarify, which
// preserves rrule/occurrence_date) silently wiped its schedule. This is
// gap 5's exact defect surfacing in the organize panel rather than
// InlineDateEditor.
describe('clarify organize panel — an untouched panel keeps an existing schedule', () => {
  it('anUntouchedOrganizePanelKeepsAnExistingSchedule', async () => {
    await seedItem({
      id: 'x',
      title: 'branch',
      status: 'inbox',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await openOrganize()
    // touch ONLY the context
    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await commit()

    const row = await db.items.get('x')
    expect(row!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row!.occurrence_date).toBe('2026-03-02T00:00')
    expect(row!.series_id).toBe('x')
    expect(row!.status).toBe('next_action')
    const links = await db.item_contexts.where('item_id').equals('x').toArray()
    expect(links).toHaveLength(1)
  })

  it('anUntouchedOrganizePanelKeepsAnExistingOneOff', async () => {
    await seedItem({
      id: 'x',
      title: 'branch',
      status: 'inbox',
      rrule: null,
      series_id: null,
      occurrence_date: '2026-03-09T14:00',
    })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await openOrganize()
    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await commit()

    const row = await db.items.get('x')
    expect(row!.occurrence_date).toBe('2026-03-09T14:00')
    expect(row!.rrule).toBeNull()
    expect(row!.series_id).toBeNull()
    expect(row!.status).toBe('next_action')
  })

  // The defer field had the identical defect to the When control, pre-existing
  // since M5: it was seeded as null regardless of the row and the commit always
  // sent it, so an untouched field wrote defer_date = null. undoClarify keeps
  // defer_date on the row, so clarify -> undo -> re-clarify silently lost it.

  it('anUntouchedOrganizePanelKeepsAnExistingDeferDate', async () => {
    await seedItem({ id: 'x', title: 'branch', status: 'inbox', defer_date: '2026-04-01' })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await openOrganize()
    // The field must SHOW the row's defer date, not a blank one.
    expect(screen.getByLabelText('Defer until')).toHaveValue('2026-04-01')
    // touch ONLY the context
    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await commit()

    const row = await db.items.get('x')
    expect(row!.defer_date).toBe('2026-04-01')
    expect(row!.status).toBe('next_action')
  })

  it('clearingTheDeferFieldInOrganizeStillClearsIt', async () => {
    // The "unchanged" guard must not swallow a real edit — including the edit
    // that clears the field, which is exactly the case a naive `!== null` gate
    // used to make impossible on the delegate branch.
    await seedItem({ id: 'x', title: 'branch', status: 'inbox', defer_date: '2026-04-01' })

    render(<Clarify />)
    await openOrganize()
    setDate('Defer until', '')
    await commit()

    expect((await db.items.get('x'))!.defer_date).toBeNull()
  })

  it('changingTheDeferFieldInOrganizeStillWrites', async () => {
    // The seed stays a legacy past value — this also proves a CHANGED legacy
    // value writes (the guard only ignores an UNTOUCHED one).
    await seedItem({ id: 'x', title: 'branch', status: 'inbox', defer_date: '2026-04-01' })

    render(<Clarify />)
    await openOrganize()
    setDate('Defer until', '2099-05-15')
    await commit()

    expect((await db.items.get('x'))!.defer_date).toBe('2099-05-15')
  })

  it('theClarifyUndoClarifyRoundTripKeepsTheDeferDateEndToEnd', async () => {
    // M12 — reworked under a fake clock: the old shape relied on committing a
    // past defer, which the R2 guard no longer accepts. '2026-04-01' is now
    // typed as a legitimate FUTURE pick from '2026-03-30', then time is
    // advanced to that same day so x becomes undeferred again and returns to
    // the head of the inbox queue.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 2, 30, 10, 0)) // 2026-03-30 10:00
    try {
      await seedItem({ id: 'x', title: 'branch', created_at: ts(1) })
      // Keeps the queue non-empty so the undo verb ('u') stays reachable.
      await seedItem({ id: 'y', title: 'other item', created_at: ts(2) })
      await seedContext('c1', '@home')

      render(<Clarify />)
      await openOrganize()
      setDate('Defer until', '2026-04-01')
      await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
      await screen.findByDisplayValue('other item')
      await settle()
      expect((await db.items.get('x'))!.defer_date).toBe('2026-04-01')

      // undo: back to the inbox — but x is now deferred (04-01 is still
      // ahead), so the queue head is 'other item', not 'branch'.
      await userEvent.keyboard('u')
      await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
      expect((await db.items.get('x'))!.defer_date).toBe('2026-04-01')
      await screen.findByDisplayValue('other item')

      // cross into the defer day and fire useToday's visibility trigger — x
      // is undeferred again and back at the head, with zero writes.
      vi.setSystemTime(new Date(2026, 3, 1, 9, 0))
      document.dispatchEvent(new Event('visibilitychange'))
      await screen.findByDisplayValue('branch')

      // re-clarify touching only the context — the defer date must survive
      await userEvent.keyboard('a')
      await userEvent.keyboard('n')
      await screen.findByLabelText('Organize')
      await userEvent.click(screen.getByRole('button', { name: '@home' }))
      await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
      await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
      await settle()

      expect((await db.items.get('x'))!.defer_date).toBe('2026-04-01')
    } finally {
      vi.useRealTimers()
    }
  })

  it('theClarifyUndoClarifyRoundTripKeepsTheScheduleEndToEnd', async () => {
    await seedItem({ id: 'x', title: 'branch', created_at: ts(1) })
    // A second item keeps the queue non-empty after "x" is clarified away, so
    // the undo verb ('u') stays reachable — the same pattern
    // clarifyUndoRestoresSourceAndRemovesSpawned uses.
    await seedItem({ id: 'y', title: 'other item', created_at: ts(2) })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await openOrganize()

    // give it a real schedule this time (a genuine change on a fresh item).
    // The queue is NOT empty afterward (the shared `commit()` helper would
    // wait for a navigation to '/inbox', which never comes) — that is
    // deliberate: it is what keeps 'u' reachable for the undo step.
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    setDate('Anchor date', '2026-03-02')
    await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
    await screen.findByDisplayValue('other item')
    await settle()

    const afterFirstClarify = await db.items.get('x')
    expect(afterFirstClarify!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(afterFirstClarify!.occurrence_date).toBe('2026-03-02T00:00')
    const seriesId = afterFirstClarify!.series_id
    expect(seriesId).not.toBeNull()

    // undo: back to inbox, schedule preserved (undoClarify only touches status)
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    const afterUndo = await db.items.get('x')
    expect(afterUndo!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(afterUndo!.occurrence_date).toBe('2026-03-02T00:00')
    expect(afterUndo!.series_id).toBe(seriesId)

    // re-clarify, touching only the context — the organize panel must seed
    // from the row's REAL schedule, not from a blank slate.
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')
    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    await settle()

    const row = await db.items.get('x')
    expect(row!.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row!.occurrence_date).toBe('2026-03-02T00:00')
    expect(row!.series_id).toBe(seriesId)
  })

  it('changingTheWhenControlInOrganizeStillWrites', async () => {
    // The "unchanged" guard must not swallow a REAL edit: seed an existing
    // repeat, then actually switch it to a one-off in the panel.
    await seedItem({
      id: 'x',
      title: 'branch',
      status: 'inbox',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
      occurrence_date: '2026-03-02T00:00',
    })

    render(<Clarify />)
    await openOrganize()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await commit()

    const row = await db.items.get('x')
    expect(row!.rrule).toBeNull() // the repeat was genuinely dropped
    expect(row!.occurrence_date).toBe('2026-03-02T00:00') // anchor carried over
  })
})
