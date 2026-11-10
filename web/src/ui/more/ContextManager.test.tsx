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

describe('ContextManager - M9 validation parity', () => {
  it('contextManagerShowsAnErrorAndKeepsTheTypedName', async () => {
    render(<ContextManager />)
    const input = await screen.findByLabelText('New context name')
    const long = 'c'.repeat(101)
    // Paste, not type: one key per character is seconds on a slow runner.
    await userEvent.click(input)
    await userEvent.paste(long)
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    expect(input).toHaveValue(long)
    expect(await db.contexts.count()).toBe(0)
    await settle()
  })

  it('contextManagerRenameShowsAnErrorAndDoesNotWrite', async () => {
    await seedContext('home', '@home')
    render(<ContextManager />)
    const field = await screen.findByLabelText('Rename @home')
    const before = (await db.contexts.get('home'))!.updated_at

    await userEvent.clear(field)
    // Paste, not type: one key per character is seconds on a slow runner.
    await userEvent.click(field)
    await userEvent.paste('c'.repeat(101))
    field.blur()

    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    const row = await db.contexts.get('home')
    expect(row!.name).toBe('@home')
    expect(row!.updated_at).toBe(before)
    await settle()
  })

  it('contextManagerCreatesAValidNameAndClearsTheField', async () => {
    render(<ContextManager />)
    const input = await screen.findByLabelText('New context name')
    await userEvent.type(input, '@errands')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(async () => expect(await db.contexts.count()).toBe(1))
    expect((await db.contexts.toArray())[0].name).toBe('@errands')
    expect(input).toHaveValue('')
    expect(screen.queryByRole('alert')).toBeNull()
    await settle()
  })
})
