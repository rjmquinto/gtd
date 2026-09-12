// M11 — the row Edit panel (title, note, contexts) in the project view. See
// docs/m11-edit-contexts-design.md.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { seedItem, seedProject } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

describe('M11 §2.10 — the date and who panels report errors as alerts', () => {
  it('datesAndWaitingPanelErrorsAreAlerts', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    // Waiting-for panel: an over-long who throws and renders role="alert".
    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    const who = await screen.findByLabelText('Waiting for who')
    await userEvent.type(who, 'w'.repeat(201))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 200/)

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // Dates panel: a transaction failure throws and renders role="alert".
    // Cancel returned to the ⋯ menu, so it is already open.
    await userEvent.click(screen.getByRole('button', { name: 'Dates: defer, when…' }))
    await screen.findByLabelText('Defer until')
    vi.spyOn(db, 'transaction').mockImplementationOnce(
      (() =>
        Promise.reject(new Error('QuotaExceededError'))) as unknown as typeof db.transaction,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('QuotaExceededError')
  })
})
