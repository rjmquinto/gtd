import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { ProjectList } from './ProjectList'
import { db } from '../../db/schema'
import { seedItem, seedProject, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

async function seedThreeActions() {
  await seedProject({ id: 'P', title: 'My project' })
  await seedItem({ id: 'a1', title: 'first', status: 'next_action', project_id: 'P', sort_key: 1 })
  await seedItem({ id: 'a2', title: 'second', status: 'next_action', project_id: 'P', sort_key: 2 })
  await seedItem({ id: 'a3', title: 'third', status: 'next_action', project_id: 'P', sort_key: 3 })
}

describe('ProjectDetail — derived next action', () => {
  it('projectDetailShowsDerivedNextAction', async () => {
    await seedThreeActions()
    render(<ProjectDetail projectId="P" />)

    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('first')).toBeInTheDocument()
    await screen.findByText('second')
    await screen.findByText('third')
    // 'first' renders only in the slot, not duplicated in the list
    expect(screen.getAllByText('first')).toHaveLength(1)
  })

  it('promoteDemotesTheIncumbentVisually', async () => {
    await seedThreeActions()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for third' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Make it the next action' }),
    )

    await waitFor(() => {
      const slot = screen.getByLabelText('Current next action')
      expect(within(slot).getByText('third')).toBeInTheDocument()
    })
    // previous leader now in the list
    const slot = screen.getByLabelText('Current next action')
    expect(within(slot).queryByText('first')).toBeNull()

    // exactly one row written, and it is a3
    expect(await db.outbox.count()).toBe(1)
    expect((await db.outbox.toArray())[0].id).toBe('a3')
  })

  it('completingTheNextActionRederivesTheSlot', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'a1', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'a2', title: 'follow', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('lead')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete lead' }))

    await waitFor(() => {
      const s = screen.getByLabelText('Current next action')
      expect(within(s).getByText('follow')).toBeInTheDocument()
    })
    // only the completed row was written — no promote write
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['a1'])
  })
})

describe('ProjectDetail / ProjectList — stalled', () => {
  it('stalledProjectBadged', async () => {
    await seedProject({ id: 'P', title: 'Stalled one', status: 'active' })

    const list = render(<ProjectList />)
    await screen.findByText('no next action')
    list.unmount()

    render(<ProjectDetail projectId="P" />)
    const input = await screen.findByLabelText('Add the next action')
    expect(input).toHaveFocus()
  })

  it('stalledBadgeAbsentForNonActiveProjects', async () => {
    await seedProject({ id: 'S', title: 'someday one', status: 'someday' })
    await seedProject({ id: 'D', title: 'done one', status: 'done' })
    await seedProject({ id: 'X', title: 'dropped one', status: 'dropped' })

    render(<ProjectList />)
    await screen.findByText('someday one')
    expect(screen.queryByText('no next action')).toBeNull()
  })
})

describe('ProjectDetail — complete the project', () => {
  it('projectDoneOffersCompleteAll — just the project', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'a1', title: 'one', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'a2', title: 'two', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.selectOptions(screen.getByLabelText('Project status'), 'done')

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('one')).toBeInTheDocument()
    expect(within(dialog).getByText('two')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Just the project' }))
    await waitFor(async () =>
      expect((await db.projects.get('P'))!.status).toBe('done'),
    )
    expect((await db.items.get('a1'))!.status).toBe('next_action')
    expect((await db.items.get('a2'))!.status).toBe('next_action')
  })

  it('projectDoneOffersCompleteAll — complete all', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'a1', title: 'one', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'a2', title: 'two', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.selectOptions(screen.getByLabelText('Project status'), 'done')
    await screen.findByRole('dialog')

    await userEvent.click(screen.getByRole('button', { name: 'Complete all' }))
    await waitFor(async () =>
      expect((await db.projects.get('P'))!.status).toBe('done'),
    )
    expect((await db.items.get('a1'))!.status).toBe('done')
    expect((await db.items.get('a2'))!.status).toBe('done')
    expect((await db.outbox.toArray()).map((e) => e.id).sort()).toEqual([
      'P',
      'a1',
      'a2',
    ])
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).toBeNull(),
    )
    await settle()
  })
})

describe('ProjectDetail - M9 validation parity', () => {
  it('projectDetailTitleBlurShowsAnErrorNotAnUnhandledRejection', async () => {
    const rejections: unknown[] = []
    const onRej = (e: PromiseRejectionEvent) => rejections.push(e.reason)
    window.addEventListener('unhandledrejection', onRej)
    try {
      await seedProject({ id: 'P', title: 'My project' })
      render(<ProjectDetail projectId="P" />)

      const titleInput = await screen.findByLabelText('Project title')
      await userEvent.clear(titleInput)
      // Paste, not type: one key per character is seconds on a slow runner.
      await userEvent.click(titleInput)
      await userEvent.paste('a'.repeat(501))
      titleInput.blur()

      expect(await screen.findByRole('alert')).toHaveTextContent(/at most 500 characters/)
      expect((await db.projects.get('P'))!.title).toBe('My project')
      await settle()
      expect(rejections).toEqual([])
    } finally {
      window.removeEventListener('unhandledrejection', onRej)
    }
  })
})
