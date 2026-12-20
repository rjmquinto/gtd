import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import { clarifyToReference } from '../../db/mutate'
import { db } from '../../db/schema'
import { seedItem, settle, ts } from '../../test/seed'

vi.mock('../../db/mutate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../db/mutate')>()
  return { ...real, clarifyToReference: vi.fn(real.clarifyToReference) }
})

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  window.history.replaceState(null, '', '/clarify')
})

describe('Clarify — u right after a decision', () => {
  it('undoesTheLatestDecisionEvenBeforeTheReRender', async () => {
    await seedItem({ id: 'a', title: 'first', created_at: ts(1) })
    await seedItem({ id: 'b', title: 'second', created_at: ts(2) })
    await seedItem({ id: 'c', title: 'third', created_at: ts(3) })
    render(<Clarify />)
    await screen.findByDisplayValue('first')
    await userEvent.keyboard('s') // A -> someday: the entry to be replaced
    await screen.findByDisplayValue('second')

    // `r` on B, then `u` a few microtasks later: after the decision records
    // its Undo entry, before React re-renders (a macrotask away).
    const real = (await vi.importActual<typeof import('../../db/mutate')>('../../db/mutate'))
      .clarifyToReference
    vi.mocked(clarifyToReference).mockImplementationOnce(async (id) => {
      await real(id)
      void (async () => {
        for (let i = 0; i < 20; i++) await null
        fireEvent.keyDown(document, { key: 'u' })
      })()
    })
    fireEvent.keyDown(document, { key: 'r' })

    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('inbox'))
    await settle()
    expect((await db.items.get('a'))!.status).toBe('someday') // A's decision stands
    expect((await db.items.get('b'))!.status).toBe('inbox')
  })
})
