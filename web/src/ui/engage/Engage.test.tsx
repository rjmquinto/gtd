import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { readRoute } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, ts } from '../../test/seed'
import type { BootState } from '../../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

describe('Engage', () => {
  it('engageDefaultView', async () => {
    await seedItem({ id: 'b', title: 'newer action', status: 'next_action', created_at: ts(20) })
    await seedItem({ id: 'a', title: 'older action', status: 'next_action', created_at: ts(10) })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)

    const nextTab = await screen.findByRole('tab', { name: 'Next' })
    expect(nextTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText(/minute/i)).toBeNull()
    expect(screen.queryByText(/energy/i)).toBeNull()

    await screen.findByText('older action')
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('older action')
    expect(rows[1]).toHaveTextContent('newer action')
  })

  it('engageFilterChipsUpdateUrlAndList', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'nh', title: 'next home', status: 'next_action' })
    await seedItem({ id: 'wh', title: 'wait home', status: 'waiting_for' })
    await seedItem({ id: 'nx', title: 'next untagged', status: 'next_action' })
    await seedLink('l1', 'nh', 'home')
    await seedLink('l2', 'wh', 'home')

    // Not a test of the default view: ask for Next explicitly.
    renderAppAt('/engage?list=next')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByText('next home')
    await screen.findByText('next untagged')

    await userEvent.click(await screen.findByRole('button', { name: '@home' }))
    await waitFor(() =>
      expect(window.location.search).toBe('?list=next&ctx=home'),
    )
    await waitFor(() =>
      expect(screen.queryByText('next untagged')).toBeNull(),
    )

    await userEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    await waitFor(() =>
      expect(window.location.search).toBe('?list=waiting&ctx=home'),
    )
    await screen.findByText('wait home')
    expect(screen.queryByText('next home')).toBeNull()
  })

  it('engageFiltersSurviveReload', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'wh', title: 'wait home', status: 'waiting_for' })
    await seedItem({ id: 'nh', title: 'next home', status: 'next_action' })
    await seedLink('l1', 'wh', 'home')
    await seedLink('l2', 'nh', 'home')

    renderAppAt('/engage?list=waiting&ctx=home')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    expect(await screen.findByRole('tab', { name: 'Waiting' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(
      await screen.findByRole('button', { name: '@home' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText('wait home')
    expect(screen.queryByText('next home')).toBeNull()
  })

  // C22 — engageTabsAreScheduledNextWaitingSomeday
  it('engageTabsAreScheduledNextWaitingSomeday', async () => {
    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    const tabs = await screen.findAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Scheduled',
      'Next',
      'Waiting',
      'Someday',
    ])
  })

  // C23, amended in 1.6.1: Engage opens on Scheduled, not Next.
  it('engageWithNoListParamSelectsScheduled', async () => {
    const first = renderAppAt('/engage')
    const tabs = await screen.findAllByRole('tab')
    const scheduledTab = tabs.find((t) => t.textContent === 'Scheduled')!
    expect(scheduledTab).toHaveAttribute('aria-selected', 'true')
    expect(tabs.indexOf(scheduledTab)).toBe(0)
    const nextTab = tabs.find((t) => t.textContent === 'Next')!
    expect(nextTab).toHaveAttribute('aria-selected', 'false')
    first.unmount()

    // an unknown list falls back to the default too
    renderAppAt('/engage?list=zzz')
    const tabs2 = await screen.findAllByRole('tab')
    const scheduledTab2 = tabs2.find((t) => t.textContent === 'Scheduled')!
    expect(scheduledTab2).toHaveAttribute('aria-selected', 'true')
    expect(tabs2.find((t) => t.textContent === 'Next')!).toHaveAttribute('aria-selected', 'false')
  })

  it('clearAllFiltersReturnsToScheduled', async () => {
    // The empty state's button resets to the DEFAULT view, which is Scheduled
    // since 1.6.1 — not Next.
    renderAppAt('/engage?list=waiting')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Clear all filters' }),
    )
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Scheduled' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    )
    expect(screen.getByRole('tab', { name: 'Next' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    expect(window.location.search).toContain('list=scheduled')
  })

  it('engageCompleteRemovesRow', async () => {
    await seedItem({ id: 'x', title: 'complete via enter', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('complete via enter')

    await userEvent.keyboard('{Enter}')

    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('done')
      expect(r!.completed_at).not.toBeNull()
    })
    await waitFor(() =>
      expect(screen.queryByText('complete via enter')).toBeNull(),
    )
  })
})

describe('Engage — M12 Scheduled', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // C27 — completingFromScheduledUndoesBackIntoScheduled
  it('completingFromScheduledUndoesBackIntoScheduled', async () => {
    await seedItem({
      id: 'x',
      title: 'future one-off',
      status: 'next_action',
      occurrence_date: '2026-06-16T00:00',
    })

    render(<Engage filters={{ list: 'scheduled', contextIds: [], untagged: false }} />)
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete future one-off' })
    await userEvent.click(checkbox)

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))
    // The row actually left the Scheduled list — proves "back in Scheduled"
    // below means the row returned, not merely that it never left.
    await waitFor(() => expect(screen.queryByText('future one-off')).toBeNull())
    const undoBtn = await screen.findByRole('button', { name: 'Undo' })
    await userEvent.click(undoBtn)

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    await screen.findByText('future one-off')
  })

  // C28 — aRepeatCompletedInNextReappearsOnlyInScheduled
  it('aRepeatCompletedInNextReappearsOnlyInScheduled', async () => {
    await seedItem({
      id: 'r',
      title: 'weekly standup',
      status: 'next_action',
      occurrence_date: '2026-06-15T09:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'r',
    })

    // The row starts in Next; the default view is Scheduled since 1.6.1.
    renderAppAt('/engage?list=next')
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete weekly standup' })
    await userEvent.click(checkbox)

    await waitFor(() => expect(screen.queryByText('weekly standup')).toBeNull())
    expect(screen.queryAllByText('weekly standup')).toHaveLength(0)

    const nextTab = screen.getByRole('tab', { name: 'Next' })
    await userEvent.click(nextTab)
    expect(screen.queryByText('weekly standup')).toBeNull()

    const scheduledTab = screen.getByRole('tab', { name: 'Scheduled' })
    await userEvent.click(scheduledTab)
    const row = (await screen.findByText('weekly standup')).closest('li')!
    expect(within(row).getByText(/^Mon 22 Jun, 9am$/)).toBeInTheDocument()
    expect(within(row).getByRole('img')).toBeInTheDocument()
  })
})
