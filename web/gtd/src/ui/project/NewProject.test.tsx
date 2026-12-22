// M20 — the new-project form: Clarify's Project step, /projects/new and the
// Projects tab's entry into it. See docs/m20-new-project-form-design.md §6.
// M22 — its Other actions, and Clarify's leave guard. See
// docs/m22-project-actions-design.md §6.
// v1.33.0 — every other action's kind, who, contexts, When and defer.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from '../clarify/Clarify'
import { NewProjectForm } from './NewProjectForm'
import { NewProjectScreen } from './NewProjectScreen'
import { ProjectList } from './ProjectList'
import { db } from '../../db/schema'
import { engageList, leadingNextActionId, localToday, projectSummaries } from '../../db/queries'
import { addDays } from '../../domain/dates'
import { navigate } from '../../nav'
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
    // M22: a changed draft asks first.
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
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

// addOther types one line into "Add another action…" and presses Enter.
async function addOther(title: string): Promise<void> {
  await userEvent.type(screen.getByLabelText('Add another action'), title + '{Enter}')
}

function otherValues(): string[] {
  return screen
    .queryAllByLabelText('Other action')
    .map((el) => (el as HTMLInputElement).value)
}

// byKey: a project's live actions in sort_key order.
async function byKey(projectId: string) {
  return (await actionsOf(projectId)).sort((a, b) => a.sort_key - b.sort_key)
}

describe('M22 — Other actions on the new-project form', () => {
  it('otherActionsEnterAddsAndKeepsFocus', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    await addOther('Book caterer')
    expect(otherValues()).toEqual(['Draft guest list', 'Book caterer'])
    const add = screen.getByLabelText('Add another action')
    expect(add).toHaveValue('')
    expect(document.activeElement).toBe(add)
    expect(await db.projects.count()).toBe(0)
    await settle()
  })

  it('otherActionsEnterOnEmptyCreates', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    await userEvent.keyboard('{Enter}')
    const p = await createdProject()
    expect((await actionsOf(p.id)).map((a) => a.title)).toEqual(['Draft guest list'])
    await settle()
  })

  it('otherActionsPasteSplitsLines', async () => {
    await toProjectStep()
    await userEvent.click(screen.getByLabelText('Add another action'))
    await userEvent.paste('Draft guest list\n\n  \r\nBook caterer\nOrder cake')
    expect(otherValues()).toEqual(['Draft guest list', 'Book caterer', 'Order cake'])
    expect(screen.getByLabelText('Add another action')).toHaveValue('')
    // A one-line paste is just typing.
    await userEvent.paste('Send invites')
    expect(screen.getByLabelText('Add another action')).toHaveValue('Send invites')
    expect(otherValues()).toHaveLength(3)
    await settle()
  })

  it('otherActionsRemoveDropsTheRightRow', async () => {
    await toProjectStep()
    await addOther('One')
    await addOther('Two')
    await addOther('Three')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Two' }))
    expect(otherValues()).toEqual(['One', 'Three'])
    await create()
    const p = await createdProject()
    expect((await byKey(p.id)).map((a) => a.title)).toEqual(['One', 'Three'])
    await settle()
  })

  it('otherActionsEditInPlace', async () => {
    await toProjectStep()
    await addOther('Book cater')
    const [row] = screen.getAllByLabelText('Other action')
    await userEvent.type(row, 'er{Enter}')
    expect(otherValues()).toEqual(['Book caterer'])
    // Enter in a listed row moves on to the add field; it does not create.
    expect(document.activeElement).toBe(screen.getByLabelText('Add another action'))
    expect(await db.projects.count()).toBe(0)
    await create()
    const p = await createdProject()
    expect((await actionsOf(p.id)).map((a) => a.title)).toEqual(['Book caterer'])
    await settle()
  })

  it('clarifyProjectWithOthersWritesThemInOrder', async () => {
    await seedContext('c-phone', '@phone')
    await toProjectStep('Plan Sam’s birthday')
    await userEvent.type(screen.getByLabelText('Next action'), 'Call Ana about venue')
    await userEvent.click(await form().findByRole('button', { name: '@phone' }))
    await addOther('Draft guest list')
    await addOther('Book caterer')
    await create()
    const p = await createdProject()
    const acts = await byKey(p.id)
    expect(acts.map((a) => a.title)).toEqual(['Call Ana about venue', 'Draft guest list', 'Book caterer'])
    expect(acts.map((a) => a.sort_key)).toEqual([1, 2, 3])
    expect(acts.every((a) => a.status === 'next_action')).toBe(true)
    expect(acts.every((a) => a.source_item_id === 'x')).toBe(true)
    expect(await leadingNextActionId(p.id)).toBe(acts[0].id)
    const links = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    expect(links.map((l) => l.item_id)).toEqual([acts[0].id])
    const next = await engageList({ list: 'next', contextIds: ['c-phone'], untagged: false }, localToday())
    expect(next.map((r) => r.id)).toEqual([acts[0].id])
    await settle()
  })

  it('pendingAddTextIsKeptOnCreate', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    await userEvent.type(screen.getByLabelText('Add another action'), 'Book caterer')
    await create()
    const p = await createdProject()
    expect((await byKey(p.id)).map((a) => a.title)).toEqual(['Draft guest list', 'Book caterer'])
    await settle()
  })

  it('onlyOthersFilledFirstOneLeadsNotStalled', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    await addOther('Book caterer')
    await create()
    const p = await createdProject()
    const acts = await byKey(p.id)
    expect(acts.map((a) => a.title)).toEqual(['Draft guest list', 'Book caterer'])
    expect(await leadingNextActionId(p.id)).toBe(acts[0].id)
    const [summary] = await projectSummaries()
    expect(summary.stalled).toBe(false)
    await settle()
  })

  it('waitingFirstPlusOthersIsNotStalled', async () => {
    await toProjectStep('Renew passport')
    await userEvent.type(screen.getByLabelText('Next action'), 'Appointment confirmation')
    await userEvent.click(screen.getByRole('radio', { name: 'Waiting' }))
    await userEvent.type(screen.getByLabelText('Waiting for who'), 'DFA')
    await addOther('Get a photo taken')
    await create()
    const p = await createdProject()
    const acts = await byKey(p.id)
    expect(acts.map((a) => a.status)).toEqual(['waiting_for', 'next_action'])
    expect(await leadingNextActionId(p.id)).toBe(acts[1].id)
    const [summary] = await projectSummaries()
    expect(summary.stalled).toBe(false)
    await settle()
  })

  it('clarifyUndoRemovesProjectAndAllActions', async () => {
    await toProjectStep()
    await seedItem({ id: 'y', title: 'other item' })
    await userEvent.type(screen.getByLabelText('Next action'), 'first')
    await addOther('second')
    await addOther('third')
    await create()
    await screen.findByDisplayValue('other item')
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    expect((await db.projects.toArray()).every((p) => p.live === 0)).toBe(true)
    const spawned = (await db.items.toArray()).filter((i) => i.id !== 'x' && i.id !== 'y')
    expect(spawned).toHaveLength(3)
    expect(spawned.every((i) => i.live === 0)).toBe(true)
    await settle()
  })

  it('clarifyBackWithOthersAsksDiscard', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    let dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(otherValues()).toEqual(['Draft guest list'])

    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByRole('button', { name: 'Decompose' })).toBeInTheDocument()
    expect(await db.projects.count()).toBe(0)
    // Opening the step again starts from the seed.
    await userEvent.keyboard('p')
    await screen.findByLabelText('Project title')
    expect(otherValues()).toEqual([])
    await settle()
  })

  it('clarifyBackUntouchedDoesNotAsk', async () => {
    await toProjectStep()
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Decompose' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await settle()
  })

  it('clarifyTabSwitchWithChangesAsks', async () => {
    await toProjectStep()
    await addOther('Draft guest list')
    act(() => navigate('/inbox'))
    let dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(window.location.pathname).toBe('/clarify')
    expect(otherValues()).toEqual(['Draft guest list'])

    act(() => navigate('/inbox'))
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    expect(await db.projects.count()).toBe(0)
    await settle()
  })

  it('projectsNewOthersMakeItDirty', async () => {
    window.history.replaceState(null, '', '/projects/new')
    render(<NewProjectScreen title="" />)
    await screen.findByLabelText('Project title')
    await userEvent.type(screen.getByLabelText('Add another action'), 'Clear the shelf')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/projects/new')
    await settle()
  })
})

// otherRow: the listed other action whose title is `title`, as a scope.
function otherRow(title: string) {
  const input = screen
    .getAllByLabelText('Other action')
    .find((el) => (el as HTMLInputElement).value === title)
  if (!input) throw new Error(`no other action “${title}”`)
  return within(input.closest('li')!)
}

async function linksOf(itemId: string): Promise<string[]> {
  return (await db.item_contexts.toArray())
    .filter((l) => l.item_id === itemId && l.live === 1)
    .map((l) => l.context_id)
}

describe('v1.33.0 — details on every other action', () => {
  it('otherActionWaitingWhoAndContextAreWritten', async () => {
    await seedContext('c-phone', '@phone')
    await toProjectStep()
    await addOther('Call the bank')
    const row = otherRow('Call the bank')
    await userEvent.click(row.getByRole('radio', { name: 'Waiting' }))
    await userEvent.type(row.getByLabelText('Waiting for who on Call the bank'), 'Tita')
    await userEvent.click(row.getByRole('button', { name: 'Contexts for Call the bank' }))
    await userEvent.click(await row.findByRole('button', { name: '@phone' }))
    expect(row.getByTestId('other-action-summary')).toHaveTextContent('@phone')
    await create()
    const p = await createdProject()
    const [a] = await byKey(p.id)
    expect(a.title).toBe('Call the bank')
    expect(a.status).toBe('waiting_for')
    expect(a.delegated_to).toBe('Tita')
    expect(await linksOf(a.id)).toEqual(['c-phone'])
    await settle()
  })

  it('otherActionWhenAndDeferAreWritten', async () => {
    const day = addDays(localToday(), 6)
    const defer = addDays(localToday(), 2)
    await toProjectStep()
    await addOther('Book the venue')
    const row = otherRow('Book the venue')
    await userEvent.click(row.getByRole('button', { name: 'Dates for Book the venue' }))
    await userEvent.click(row.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(row.getByLabelText('On date'), { target: { value: day } })
    fireEvent.change(row.getByLabelText('Defer until'), { target: { value: defer } })
    const summary = row.getByTestId('other-action-summary').textContent ?? ''
    expect(summary).toMatch(/^On /)
    expect(summary).toMatch(/ · From /)
    await create()
    const p = await createdProject()
    const [a] = await byKey(p.id)
    expect(a.occurrence_date).toBe(`${day}T00:00`)
    expect(a.rrule).toBeNull()
    expect(a.defer_date).toBe(defer)
    await settle()
  })

  it('otherActionRepeatWritesRuleAndSeries', async () => {
    await toProjectStep()
    await addOther('Water the plants')
    const row = otherRow('Water the plants')
    await userEvent.click(row.getByRole('button', { name: 'Dates for Water the plants' }))
    await userEvent.click(row.getByRole('tab', { name: 'After I complete it' }))
    expect(row.getByTestId('other-action-summary')).toHaveTextContent(/Repeats /)
    await create()
    const p = await createdProject()
    const [a] = await byKey(p.id)
    expect(a.rrule).toMatch(/^AFTER=/)
    expect(a.series_id).toBe(a.id)
    expect(a.occurrence_date).not.toBeNull()
    await settle()
  })

  it('otherActionBadDeferShowsErrorAndWritesNothing', async () => {
    await toProjectStep()
    await addOther('Buy paint')
    let row = otherRow('Buy paint')
    const dates = row.getByRole('button', { name: 'Dates for Buy paint' })
    await userEvent.click(dates)
    fireEvent.change(row.getByLabelText('Defer until'), { target: { value: localToday() } })
    await userEvent.click(dates) // close the panel
    expect(dates).toHaveAttribute('aria-expanded', 'false')
    await create()
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Buy paint: /)
    row = otherRow('Buy paint')
    expect(row.getByRole('button', { name: 'Dates for Buy paint' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(await db.projects.count()).toBe(0)
    expect((await db.items.get('x'))!.status).toBe('inbox')
    await settle()
  })

  it('plainRowHasNoSummaryAndOnePanelIsOpenAtATime', async () => {
    await toProjectStep()
    await addOther('First')
    await addOther('Second')
    expect(screen.queryAllByTestId('other-action-summary')).toHaveLength(0)

    const ctx = otherRow('First').getByRole('button', { name: 'Contexts for First' })
    await userEvent.click(ctx)
    expect(ctx).toHaveAttribute('aria-expanded', 'true')
    expect(otherRow('First').getByPlaceholderText('Filter or create a context…')).toBeInTheDocument()

    const dates = otherRow('Second').getByRole('button', { name: 'Dates for Second' })
    await userEvent.click(dates)
    expect(dates).toHaveAttribute('aria-expanded', 'true')
    expect(ctx).toHaveAttribute('aria-expanded', 'false')
    expect(otherRow('First').queryByPlaceholderText('Filter or create a context…')).toBeNull()
    expect(otherRow('Second').getByLabelText('Defer until')).toBeInTheDocument()
    await settle()
  })

  it('blankTitledRowWithDetailsBlocksCreate', async () => {
    await seedContext('c-errand', '@errand')
    await toProjectStep()
    await addOther('buy adapter')
    const row = otherRow('buy adapter')
    await userEvent.click(row.getByRole('button', { name: 'Contexts for buy adapter' }))
    await userEvent.click(await row.findByRole('button', { name: '@errand' }))
    const input = row.getByLabelText('Other action')
    await userEvent.clear(input)
    input.blur()
    await create()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An action has details but no title. Give it a title or remove it.',
    )
    expect(document.activeElement).toBe(input)
    expect(await db.projects.count()).toBe(0)
    expect((await db.items.get('x'))!.status).toBe('inbox')
    await settle()
  })

  it('blankTitledPlainRowIsStillSkipped', async () => {
    await toProjectStep()
    await addOther('scratch')
    await userEvent.clear(otherRow('scratch').getByLabelText('Other action'))
    await create()
    const p = await createdProject()
    expect(await actionsOf(p.id)).toHaveLength(0)
    await settle()
  })

  it('reopeningDatesKeepsAMidnightStartWithAnEnd', async () => {
    const day = addDays(localToday(), 6)
    await toProjectStep()
    await addOther('Night shift')
    const row = otherRow('Night shift')
    const dates = row.getByRole('button', { name: 'Dates for Night shift' })
    await userEvent.click(dates)
    await userEvent.click(row.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(row.getByLabelText('On date'), { target: { value: day } })
    await userEvent.click(row.getByRole('button', { name: 'add a time' }))
    fireEvent.change(row.getByLabelText('On time'), { target: { value: '00:00' } })
    await userEvent.click(row.getByRole('button', { name: 'add an end' }))
    expect(row.getByLabelText('On end time')).toHaveValue('01:00')
    await userEvent.click(dates) // close
    await userEvent.click(dates) // reopen
    expect(row.getByLabelText('On end time')).toHaveValue('01:00')
    await create()
    const p = await createdProject()
    const [a] = await byKey(p.id)
    expect(a.occurrence_date).toBe(`${day}T00:00`)
    expect(a.occurrence_minutes).toBe(60)
    await settle()
  })

  it('overlongWhoOnARowNamesTheRow', async () => {
    await toProjectStep()
    await addOther('Get quote')
    const row = otherRow('Get quote')
    await userEvent.click(row.getByRole('radio', { name: 'Waiting' }))
    const who = row.getByLabelText('Waiting for who on Get quote')
    await userEvent.click(who)
    await userEvent.paste('x'.repeat(201))
    await create()
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Get quote: /)
    expect(await db.projects.count()).toBe(0)
    await settle()
  })

  it('otherActionDetailsMakeTheFormDirty', async () => {
    await seedContext('c-home', '@home')
    const onDirty = vi.fn()
    const last = () => onDirty.mock.calls.at(-1)?.[0]
    render(
      <NewProjectForm
        initial={{
          title: 'Garage',
          outcome: 'Garage',
          note: '',
          actions: [
            { title: '', status: 'next_action' },
            { title: 'Sort the shelf', status: 'next_action' },
          ],
        }}
        today={localToday()}
        onCreate={async () => {}}
        onBack={() => {}}
        onDirty={onDirty}
        dirtyFrom="initial"
      />,
    )
    const row = otherRow('Sort the shelf')
    await waitFor(() => expect(last()).toBe(false))

    await userEvent.click(row.getByRole('button', { name: 'Contexts for Sort the shelf' }))
    const home = await row.findByRole('button', { name: '@home' })
    await userEvent.click(home)
    await waitFor(() => expect(last()).toBe(true))
    await userEvent.click(home)
    await waitFor(() => expect(last()).toBe(false))

    await userEvent.click(row.getByRole('button', { name: 'Dates for Sort the shelf' }))
    fireEvent.change(row.getByLabelText('Defer until'), {
      target: { value: addDays(localToday(), 3) },
    })
    await waitFor(() => expect(last()).toBe(true))
    await settle()
  })

  it('projectsNewRowDetailsCountAsTyped', async () => {
    const onDirty = vi.fn()
    const last = () => onDirty.mock.calls.at(-1)?.[0]
    render(
      <NewProjectForm
        initial={{ title: '', outcome: '', note: '', actions: [] }}
        today={localToday()}
        onCreate={async () => {}}
        onBack={() => {}}
        onDirty={onDirty}
      />,
    )
    await addOther('x')
    const input = screen.getByLabelText('Other action')
    await userEvent.clear(input)
    await waitFor(() => expect(last()).toBe(false))
    await userEvent.click(within(input.closest('li')!).getByRole('radio', { name: 'Waiting' }))
    await waitFor(() => expect(last()).toBe(true))
    await settle()
  })
})
