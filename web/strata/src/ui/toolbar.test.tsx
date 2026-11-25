import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { signIn } from '../test/helpers'
import { dailyId, localToday } from '../domain/dates'

async function setup() {
  window.history.replaceState(null, '', '/')
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const page = dailyId(localToday())
  await applyLocal([
    { kind: 'page', id: page, set: { title: localToday() } },
    { kind: 'block', id: 'a', set: { page_id: page, parent_id: null, sort_key: 'V', text: 'A', collapsed: 0 } },
    { kind: 'block', id: 'b', set: { page_id: page, parent_id: null, sort_key: 'W', text: 'B', collapsed: 0 } },
  ])
  render(<App />)
  await screen.findAllByRole('textbox', { name: /^Note / })
}

const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${id}"]`)!

describe('toolbar', () => {
  it('toolbarAppearsOnlyWhileEditingAndKeepsFocus', async () => {
    await setup()
    expect(screen.queryByRole('toolbar', { name: 'Block actions' })).toBeNull()
    act(() => box('b').focus())
    const bar = await screen.findByRole('toolbar', { name: 'Block actions' })
    const indent = screen.getByRole('button', { name: 'Indent' })
    const down = fireEvent.pointerDown(indent)
    expect(down).toBe(false) // default prevented: the textarea keeps focus
    await waitFor(() => expect(box('b').closest('ul')?.closest('li')?.querySelector('textarea')).toBe(box('a')))
    await waitFor(() => expect(box('b')).toHaveFocus())
    act(() => box('b').blur())
    await waitFor(() => expect(bar).not.toBeInTheDocument())
  })

  it('toolbarButtonsAreNamedAnd44px', async () => {
    await setup()
    act(() => box('a').focus())
    await screen.findByRole('toolbar', { name: 'Block actions' })
    const names = screen.getAllByRole('button').filter((b) => b.closest('[role="toolbar"]')).map((b) => b.getAttribute('aria-label'))
    expect(names).toEqual(['Outdent', 'Indent', 'Move up', 'Move down', 'Undo', 'Redo'])
    for (const b of screen.getByRole('toolbar').querySelectorAll('button')) {
      expect(b.className).toContain('min-h-[2.75rem]')
      expect(b.className).toContain('min-w-[2.75rem]')
    }
  })
})
