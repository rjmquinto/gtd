// v1.33.0 review fixes — a context toggled on an other-action row while a new
// context is still being created on that row survives the create, and a
// create that lands after an error leaves the error shown.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NewProjectForm } from './NewProjectForm'
import { createContext } from '../../db/mutate'
import type { ProjectDraft } from '../../db/mutate'
import { localToday } from '../../db/queries'
import { seedContext, settle } from '../../test/seed'

vi.mock('../../db/mutate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../db/mutate')>()
  return { ...real, createContext: vi.fn(real.createContext) }
})

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

describe('other-action contexts — a create racing a toggle', () => {
  it('toggleDuringContextCreateIsKept', async () => {
    await seedContext('c-phone', '@phone')
    const real = (await vi.importActual<typeof import('../../db/mutate')>('../../db/mutate'))
      .createContext
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    vi.mocked(createContext).mockImplementationOnce(async (name) => {
      await gate
      return real(name)
    })

    let created: ProjectDraft | null = null
    render(
      <NewProjectForm
        initial={{
          title: 'Trip',
          outcome: 'Trip',
          note: '',
          actions: [
            { title: '', status: 'next_action' },
            { title: 'Buy adapter', status: 'next_action' },
          ],
        }}
        today={localToday()}
        onCreate={async (d) => {
          created = d
        }}
        onBack={() => {}}
      />,
    )
    const input = screen.getByLabelText('Other action')
    const row = within(input.closest('li')!)
    await userEvent.click(row.getByRole('button', { name: 'Contexts for Buy adapter' }))
    await userEvent.type(row.getByPlaceholderText('Filter or create a context…'), '@errand')
    await userEvent.click(row.getByRole('button', { name: 'Create “@errand”' }))
    // The create is still waiting; clear the filter and toggle @phone.
    await userEvent.clear(row.getByPlaceholderText('Filter or create a context…'))
    await userEvent.click(row.getByRole('button', { name: '@phone' }))
    release()
    await waitFor(() =>
      expect(row.getByRole('button', { name: '@errand' })).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(row.getByRole('button', { name: '@phone' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(created).not.toBeNull())
    const ctx = created!.actions[1].contextIds ?? []
    expect(ctx).toHaveLength(2)
    expect(ctx).toContain('c-phone')
    await settle()
  })
})

describe('other-action contexts — a create landing after an error', () => {
  it('lateContextCreateLeavesTheErrorShown', async () => {
    const real = (await vi.importActual<typeof import('../../db/mutate')>('../../db/mutate'))
      .createContext
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    vi.mocked(createContext).mockImplementationOnce(async (name) => {
      await gate
      return real(name)
    })
    render(
      <NewProjectForm
        initial={{
          title: '',
          outcome: '',
          note: '',
          actions: [
            { title: '', status: 'next_action' },
            { title: 'Call', status: 'next_action' },
          ],
        }}
        today={localToday()}
        onCreate={async () => {}}
        onBack={() => {}}
      />,
    )
    const row = within(screen.getByLabelText('Other action').closest('li')!)
    await userEvent.click(row.getByRole('button', { name: 'Contexts for Call' }))
    await userEvent.type(row.getByPlaceholderText('Filter or create a context…'), '@desk')
    await userEvent.click(row.getByRole('button', { name: 'Create “@desk”' }))
    // Create fails (no project title) while the context create is pending.
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Give the project a title.')
    release()
    await waitFor(() =>
      expect(row.getByRole('button', { name: '@desk' })).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(screen.getByText('Give the project a title.')).toBeInTheDocument()
    await settle()
  })
})
