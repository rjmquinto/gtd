import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { readRoute } from '../../routes'
import { deleteContext } from '../../db/mutate'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, settle, ts } from '../../test/seed'
import type { BootState } from '../../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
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

  // Restores half (b) of the retired engageScheduledTabListsTickler (M14's
  // X12 wrongly claimed C5 absorbed it — C5 renders <Engage filters={…}>
  // directly and never touches the URL): a cold, explicit deep link to
  // Scheduled must render with that tab selected AND list the dated work,
  // not just fall back to the default (engageWithNoListParamSelectsScheduled
  // covers the no-param/garbage-param fallback).
  it('aScheduledDeepLinkSelectsTheTabAndListsDatedWork', async () => {
    await seedItem({
      id: 'd',
      title: 'dated work',
      status: 'next_action',
      occurrence_date: '2099-01-01T00:00',
    })

    renderAppAt('/engage?list=scheduled')

    await screen.findByText('dated work')
    expect(screen.getByRole('tab', { name: 'Scheduled' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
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

  // C28 — aRepeatCompletedInScheduledReappearsInScheduled (M14: a schedule
  // repeat is always in Scheduled, never in Next).
  it('aRepeatCompletedInScheduledReappearsInScheduled', async () => {
    await seedItem({
      id: 'r',
      title: 'weekly standup',
      status: 'next_action',
      occurrence_date: '2026-06-15T09:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'r',
    })

    // The row starts in Scheduled — the default view since 1.6.1.
    renderAppAt('/engage?list=scheduled')
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete weekly standup' })
    await userEvent.click(checkbox)

    // The minted successor carries the same title forward (mintOps), so it
    // is the SAME title span — poll the DOM re-resolving the row and assert
    // on its new date, not on the title disappearing.
    await waitFor(() => {
      const row = screen.getByText('weekly standup').closest('li')!
      expect(within(row).getByText(/^Mon 22 Jun, 9am$/)).toBeInTheDocument()
    })
    expect(screen.queryAllByText('weekly standup')).toHaveLength(1)

    const nextTab = screen.getByRole('tab', { name: 'Next' })
    await userEvent.click(nextTab)
    // Wait for the Next query to resolve: until it does, useLiveQuery keeps
    // showing the previous tab's rows, so an immediate assert is a race.
    await screen.findByText('Nothing matches. Loosen a filter.')
    expect(screen.queryByText('weekly standup')).toBeNull()

    const scheduledTab = screen.getByRole('tab', { name: 'Scheduled' })
    await userEvent.click(scheduledTab)
    const row = (await screen.findByText('weekly standup')).closest('li')!
    expect(within(row).getByText(/^Mon 22 Jun, 9am$/)).toBeInTheDocument()
    expect(within(row).getByRole('img')).toBeInTheDocument()
  })
})

// M13 — the "None" chip: filter, count, and the URL round trip.
describe('Engage — M13 the None chip', () => {
  // M18: the row title opens the full-screen editor (App routes to it).
  async function openEdit(title: string) {
    const row = screen.getByText(title).closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: `Edit ${title}` }))
    const group = within(await screen.findByRole('group', { name: `Editing ${title}` }))
    await settle()
    return group
  }

  it('noneChipSitsFirstInTheChipRowWithItsCount', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'u1', title: 'u1', status: 'next_action' })
    await seedItem({ id: 'u2', title: 'u2', status: 'next_action' })
    await seedItem({ id: 'u3', title: 'u3', status: 'next_action' })
    await seedItem({ id: 't1', title: 't1', status: 'next_action' })
    await seedLink('l1', 't1', 'home')

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    const noneChip = await screen.findByRole('button', { name: 'No context, 3 tasks' })
    expect(noneChip).toHaveTextContent('None (3)')
    expect(noneChip).toHaveAttribute('aria-pressed', 'false')
    const homeChip = screen.getByRole('button', { name: '@home' })
    expect(noneChip.parentElement).toBe(homeChip.parentElement)
    const siblings = Array.from(noneChip.parentElement!.children)
    expect(siblings[0]).toBe(noneChip)
    expect(siblings).toContain(homeChip)
  })

  it('noneChipIsAbsentWhenNothingIsUntagged', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 't1', title: 't1', status: 'next_action' })
    await seedLink('l1', 't1', 'home')

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('t1')
    expect(screen.queryByRole('button', { name: /No context/ })).toBeNull()
    expect(screen.queryByText(/None \(/)).toBeNull()
    expect(screen.getByRole('button', { name: '@home' })).toBeInTheDocument()
  })

  it('noneChipStaysWhileOnEvenAtZero', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'u1', title: 'u1', status: 'next_action' })

    renderAppAt('/engage?list=next')
    const noneChip = await screen.findByRole('button', { name: 'No context, 1 tasks' })
    await userEvent.click(noneChip)
    await waitFor(() => expect(window.location.search).toContain('untagged=1'))

    const checkbox = await screen.findByRole('checkbox', { name: 'Complete u1' })
    await userEvent.click(checkbox)
    await waitFor(() => expect(screen.queryByText('u1')).toBeNull())

    const noneAfter = await screen.findByRole('button', { name: 'No context, 0 tasks' })
    expect(noneAfter).toHaveTextContent('None (0)')
    expect(noneAfter).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText('Nothing matches. Loosen a filter.')
  })

  it('noneChipSurvivesDeletingEveryContext', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 't1', title: 'tagged one', status: 'next_action' })
    await seedLink('l1', 't1', 'home')

    renderAppAt('/engage?list=next&untagged=1')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByText('Nothing matches. Loosen a filter.')

    await deleteContext('home')

    const noneChip = await screen.findByRole('button', { name: /No context/ })
    expect(noneChip).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '@home' })).toBeNull(),
    )

    await userEvent.click(noneChip)
    await waitFor(() => expect(window.location.search).not.toContain('untagged'))
    await screen.findByText('tagged one')
  })

  it('tappingNoneFiltersToUntaggedAndUpdatesTheUrl', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'tagged', title: 'tagged', status: 'next_action' })
    await seedItem({ id: 'untagged', title: 'untagged', status: 'next_action' })
    await seedLink('l1', 'tagged', 'home')

    renderAppAt('/engage?list=next')
    await screen.findByText('tagged')
    await screen.findByText('untagged')

    const noneChip = await screen.findByRole('button', { name: 'No context, 1 tasks' })
    await userEvent.click(noneChip)

    await waitFor(() => expect(window.location.search).toBe('?list=next&untagged=1'))
    await waitFor(() => expect(screen.queryByText('tagged')).toBeNull())
    await screen.findByText('untagged')
    expect(noneChip).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(noneChip)
    await waitFor(() => expect(window.location.search).toBe('?list=next'))
    await screen.findByText('tagged')
    await screen.findByText('untagged')
  })

  it('noneAndAContextChipAreOr', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    await seedItem({ id: 'h', title: 'h task', status: 'next_action' })
    await seedItem({ id: 'w', title: 'w task', status: 'next_action' })
    await seedItem({ id: 'u', title: 'u task', status: 'next_action' })
    await seedLink('l1', 'h', 'home')
    await seedLink('l2', 'w', 'work')

    renderAppAt('/engage?list=next')
    await screen.findByText('h task')

    await userEvent.click(await screen.findByRole('button', { name: 'No context, 1 tasks' }))
    await userEvent.click(await screen.findByRole('button', { name: '@home' }))

    await waitFor(() => {
      const params = new URLSearchParams(window.location.search)
      expect(params.get('list')).toBe('next')
      expect(params.get('ctx')).toBe('home')
      expect(params.get('untagged')).toBe('1')
    })
    // The URL changes before the list re-queries, and each chip repaints the
    // list on its own: wait for the end state as a whole, not one row at a time.
    await waitFor(() => {
      expect(screen.getByText('h task')).toBeInTheDocument()
      expect(screen.getByText('u task')).toBeInTheDocument()
      expect(screen.queryByText('w task')).toBeNull()
    })
  })

  it('theCountFollowsTheSelectedTab', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'n1', title: 'n1', status: 'next_action' })
    await seedItem({ id: 'n2', title: 'n2', status: 'next_action' })
    await seedItem({ id: 'w1', title: 'w1', status: 'waiting_for' })

    renderAppAt('/engage?list=next')
    await screen.findByRole('button', { name: 'No context, 2 tasks' })

    await userEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    await screen.findByRole('button', { name: 'No context, 1 tasks' })
  })

  it('theCountDoesNotChangeWhenAContextChipIsToggled', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    await seedItem({ id: 'h', title: 'h task', status: 'next_action' })
    await seedItem({ id: 'w', title: 'w task', status: 'next_action' })
    await seedItem({ id: 'u', title: 'u task', status: 'next_action' })
    await seedLink('l1', 'h', 'home')
    await seedLink('l2', 'w', 'work')

    renderAppAt('/engage?list=next')
    await screen.findByRole('button', { name: 'No context, 1 tasks' })

    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('ctx')).toBe('home'),
    )
    // Wait for any liveQuery recompute to settle, then assert the STABLE
    // count with getBy — a findBy would also pass on a stale pre-click render
    // it happens to catch before the recompute lands, which proves nothing.
    await settle()
    expect(
      screen.getByRole('button', { name: 'No context, 1 tasks' }),
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).has('ctx')).toBe(false),
    )
    await settle()
    expect(
      screen.getByRole('button', { name: 'No context, 1 tasks' }),
    ).toBeInTheDocument()
  })

  it('clearAllFiltersClearsNoneToo', async () => {
    renderAppAt('/engage?list=waiting&ctx=home&untagged=1')
    await screen.findByText('Nothing matches. Loosen a filter.')

    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }))

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Scheduled' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    )
    const params = new URLSearchParams(window.location.search)
    expect(params.has('ctx')).toBe(false)
    expect(params.has('untagged')).toBe(false)
  })

  it('noneSurvivesAReload', async () => {
    await seedItem({ id: 'u', title: 'untagged task', status: 'next_action' })
    await seedContext('home', '@home')
    await seedItem({ id: 't', title: 'tagged task', status: 'next_action' })
    await seedLink('l1', 't', 'home')

    renderAppAt('/engage?list=next&untagged=1')
    const noneChip = await screen.findByRole('button', { name: /No context/ })
    expect(noneChip).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText('untagged task')
    expect(screen.queryByText('tagged task')).toBeNull()
  })

  it('numberKeysStillToggleContextsAndNeverNone', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    await seedItem({ id: 'u', title: 'untagged', status: 'next_action' })

    renderAppAt('/engage?list=next')
    await screen.findByRole('button', { name: 'No context, 1 tasks' })

    await userEvent.keyboard('1')
    await waitFor(() => {
      const params = new URLSearchParams(window.location.search)
      expect(params.get('ctx')).toBe('home')
    })
    await userEvent.keyboard('2')
    await waitFor(() => {
      const params = new URLSearchParams(window.location.search)
      expect(params.get('ctx')).toBe('home,work')
    })
    await userEvent.keyboard('0')

    const params = new URLSearchParams(window.location.search)
    expect(params.has('untagged')).toBe(false)
    const noneChip = screen.getByRole('button', { name: /No context/ })
    expect(noneChip).toHaveAttribute('aria-pressed', 'false')
  })

  it('removingTheLastContextFromARowMovesItIntoNone', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 't', title: 'tagged action', status: 'next_action' })
    await seedLink('l1', 't', 'home')

    const first = renderAppAt('/engage?list=next&ctx=home')
    await screen.findByText('tagged action')
    // Nothing is untagged yet.
    expect(screen.queryByRole('button', { name: /No context/ })).toBeNull()

    const group = await openEdit('tagged action')
    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    // The editor returns to the @home-filtered list, which the row has left
    // (M11's existing rule).
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing tagged action' })).toBeNull(),
    )
    await screen.findByRole('heading', { name: 'Engage' })
    await waitFor(() => expect(screen.queryByText('tagged action')).toBeNull())

    // Unmount the first tree: its own None chip (the count ignores the
    // context chips) would otherwise make the query below ambiguous as soon
    // as both trees have loaded it — a timing-dependent flake.
    await settle()
    first.unmount()
    renderAppAt('/engage?list=next')
    await screen.findByText('tagged action')
    const noneChip = await screen.findByRole('button', { name: 'No context, 1 tasks' })
    await userEvent.click(noneChip)
    await screen.findByText('tagged action')
  })

  it('theFilterBarIssuesZeroFetches', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'u', title: 'untagged', status: 'next_action' })
    await seedItem({ id: 't', title: 'tagged', status: 'next_action' })
    await seedLink('l1', 't', 'home')

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    await screen.findByText('untagged')

    await userEvent.click(await screen.findByRole('button', { name: 'No context, 1 tasks' }))
    await userEvent.click(await screen.findByRole('button', { name: '@home' }))

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
