// M11 — the row Edit panel (title, note, contexts) in the project view. See
// docs/m11-edit-contexts-design.md.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { ROW_LINE, ROW_META, ROW_TITLE } from '../item/rowLayout'
import { seedContext, seedItem, seedLink, seedProject } from '../../test/seed'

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

describe('M11 §2.9 — project rows show context chips on a fixed one-line row', () => {
  it('projectRowShowsContextChips', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'R', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'D', title: 'done row', status: 'done', project_id: 'P', sort_key: 3, completed_at: '1' })
    await seedContext('home', '@home')
    await seedContext('errands', '@errands')
    await seedLink('l1', 'R', 'home')
    await seedLink('l2', 'R', 'errands')
    await seedLink('l3', 'D', 'home')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const rRow = screen.getByText('other').closest('li')!
    await within(rRow).findByText('@errands')
    expect(within(rRow).getByText('@errands')).toBeInTheDocument()
    expect(within(rRow).getByText('@home')).toBeInTheDocument()
    // sorted: @errands before @home
    const rChips = Array.from(rRow.querySelectorAll('span')).filter((s) =>
      s.textContent?.startsWith('@'),
    )
    expect(rChips.map((c) => c.textContent)).toEqual(['@errands', '@home'])

    const lRow = screen.getByText('lead').closest('li')!
    expect(within(lRow).queryByText(/^@/)).toBeNull()

    await userEvent.click(screen.getByText('1 completed'))
    const dRow = await screen.findByText('done row')
    const dLi = dRow.closest('li')!
    expect(within(dLi).getByText('@home')).toBeInTheDocument()

    for (const row of [rRow, dLi]) {
      expect(row.querySelector('button')?.textContent).not.toMatch(/^@/)
      for (const chip of Array.from(row.querySelectorAll('span')).filter((s) =>
        s.textContent?.startsWith('@'),
      )) {
        expect(chip.tagName).toBe('SPAN')
        expect(chip).not.toHaveAttribute('role')
      }
    }
  })

  it('projectRowTitleTruncatesAndMetaLineNeverWraps', async () => {
    const bigTitle = 'x'.repeat(500)
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'lead',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
    })
    await seedItem({
      id: 'R',
      title: bigTitle,
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      defer_date: '2099-01-01',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
      ['c4', '@d'],
      ['c5', '@e'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'R', id)
    }

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const titleSpan = await screen.findByTitle(bigTitle)
    const row = titleSpan.closest('li')!
    expect(row.className).not.toMatch(/flex-wrap/)
    const lineDiv = row.firstElementChild as HTMLElement
    expect(lineDiv.className).toBe(ROW_LINE)
    expect(titleSpan.className).toContain(ROW_TITLE)
    expect(titleSpan.parentElement!.className).toMatch(/\bmin-w-0\b/)

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    expect(metaLine.className).toBe(ROW_META)
  })
})
