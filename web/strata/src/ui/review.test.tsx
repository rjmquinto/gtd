// Regression tests for the PR #43 review findings.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { db } from '../db/schema'
import { signIn } from '../test/helpers'
import { box, editAt, el } from '../test/blocks'
import { dailyId, localToday } from '../domain/dates'

async function open(rows: [string, string | null, string, string][], path = '/') {
  window.history.replaceState(null, '', path)
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  if (rows.length) {
    const page = dailyId(localToday())
    await applyLocal([
      { kind: 'page', id: page, set: { title: localToday() } },
      ...rows.map(([id, parent_id, sort_key, text]) => ({
        kind: 'block' as const,
        id,
        set: { page_id: page, parent_id, sort_key, text, collapsed: 0 as const },
      })),
    ])
  }
  render(<App />)
}

afterEach(() => window.history.replaceState(null, '', '/'))

describe('review fixes', () => {
  it('Enter in an empty placeholder inserts nothing and writes nothing', async () => {
    await open([])
    const first = (await screen.findByLabelText(/^First note of/)) as HTMLTextAreaElement
    await userEvent.click(first)
    await userEvent.keyboard('{Enter}')
    expect(first.value).toBe('')
    expect(await db.blocks.count()).toBe(0)
    expect(await db.pages.count()).toBe(0)
  })

  it('the zoom heading takes undo, redo and a plain multi-line paste', async () => {
    await open([['p', null, 'V', 'Parent'], ['c', 'p', 'V', 'Child']], '/b/p')
    const heading = await screen.findByLabelText('Zoomed block')
    await userEvent.click(heading)
    const t = box('p')
    await userEvent.type(t, ' edited')
    act(() => t.blur())
    await waitFor(async () => expect((await db.blocks.get('p'))!.text).toBe('Parent edited'))
    await userEvent.click(el('p'))
    await userEvent.keyboard('{Control>}z{/Control}')
    await waitFor(async () => expect((await db.blocks.get('p'))!.text).toBe('Parent'))
    await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}')
    await waitFor(async () => expect((await db.blocks.get('p'))!.text).toBe('Parent edited'))
    // A two-line paste is NOT turned into an outline (nothing outside the zoom
    // changes) — its default is left to the browser.
    const before = await db.blocks.count()
    const pasteEvent = fireEvent.paste(box('p'), { clipboardData: { getData: () => 'one\ntwo' } })
    expect(pasteEvent).toBe(true) // not prevented
    expect(await db.blocks.count()).toBe(before)
  })

  it('↑ moves within a wrapped paragraph and leaves only from its first visual line', async () => {
    // Simulate wrapping at 10 characters per visual line: the mirror's marker
    // sits 20 px lower for every 10 characters before it.
    const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        const before = this.parentElement?.firstChild?.textContent ?? ''
        return this.textContent === '​' ? Math.floor(before.length / 10) * 20 : 0
      },
    })
    try {
      await open([['a', null, 'V', 'above'], ['b', null, 'W', 'a long paragraph that wraps']])
      await screen.findAllByLabelText(/^Note /)
      editAt('b', 25) // third visual line
      await userEvent.keyboard('{ArrowUp}')
      expect(box('b')).toHaveFocus() // stayed: the browser moves within the block
      editAt('b', 4) // first visual line
      await userEvent.keyboard('{ArrowUp}')
      await waitFor(() => expect(box('a')).toHaveFocus())
    } finally {
      if (real) Object.defineProperty(HTMLElement.prototype, 'offsetTop', real)
    }
  })

  it('a consumed focus request does not steal focus when its block remounts', async () => {
    await open([['p', null, 'V', 'Parent'], ['x', 'p', 'V', 'X'], ['y', null, 'W', 'Y']])
    await screen.findAllByLabelText(/^Note /)
    editAt('p', 6)
    await userEvent.keyboard('{ArrowDown}') // a focus request for x
    await waitFor(() => expect(box('x')).toHaveFocus())
    editAt('y', 1)
    await userEvent.click(screen.getByRole('button', { name: 'Collapse Parent' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Expand Parent' }))
    await waitFor(() => expect(el('x')).toBeInTheDocument())
    expect(el('x').tagName).toBe('DIV') // x did not grab focus on remount
  })

  it('a malformed /b/ link shows the deleted notice instead of a blank app', async () => {
    await open([], '/b/%zz')
    expect(await screen.findByText('This block was deleted.')).toBeInTheDocument()
  })
})

