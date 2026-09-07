// M8 §8.8 — ItemList (the Capture-tab "recently captured" strip). This file had
// NO test at all since M0. The two unlabelled buttons gain accessible names and
// route through the screen-local UndoBar.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ItemList } from './ItemList'
import undoBarSource from './UndoBar.tsx?raw'
import useUndoSource from './useUndo.ts?raw'
import { db } from '../db/schema'
import { seedItem, settle } from '../test/seed'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

describe('ItemList — named controls and undo', () => {
  it('itemListButtonsAreNamed', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')

    expect(
      screen.getByRole('button', { name: 'Complete buy milk' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Delete buy milk' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'done' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'delete' })).toBeNull()
    await settle()
  })

  it('itemListTitleIsInert', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    const title = await screen.findByText('buy milk')

    expect(title.tagName).toBe('SPAN')
    expect(screen.queryByRole('button', { name: 'buy milk' })).toBeNull()
    await settle()
  })

  it('itemListDeleteIsUndoable', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')

    await userEvent.click(screen.getByRole('button', { name: 'Delete buy milk' }))
    await waitFor(async () =>
      expect((await db.items.get('x'))!.deleted_at).not.toBeNull(),
    )
    await screen.findByText('Deleted “buy milk”')

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('x'))!.live).toBe(1))

    const x = await db.items.get('x')
    expect(x!.status).toBe('inbox')
    await screen.findByText('buy milk')
    expect(
      await db.outbox.where('[kind+id]').equals(['item', 'x']).count(),
    ).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  it('itemListCompleteIsUndoable', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')

    await userEvent.click(
      screen.getByRole('button', { name: 'Complete buy milk' }),
    )
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('done'),
    )
    await screen.findByText('Completed “buy milk”')

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('inbox'),
    )
    expect((await db.items.get('x'))!.completed_at).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  it('undoBarImportsOnlyReact', () => {
    const specifiers = [
      ...undoBarSource.matchAll(/from\s+["']([^"']+)["']/g),
    ].map((m) => m[1])
    expect(specifiers.every((s) => s === 'react')).toBe(true) // react, or none
    expect(undoBarSource).not.toMatch(/\.\.\/db\//)
    expect(undoBarSource).not.toMatch(/\bfetch\(/)
    expect(undoBarSource).not.toMatch(/setTimeout|setInterval|requestIdleCallback/)
  })

  it('useUndoImportsOnlyMutate', () => {
    const specifiers = [
      ...useUndoSource.matchAll(/from\s+["']([^"']+)["']/g),
    ].map((m) => m[1])
    expect(new Set(specifiers)).toEqual(new Set(['react', '../db/mutate']))
    expect(useUndoSource).not.toMatch(/\bfetch\(/)
    expect(useUndoSource).not.toMatch(/setTimeout|setInterval|requestIdleCallback/)
  })
})
