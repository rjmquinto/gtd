// M5 §9.7 — the clarify organize panel's date and recurrence controls, driven
// end to end through <Clarify> to Dexie.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import { db } from '../../db/schema'
import { localToday } from '../../db/queries'
import { addDays } from '../../domain/dates'
import { describeRule } from '../dates/describeRule'
import { seedContext, seedItem, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

async function openOrganize(): Promise<void> {
  await screen.findByText('branch')
  await userEvent.keyboard('a')
  await userEvent.keyboard('n')
  await screen.findByLabelText('Organize')
}

async function commit(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Commit' }))
  await screen.findByText(/inbox zero/i)
  await settle()
}

function setDate(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('clarify organize panel — dates & recurrence', () => {
  it('clarifyOrganizePanelHasFiveControls', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await openOrganize()

    expect(screen.getByLabelText('Contexts')).toBeInTheDocument()
    expect(screen.getByLabelText('Project')).toBeInTheDocument()
    const defer = screen.getByLabelText('Defer until')
    const due = screen.getByLabelText('Due')
    expect(defer).toHaveAttribute('type', 'date')
    expect(due).toHaveAttribute('type', 'date')
    expect(defer.className).toContain('text-base')
    expect(due.className).toContain('text-base')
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

    setDate('Defer until', '2026-04-01')
    await commit()

    const r = await db.items.get('x')
    expect(r!.status).toBe('next_action')
    expect(r!.defer_date).toBe('2026-04-01')
    expect(r!.due_date).toBeNull()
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

    const seeded = addDays(localToday(), 14)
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
    await userEvent.keyboard('u')
    expect(screen.getByLabelText('Due')).toHaveFocus()

    await userEvent.click(screen.getByText('Organize'))
    await userEvent.keyboard('r')
    expect(
      screen.getByRole('tab', { name: 'Does not repeat' }),
    ).toHaveFocus()

    // a literal 'd' typed into the focused date input does nothing else
    screen.getByLabelText('Defer until').focus()
    await userEvent.keyboard('d')
    expect((await db.items.get('x'))!.status).toBe('inbox')
  })
})
