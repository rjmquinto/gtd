// M21 — an Engage task made a project: the row menu's "Make it a project…",
// Clarify's Project step at /engage/project/<id>, Create and leaving. See
// docs/m21-task-to-project-design.md §6.
//
// Rendered through the Engage harness, which routes the list, the M18 editor
// and this step exactly as App does. The project page itself is not part of
// the harness: after Create the tests check the URL and the rows.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { db, type ProjectRow } from '../../db/schema'
import { projectSummaries } from '../../db/queries'
import { navigate } from '../../nav'
import type { EngageFilters } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'
import { renderEngage, renderEngageAt, showList } from '../../test/engageHarness'

const nextFilters: EngageFilters = { list: 'next', contextIds: [], untagged: false }
const waitingFilters: EngageFilters = { list: 'waiting', contextIds: [], untagged: false }

const GONE = 'This task was changed elsewhere and can’t be edited here.'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

async function openMenu(title: string) {
  const box = await screen.findByRole('checkbox', { name: `Complete ${title}` })
  const row = box.closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: `Actions for ${title}` }))
  return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
}

// openStep: ⋯ → Make it a project…, resolving to queries scoped to the form.
async function openStep(title: string) {
  const menu = await openMenu(title)
  await userEvent.click(menu.getByRole('button', { name: 'Make it a project…' }))
  await screen.findByRole('heading', { name: 'Make it a project' })
  return within(screen.getByRole('group', { name: 'Project' }))
}

async function create(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
}

async function back(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
}

async function newProject(excludeId?: string) {
  let found: ProjectRow | undefined
  await waitFor(async () => {
    found = (await db.projects.toArray()).find((p) => p.id !== excludeId)
    expect(found).toBeDefined()
  })
  return found!
}

async function listIsBack(search: string): Promise<void> {
  await screen.findByRole('heading', { name: 'Engage' })
  expect(window.location.pathname).toBe('/engage')
  expect(window.location.search).toBe(search)
}

describe('M21 — the row menu entry', () => {
  it('rowMenuOffersMakeItAProjectOnEveryTab', async () => {
    await seedItem({
      id: 's',
      title: 'Dentist',
      status: 'next_action',
      occurrence_date: '2099-03-09',
    })
    await seedItem({ id: 'n', title: 'Email Alex', status: 'next_action' })
    await seedItem({ id: 'w', title: 'Quote', status: 'waiting_for', delegated_to: 'Sam' })
    await seedItem({ id: 'd', title: 'Learn Go', status: 'someday' })
    renderEngage({ list: 'scheduled', contextIds: [], untagged: false })

    for (const [list, title] of [
      ['scheduled', 'Dentist'],
      ['next', 'Email Alex'],
      ['waiting', 'Quote'],
      ['someday', 'Learn Go'],
    ] as const) {
      await showList({ list, contextIds: [], untagged: false })
      const menu = await openMenu(title)
      const entries = menu.getAllByRole('button')
      // The last entry, on every tab.
      expect(entries[entries.length - 1]).toHaveAccessibleName('Make it a project…')
    }
    // Opening the menu writes nothing.
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })
})

describe('M21 — the seed', () => {
  it('makeItAProjectSeedsTitleOutcomeAndDescriptionActionBlank', async () => {
    await seedItem({
      id: 'x',
      title: 'Renew passport',
      note: 'photos, old passport',
      status: 'next_action',
    })
    renderEngage({ list: 'next', contextIds: [], untagged: false })
    const f = await openStep('Renew passport')

    expect(f.getByLabelText('Project title')).toHaveValue('Renew passport')
    expect(f.getByLabelText('Outcome')).toHaveValue('Renew passport')
    expect(f.getByLabelText('Project description')).toHaveValue('photos, old passport')
    expect(f.getByLabelText('Next action')).toHaveValue('')
    await waitFor(() => expect(f.getByLabelText('Next action')).toHaveFocus())
    expect(window.location.pathname).toBe('/engage/project/x')
    expect(window.location.search).toBe('?list=next')
    expect(window.history.state).toEqual({ fromList: true })
    // Opening only navigates.
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('makeItAProjectDropsContextsDatesAndWho', async () => {
    await seedContext('c1', '@phone')
    await seedItem({
      id: 'x',
      title: 'Quote',
      status: 'waiting_for',
      delegated_to: 'Sam',
      defer_date: '2099-01-01',
      occurrence_date: '2099-03-09',
    })
    await seedLink('l1', 'x', 'c1')
    renderEngage(waitingFilters)
    const f = await openStep('Quote')

    // The first action starts as a plain Next with no who.
    expect(f.queryByLabelText('Waiting for who')).toBeNull()
    await userEvent.type(f.getByLabelText('Next action'), 'Call Sam')
    await create()
    const p = await newProject()
    const [action] = (await db.items.toArray()).filter((i) => i.project_id === p.id)
    expect(action.title).toBe('Call Sam')
    expect(action.status).toBe('next_action')
    expect(action.delegated_to).toBe('')
    expect(action.defer_date).toBeNull()
    expect(action.occurrence_date).toBeNull()
    const links = (await db.item_contexts.toArray()).filter(
      (l) => l.item_id === action.id && l.live === 1,
    )
    expect(links).toHaveLength(0)
    await settle()
  })
})

describe('M21 — Create', () => {
  it('createTrashesTaskAndReplacesWithProjectPage', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', note: 'photos', status: 'next_action' })
    renderEngage(nextFilters)
    await openStep('Renew passport')
    const lengthBefore = window.history.length

    await create()
    const p = await newProject()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
    // Replaced, not pushed.
    expect(window.history.length).toBe(lengthBefore)
    expect(p.title).toBe('Renew passport')
    expect(p.outcome).toBe('Renew passport')
    expect(p.note).toBe('photos')
    expect(p.source_item_id).toBe('x')
    expect((await db.items.get('x'))!.status).toBe('trash')

    // Back from the project page lands on the same Engage tab, without the task.
    act(() => window.history.back())
    await listIsBack('?list=next')
    await settle()
    expect(screen.queryByTitle('Renew passport')).toBeNull()
  })

  it('createWithFirstActionShowsItUnderProjectOnEngage', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    const f = await openStep('Renew passport')
    await userEvent.type(f.getByLabelText('Next action'), 'Book a photo')

    await create()
    const p = await newProject()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
    const [action] = (await db.items.toArray()).filter((i) => i.project_id === p.id)
    expect(action.source_item_id).toBe('x')

    act(() => window.history.back())
    await listIsBack('?list=next')
    expect(await screen.findByTitle('Book a photo')).toBeInTheDocument()
    expect(screen.queryByTitle('Renew passport')).toBeNull()
    await settle()
  })

  it('blankFirstActionCreatesStalledProject', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    await openStep('Renew passport')

    await create()
    const p = await newProject()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
    const summary = (await projectSummaries()).find((s) => s.id === p.id)!
    expect(summary.stalled).toBe(true)
    expect(summary.openCount).toBe(0)
    await settle()
  })

  it('projectActionBecomesStandaloneProjectOldProjectLosesIt', async () => {
    await seedProject({ id: 'P', title: 'Kitchen' })
    await seedItem({
      id: 'x',
      title: 'Replace the sink',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
    })
    renderEngage(nextFilters)
    const f = await openStep('Replace the sink')
    await userEvent.type(f.getByLabelText('Next action'), 'Measure the cabinet')

    await create()
    const q = await newProject('P')
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + q.id))
    expect((await db.items.get('x'))!.status).toBe('trash')
    const summaries = await projectSummaries()
    // The new project stands alone and leads with its own action.
    expect(summaries.find((s) => s.id === q.id)!.stalled).toBe(false)
    // The old project lost its only action.
    const old = summaries.find((s) => s.id === 'P')!
    expect(old.openCount).toBe(0)
    expect(old.stalled).toBe(true)
    await settle()
  })

  it('createDoesNotFlashGone', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    await openStep('Renew passport')

    let flashed = false
    const obs = new MutationObserver(() => {
      if (document.body.textContent?.includes(GONE)) flashed = true
    })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      await create()
      const p = await newProject()
      await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
      await settle()
    } finally {
      obs.disconnect()
    }
    expect(flashed).toBe(false)
  })
})

describe('M21 — leaving', () => {
  it('backUntouchedReturnsToSameTabWithoutDialogWritingNothing', async () => {
    await seedItem({ id: 'x', title: 'Quote', status: 'waiting_for', delegated_to: 'Sam' })
    renderEngage(waitingFilters)
    await openStep('Quote')
    await settle()

    await back()
    await listIsBack('?list=waiting')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await db.outbox.count()).toBe(0)
    expect(await db.projects.count()).toBe(0)
    expect((await db.items.get('x'))!.status).toBe('waiting_for')
    expect(await screen.findByTitle('Quote')).toBeInTheDocument()
    await settle()
  })

  it('backAfterEditAsksToDiscard', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    const f = await openStep('Renew passport')
    await userEvent.type(f.getByLabelText('Outcome'), ' by March')

    await back()
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard your changes?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(f.getByLabelText('Outcome')).toHaveValue('Renew passport by March')
    expect(window.location.pathname).toBe('/engage/project/x')

    await back()
    const again = await screen.findByRole('alertdialog')
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }))
    await listIsBack('?list=next')
    expect(await db.outbox.count()).toBe(0)
    expect(await db.projects.count()).toBe(0)
    expect((await db.items.get('x'))!.status).toBe('next_action')
    await settle()
  })

  it('tabBarLeaveWithChangesAsks', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    const f = await openStep('Renew passport')
    await userEvent.type(f.getByLabelText('Next action'), 'Book a photo')

    act(() => navigate('/inbox'))
    let dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(window.location.pathname).toBe('/engage/project/x')
    expect(f.getByLabelText('Next action')).toHaveValue('Book a photo')

    act(() => navigate('/inbox'))
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('coldDeepLinkBackReplacesWithEngage', async () => {
    await seedItem({ id: 'x', title: 'Learn Go', status: 'someday' })
    renderEngageAt('/engage/project/x?list=someday')
    await screen.findByRole('heading', { name: 'Make it a project' })
    await settle()
    const lengthBefore = window.history.length

    await back()
    await listIsBack('?list=someday')
    expect(window.history.length).toBe(lengthBefore)
    await settle()
  })

  it('taskChangedElsewhereShowsGone', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    const f = await openStep('Renew passport')
    await userEvent.type(f.getByLabelText('Next action'), 'Book a photo')

    await act(async () => {
      await db.items.update('x', { status: 'done' })
    })
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create project' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await listIsBack('?list=next')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await db.projects.count()).toBe(0)
    await settle()
  })
})

describe('M22 — Other actions from the Engage door', () => {
  it('engageMakeProjectWithOthersWritesThem', async () => {
    await seedItem({ id: 'x', title: 'Renew passport', status: 'next_action' })
    renderEngage(nextFilters)
    const f = await openStep('Renew passport')
    await userEvent.type(f.getByLabelText('Next action'), 'Book a photo')
    await userEvent.type(f.getByLabelText('Add another action'), 'Fill in the form{Enter}')
    await userEvent.type(f.getByLabelText('Add another action'), 'Pay the fee')

    await create()
    const p = await newProject()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
    const acts = (await db.items.toArray())
      .filter((i) => i.project_id === p.id)
      .sort((a, b) => a.sort_key - b.sort_key)
    expect(acts.map((a) => a.title)).toEqual(['Book a photo', 'Fill in the form', 'Pay the fee'])
    expect(acts.every((a) => a.source_item_id === 'x')).toBe(true)
    await settle()
  })
})
