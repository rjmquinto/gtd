// M20 — the new-project form: Clarify's Project step, /projects/new and the
// Projects tab's entry into it. See docs/m20-new-project-form-design.md §6.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from '../clarify/Clarify'
import { NewProjectScreen } from './NewProjectScreen'
import { ProjectList } from './ProjectList'
import { db } from '../../db/schema'
import { engageList, leadingNextActionId, localToday, projectSummaries } from '../../db/queries'
import { addDays } from '../../domain/dates'
import { readRoute } from '../../routes'
import { seedContext, seedItem, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  window.history.replaceState(null, '', '/clarify')
})

async function toProjectStep(title = 'Plan Mom’s 70th', note = ''): Promise<void> {
  await seedItem({ id: 'x', title, note })
  render(<Clarify />)
  await screen.findByDisplayValue(title)
  await userEvent.keyboard('a')
  await userEvent.keyboard('p')
  await screen.findByLabelText('Project title')
}

function form() {
  return within(screen.getByRole('group', { name: 'Project' }))
}

async function create(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
}

async function createdProject() {
  await waitFor(async () => expect(await db.projects.count()).toBe(1))
  return (await db.projects.toArray())[0]
}

async function actionsOf(projectId: string) {
  return (await db.items.toArray()).filter((i) => i.project_id === projectId)
}

describe('M20 — Clarify’s Project step', () => {
  it('clarifyProjectPrefillsTitleAndOutcomeNotNextAction', async () => {
    await toProjectStep()
    expect(screen.getByLabelText('Project title')).toHaveValue('Plan Mom’s 70th')
    expect(screen.getByLabelText('Outcome')).toHaveValue('Plan Mom’s 70th')
    expect(screen.getByLabelText('Next action')).toHaveValue('')
    expect(screen.getByLabelText('Project description')).toHaveValue('')
    await settle()
  })

  it('clarifyProjectSeedsDescriptionFromItemNote', async () => {
    await toProjectStep('Plan Mom’s 70th', 'budget ~20k, near Tagaytay')
    expect(screen.getByLabelText('Project description')).toHaveValue('budget ~20k, near Tagaytay')
    await create()
    const p = await createdProject()
    expect(p.note).toBe('budget ~20k, near Tagaytay')
    expect(p.outcome).toBe('Plan Mom’s 70th')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('trash'))
    await settle()
  })

  it('clarifyProjectUsesEditedTitleAndNote', async () => {
    await seedItem({ id: 'x', title: 'party', note: '' })
    render(<Clarify />)
    const t = await screen.findByDisplayValue('party')
    await userEvent.clear(t)
    await userEvent.type(t, 'Mom’s party')
    await userEvent.type(screen.getByLabelText('Note'), 'guest list first')
    ;(document.activeElement as HTMLElement).blur()
    await userEvent.keyboard('a')
    await screen.findByRole('button', { name: 'Project' })
    await userEvent.click(screen.getByRole('button', { name: 'Project' }))
    expect(await screen.findByLabelText('Project title')).toHaveValue('Mom’s party')
    expect(screen.getByLabelText('Outcome')).toHaveValue('Mom’s party')
    expect(screen.getByLabelText('Project description')).toHaveValue('guest list first')
    await settle()
  })

  it('outcomeFollowsTitleUntilEdited', async () => {
    await toProjectStep('party')
    const title = screen.getByLabelText('Project title')
    const outcome = screen.getByLabelText('Outcome')
    await userEvent.type(title, ' plan')
    expect(outcome).toHaveValue('party plan')
    await userEvent.clear(outcome)
    await userEvent.type(outcome, 'Party happens')
    await userEvent.type(title, '!')
    expect(title).toHaveValue('party plan!')
    expect(outcome).toHaveValue('Party happens')
    await settle()
  })

  it('clarifyProjectFocusesNextActionField', async () => {
    await toProjectStep()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Next action')))
    await settle()
  })

  it('clarifyProjectWithContextLandsOnEngageNextUnderThatContext', async () => {
    await seedContext('c-phone', '@phone')
    await toProjectStep()
    await userEvent.type(screen.getByLabelText('Next action'), 'Call Tita Lorna')
    await userEvent.click(await form().findByRole('button', { name: '@phone' }))
    await create()
    const p = await createdProject()
    const [a] = await actionsOf(p.id)
    expect(a.title).toBe('Call Tita Lorna')
    expect(a.status).toBe('next_action')
    expect(await leadingNextActionId(p.id)).toBe(a.id)
    const today = localToday()
    const next = await engageList({ list: 'next', contextIds: ['c-phone'], untagged: false }, today)
    expect(next.map((r) => r.id)).toEqual([a.id])
    await settle()
  })

  it('clarifyProjectWaitingShowsOnWaitingAndProjectIsStalled', async () => {
    await toProjectStep('Renew passport')
    await userEvent.type(screen.getByLabelText('Next action'), 'Appointment confirmation')
    await userEvent.click(screen.getByRole('radio', { name: 'Waiting' }))
    await userEvent.type(screen.getByLabelText('Waiting for who'), 'DFA')
    await create()
    const p = await createdProject()
    const [a] = await actionsOf(p.id)
    expect(a.status).toBe('waiting_for')
    expect(a.delegated_to).toBe('DFA')
    const waiting = await engageList({ list: 'waiting', contextIds: [], untagged: false }, localToday())
    expect(waiting.map((r) => r.id)).toContain(a.id)
    const [summary] = await projectSummaries()
    expect(summary.stalled).toBe(true) // M7's rule, unchanged
    await settle()
  })

  it('clarifyProjectDatedActionLandsOnScheduled', async () => {
    const day = addDays(localToday(), 6)
    await toProjectStep('Dentist')
    await userEvent.type(screen.getByLabelText('Next action'), 'Book cleaning')
    await userEvent.click(screen.getByRole('button', { name: 'Description and dates' }))
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: day } })
    await create()
    const p = await createdProject()
    const [a] = await actionsOf(p.id)
    expect(a.occurrence_date).toBe(`${day}T00:00`)
    const scheduled = await engageList({ list: 'scheduled', contextIds: [], untagged: false }, localToday())
    expect(scheduled.map((r) => r.id)).toContain(a.id)
    await settle()
  })

  it('clarifyProjectBlankNextActionCreatesStalledProject', async () => {
    await toProjectStep('Someday trip')
    await create()
    const p = await createdProject()
    expect(await actionsOf(p.id)).toHaveLength(0)
    const [summary] = await projectSummaries()
    expect(summary.stalled).toBe(true)
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('trash'))
    await settle()
  })

  it('clarifyProjectBadDeferShowsErrorAndWritesNothing', async () => {
    await toProjectStep('Paint')
    await userEvent.type(screen.getByLabelText('Next action'), 'Buy paint')
    await userEvent.click(screen.getByRole('button', { name: 'Description and dates' }))
    fireEvent.change(document.getElementById('new-project-defer')!, {
      target: { value: localToday() },
    })
    await create()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(await db.projects.count()).toBe(0)
    expect((await db.items.get('x'))!.status).toBe('inbox')
    await settle()
  })

  it('clarifyProjectBackReturnsToL2WritingNothing', async () => {
    await toProjectStep()
    await userEvent.type(screen.getByLabelText('Next action'), 'half-typed')
    const outboxBefore = await db.outbox.count()
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Decompose' })).toBeInTheDocument()
    expect(await db.projects.count()).toBe(0)
    expect(await db.outbox.count()).toBe(outboxBefore)
    expect((await db.items.get('x'))!.status).toBe('inbox')
    await settle()
  })

  it('newProjectFormEnterInContextFilterDoesNotSubmit', async () => {
    await toProjectStep()
    const filter = form().getByPlaceholderText('Filter or create a context…')
    await userEvent.type(filter, '@desk{Enter}')
    await settle()
    expect(await db.projects.count()).toBe(0)
    expect(screen.getByRole('group', { name: 'Project' })).toBeInTheDocument()
    // Enter in the action title does create.
    await userEvent.type(screen.getByLabelText('Next action'), 'sit down{Enter}')
    await createdProject()
    await settle()
  })
})

describe('M20 — /projects/new and the Projects tab', () => {
  it('projectsNewRouteIsNotParsedAsAnId', () => {
    expect(readRoute({ pathname: '/projects/new', search: '?title=Garage%20cleanup' })).toEqual({
      kind: 'newProject',
      title: 'Garage cleanup',
    })
    expect(readRoute({ pathname: '/projects/new', search: '' })).toEqual({ kind: 'newProject', title: '' })
    expect(readRoute({ pathname: '/projects/0190abcd', search: '' })).toEqual({
      kind: 'project',
      id: '0190abcd',
    })
  })

  it('projectListSubmitOpensNewProjectWithTitle', async () => {
    window.history.replaceState(null, '', '/projects')
    render(<ProjectList />)
    await userEvent.type(screen.getByLabelText('New project title'), 'Garage cleanup{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/projects/new'))
    expect(new URLSearchParams(window.location.search).get('title')).toBe('Garage cleanup')
    expect(window.history.state).toEqual({ fromList: true })
    expect(await db.projects.count()).toBe(0) // the list no longer creates
  })

  it('newProjectScreenCreateNavigatesToProjectReplacing', async () => {
    window.history.replaceState(null, '', '/projects')
    window.history.pushState({ fromList: true }, '', '/projects/new?title=Garage')
    const lenBefore = window.history.length
    render(<NewProjectScreen title="Garage" />)
    expect(await screen.findByLabelText('Outcome')).toHaveValue('Garage')
    await userEvent.type(screen.getByLabelText('Next action'), 'Clear the shelf')
    await create()
    const p = await createdProject()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/' + p.id))
    expect(window.history.length).toBe(lenBefore) // replaced, not pushed
    expect(p.source_item_id).toBeNull()
    expect((await actionsOf(p.id))[0].title).toBe('Clear the shelf')
  })

  it('newProjectScreenLeaveWithChangesAsksToDiscard', async () => {
    window.history.replaceState(null, '', '/projects')
    window.history.pushState({ fromList: true }, '', '/projects/new?title=Garage')
    render(<NewProjectScreen title="Garage" />)
    await screen.findByLabelText('Project title')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(window.location.pathname).toBe('/projects/new')
    await userEvent.click(within(dialog).getByRole('button', { name: /keep/i }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByLabelText('Project title')).toHaveValue('Garage')
    expect(await db.projects.count()).toBe(0)
  })

  it('newProjectScreenCleanLeaveDoesNotAsk', async () => {
    window.history.replaceState(null, '', '/projects/new')
    render(<NewProjectScreen title="" />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Project title')))
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
  })
})
