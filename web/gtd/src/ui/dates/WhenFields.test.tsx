// M10 §8.5 — WhenFields, the "when does this happen" control: four tabs
// (renamed from the M5 RepeatFields tests, now covering the one-off case
// too). Mounted standalone with a plain onChange spy that captures the
// latest emitted WhenValue.

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WhenFields, type Mode } from './WhenFields'
import type { WhenValue } from '../../db/mutate'

const TODAY = '2026-03-01'

// Auto-cleanup is disabled project-wide (see web/DOX.md), so a test that
// mounts WhenFields more than once must unmount the previous instance itself
// or later queries become ambiguous across both trees.
let unmountCurrent: (() => void) | null = null

function mount(value: WhenValue = { kind: 'none' }, modes?: Mode[]) {
  unmountCurrent?.()
  const onChange = vi.fn<(v: WhenValue) => void>()
  const { unmount } = render(
    <WhenFields value={value} today={TODAY} onChange={onChange} modes={modes} />,
  )
  unmountCurrent = unmount
  return onChange
}

function last(onChange: ReturnType<typeof vi.fn>): WhenValue {
  return onChange.mock.calls[onChange.mock.calls.length - 1][0] as WhenValue
}

describe('WhenFields', () => {
  it('twoEditorsKeepSeparateMonthlyRadioGroups', () => {
    unmountCurrent?.()
    unmountCurrent = null
    const monthly: WhenValue = {
      kind: 'repeat',
      rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1',
      occurrenceDate: '2026-03-01T00:00',
      occurrenceMinutes: null,
    }
    const byWeekday: WhenValue = {
      kind: 'repeat',
      rrule: 'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU',
      occurrenceDate: '2026-03-10T00:00',
      occurrenceMinutes: null,
    }
    const { unmount } = render(
      <>
        <WhenFields value={monthly} today={TODAY} onChange={() => {}} />
        <WhenFields value={byWeekday} today={TODAY} onChange={() => {}} />
      </>,
    )
    const [dayA, dayB] = screen.getAllByRole('radio', { name: 'Day of month' })
    const [weekA, weekB] = screen.getAllByRole('radio', { name: 'Day of week' })
    expect(dayA.getAttribute('name')).not.toBe(dayB.getAttribute('name'))
    expect(dayA.getAttribute('name')).toBe(weekA.getAttribute('name'))
    // Each editor keeps its own checked radio.
    expect(dayA).toBeChecked()
    expect(weekB).toBeChecked()
    expect(weekA).not.toBeChecked()
    expect(dayB).not.toBeChecked()
    unmount()
  })

  it('whenControlHasFourModes', () => {
    mount()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual([
      'No date',
      'On a date',
      'On a schedule',
      'After I complete it',
    ])
    for (const t of tabs) {
      expect(t.className).toContain('min-h-[2.75rem]')
    }
  })

  it('onADateEmitsAnAnchorWithNoRule', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })

    expect(last(onChange)).toEqual({ kind: 'once', occurrenceDate: '2026-03-09T14:00', occurrenceMinutes: null })
    expect(last(onChange)).not.toHaveProperty('rrule')
  })

  it('onADateWithNoTimeEmitsT0000', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })

    expect(last(onChange)).toEqual({ kind: 'once', occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null })
  })

  it('switchingRepeatToOnceKeepsTheAnchorAndDropsTheRule', async () => {
    const seeded: WhenValue = {
      kind: 'repeat',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrenceDate: '2026-03-02T09:00',
      occurrenceMinutes: null,
    }
    const onChange = mount(seeded)
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))

    expect(last(onChange)).toEqual({ kind: 'once', occurrenceDate: '2026-03-02T09:00', occurrenceMinutes: null })
  })

  it('switchingOnceToRepeatKeepsTheAnchorAsTheFirstOccurrence', async () => {
    const seeded: WhenValue = { kind: 'once', occurrenceDate: '2026-03-02T09:00', occurrenceMinutes: null }
    const onChange = mount(seeded)
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    // Weekly + Monday is the default weekday state; no further click needed.
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))

    const v = last(onChange)
    expect(v.kind).toBe('repeat')
    if (v.kind === 'repeat') {
      expect(v.occurrenceDate).toBe('2026-03-02T09:00')
      expect(v.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    }
  })

  it('noDateEmitsTheClearValue', async () => {
    const seeded: WhenValue = { kind: 'once', occurrenceDate: '2026-03-02T09:00', occurrenceMinutes: null }
    const onChange = mount(seeded)
    await userEvent.click(screen.getByRole('tab', { name: 'No date' }))

    expect(last(onChange)).toEqual({ kind: 'none' })
  })

  // Guards the exact regression class gap 5 named: if initialState ever
  // mapped a seeded `once` value onto mode 'none' (or any mode other than
  // 'once'), the tab shown would disagree with the data, and the FIRST
  // effect-driven onChange on mount (see the `useEffect` below) would emit a
  // value that silently disagrees with what was seeded — exactly what an
  // untouched panel's Save must never do.
  it('seededOnceShowsOnADateSelectedAndEmitsOnceOnMount', () => {
    const seeded: WhenValue = { kind: 'once', occurrenceDate: '2026-03-09T14:00', occurrenceMinutes: null }
    const onChange = mount(seeded)

    expect(screen.getByRole('tab', { name: 'On a date' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls[0][0]).toEqual(seeded)
  })

  it('repeatControlStillEmitsCanonicalStrings', async () => {
    // weekly
    let onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    await userEvent.click(screen.getByRole('button', { name: 'TH' })) // MO default + TH
    let v = last(onChange)
    expect(v.kind).toBe('repeat')
    if (v.kind === 'repeat') expect(v.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH')

    // ordinal weekday
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.selectOptions(screen.getByLabelText('Ordinal'), '2')
    await userEvent.selectOptions(screen.getByLabelText('Weekday'), 'TU')
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).toBe('FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU')

    // last weekday
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.selectOptions(screen.getByLabelText('Ordinal'), '-1')
    await userEvent.selectOptions(screen.getByLabelText('Weekday'), 'FR')
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).toBe('FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR')

    // last day of month
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByRole('button', { name: 'Last day' }))
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).toBe('FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1')

    // yearly
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Yearly' }))
    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: '2' } })
    await userEvent.selectOptions(screen.getByLabelText('Month'), '10')
    fireEvent.change(screen.getByLabelText('Day of year'), { target: { value: '14' } })
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).toBe('FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYMONTHDAY=14')

    // completion
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    fireEvent.change(screen.getByLabelText('After'), { target: { value: '14' } })
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).toBe('AFTER=14;UNIT=DAY')

    // mode toggle still discards the other mode's qualifiers
    onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    await userEvent.click(screen.getByLabelText('Day of week'))
    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    v = last(onChange)
    if (v.kind === 'repeat') expect(v.rrule).not.toMatch(/BYDAY/)
  })

  it('aTimeLandsInTheAnchorAndNotInTheRule', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    fireEvent.change(screen.getByLabelText('Anchor date'), { target: { value: '2026-03-02' } })
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('Anchor time'), { target: { value: '14:00' } })

    const v = last(onChange)
    expect(v.kind).toBe('repeat')
    if (v.kind === 'repeat') {
      expect(v.occurrenceDate).toBe('2026-03-02T14:00')
      expect(v.rrule).not.toMatch(/14/)
    }
  })

  // ===========================================================================
  // M17 — an end time on a dated anchor (N1-N17)
  // ===========================================================================

  it('noEndControlUntilAStartTimeExists', async () => {
    mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    expect(screen.queryByRole('button', { name: 'add an end' })).toBeNull()
    expect(screen.queryByLabelText('On end time')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    expect(screen.getByRole('button', { name: 'add an end' })).toBeInTheDocument()
  })

  it('addAnEndSeedsOneHourLater', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))

    expect(screen.getByLabelText('On end time')).toHaveValue('15:00')
    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(60)
  })

  it('addAnEndWrapsItsSeedAtMidnight', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '23:30' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))

    expect(screen.getByLabelText('On end time')).toHaveValue('00:30')
    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(60)
  })

  it('editingTheEndSetsTheDuration', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '15:30' } })

    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(90)
  })

  it('editingTheEndBeforeTheStartWrapsToTheNextDay', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '23:30' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '00:15' } })

    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(45)
    expect(screen.getByText(/ends 12:15am the next day/)).toBeInTheDocument()
  })

  it('editingTheStartShiftsTheEndAndKeepsTheDuration', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '16:00' } })

    expect(screen.getByLabelText('On end time')).toHaveValue('17:00')
    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(60)
  })

  it('anEndEqualToTheStartEmitsNoEndAndSaysSo', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '14:00' } })

    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBeNull()
    const line = screen.getByText('An end must be after the start — no end will be saved.')
    expect(line).toBeInTheDocument()
    expect(line).not.toHaveAttribute('role', 'alert')
  })

  it('removeEndClearsTheMinutes', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    await userEvent.click(screen.getByRole('button', { name: 'remove end' }))

    expect(screen.queryByLabelText('On end time')).toBeNull()
    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBeNull()
    expect(v.kind === 'once' && v.occurrenceDate).toBe('2026-03-01T14:00')
  })

  it('removeTimeClearsTheEndToo', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    await userEvent.click(screen.getByRole('button', { name: 'remove time' }))

    const v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceDate.endsWith('T00:00')).toBe(true)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBeNull()
  })

  it('theDurationLineReadsTheCurrentWindow', async () => {
    mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    expect(screen.getByText('1 hour')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '15:30' } })
    expect(screen.getByText('1 hour 30 minutes')).toBeInTheDocument()

    // 1439 minutes (23h59m) from a 14:00 start crosses midnight, so the
    // line also carries the "next day" suffix; match by substring.
    fireEvent.change(screen.getByLabelText('On end time'), { target: { value: '13:59' } })
    expect(screen.getByText(/23 hours 59 minutes/)).toBeInTheDocument()
  })

  it('theEndControlIsAbsentInCompletionMode', async () => {
    mount()
    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    expect(screen.queryByRole('button', { name: 'add an end' })).toBeNull()
    expect(screen.queryByLabelText('Next due end time')).toBeNull()
  })

  it('switchingBetweenOnceAndScheduleKeepsTheEnd', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))

    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    let v = last(onChange)
    expect(v.kind === 'repeat' && v.occurrenceMinutes).toBe(60)

    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    v = last(onChange)
    expect(v.kind === 'once' && v.occurrenceMinutes).toBe(60)
  })

  it('switchingIntoCompletionModeDropsTheEnd', async () => {
    const onChange = mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a schedule' }))
    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    fireEvent.change(screen.getByLabelText('Anchor time'), { target: { value: '14:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))

    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    const v = last(onChange)
    expect(v.kind === 'repeat' && v.occurrenceMinutes).toBeNull()
  })

  it('aSeededEndIsShownOnMount', () => {
    const seeded: WhenValue = {
      kind: 'repeat',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrenceDate: '2026-06-22T14:00',
      occurrenceMinutes: 60,
    }
    const onChange = mount(seeded)
    expect(screen.getByLabelText('Anchor end time')).toHaveValue('15:00')
    expect(onChange.mock.calls[0][0]).toEqual(seeded)
  })

  // v1.34.0 — T00:00 WITH minutes is a real midnight start: it seeds the
  // 00:00 start and its end, and the mount emit matches the stored value (so
  // an untouched editor never rewrites the row and never drops the length).
  it('aMidnightStartWithAnEndSeedsBothTimesAndEmitsTheStoredValue', () => {
    const seeded: WhenValue = { kind: 'once', occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: 60 }
    const onChange = mount(seeded)
    expect(screen.getByLabelText('On time')).toHaveValue('00:00')
    expect(screen.getByLabelText('On end time')).toHaveValue('01:00')
    expect(screen.getByText('1 hour')).toBeInTheDocument()
    expect(onChange).toHaveBeenCalled()
    for (const [v] of onChange.mock.calls) expect(v).toEqual(seeded)
  })

  it('aMidnightRepeatWithAnEndSeedsBothTimesAndEmitsTheStoredValue', () => {
    const seeded: WhenValue = {
      kind: 'repeat',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrenceDate: '2026-03-09T00:00',
      occurrenceMinutes: 90,
    }
    const onChange = mount(seeded)
    expect(screen.getByLabelText('Anchor time')).toHaveValue('00:00')
    expect(screen.getByLabelText('Anchor end time')).toHaveValue('01:30')
    expect(onChange).toHaveBeenCalled()
    for (const [v] of onChange.mock.calls) expect(v).toEqual(seeded)
  })

  it('aMidnightStartWithNoMinutesStillSeedsNoTime', () => {
    const seeded: WhenValue = { kind: 'once', occurrenceDate: '2026-03-09T00:00', occurrenceMinutes: null }
    const onChange = mount(seeded)
    expect(screen.queryByLabelText('On time')).toBeNull()
    expect(screen.getByRole('button', { name: 'add a time' })).toBeInTheDocument()
    for (const [v] of onChange.mock.calls) expect(v).toEqual(seeded)
  })

  it('aMidnightChoreNeverSeedsAnEnd', () => {
    // U7: a chore's anchor never has an end, whatever the stored value says.
    const onChange = mount({
      kind: 'repeat',
      rrule: 'AFTER=3;UNIT=DAY',
      occurrenceDate: '2026-03-09T00:00',
      occurrenceMinutes: 60,
    })
    expect(screen.queryByLabelText('Next due time')).toBeNull()
    expect(last(onChange)).toEqual({
      kind: 'repeat',
      rrule: 'AFTER=3;UNIT=DAY',
      occurrenceDate: '2026-03-09T00:00',
      occurrenceMinutes: null,
    })
  })

  it('aMidnightStartWithNoEndSaysItIsSavedAsADateOnly', async () => {
    const note = 'A 00:00 start with no end is saved as a date only.'
    mount()
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'add a time' }))
    expect(screen.queryByText(note)).toBeNull() // 09:00
    fireEvent.change(screen.getByLabelText('On time'), { target: { value: '00:00' } })
    expect(screen.getByText(note)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'add an end' }))
    expect(screen.queryByText(note)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'remove end' }))
    expect(screen.getByText(note)).toBeInTheDocument()
  })

  it('completionModeSeedsItsAnchorToTodayNotTodayPlusN', async () => {
    mount()
    await userEvent.click(screen.getByRole('tab', { name: 'After I complete it' }))
    expect(screen.getByLabelText('Next due date')).toHaveValue(TODAY)
    fireEvent.change(screen.getByLabelText('After'), { target: { value: '14' } })
    expect(screen.getByLabelText('Next due date')).toHaveValue(TODAY)
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'WEEK' } })
    expect(screen.getByLabelText('Next due date')).toHaveValue(TODAY)
  })

  // ===========================================================================
  // M15 §4.3 — the `modes` prop: a display filter over the existing tablist,
  // and nothing else (W1-W3).
  // ===========================================================================

  it('whenFieldsShowsAllFourModesByDefault', () => {
    mount() // no `modes` prop — every pre-M15 mount
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual([
      'No date',
      'On a date',
      'On a schedule',
      'After I complete it',
    ])
  })

  it('whenFieldsRestrictsItsTablistToTheModesGiven', () => {
    mount({ kind: 'none' }, ['once', 'calendar'])
    let tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['On a date', 'On a schedule'])
    expect(screen.queryByRole('tab', { name: 'No date' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'After I complete it' })).toBeNull()

    mount({ kind: 'none' }, ['none', 'completion'])
    tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['No date', 'After I complete it'])
    expect(screen.queryByRole('tab', { name: 'On a date' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'On a schedule' })).toBeNull()
  })

  it('restrictingModesChangesNoEmittedValue', async () => {
    const value: WhenValue = { kind: 'none' }
    const restricted = mount(value, ['once', 'calendar'])
    const restrictedMountCall = restricted.mock.calls[0][0]
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })
    const restrictedFinal = last(restricted)

    const unrestricted = mount(value)
    const unrestrictedMountCall = unrestricted.mock.calls[0][0]
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })
    const unrestrictedFinal = last(unrestricted)

    expect(restrictedMountCall).toEqual(unrestrictedMountCall)
    expect(restrictedFinal).toEqual(unrestrictedFinal)
  })
})
