// M23 — project templates: the More → Templates screens, and "Start from
// template" on the new-project form. See docs/m23-project-templates-design.md.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from '../clarify/Clarify'
import { NewProjectScreen } from '../project/NewProjectScreen'
import { TemplateEditor } from './TemplateEditor'
import { TemplateList } from './TemplateList'
import { db } from '../../db/schema'
import { deleteTemplate, saveTemplate } from '../../db/mutate'
import { leadingNextActionId, liveTemplates } from '../../db/queries'
import { readRoute } from '../../routes'
import { seedContext, seedItem, seedTemplate, settle } from '../../test/seed'

const HOME = '0190a1b2-0000-7000-8000-00000000c001'
const OFFICE = '0190a1b2-0000-7000-8000-00000000c002'
const GONE = '0190a1b2-0000-7000-8000-00000000c003'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  window.history.replaceState(null, '', '/clarify')
})

async function seedReimbursement(): Promise<void> {
  await seedContext(HOME, '@computer')
  await seedContext(OFFICE, '@office')
  await seedTemplate({
    id: 't-reimb',
    name: 'Work reimbursement',
    note: 'Keep the official receipts.',
    actions: [
      { title: 'Scan receipts', status: 'next_action', delegated_to: '', context_ids: [] },
      { title: 'Wait for transaction interface', status: 'waiting_for', delegated_to: 'Finance', context_ids: [] },
      { title: 'File in system', status: 'next_action', delegated_to: '', context_ids: [HOME] },
      { title: 'Submit physical documents', status: 'next_action', delegated_to: '', context_ids: [OFFICE, GONE] },
    ],
  })
}

async function toProjectStep(title = 'Reimburse Logitech mouse', note = ''): Promise<void> {
  await seedItem({ id: 'x', title, note })
  render(<Clarify />)
  await screen.findByDisplayValue(title)
  await userEvent.keyboard('a')
  await userEvent.keyboard('p')
  await screen.findByLabelText('Project title')
}

function picker() {
  return within(screen.getByRole('group', { name: 'Start from template' }))
}

function otherValues(): string[] {
  return screen.queryAllByLabelText('Other action').map((el) => (el as HTMLInputElement).value)
}

async function createdProject() {
  await waitFor(async () => expect(await db.projects.count()).toBe(1))
  return (await db.projects.toArray())[0]
}

async function byKey(projectId: string) {
  return (await db.items.toArray())
    .filter((i) => i.project_id === projectId)
    .sort((a, b) => a.sort_key - b.sort_key)
}

async function linkedContexts(itemId: string): Promise<string[]> {
  return (await db.item_contexts.toArray())
    .filter((l) => l.item_id === itemId && l.live === 1)
    .map((l) => l.context_id)
    .sort()
}

describe('M23 — Start from template on the new-project form', () => {
  it('pickerHiddenWithNoTemplates', async () => {
    await toProjectStep()
    await settle()
    expect(screen.queryByRole('group', { name: 'Start from template' })).toBeNull()
  })

  it('pickerAppliesTheTemplateKeepingTheTitleAndNote', async () => {
    await seedReimbursement()
    await toProjectStep('Reimburse Logitech mouse', '₱2,450, Lazada')
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))

    expect(screen.getByLabelText('Project title')).toHaveValue('Reimburse Logitech mouse')
    expect(screen.getByLabelText('Next action')).toHaveValue('Scan receipts')
    expect(otherValues()).toEqual([
      'Wait for transaction interface',
      'File in system',
      'Submit physical documents',
    ])
    expect(screen.getByLabelText('Project description')).toHaveValue(
      '₱2,450, Lazada\n\nKeep the official receipts.',
    )
    expect(picker().getByRole('button', { name: 'Work reimbursement' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // The kind and who are the row's own controls; the live contexts show on
    // its summary line.
    const others = within(screen.getByRole('list', { name: 'Other actions' }))
    const kind = within(
      others.getByRole('radiogroup', { name: 'Kind of Wait for transaction interface' }),
    )
    expect(kind.getByRole('radio', { name: 'Waiting' })).toBeChecked()
    expect(
      others.getByLabelText('Waiting for who on Wait for transaction interface'),
    ).toHaveValue('Finance')
    expect(others.getByText('@computer')).toBeInTheDocument()
    expect(others.getByText('@office')).toBeInTheDocument()
    await settle()
  })

  it('clarifyFromTemplateWritesActionsInOrderWithKindsAndContexts', async () => {
    await seedReimbursement()
    await toProjectStep()
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    const p = await createdProject()
    expect(p.title).toBe('Reimburse Logitech mouse')
    const acts = await byKey(p.id)
    expect(acts.map((a) => [a.title, a.status, a.delegated_to])).toEqual([
      ['Scan receipts', 'next_action', ''],
      ['Wait for transaction interface', 'waiting_for', 'Finance'],
      ['File in system', 'next_action', ''],
      ['Submit physical documents', 'next_action', ''],
    ])
    expect(await linkedContexts(acts[2].id)).toEqual([HOME])
    // GONE was never a live context: dropped, so the create did not throw.
    expect(await linkedContexts(acts[3].id)).toEqual([OFFICE])
    expect(await leadingNextActionId(p.id)).toBe(acts[0].id)
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('trash'))
    await settle()
  })

  it('templateRowContextsCanBeChangedBeforeCreate', async () => {
    await seedReimbursement()
    await toProjectStep()
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    const input = screen
      .getAllByLabelText('Other action')
      .find((el) => (el as HTMLInputElement).value === 'File in system')!
    const row = within(input.closest('li')!)
    await userEvent.click(row.getByRole('button', { name: 'Contexts for File in system' }))
    await userEvent.click(row.getByRole('button', { name: '@computer' })) // off
    await userEvent.click(row.getByRole('button', { name: '@office' })) // on
    expect(row.getByTestId('other-action-summary')).toHaveTextContent('@office')
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    const p = await createdProject()
    const acts = await byKey(p.id)
    expect(acts[2].title).toBe('File in system')
    expect(await linkedContexts(acts[2].id)).toEqual([OFFICE])
    await settle()
  })

  it('pickingAfterEditingAsksBeforeReplacing', async () => {
    await seedReimbursement()
    await toProjectStep()
    await userEvent.type(screen.getByLabelText('Next action'), 'Call HR')
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    const ask = screen.getByRole('alertdialog', { name: 'Replace actions' })
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep mine' }))
    expect(screen.getByLabelText('Next action')).toHaveValue('Call HR')
    expect(otherValues()).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'Work reimbursement' }))
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(screen.getByLabelText('Next action')).toHaveValue('Scan receipts')
    expect(otherValues()).toHaveLength(3)
    await settle()
  })

  it('switchingTemplatesUntouchedDoesNotAskAndNoneRestoresTheSeed', async () => {
    await seedReimbursement()
    await seedTemplate({
      id: 't-trip',
      name: 'Travel booking',
      actions: [{ title: 'Book flight', status: 'next_action', delegated_to: '', context_ids: [] }],
    })
    await toProjectStep('Reimburse Logitech mouse', 'own note')
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    await userEvent.click(screen.getByRole('button', { name: 'Travel booking' }))
    expect(screen.queryByRole('alertdialog', { name: 'Replace actions' })).toBeNull()
    expect(screen.getByLabelText('Next action')).toHaveValue('Book flight')
    expect(otherValues()).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'None' }))
    expect(screen.getByLabelText('Next action')).toHaveValue('')
    expect(screen.getByLabelText('Project description')).toHaveValue('own note')
    await settle()
  })

  it('emptyTitleTakesTheTemplateName', async () => {
    await seedReimbursement()
    window.history.replaceState(null, '', '/projects/new')
    render(<NewProjectScreen title="" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    expect(screen.getByLabelText('Project title')).toHaveValue('Work reimbursement')
    expect(screen.getByLabelText('Outcome')).toHaveValue('Work reimbursement')
    await settle()
  })

  it('aTitleTypedAfterATemplateSurvivesNone', async () => {
    await seedReimbursement()
    window.history.replaceState(null, '', '/projects/new')
    render(<NewProjectScreen title="" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    const t = screen.getByLabelText('Project title')
    await userEvent.clear(t)
    await userEvent.type(t, 'Mouse refund')
    await userEvent.click(screen.getByRole('button', { name: 'None' }))
    expect(screen.getByLabelText('Project title')).toHaveValue('Mouse refund')
    await settle()
  })

  it('switchingTemplatesUndoesTheFirstOnesOutcome', async () => {
    await seedTemplate({ id: 't-o', name: 'With outcome', outcome: 'Money back' })
    await seedTemplate({ id: 't-p', name: 'Plain' })
    await toProjectStep('Reimburse Logitech mouse')
    await userEvent.click(await screen.findByRole('button', { name: 'With outcome' }))
    expect(screen.getByLabelText('Outcome')).toHaveValue('Money back')
    await userEvent.click(screen.getByRole('button', { name: 'Plain' }))
    expect(screen.getByLabelText('Outcome')).toHaveValue('Reimburse Logitech mouse')
    // The outcome follows the title again, as it did before the choice.
    const t = screen.getByLabelText('Project title')
    await userEvent.type(t, '!')
    expect(screen.getByLabelText('Outcome')).toHaveValue('Reimburse Logitech mouse!')
    await settle()
  })

  it('templateOutcomeIsCopied', async () => {
    await seedTemplate({ id: 't-o', name: 'With outcome', outcome: 'Money back in my account' })
    await toProjectStep()
    await userEvent.click(await screen.findByRole('button', { name: 'With outcome' }))
    expect(screen.getByLabelText('Outcome')).toHaveValue('Money back in my account')
    await settle()
  })

  it('clarifyUndoRemovesATemplatedProjectAndAllActions', async () => {
    await seedReimbursement()
    await toProjectStep()
    await seedItem({ id: 'y', title: 'other item' })
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await screen.findByDisplayValue('other item')
    await userEvent.keyboard('u')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('inbox'))
    expect((await db.projects.toArray()).every((p) => p.live === 0)).toBe(true)
    const spawned = (await db.items.toArray()).filter((i) => i.id !== 'x' && i.id !== 'y')
    expect(spawned).toHaveLength(4)
    expect(spawned.every((i) => i.live === 0)).toBe(true)
    expect((await db.item_contexts.toArray()).every((l) => l.live === 0)).toBe(true)
    await settle()
  })

  it('applyingATemplateNeverWritesTheTemplate', async () => {
    await seedReimbursement()
    await toProjectStep()
    await userEvent.click(await screen.findByRole('button', { name: 'Work reimbursement' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await createdProject()
    const outbox = await db.outbox.toArray()
    expect(outbox.some((e) => e.kind === 'project_template')).toBe(false)
    await settle()
  })
})

describe('M23 — the Templates screens', () => {
  it('routesParseTheTemplateScreens', () => {
    const at = (path: string) => readRoute({ pathname: path, search: '' } as Location)
    expect(at('/templates')).toEqual({ kind: 'templates' })
    expect(at('/templates/new')).toEqual({ kind: 'newTemplate' })
    expect(at('/templates/abc')).toEqual({ kind: 'template', id: 'abc' })
    expect(at('/templates/')).toEqual({ kind: 'templates' })
  })

  it('listShowsTemplatesByNameWithCounts', async () => {
    await seedTemplate({ id: 't2', name: 'Travel booking', actions: [] })
    await seedReimbursement()
    render(<TemplateList />)
    const list = await screen.findByRole('list', { name: 'Templates' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual([
      'Travel booking0 actionsEdit',
      'Work reimbursement4 actionsEdit',
    ])
    expect(screen.getByRole('button', { name: 'Edit Work reimbursement' })).toBeInTheDocument()
  })

  it('newTemplateSavesNameActionsKindsAndOrder', async () => {
    await seedContext(HOME, '@computer')
    window.history.replaceState({ fromList: true }, '', '/templates/new')
    render(<TemplateEditor id={null} />)
    await userEvent.type(await screen.findByLabelText('Template name'), 'Work reimbursement')
    await userEvent.click(screen.getByLabelText('Add an action'))
    await userEvent.paste('Scan receipts\nWait for transaction interface\nSubmit physical documents')
    await userEvent.type(screen.getByLabelText('Add an action'), 'File in system{Enter}')
    // Move "File in system" (4th) above "Submit physical documents" (3rd).
    await userEvent.click(screen.getByRole('button', { name: 'Move action 4 up' }))
    // The second one is a Waiting, for Finance.
    const second = screen.getByRole('radiogroup', { name: 'Action 2 kind' })
    await userEvent.click(within(second).getByText('Waiting'))
    await userEvent.type(screen.getByLabelText('Action 2 waiting for who'), 'Finance')
    // The third one is @computer.
    await userEvent.click(screen.getByRole('button', { name: 'Contexts for action 3' }))
    await userEvent.click(await screen.findByRole('button', { name: /@computer/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }))

    await waitFor(async () => expect(await liveTemplates()).toHaveLength(1))
    const [t] = await liveTemplates()
    expect(t.name).toBe('Work reimbursement')
    expect(t.actions).toEqual([
      { title: 'Scan receipts', status: 'next_action', delegated_to: '', context_ids: [] },
      { title: 'Wait for transaction interface', status: 'waiting_for', delegated_to: 'Finance', context_ids: [] },
      { title: 'File in system', status: 'next_action', delegated_to: '', context_ids: [HOME] },
      { title: 'Submit physical documents', status: 'next_action', delegated_to: '', context_ids: [] },
    ])
    const outbox = await db.outbox.toArray()
    expect(outbox.filter((e) => e.kind === 'project_template')).toHaveLength(1)
    await settle()
  })

  it('editRemoveAndSaveReplacesTheList', async () => {
    await seedReimbursement()
    window.history.replaceState({ fromList: true }, '', '/templates/t-reimb')
    render(<TemplateEditor id="t-reimb" />)
    await screen.findByDisplayValue('Work reimbursement')
    await userEvent.click(screen.getByRole('button', { name: 'Remove action 2' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }))
    await waitFor(async () =>
      expect((await db.project_templates.get('t-reimb'))!.actions.map((a) => a.title)).toEqual([
        'Scan receipts',
        'File in system',
        'Submit physical documents',
      ]),
    )
    // The dead context id is dropped on save; the live one stays.
    expect((await db.project_templates.get('t-reimb'))!.actions[2].context_ids).toEqual([OFFICE])
    await settle()
  })

  it('blankNameIsAnErrorAndWritesNothing', async () => {
    window.history.replaceState({ fromList: true }, '', '/templates/new')
    render(<TemplateEditor id={null} />)
    await userEvent.type(await screen.findByLabelText('Add an action'), 'Scan receipts{Enter}')
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('name is required')
    expect(await db.project_templates.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('backWithChangesAsksAndUntouchedDoesNot', async () => {
    await seedReimbursement()
    window.history.replaceState({ fromList: true }, '', '/templates/t-reimb')
    render(<TemplateEditor id="t-reimb" />)
    await screen.findByDisplayValue('Work reimbursement')
    await userEvent.type(screen.getByLabelText('Action 1 title'), ' twice')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: /keep/i }))
    expect(screen.getByLabelText('Action 1 title')).toHaveValue('Scan receipts twice')
    await settle()
  })

  it('deleteTemplateIsTwoStepAndTombstones', async () => {
    await seedReimbursement()
    window.history.replaceState({ fromList: true }, '', '/templates/t-reimb')
    render(<TemplateEditor id="t-reimb" />)
    await screen.findByDisplayValue('Work reimbursement')
    await userEvent.click(screen.getByRole('button', { name: 'Delete template' }))
    const confirm = screen.getByRole('dialog', { name: 'Delete template' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete template' }))
    await waitFor(async () => expect((await db.project_templates.get('t-reimb'))!.live).toBe(0))
    expect(await liveTemplates()).toEqual([])
    await settle()
  })

  it('aDeletedTemplateShowsThatItIsGone', async () => {
    await seedTemplate({ id: 't-x', name: 'Gone', deleted_at: '00000000000099-0000-00000000000000AA', live: 0 })
    render(<TemplateEditor id="t-x" />)
    expect(await screen.findByText('This template was deleted.')).toBeInTheDocument()
  })
})

describe('M23 — template writes', () => {
  it('saveTemplateAcceptsANameUpToFiveHundred', async () => {
    const id = await saveTemplate({ name: 'n'.repeat(500), outcome: '', note: '', actions: [] })
    expect((await db.project_templates.get(id))!.name).toHaveLength(500)
  })

  it('saveTemplateThrowsOnABadActionWithZeroWrites', async () => {
    await expect(
      saveTemplate({
        name: 'T',
        outcome: '',
        note: '',
        actions: [{ title: '  ', status: 'next_action', delegated_to: '', context_ids: [] }],
      }),
    ).rejects.toThrow()
    expect(await db.project_templates.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('deleteTemplateTombstonesAndEnqueues', async () => {
    const id = await saveTemplate({ name: 'T', outcome: '', note: '', actions: [] })
    await deleteTemplate(id)
    const row = (await db.project_templates.get(id))!
    expect(row.live).toBe(0)
    expect(row.deleted_at).toBe(row.updated_at)
    expect(await db.outbox.where('[kind+id]').equals(['project_template', id]).count()).toBe(1)
  })
})
