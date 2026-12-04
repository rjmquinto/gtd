import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { __setSchemaStaleForTests, db } from '../db/schema'
import { setMeta } from '../db/meta'
import { reloadAfterSaves, trackSave } from './editing'
import { signIn } from '../test/helpers'
import { localToday, friendlyDay } from '../domain/dates'

const today = () => localToday()

async function renderSignedIn() {
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  render(<App />)
  await screen.findByRole('heading', { name: friendlyDay(today()) })
}

describe('daily notes', () => {
  it('todayShowsOneEmptyBlockAndWritesNothing', async () => {
    await renderSignedIn()
    const first = await screen.findByRole('textbox', { name: /^First note of / })
    expect(first).toHaveValue('')
    expect(await db.pages.count()).toBe(0)
    expect(await db.blocks.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('typing into the empty day creates its page and block, and keeps typing', async () => {
    await renderSignedIn()
    await userEvent.type(await screen.findByRole('textbox', { name: /^First note of / }), 'Hello')
    const block = await screen.findByRole('textbox', { name: /^Note 1 of / })
    await waitFor(() => expect(block).toHaveFocus())
    await waitFor(async () => {
      const rows = await db.blocks.toArray()
      expect(rows).toHaveLength(1)
      expect(rows[0].text).toBe('Hello')
    })
    expect(await db.pages.get(`daily-${today()}`)).toMatchObject({ title: today() })
  })

  it('enterInsertsABlockAfterAndFocusesIt', async () => {
    await renderSignedIn()
    await userEvent.type(await screen.findByRole('textbox', { name: /^First note of / }), 'one')
    const first = await screen.findByRole('textbox', { name: /^Note 1 of / })
    await userEvent.keyboard('{Enter}')
    const second = await screen.findByRole('textbox', { name: /^Note 2 of / })
    await waitFor(() => expect(second).toHaveFocus())
    await userEvent.keyboard('two')
    expect(second).toHaveValue('two')
    expect(first).toHaveValue('one')
    await waitFor(async () => {
      const texts = (await db.blocks.toArray()).sort((a, b) => (a.sort_key < b.sort_key ? -1 : 1)).map((b) => b.text)
      expect(texts).toEqual(['one', 'two'])
    })
  })

  it('backspaceInEmptyBlockDeletesItAndFocusesPrevious', async () => {
    await renderSignedIn()
    await userEvent.type(await screen.findByRole('textbox', { name: /^First note of / }), 'keep')
    await screen.findByRole('textbox', { name: /^Note 1 of / })
    await userEvent.keyboard('{Enter}')
    const second = await screen.findByRole('textbox', { name: /^Note 2 of / })
    await waitFor(() => expect(second).toHaveFocus())
    await userEvent.keyboard('{Backspace}')
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /^Note 2 of / })).toBeNull())
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Note 1 of / })).toHaveFocus())
    expect((await db.blocks.where('live').equals(1).toArray()).map((b) => b.text)).toEqual(['keep'])
  })

  it('an upgrade in another tab shows a reload notice', async () => {
    await signIn()
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    render(<App />)
    expect(screen.queryByText(/updated in another tab/)).toBeNull()
    try {
      act(() => __setSchemaStaleForTests(true))
      expect((await screen.findByText(/Strata was updated in another tab/)).getAttribute('role')).toBe('alert')
      expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    } finally {
      __setSchemaStaleForTests(false)
    }
  })

  it('Reload waits for the save the blur starts before reloading', async () => {
    let finish: () => void = () => {}
    trackSave(new Promise<void>((r) => (finish = r)))
    const reload = vi.fn()
    const done = reloadAfterSaves(reload)
    await new Promise((r) => setTimeout(r, 20))
    expect(reload).not.toHaveBeenCalled()
    finish()
    await done
    expect(reload).toHaveBeenCalledOnce()
  })

  it('signedOutShowsLogin', async () => {
    await setMeta('auth_state', 'signed_out')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByText('Use your GTD account.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: friendlyDay(today()) })).toBeNull()
  })
})
