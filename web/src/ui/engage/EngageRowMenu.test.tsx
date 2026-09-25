// M13 — the row menu (§3.2): one `⋯` control replacing the M11 `edit` +
// `dates` expanders, its entries by status, the panel union, and the
// Enter/isControl interaction with a focused menu button. See
// docs/m13-untagged-and-row-menu-design.md.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { signIn } from '../../test/helpers'
import { seedItem, settle } from '../../test/seed'
import type { EngageFilters } from '../../routes'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  await signIn()
})

const nextFilters: EngageFilters = { list: 'next', contextIds: [], untagged: false }
const waitingFilters: EngageFilters = { list: 'waiting', contextIds: [], untagged: false }
const somedayFilters: EngageFilters = { list: 'someday', contextIds: [], untagged: false }

async function openMenu(title: string) {
  const row = screen.getByRole('checkbox', { name: `Complete ${title}` }).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: `Actions for ${title}` }))
  return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
}

describe('EngageRowMenu — M1 the row line', () => {
  it('engageRowHasOneMenuControlAndNoEditOrDatesWords', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')!
    await settle()

    const line = row.firstElementChild as HTMLElement
    const children = Array.from(line.children) as HTMLElement[]
    expect(children.map((c) => c.tagName)).toEqual(['SPAN', 'DIV', 'BUTTON'])
    expect(children[2]).toHaveAccessibleName('Actions for X')
    expect(children[2].textContent).toBe('⋯')

    expect(screen.queryByRole('button', { name: 'Edit X' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit dates for X' })).toBeNull()
    expect(row.textContent).not.toMatch(/edit/i)
    expect(row.textContent).not.toMatch(/dates/i)
  })
})

describe('EngageRowMenu — M2-M4 the entries by status', () => {
  it('engageRowMenuListsTheVerbsForANextAction', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    const buttons = menu.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Waiting for…',
      'Someday',
      'Dates: defer, when…',
      'Edit: title, note, contexts…',
    ])
    expect(menu.queryByRole('button', { name: 'Make it a next action' })).toBeNull()
    expect(menu.queryByRole('button', { name: 'Move up' })).toBeNull()
    expect(menu.queryByRole('button', { name: 'Move down' })).toBeNull()
    expect(menu.queryByRole('button', { name: /Reopen/ })).toBeNull()
    expect(menu.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  it('engageRowMenuListsTheVerbsForAWaitingRow', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', delegated_to: 'Alex' })
    render(<Engage filters={waitingFilters} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    const buttons = menu.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Make it a next action',
      'Waiting for…',
      'Someday',
      'Dates: defer, when…',
      'Edit: title, note, contexts…',
    ])
  })

  it('engageRowMenuListsTheVerbsForASomedayRow', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'someday' })
    render(<Engage filters={somedayFilters} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    const buttons = menu.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Make it a next action',
      'Waiting for…',
      'Dates: defer, when…',
      'Edit: title, note, contexts…',
    ])
    expect(menu.queryByRole('button', { name: 'Someday' })).toBeNull()
  })
})

describe('EngageRowMenu — M5 one panel open list-wide', () => {
  it('onlyOnePanelIsOpenListWideOnEngage', async () => {
    await seedItem({ id: 'a', title: 'A', status: 'next_action', created_at: '00000000000010-0000-00000000000000AA' })
    await seedItem({ id: 'b', title: 'B', status: 'next_action', created_at: '00000000000020-0000-00000000000000AA' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('A')
    await screen.findByText('B')

    await openMenu('A')
    expect(screen.getByRole('group', { name: 'Action menu for A' })).toBeInTheDocument()

    await openMenu('B')
    expect(screen.queryByRole('group', { name: 'Action menu for A' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Action menu for B' })).toBeInTheDocument()

    const aMenu = await openMenu('A')
    await userEvent.click(aMenu.getByRole('button', { name: 'Dates: defer, when…' }))
    await screen.findByLabelText('Edit dates')

    await openMenu('B')
    expect(screen.queryByLabelText('Edit dates')).toBeNull()
  })
})

describe('EngageRowMenu — M6 touch target', () => {
  it('everyMenuEntryIsAFullWidthTouchTarget', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    for (const b of menu.getAllByRole('button')) {
      expect(b.className).toContain('min-h-[2.5rem]')
      expect(b.className).toContain('w-full')
    }
  })
})

describe('EngageRowMenu — M7 dates and edit return to the menu', () => {
  it('datesAndEditOpenFromTheMenuAndReturnToIt', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')

    let menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Dates: defer, when…' }))
    await screen.findByLabelText('Edit dates')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Edit dates')).toBeNull()
    expect(screen.getByRole('group', { name: 'Action menu for X' })).toBeInTheDocument()

    menu = within(screen.getByRole('group', { name: 'Action menu for X' }))
    await userEvent.click(menu.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    await screen.findByRole('group', { name: 'Editing X' })
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('group', { name: 'Editing X' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Action menu for X' })).toBeInTheDocument()

    // ...and on Save.
    menu = within(screen.getByRole('group', { name: 'Action menu for X' }))
    await userEvent.click(menu.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    const group = within(await screen.findByRole('group', { name: 'Editing X' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing X' })).toBeNull(),
    )
    expect(screen.getByRole('group', { name: 'Action menu for X' })).toBeInTheDocument()
  })
})

describe('EngageRowMenu — M8 the menu follows its row', () => {
  it('theMenuClosesWhenItsRowLeavesTheList', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')

    await openMenu('X')
    expect(screen.getByRole('group', { name: 'Action menu for X' })).toBeInTheDocument()
    // Blur explicitly — the `⋯` button that opened the menu keeps focus after
    // the click, and isControl would otherwise make Enter yield to it. "The
    // focused row", per the case name, is the index-based highlight, not this
    // control.
    ;(document.activeElement as HTMLElement).blur()

    fireEvent.keyDown(document.body, { key: 'Enter', bubbles: true, cancelable: true })
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))
    await waitFor(() => expect(screen.queryByText('X')).toBeNull())

    const undoBtn = await screen.findByRole('button', { name: 'Undo' })
    await userEvent.click(undoBtn)
    await screen.findByText('X')
    // M15: the add form is its own permanent `role="group"`, so this must be
    // scoped to the row's own panel name rather than an unscoped query.
    expect(screen.queryByRole('group', { name: 'Action menu for X' })).toBeNull()
  })
})

describe('EngageRowMenu — M9 Enter yields to a focused menu button', () => {
  it('enterOnAFocusedMenuButtonActivatesItAndCompletesNothing', async () => {
    await seedItem({ id: 'a', title: 'A', status: 'next_action', created_at: '00000000000010-0000-00000000000000AA' })
    await seedItem({ id: 'b', title: 'B', status: 'next_action', created_at: '00000000000020-0000-00000000000000AA' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('A')
    const bBefore = await db.items.get('b')

    const menu = await openMenu('A')
    const somedayBtn = menu.getByRole('button', { name: 'Someday' })
    somedayBtn.focus()
    // Row B is the keyboard-focused row (index 1) — j moves the highlight.
    fireEvent.keyDown(document.body, { key: 'j', bubbles: true, cancelable: true })

    // userEvent (not fireEvent) so Enter's native "activate the focused
    // button" behaviour actually fires — jsdom's plain keydown dispatch does
    // not click a button by itself.
    await userEvent.keyboard('{Enter}')

    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('someday'))
    expect(await db.items.get('b')).toEqual(bBefore)
  })
})

describe('EngageRowMenu — M10 zero fetches', () => {
  it('engageRowMenuIssuesZeroFetches', async () => {
    await seedItem({ id: 'a', title: 'A', status: 'next_action', created_at: '00000000000010-0000-00000000000000AA' })
    await seedItem({ id: 'b', title: 'B', status: 'waiting_for', created_at: '00000000000020-0000-00000000000000AA' })
    await seedItem({ id: 'c', title: 'C', status: 'someday', created_at: '00000000000030-0000-00000000000000AA' })
    const view = render(<Engage filters={nextFilters} />)
    await screen.findByText('A')

    const aMenu = await openMenu('A')
    await userEvent.click(aMenu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('someday'))

    view.rerender(<Engage filters={waitingFilters} />)
    await screen.findByText('B')
    const bMenu = await openMenu('B')
    await userEvent.click(bMenu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('next_action'))

    view.rerender(<Engage filters={somedayFilters} />)
    await screen.findByText('C')
    const cMenu = await openMenu('C')
    await userEvent.click(cMenu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('c'))!.status).toBe('waiting_for'))

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
