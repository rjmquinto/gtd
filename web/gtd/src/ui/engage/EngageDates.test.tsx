// M5 §9.7 / M10 §8.5 — Engage: the scheduled tab, the date badges, the
// past-occurrence sort (which replaced the overdue sort/count), the inline
// date editor's When control, and the deferred row that reappears when the
// local day rolls over.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { openEditor, renderEngage, showList } from '../../test/engageHarness'
import { db } from '../../db/schema'
import { signIn } from '../../test/helpers'
import { seedItem } from '../../test/seed'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.useRealTimers()
})

// M18: the dates live in the full-screen editor, opened from the row title.
// (Before M18: the row's `⋯` menu, then `Dates: defer, when…`.) Save is the
// editor's header check; a successful save returns to the list.
async function openDates(title: string) {
  await openEditor(title)
}

describe('Engage — M5 dates', () => {
  it('engageHeaderShowsNoOverdueCount', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0, 0)) // local 2026-06-15

    await seedItem({ id: 'o1', title: 'late one', status: 'next_action', occurrence_date: '2026-06-10T00:00' })
    await seedItem({ id: 'o2', title: 'late two', status: 'next_action', occurrence_date: '2026-06-14T00:00' })

    // M14: a dated row (missed or not) is in Scheduled, not Next.
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('late one')

    expect(screen.queryByText(/overdue/i)).toBeNull()
  })

  it('engageInlineEditorHasNoDueField', async () => {
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })
    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')

    await openDates('plain')
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: 'When mode' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Due')).toBeNull()
  })

  it('engageInlineEditorSetsAOneOff', async () => {
    await seedItem({ id: 'x', title: 'dentist', status: 'next_action' })
    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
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

    // M14: an occurrence moves the row into Scheduled — follow it (C10's idiom).
    await waitFor(() => expect(screen.queryByText('dentist')).toBeNull())
    await showList({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('On Mon 9 Mar, 2pm')
  })

  it('engageInlineEditorClearsAOneOff', async () => {
    await seedItem({
      id: 'x',
      title: 'dentist',
      status: 'next_action',
      occurrence_date: '2026-03-09T14:00',
    })
    // M14: a row with an occurrence is a Scheduled row, not a Next one.
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
    await userEvent.click(screen.getByRole('tab', { name: 'No date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.occurrence_date).toBeNull(),
    )
    expect((await db.items.get('x'))!.rrule).toBeNull()
    await waitFor(() => expect(screen.queryByText('dentist')).toBeNull())
    await showList({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('dentist') // now in next
  })

  // N25
  it('theDatesPanelSetsAnEndTimeOnAnExistingRow', async () => {
    await seedItem({ id: 'x', title: 'dentist', status: 'next_action' })
    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '15:30' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.occurrence_minutes).toBe(90))
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)

    await waitFor(() => expect(screen.queryByText('dentist')).toBeNull())
    await showList({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('On Mon 9 Mar, 2–3:30pm')
  })

  // N26 — gap 5's defect class for the new field: seededWhen must read it.
  it('anUntouchedDatesPanelSaveDoesNotClearAnExistingEnd', async () => {
    await seedItem({
      id: 'x', title: 'dentist', status: 'next_action',
      occurrence_date: '2026-03-09T14:00', occurrence_minutes: 60,
    })
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
    fireEvent.change(screen.getByLabelText('Defer until'), { target: { value: '2099-03-08' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.defer_date).toBe('2099-03-08'))
    expect((await db.items.get('x'))!.occurrence_minutes).toBe(60)
  })

  // N27 — sameWhen must compare it, or this writes nothing.
  it('anEndOnlyChangeIsWritten', async () => {
    await seedItem({
      id: 'x', title: 'dentist', status: 'next_action',
      occurrence_date: '2026-03-09T14:00', occurrence_minutes: 60,
    })
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
    expect(screen.getByLabelText('On end time')).toHaveValue('15:00')
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '15:30' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.occurrence_minutes).toBe(90))
  })

  // N28
  it('theDatesPanelRemovesAnEndTime', async () => {
    await seedItem({
      id: 'x', title: 'dentist', status: 'next_action',
      occurrence_date: '2026-03-09T14:00', occurrence_minutes: 60,
    })
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
    await userEvent.click(screen.getByRole('button', { name: 'remove end' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.occurrence_minutes).toBeNull())
    expect((await db.items.get('x'))!.occurrence_date).toBe('2026-03-09T14:00')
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
    // M14: a schedule repeat (FREQ=…) is always in Scheduled.
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('weekly report')

    await openDates('weekly report')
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
    // M14: a one-off (an occurrence with no rule) is always in Scheduled.
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('dentist')

    await openDates('dentist')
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

})

// ===========================================================================
// M12 §3.1 → M18 — the task's name on top
// ===========================================================================

// M12 put a sticky, clamped task-name heading on the row's dates panel (C16,
// C18) and made it follow a pulled title (C19). M18's editor has no such
// heading: its first field IS the title, seeded once like every other field
// (a pull must not rewrite what the user may be typing). The heading itself
// stays on the project view's dates panel (ProjectDates.test,
// TaskHeading.test).
describe('Engage — M18 the task name is the editor\'s first field', () => {
  it('editorShowsTheTaskNameFirst', async () => {
    const long = 'x'.repeat(500)
    await seedItem({ id: 'x', title: long, status: 'next_action' })
    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByTitle(long)

    await openDates(long)
    const editor = within(screen.getByRole('group', { name: `Editing ${long}` }))
    expect(editor.getAllByRole('textbox')[0]).toHaveValue(long)
    expect(editor.getAllByRole('textbox')[0]).toBe(editor.getByLabelText('Title'))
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

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plan trip')
    await openDates('plan trip')
    await userEvent.click(screen.getByRole('button', { name: 'Next Monday' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.defer_date).toBe('2026-06-22'),
    )
    // M14: a future defer no longer removes the row from Next — it greys it
    // and demotes it instead (§3.5).
    await waitFor(() => expect(screen.getByTitle('plan trip').className).toContain('text-gray-500'))
  })

  // C5 — aTypedTodayDeferIsRejectedAndWritesNothing
  it('aTypedTodayDeferIsRejectedAndWritesNothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })
    const before = await db.items.get('x')

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')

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

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')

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
    await waitFor(() => expect(screen.queryByLabelText('Defer until')).toBeNull())
  })

  // C9 — aLegacyPastDeferSurvivesAnUntouchedDatesPanel
  it('aLegacyPastDeferSurvivesAnUntouchedDatesPanel', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    // A past defer means NOT deferred (isDeferred is strict), so this row is
    // a plain member of Next.
    await seedItem({ id: 'x', title: 'plain', status: 'next_action', defer_date: '2026-06-01' })

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')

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

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')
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

    // M14: this row carries an occurrence, so it is a Scheduled row.
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')

    const txSpy = vi.spyOn(db, 'transaction')
    // M18: an untouched editor's Save is disabled — the click does nothing
    // and the editor stays open.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
    expect(await db.items.get('x')).toEqual(before)
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
  })

  // C12 — aDeferPickedBeforeMidnightIsRejectedAfterIt
  it('aDeferPickedBeforeMidnightIsRejectedAfterIt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 21, 23, 59, 0)) // Sun 2026-06-21 23:59
    await seedItem({ id: 'x', title: 'plain', status: 'next_action' })

    renderEngage({ list: 'next', contextIds: [], untagged: false })
    await screen.findByText('plain')
    await openDates('plain')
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

  // M38: the repeat numbers can be cleared and retyped, and Save works
  // without the field losing focus first.
  it('whenFieldsIntervalAcceptsAReplacedNumber', async () => {
    await seedItem({
      id: 'x',
      title: 'weekly report',
      status: 'next_action',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
      occurrence_date: '2026-03-09T14:00',
    })
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })
    await screen.findByText('weekly report')

    await openDates('weekly report')
    const interval = screen.getByLabelText('Interval') as HTMLInputElement
    await userEvent.clear(interval)
    expect(interval.value).toBe('')
    await userEvent.type(interval, '7')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.rrule).toBe('FREQ=WEEKLY;INTERVAL=7;BYDAY=MO'),
    )
  })
})
