import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ContextManager } from './ContextManager'
import { db } from '../../db/schema'
import { seedContext, seedItem, seedLink, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

describe('ContextManager', () => {
  it('contextManagerDeleteCascades', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'i1', title: 'a', status: 'next_action' })
    await seedItem({ id: 'i2', title: 'b', status: 'next_action' })
    await seedItem({ id: 'i3', title: 'c', status: 'next_action' })
    await seedLink('l1', 'i1', 'home')
    await seedLink('l2', 'i2', 'home')
    await seedLink('l3', 'i3', 'home')

    render(<ContextManager />)
    await screen.findByDisplayValue('@home')

    await userEvent.click(screen.getByRole('button', { name: 'Delete @home' }))

    await waitFor(async () =>
      expect((await db.contexts.get('home'))!.live).toBe(0),
    )
    const links = await db.item_contexts.toArray()
    expect(links).toHaveLength(3)
    expect(links.every((l) => l.live === 0)).toBe(true)
    // context + 3 links, one transaction
    expect(await db.outbox.count()).toBe(4)
    await waitFor(() =>
      expect(screen.queryByDisplayValue('@home')).toBeNull(),
    )
    await settle()
  })

  it('contextManagerWarnsOnDuplicateName', async () => {
    await seedContext('home', '@home')

    render(<ContextManager />)
    await screen.findByDisplayValue('@home')

    await userEvent.type(screen.getByLabelText('New context name'), '@Home')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/already exists/i)
    await waitFor(async () => expect(await db.contexts.count()).toBe(2))
    await settle()
  })
})
