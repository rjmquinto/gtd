// M6 §4 / §10.7 — the pinned "Needs a next action (N)" section at the top of the
// Projects list. Purely presentational: stalled projects are MOVED into the
// section (never duplicated), the section is absent at N === 0, and every group
// sorts by (title, id).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { ProjectList, byTitleThenId } from './ProjectList'
import type { ProjectSummary } from '../../db/queries'
import { addProjectAction } from '../../db/mutate'
import { seedItem, seedProject, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

function headings(): string[] {
  return screen
    .getAllByRole('heading', { level: 2 })
    .map((h) => h.textContent ?? '')
}

describe('ProjectList — stalled section', () => {
  it('stalledProjectsAppearInAPinnedSectionWithACount', async () => {
    await seedProject({ id: 'K', title: 'Kitchen remodel', status: 'active' })
    await seedProject({ id: 'T', title: 'Tax return', status: 'active' })
    await seedProject({ id: 'B', title: 'Book club', status: 'active' })
    await seedItem({ id: 'b1', title: 'Read ch. 4', status: 'next_action', project_id: 'B', sort_key: 1 })
    await seedProject({ id: 'S', title: 'Learn piano', status: 'someday' })

    render(<ProjectList />)
    await screen.findByText('Needs a next action (2)')

    // section header is first, and comes before the Active header
    const hs = headings()
    expect(hs[0]).toBe('Needs a next action (2)')
    expect(hs.indexOf('Needs a next action (2)')).toBeLessThan(hs.indexOf('Active'))

    const section = screen.getByRole('heading', { name: 'Needs a next action (2)' })
      .parentElement as HTMLElement
    expect(within(section).getByText('Kitchen remodel')).toBeInTheDocument()
    expect(within(section).getByText('Tax return')).toBeInTheDocument()
    expect(within(section).queryByText('Learn piano')).toBeNull()
    expect(within(section).queryByText('Book club')).toBeNull()
    await settle()
  })

  it('stalledProjectIsNotDuplicatedInActive', async () => {
    await seedProject({ id: 'K', title: 'Kitchen remodel', status: 'active' })
    await seedProject({ id: 'B', title: 'Book club', status: 'active' })
    await seedItem({ id: 'b1', status: 'next_action', project_id: 'B', sort_key: 1 })

    render(<ProjectList />)
    await screen.findByText('Needs a next action (1)')

    expect(screen.getAllByText('Kitchen remodel')).toHaveLength(1)
    await settle()
  })

  it('stalledSectionAbsentWhenNothingIsStalled', async () => {
    await seedProject({ id: 'A', title: 'Alpha', status: 'active' })
    await seedItem({ id: 'a1', status: 'next_action', project_id: 'A', sort_key: 1 })
    await seedProject({ id: 'B', title: 'Beta', status: 'active' })
    await seedItem({ id: 'b1', status: 'next_action', project_id: 'B', sort_key: 1 })

    render(<ProjectList />)
    await screen.findByText('Alpha')

    expect(screen.queryByText(/Needs a next action/)).toBeNull()
    await settle()
  })

  it('stalledSectionDisappearsWhenTheLastOneIsFixed', async () => {
    await seedProject({ id: 'K', title: 'Kitchen remodel', status: 'active' })
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const reloadSpy = vi.fn()
    const orig = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...orig, reload: reloadSpy },
    })

    render(<ProjectList />)
    await screen.findByText('Needs a next action (1)')

    await addProjectAction('K', 'Measure the counters')

    await waitFor(() =>
      expect(screen.queryByText(/Needs a next action/)).toBeNull(),
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reloadSpy).not.toHaveBeenCalled()
    const { db } = await import('../../db/schema')
    expect(await db.outbox.count()).toBe(1)

    Object.defineProperty(window, 'location', { configurable: true, value: orig })
    await settle()
  })

  it('stalledCountDecrementsLive', async () => {
    await seedProject({ id: 'K', title: 'Kitchen remodel', status: 'active' })
    await seedProject({ id: 'T', title: 'Tax return', status: 'active' })

    render(<ProjectList />)
    await screen.findByText('Needs a next action (2)')

    await addProjectAction('K', 'Measure the counters')

    await screen.findByText('Needs a next action (1)')
    await screen.findByText('Measure the counters')
    // the fixed project is now under Active with its next-action title
    const active = screen.getByRole('heading', { name: 'Active' })
      .parentElement as HTMLElement
    expect(within(active).getByText('Kitchen remodel')).toBeInTheDocument()
    expect(within(active).getByText('Measure the counters')).toBeInTheDocument()
    await settle()
  })

  it('stalledBadgeStillRendersInsideTheSection', async () => {
    await seedProject({ id: 'K', title: 'Kitchen remodel', status: 'active' })

    render(<ProjectList />)
    const section = (await screen.findByRole('heading', {
      name: 'Needs a next action (1)',
    })).parentElement as HTMLElement

    expect(within(section).getByText('no next action')).toBeInTheDocument()
    await settle()
  })

  it('deferredLeaderProjectIsNotInTheStalledSection', async () => {
    // isStalled / leadingNextActionId are date-blind: a deferred leader still
    // leads, so the project is not stalled.
    await seedProject({ id: 'P', title: 'Plan trip', status: 'active' })
    await seedItem({
      id: 'p1',
      title: 'Book flights',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      defer_date: '2099-04-01',
    })

    render(<ProjectList />)
    await screen.findByText('Plan trip')

    expect(screen.queryByText(/Needs a next action/)).toBeNull()
    const active = screen.getByRole('heading', { name: 'Active' })
      .parentElement as HTMLElement
    expect(within(active).getByText('Book flights')).toBeInTheDocument()
    await settle()
  })

  it('nonActiveProjectsAreNeverStalled', async () => {
    await seedProject({ id: 'S', title: 'someday one', status: 'someday' })
    await seedProject({ id: 'D', title: 'done one', status: 'done' })
    await seedProject({ id: 'X', title: 'dropped one', status: 'dropped' })

    render(<ProjectList />)
    await screen.findByText('someday one')

    expect(screen.queryByText(/Needs a next action/)).toBeNull()
    expect(screen.queryByText('no next action')).toBeNull()
    await settle()
  })

  it('projectGroupComparatorBreaksTitleTiesById', () => {
    // The (title, id) comparator must be a TOTAL order: colliding titles are
    // broken by ascending id. Fed a deliberately scrambled array so the result
    // does NOT come for free from a stable sort of already-ordered input —
    // removing the `a.id < b.id` branch from byTitleThenId fails this.
    const scrambled = [
      { id: 'c', title: 'Same' },
      { id: 'a', title: 'Same' },
      { id: 'b', title: 'Same' },
      { id: 'z', title: 'Alpha' },
      { id: 'm', title: 'Alpha' },
    ] as ProjectSummary[]
    const sorted = [...scrambled].sort(byTitleThenId).map((s) => `${s.title}:${s.id}`)
    expect(sorted).toEqual(['Alpha:m', 'Alpha:z', 'Same:a', 'Same:b', 'Same:c'])
  })

  it('projectGroupsSortDeterministically', async () => {
    // Colliding titles; scrambled insert order. The Active group lands in
    // (title, id) order and is stable across renders. Each project's next-action
    // title carries its id so the rendered order is observable per row.
    const specs = [
      { id: 'p3', title: 'Same' },
      { id: 'p1', title: 'Same' },
      { id: 'p2', title: 'Same' },
      { id: 'a2', title: 'Beta' },
      { id: 'a1', title: 'Alpha' },
    ]
    for (const s of specs) {
      await seedProject({ id: s.id, title: s.title, status: 'active' })
      await seedItem({
        id: s.id + '-n',
        title: s.id,
        status: 'next_action',
        project_id: s.id,
        sort_key: 1,
      })
    }

    const { unmount } = render(<ProjectList />)
    await screen.findByText('Alpha')
    const activeOrder = () => {
      const active = screen.getByRole('heading', { name: 'Active' })
        .parentElement as HTMLElement
      return within(active)
        .getAllByRole('button')
        .map((b) => `${b.querySelector('span')?.textContent}:${b.querySelectorAll('span')[1]?.textContent}`)
    }
    const order1 = activeOrder()
    expect(order1).toEqual([
      'Alpha:a1',
      'Beta:a2',
      'Same:p1',
      'Same:p2',
      'Same:p3',
    ])
    unmount()
    await settle()

    render(<ProjectList />)
    await screen.findByText('Alpha')
    expect(activeOrder()).toEqual(order1)
    await settle()
  })

  it('stalledSectionSortsByTitleThenId', async () => {
    // Two stalled projects with a colliding title — the section orders them
    // (title, id), same rule as every other group.
    await seedProject({ id: 'sB', title: 'Cleanup', status: 'active' })
    await seedItem({ id: 'sB-x', title: 'x', status: 'someday', project_id: 'sB' })
    await seedProject({ id: 'sA', title: 'Cleanup', status: 'active' })
    await seedItem({ id: 'sA-x', title: 'x', status: 'someday', project_id: 'sA' })
    await seedItem({ id: 'sA-y', title: 'y', status: 'someday', project_id: 'sA' })

    render(<ProjectList />)
    const section = (await screen.findByRole('heading', {
      name: 'Needs a next action (2)',
    })).parentElement as HTMLElement

    const rows = within(section)
      .getAllByRole('button')
      .map((b) => b.textContent ?? '')
    // sA (id 'sA' < 'sB'), same title, so first — it has 2 open items, sB has 1.
    expect(rows[0]).toContain('2 open')
    expect(rows[1]).toContain('1 open')
    await settle()
  })
})
