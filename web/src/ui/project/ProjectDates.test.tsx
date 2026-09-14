// M5 §9.7 — project detail: the deferred-leader badge, the duplicate-series
// badge and its one-tap clearing, and the recurring-completion slot re-derive.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { localToday } from '../../db/queries'
import { nextOccurrence, parseRule } from '../../domain/recurrence'
import { seedItem, seedProject, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

describe('ProjectDetail — M10 one-off dates', () => {
  it('projectRowMenuSaysDatesDeferWhen', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'set a date', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByRole('button', { name: 'Actions for set a date' }))

    const entry = screen.getByRole('button', { name: 'Dates: defer, when…' })
    expect(entry).toBeInTheDocument()
    await userEvent.click(entry)
    expect(screen.getByLabelText('Defer until')).toBeInTheDocument()
  })

  it('projectSlotIgnoresAOneOffsDate', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'past one-off',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      occurrence_date: '2000-01-01T00:00',
    })
    await seedItem({
      id: 'M',
      title: 'later peer',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
    })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    // the past-dated one-off still fills the Next action slot
    expect(within(slot).getByText('past one-off')).toBeInTheDocument()
    expect(screen.queryByText(/STALLED/)).toBeNull()
  })
})

describe('ProjectDetail — M5 dates & recurrence', () => {
  it('projectDetailBadgesDeferredLeaderAndIsNotStalled', async () => {
    await seedProject({ id: 'P', title: 'Trip', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'book flights',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      defer_date: '2099-04-01',
    })
    await seedItem({
      id: 'M',
      title: 'pack bags',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
    })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('book flights')).toBeInTheDocument()
    expect(within(slot).getByText('From Wed 1 Apr')).toBeInTheDocument()
    expect(screen.queryByText(/STALLED/)).toBeNull()
  })

  it('duplicateSeriesBadgeAppearsAndClearsOnDelete', async () => {
    await seedProject({ id: 'P', title: 'Chores', status: 'active' })
    await seedItem({
      id: 'i1',
      title: 'water plants',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedItem({
      id: 'i2',
      title: 'water plants',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T00:00',
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await waitFor(() =>
      expect(
        screen.getAllByText('Repeating: 2 open — keep one'),
      ).toHaveLength(2),
    )

    // delete the non-leader instance via its row menu
    await userEvent.click(
      screen.getAllByRole('button', { name: 'Actions for water plants' })[1],
    )
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(screen.queryByText('Repeating: 2 open — keep one')).toBeNull(),
    )
    expect((await db.items.get('i2'))!.deleted_at).not.toBeNull()
    expect((await db.items.get('i1'))!.deleted_at).toBeNull()
    await settle()
  })

  it('completingRecurringLeaderRederivesSlotToTheNewInstance', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'take out bins',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      series_id: 'L',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedItem({
      id: 'M',
      title: 'other action',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
    })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('take out bins')).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Complete take out bins' }),
    )

    // the completed leader leaves the leader set; the minted instance carries
    // the same sort_key, so it takes the slot with NO promote write.
    await waitFor(async () => {
      const items = await db.items.where('series_id').equals('L').toArray()
      expect(items).toHaveLength(2)
    })
    const all = await db.items.where('series_id').equals('L').toArray()
    const minted = all.find((i) => i.id !== 'L')!
    const expectedOcc = nextOccurrence(
      parseRule('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO'),
      '2026-03-02T00:00',
      localToday(),
    )
    expect(minted.status).toBe('next_action')
    expect(minted.source_item_id).toBe('L')
    expect(minted.occurrence_date).toBe(expectedOcc)
    expect(minted.sort_key).toBe(1)

    // exactly two rows written: the completion and the mint. No promote on M.
    expect((await db.outbox.toArray()).map((e) => e.id).sort()).toEqual(
      ['L', minted.id].sort(),
    )
    await settle()
  })
})

const HEADING_CLASS =
  'sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold'

// M12 §3.1 — the task's name on top of the project row's Dates panel.
describe('ProjectDetail — M12 the task name is on top', () => {
  // C17 — projectDatesPanelShowsTheTaskNameOnTop
  it('projectDatesPanelShowsTheTaskNameOnTop', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'set a date', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByRole('button', { name: 'Actions for set a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Dates: defer, when…' }))

    const panel = await screen.findByLabelText('Edit dates')
    const row = panel.closest('li')!
    expect(row).toBeInTheDocument()
    const heading = panel.firstElementChild as HTMLElement
    expect(heading.tagName).toBe('H2')
    expect(heading.textContent).toBe('set a date')
    expect(heading.className).toBe(HEADING_CLASS)
  })
})
