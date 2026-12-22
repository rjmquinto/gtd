// M18 — the full-screen task editor, E1–E17. See
// docs/m18-item-edit-screen-design.md. M25 — the project read-only, and its
// description editable: docs/m25-task-editor-project-note-design.md.
//
// Rendered through the Engage harness (list + editor, routed as App routes
// them). Every editor query is scoped to the `Editing <title>` group.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { db } from '../../db/schema'
import { localToday } from '../../db/queries'
import { navigate } from '../../nav'
import type { EngageFilters } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'
import {
  openEditor,
  renderEngage,
  renderEngageAt,
  saveEditor,
  showList,
} from '../../test/engageHarness'

const nextFilters: EngageFilters = { list: 'next', contextIds: [], untagged: false }
const scheduledFilters: EngageFilters = { list: 'scheduled', contextIds: [], untagged: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Save' })
}

async function listIsBack(): Promise<void> {
  await screen.findByRole('heading', { name: 'Engage' })
  expect(window.location.pathname).toBe('/engage')
}

async function itemOutboxCount(id: string): Promise<number> {
  return db.outbox.where('[kind+id]').equals(['item', id]).count()
}

describe('M18 — opening the editor', () => {
  it('tappingATitleOpensTheEditorAtItsUrl', async () => {
    await seedContext('c1', '@home')
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    await seedLink('l1', 'x', 'c1')
    renderEngage({ list: 'next', contextIds: ['c1'], untagged: false })

    const editor = await openEditor('Email Alex')

    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex')
    expect(window.location.pathname).toBe('/engage/item/x')
    const q = new URLSearchParams(window.location.search)
    expect(q.get('list')).toBe('next')
    expect(q.get('ctx')).toBe('c1')
    // Opening only navigates.
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('editorShowsEveryField', async () => {
    await seedProject({ id: 'P', title: 'Kitchen', note: 'tiles: 30 x 60' })
    await seedContext('c1', '@home')
    await seedContext('c2', '@phone')
    await seedItem({
      id: 'x',
      title: 'Dentist',
      note: 'bring card',
      status: 'next_action',
      project_id: 'P',
      defer_date: '2099-01-01',
      occurrence_date: '2099-03-09T14:00',
      occurrence_minutes: 60,
    })
    await seedLink('l1', 'x', 'c1')
    renderEngage(scheduledFilters)

    const editor = await openEditor('Dentist')

    expect(editor.getByLabelText('Title')).toHaveValue('Dentist')
    expect(editor.getByLabelText('Note')).toHaveValue('bring card')
    expect(editor.getByRole('radio', { name: 'Next' })).toBeChecked()
    expect(editor.getByRole('radio', { name: 'Waiting' })).not.toBeChecked()
    expect(editor.getByRole('radio', { name: 'Someday' })).not.toBeChecked()
    expect(editor.getByTestId('edit-project')).toHaveTextContent('Kitchen')
    expect(editor.getByLabelText('Project description')).toHaveValue('tiles: 30 x 60')
    await waitFor(() =>
      expect(editor.getByRole('button', { name: '@home' })).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(editor.getByRole('button', { name: '@phone' })).toHaveAttribute('aria-pressed', 'false')
    expect(editor.getByLabelText('Defer until')).toHaveValue('2099-01-01')
    expect(editor.getByRole('tab', { name: 'On a date' })).toHaveAttribute('aria-selected', 'true')
    expect(editor.getByLabelText('On date')).toHaveValue('2099-03-09')
    expect(editor.getByLabelText('On time')).toHaveValue('14:00')
    expect(editor.getByLabelText('On end time')).toHaveValue('15:00')
    expect(editor.getByText('It has a date, so it shows under Scheduled.')).toBeInTheDocument()
    // Waiting for shows only on a waiting row.
    expect(editor.queryByLabelText('Waiting for')).toBeNull()
    await settle()
  })

  // v1.34.0 — a real midnight start with an end survives a reopen and an
  // unrelated save: the editor seeds 00:00 → 01:00, Save stays disabled
  // until something changes, and saving keeps the 60 minutes.
  it('aMidnightStartWithAnEndSurvivesReopenAndSave', async () => {
    await seedItem({
      id: 'x',
      title: 'Night shift',
      status: 'next_action',
      occurrence_date: '2099-03-09T00:00',
      occurrence_minutes: 60,
    })
    renderEngage(scheduledFilters)

    let editor = await openEditor('Night shift')
    await settle()
    expect(editor.getByLabelText('On time')).toHaveValue('00:00')
    expect(editor.getByLabelText('On end time')).toHaveValue('01:00')
    expect(saveButton()).toBeDisabled()

    await userEvent.type(editor.getByLabelText('Title'), '!')
    await saveEditor()
    await listIsBack()
    let row = (await db.items.get('x'))!
    expect(row.title).toBe('Night shift!')
    expect(row.occurrence_date).toBe('2099-03-09T00:00')
    expect(row.occurrence_minutes).toBe(60)

    editor = await openEditor('Night shift!')
    expect(editor.getByLabelText('On time')).toHaveValue('00:00')
    expect(editor.getByLabelText('On end time')).toHaveValue('01:00')
    await userEvent.type(editor.getByLabelText('Title'), '!')
    await saveEditor()
    await listIsBack()
    row = (await db.items.get('x'))!
    expect(row.occurrence_date).toBe('2099-03-09T00:00')
    expect(row.occurrence_minutes).toBe(60)
    await settle()
  })

  it('waitingRowShowsItsPerson', async () => {
    await seedItem({ id: 'w', title: 'Parts', status: 'waiting_for', delegated_to: 'Alex' })
    renderEngage({ list: 'waiting', contextIds: [], untagged: false })

    const editor = await openEditor('Parts')

    expect(editor.getByRole('radio', { name: 'Waiting' })).toBeChecked()
    expect(editor.getByLabelText('Waiting for')).toHaveValue('Alex')
    await settle()
  })
})

describe('M18 — Save is enabled only by a real change', () => {
  it('saveIsDisabledUntilSomethingChanges', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await settle()

    expect(saveButton()).toBeDisabled()
    await userEvent.click(saveButton())
    await settle()
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)

    await userEvent.type(editor.getByLabelText('Title'), '!')
    expect(saveButton()).toBeEnabled()
  })

  it('revertingAnEditDisablesSaveAgain', async () => {
    await seedContext('c1', '@home')
    await seedItem({
      id: 'x',
      title: 'Dentist',
      status: 'next_action',
      occurrence_date: '2099-03-09T14:00',
      occurrence_minutes: 60,
    })
    renderEngage(scheduledFilters)
    const editor = await openEditor('Dentist')
    await settle()
    expect(saveButton()).toBeDisabled()

    // Text, edited and restored.
    await userEvent.type(editor.getByLabelText('Title'), 'X')
    expect(saveButton()).toBeEnabled()
    await userEvent.type(editor.getByLabelText('Title'), '{Backspace}')
    expect(saveButton()).toBeDisabled()

    // A context chip toggled on and off again.
    await userEvent.click(editor.getByRole('button', { name: '@home' }))
    expect(saveButton()).toBeEnabled()
    await userEvent.click(editor.getByRole('button', { name: '@home' }))
    expect(saveButton()).toBeDisabled()

    // When: the start moved and moved back (the end follows it both ways).
    fireEvent.change(editor.getByLabelText('On time'), { target: { value: '15:00' } })
    expect(saveButton()).toBeEnabled()
    fireEvent.change(editor.getByLabelText('On time'), { target: { value: '14:00' } })
    expect(saveButton()).toBeDisabled()

    // The list, changed and restored.
    await userEvent.click(editor.getByRole('radio', { name: 'Someday' }))
    expect(saveButton()).toBeEnabled()
    await userEvent.click(editor.getByRole('radio', { name: 'Next' }))
    expect(saveButton()).toBeDisabled()
    await settle()
  })
})

describe('M18 — saving', () => {
  it('saveWritesOnceAndReturnsToTheList', async () => {
    await seedProject({ id: 'P', title: 'Kitchen' })
    await seedContext('c1', '@home')
    await seedItem({ id: 'x', title: 'Dentist', status: 'next_action', project_id: 'P' })
    renderEngage(nextFilters)
    const editor = await openEditor('Dentist')

    await userEvent.clear(editor.getByLabelText('Title'))
    await userEvent.type(editor.getByLabelText('Title'), 'Dentist checkup')
    await userEvent.click(editor.getByRole('radio', { name: 'Someday' }))
    await userEvent.click(editor.getByRole('button', { name: '@home' }))
    fireEvent.change(editor.getByLabelText('Defer until'), { target: { value: '2099-03-01' } })
    await userEvent.click(editor.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(editor.getByLabelText('On date'), { target: { value: '2099-03-09' } })
    await userEvent.click(editor.getByRole('button', { name: 'add a time' }))
    fireEvent.change(editor.getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(editor.getByRole('button', { name: 'add an end' }))
    fireEvent.change(editor.getByLabelText('On end time'), { target: { value: '15:30' } })

    await saveEditor()
    await listIsBack()

    const row = (await db.items.get('x'))!
    expect(row.title).toBe('Dentist checkup')
    expect(row.status).toBe('someday')
    expect(row.project_id).toBe('P')
    expect(row.defer_date).toBe('2099-03-01')
    expect(row.occurrence_date).toBe('2099-03-09T14:00')
    expect(row.occurrence_minutes).toBe(90)
    const links = await db.item_contexts.where('[live+item_id]').equals([1, 'x']).toArray()
    expect(links.map((l) => l.context_id)).toEqual(['c1'])
    // One item op and one link op — one write, not one per field.
    expect(await itemOutboxCount('x')).toBe(1)
    expect(await db.outbox.count()).toBe(2)
    expect(row.updated_at < links[0].updated_at).toBe(true)
    await settle()
  })

  it('saveWritesOnlyChangedFields', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', note: 'n0', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')

    // A pull lands while the editor is open.
    await act(async () => {
      await db.items.update('x', { note: 'pulled note' })
    })
    await userEvent.type(editor.getByLabelText('Title'), '!')
    await saveEditor()
    await listIsBack()

    const row = (await db.items.get('x'))!
    expect(row.title).toBe('Email Alex!')
    expect(row.note).toBe('pulled note')
    await settle()
  })

  it('pullDoesNotClobberTyping', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')

    await userEvent.type(editor.getByLabelText('Title'), ' today')
    await act(async () => {
      await db.items.update('x', { title: 'Remote title' })
    })
    await settle()

    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex today')
  })

  it('invalidSaveKeepsTheScreenOpen', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')

    await userEvent.clear(editor.getByLabelText('Title'))
    await saveEditor()
    expect(await editor.findByRole('alert')).toBeInTheDocument()
    expect(editor.getByLabelText('Title')).toHaveValue('')
    expect(await db.outbox.count()).toBe(0)

    await userEvent.type(editor.getByLabelText('Title'), 'Email Sam')
    expect(editor.queryByRole('alert')).toBeNull()
    fireEvent.change(editor.getByLabelText('Defer until'), { target: { value: localToday() } })
    await saveEditor()
    expect(await editor.findByRole('alert')).toHaveTextContent('Defer to tomorrow or later.')
    expect(editor.getByLabelText('Title')).toHaveValue('Email Sam')
    expect(await db.outbox.count()).toBe(0)
    expect(window.location.pathname).toBe('/engage/item/x')
    await settle()
  })

  it('waitingForFieldFollowsTheListChoice', async () => {
    await seedItem({ id: 'x', title: 'Parts', status: 'next_action', delegated_to: 'Alex' })
    renderEngage(nextFilters)
    const editor = await openEditor('Parts')

    expect(editor.queryByLabelText('Waiting for')).toBeNull()
    await userEvent.click(editor.getByRole('radio', { name: 'Waiting' }))
    const who = editor.getByLabelText('Waiting for')
    expect(who).toHaveValue('Alex') // provenance, prefilled
    await userEvent.clear(who)
    await userEvent.type(who, 'Sam')
    await saveEditor()
    await listIsBack()

    const row = (await db.items.get('x'))!
    expect(row.status).toBe('waiting_for')
    expect(row.delegated_to).toBe('Sam')
    expect(await itemOutboxCount('x')).toBe(1)
    await settle()
  })

  it('settingAWhenDateMovesTheRowToScheduled', async () => {
    await seedItem({ id: 'x', title: 'Dentist', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Dentist')

    await userEvent.click(editor.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(editor.getByLabelText('On date'), { target: { value: '2099-03-09' } })
    await saveEditor()
    await listIsBack()

    await waitFor(() => expect(screen.queryByText('Dentist')).toBeNull())
    await showList(scheduledFilters)
    expect(await screen.findByText('Dentist')).toBeInTheDocument()
    await settle()
  })
})

describe('M25 — the project, read-only, and its description', () => {
  it('projectIsReadOnly', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf' })
    await seedProject({ id: 'Q', title: 'Garden' })
    await seedItem({ id: 'x', title: 'Measure', status: 'next_action', project_id: 'P' })
    renderEngage(nextFilters)
    const editor = await openEditor('Measure')

    expect(editor.getByTestId('edit-project')).toHaveTextContent('Make a shelf')
    expect(editor.queryByRole('combobox')).toBeNull()
    expect(editor.queryByText('Garden')).toBeNull()
    await settle()
  })

  it('noProjectShowsNoDescriptionField', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf' })
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')

    expect(editor.getByTestId('edit-project')).toHaveTextContent('No project')
    expect(editor.queryByLabelText('Project description')).toBeNull()
    await settle()
  })

  it('editingProjectDescriptionEnablesSaveAndRevertingDisablesIt', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf', note: 'n0' })
    await seedItem({ id: 'x', title: 'Measure', status: 'next_action', project_id: 'P' })
    renderEngage(nextFilters)
    const editor = await openEditor('Measure')
    await settle()
    expect(saveButton()).toBeDisabled()

    await userEvent.type(editor.getByLabelText('Project description'), 'X')
    expect(saveButton()).toBeEnabled()
    await userEvent.type(editor.getByLabelText('Project description'), '{Backspace}')
    expect(saveButton()).toBeDisabled()
  })

  it('saveWritesProjectDescriptionAndReturnsToTheList', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf' })
    await seedItem({ id: 'x', title: 'Record measurements', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'y', title: 'Cut wood to dimension', status: 'next_action', project_id: 'P', sort_key: 2 })
    renderEngage(nextFilters)
    const editor = await openEditor('Record measurements')

    await userEvent.type(editor.getByLabelText('Project description'), '80 x 30 cm')
    await saveEditor()
    await listIsBack()

    expect((await db.projects.get('P'))!.note).toBe('80 x 30 cm')
    // The project changed; the task did not.
    expect(await itemOutboxCount('x')).toBe(0)
    expect(await db.outbox.where('[kind+id]').equals(['project', 'P']).count()).toBe(1)

    // The next task in the project shows it. (Next lists only a project's
    // leading action, so open it by its URL.)
    act(() => navigate('/engage/item/y?list=next'))
    const next = within(
      await screen.findByRole('group', { name: 'Editing Cut wood to dimension' }),
    )
    expect(next.getByLabelText('Project description')).toHaveValue('80 x 30 cm')
    await settle()
  })

  it('projectDescriptionPullDoesNotClobberTyping', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf', note: 'n0' })
    await seedItem({ id: 'x', title: 'Measure', status: 'next_action', project_id: 'P' })
    renderEngage(nextFilters)
    const editor = await openEditor('Measure')

    await userEvent.type(editor.getByLabelText('Project description'), ' mine')
    await act(async () => {
      await db.projects.update('P', { note: 'remote', title: 'Build a shelf' })
    })
    await settle()

    expect(editor.getByLabelText('Project description')).toHaveValue('n0 mine')
    // The title is display only, so it follows the live row.
    expect(editor.getByTestId('edit-project')).toHaveTextContent('Build a shelf')
  })

  it('projectDescriptionChangeAsksBeforeLeaving', async () => {
    await seedProject({ id: 'P', title: 'Make a shelf' })
    await seedItem({ id: 'x', title: 'Measure', status: 'next_action', project_id: 'P' })
    renderEngage(nextFilters)
    const editor = await openEditor('Measure')
    await userEvent.type(editor.getByLabelText('Project description'), 'notes')

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard your changes?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await listIsBack()
    expect((await db.projects.get('P'))!.note).toBe('')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })
})

describe('M18 — leaving', () => {
  it('backWithNoChangesLeavesImmediately', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    await openEditor('Email Alex')
    await settle()

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await listIsBack()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('backWithChangesAsksFirst', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await userEvent.type(editor.getByLabelText('Title'), ' today')

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard your changes?' })
    // The safe choice takes focus.
    expect(within(dialog).getByRole('button', { name: 'Keep editing' })).toHaveFocus()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex today')
    expect(window.location.pathname).toBe('/engage/item/x')

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const again = await screen.findByRole('alertdialog')
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }))
    await listIsBack()
    expect((await db.items.get('x'))!.title).toBe('Email Alex')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('hardwareBackWithChangesAsksFirst', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await userEvent.type(editor.getByLabelText('Title'), ' today')

    act(() => window.history.back())
    const dialog = await screen.findByRole('alertdialog')
    // The pop was undone: the editor and its URL are still there.
    expect(window.location.pathname).toBe('/engage/item/x')
    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex today')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await listIsBack()
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('tabBarNavigationWithChangesAsksFirst', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await userEvent.type(editor.getByLabelText('Title'), ' today')

    act(() => navigate('/inbox'))
    let dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(window.location.pathname).toBe('/engage/item/x')
    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex today')

    act(() => navigate('/inbox'))
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('escapeActsAsBack', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await userEvent.type(editor.getByLabelText('Title'), ' today')
    ;(document.activeElement as HTMLElement).blur()

    fireEvent.keyDown(document.body, { key: 'Escape', bubbles: true, cancelable: true })
    const dialog = await screen.findByRole('alertdialog')
    // Escape inside the dialog keeps editing.
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Keep editing' }), {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(editor.getByLabelText('Title')).toHaveValue('Email Alex today')

    // Clean: Escape leaves at once.
    await userEvent.clear(editor.getByLabelText('Title'))
    await userEvent.type(editor.getByLabelText('Title'), 'Email Alex')
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: 'Escape', bubbles: true, cancelable: true })
    await listIsBack()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await settle()
  })
})

describe('M18 — an item that is gone, and a cold deep link', () => {
  it('itemGoneShowsNoticeAndBackDoesNotWarn', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngage(nextFilters)
    const editor = await openEditor('Email Alex')
    await userEvent.type(editor.getByLabelText('Title'), ' today')

    await act(async () => {
      await db.items.update('x', { live: 0, deleted_at: '99999999999999-0000-00000000000000BB' })
    })
    expect(
      await screen.findByText('This task was changed elsewhere and can’t be edited here.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await listIsBack()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await settle()
  })

  it('unknownIdShowsTheNotice', async () => {
    renderEngageAt('/engage/item/nope?list=next')
    expect(
      await screen.findByText('This task was changed elsewhere and can’t be edited here.'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await listIsBack()
    expect(window.location.search).toBe('?list=next')
    await settle()
  })

  it('coldDeepLinkBackReplacesToTheList', async () => {
    await seedItem({ id: 'x', title: 'Email Alex', status: 'next_action' })
    renderEngageAt('/engage/item/x?list=next')
    await screen.findByRole('group', { name: 'Editing Email Alex' })
    await settle()
    const lengthBefore = window.history.length

    await userEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await listIsBack()
    expect(window.location.search).toBe('?list=next')
    // Replaced, not pushed: no extra entry behind the list.
    expect(window.history.length).toBe(lengthBefore)
    await settle()
  })
})
