// M38 — pin one Next task to the top, from the row menu.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { signIn } from '../../test/helpers'
import { seedItem, settle, ts } from '../../test/seed'
import type { EngageFilters } from '../../routes'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
})

const next: EngageFilters = { list: 'next', contextIds: [], untagged: false }

function rowOf(title: string): HTMLElement {
  return screen.getByRole('checkbox', { name: `Complete ${title}` }).closest('li')!
}

async function openMenu(title: string) {
  await userEvent.click(within(rowOf(title)).getByRole('button', { name: `Actions for ${title}` }))
  return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
}

function titles(): string[] {
  return screen
    .getAllByRole('checkbox', { name: /^Complete / })
    .map((c) => c.getAttribute('aria-label')!.replace(/^Complete /, ''))
}

async function seedThree() {
  await seedItem({ id: 'a', title: 'Alpha', status: 'next_action', created_at: ts(1) })
  await seedItem({ id: 'b', title: 'Bravo', status: 'next_action', created_at: ts(2) })
  await seedItem({ id: 'c', title: 'Charlie', status: 'next_action', created_at: ts(3) })
}

describe('EngagePin — M38', () => {
  it('menuOffersPinOnNextOnly', async () => {
    await seedItem({ id: 'n', title: 'Now', status: 'next_action' })
    await seedItem({ id: 'w', title: 'Wait', status: 'waiting_for', delegated_to: 'Ann' })
    await seedItem({ id: 's', title: 'Later', status: 'someday' })
    const { rerender } = render(<Engage filters={next} />)
    await screen.findByText('Now')
    expect((await openMenu('Now')).getByRole('button', { name: 'Pin to top' })).toBeInTheDocument()

    for (const [list, title] of [['waiting', 'Wait'], ['someday', 'Later']] as const) {
      rerender(<Engage filters={{ list, contextIds: [], untagged: false }} />)
      await screen.findByText(title)
      const menu = await openMenu(title)
      expect(menu.queryByRole('button', { name: 'Pin to top' })).toBeNull()
      expect(menu.queryByRole('button', { name: 'Unpin' })).toBeNull()
    }
    await settle()
  })

  it('pinMovesRowToTopWithMarker', async () => {
    await seedThree()
    render(<Engage filters={next} />)
    await screen.findByText('Charlie')
    expect(titles()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(screen.queryByRole('img', { name: 'Pinned' })).toBeNull()

    await userEvent.click((await openMenu('Charlie')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    expect(within(rowOf('Charlie')).getByRole('img', { name: 'Pinned' })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: 'Pinned' })).toHaveLength(1)
    // The menu closed on success.
    expect(screen.queryByRole('group', { name: /Action menu/ })).toBeNull()
    expect((await db.items.get('c'))!.pinned).toBe(true)
  })

  it('unpinRestoresNormalOrder', async () => {
    await seedThree()
    render(<Engage filters={next} />)
    await screen.findByText('Charlie')
    await userEvent.click((await openMenu('Charlie')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()[0]).toBe('Charlie'))

    await userEvent.click((await openMenu('Charlie')).getByRole('button', { name: 'Unpin' }))
    await waitFor(() => expect(titles()).toEqual(['Alpha', 'Bravo', 'Charlie']))
    expect(screen.queryByRole('img', { name: 'Pinned' })).toBeNull()
    expect((await db.items.get('c'))!.pinned).toBe(false)
  })

  it('pinningAnotherMovesThePin', async () => {
    await seedThree()
    render(<Engage filters={next} />)
    await screen.findByText('Charlie')
    await userEvent.click((await openMenu('Charlie')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()[0]).toBe('Charlie'))

    await userEvent.click((await openMenu('Bravo')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()).toEqual(['Bravo', 'Alpha', 'Charlie']))
    expect(within(rowOf('Bravo')).getByRole('img', { name: 'Pinned' })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: 'Pinned' })).toHaveLength(1)
    // Charlie's row is not rewritten; Bravo's newer stamp outranks it.
    expect(within(rowOf('Charlie')).queryByRole('img', { name: 'Pinned' })).toBeNull()
  })

  it('undoingACompletionRestoresThePin', async () => {
    await seedThree()
    render(<Engage filters={next} />)
    await screen.findByText('Charlie')
    await userEvent.click((await openMenu('Charlie')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()[0]).toBe('Charlie'))

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Charlie' }))
    await waitFor(() => expect(titles()).toEqual(['Alpha', 'Bravo']))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(titles()).toEqual(['Charlie', 'Alpha', 'Bravo']))
    expect(within(rowOf('Charlie')).getByRole('img', { name: 'Pinned' })).toBeInTheDocument()
  })

  it('aPinnedDeferredRowKeepsItsGreyTitle', async () => {
    await seedItem({ id: 'a', title: 'Alpha', status: 'next_action', created_at: ts(1) })
    await seedItem({ id: 'd', title: 'Deferred', status: 'next_action', defer_date: '2999-01-01', created_at: ts(2) })
    render(<Engage filters={next} />)
    await screen.findByText('Deferred')
    await userEvent.click((await openMenu('Deferred')).getByRole('button', { name: 'Pin to top' }))
    await waitFor(() => expect(titles()).toEqual(['Deferred', 'Alpha']))
    expect(within(rowOf('Deferred')).getByText('Deferred')).toHaveClass('text-gray-500')
  })
})
