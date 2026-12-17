import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { db } from '../db/schema'
import { signIn } from '../test/helpers'
import { friendlyDay } from '../domain/dates'
import { pageIdFor } from '../domain/links'

// Blocks on pages, in one write: [id, page, parent, sort key, text].
async function open(rows: [string, string, string | null, string, string][], path: string) {
  window.history.replaceState(null, '', path)
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const pages = [...new Set(rows.map((r) => r[1]))]
  await applyLocal([
    ...pages.map((p) => ({ kind: 'page' as const, id: p, set: { title: p.startsWith('daily-') ? p.slice(6) : 'Deep Learning' } })),
    ...rows.map(([id, page_id, parent_id, sort_key, text]) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id, sort_key, text, collapsed: 0 as const },
    })),
  ])
  render(<App />)
}

const DL = pageIdFor('Deep Learning')
const refs = () => screen.findByRole('region', { name: 'Linked references' })

describe('references', () => {
  it('a page lists the blocks linking to it, by page, with breadcrumbs and children', async () => {
    await open(
      [
        ['p', 'daily-2026-11-24', null, 'V', 'reading list'],
        ['a', 'daily-2026-11-24', 'p', 'V', 'read [[deep learning]]'],
        ['c', 'daily-2026-11-24', 'a', 'V', 'chapter one'],
        ['own', DL, null, 'V', 'the page itself [[Deep Learning]]'],
      ],
      '/p/Deep%20Learning',
    )
    const section = await refs()
    expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Linked references (1)')
    expect(within(section).getByRole('link', { name: friendlyDay('2026-11-24') })).toBeInTheDocument()
    expect(within(section).getByRole('navigation', { name: 'Where it is' })).toHaveTextContent('reading list')
    expect(within(section).getByRole('link', { name: 'Open read [[deep learning]]' })).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: 'Open chapter one' })).toBeInTheDocument()
    expect(within(section).queryByText(/the page itself/)).toBeNull()
  })

  it('a tap opens the block zoomed, and a link inside follows the link', async () => {
    await open([['a', 'daily-2026-11-24', null, 'V', 'see [[Deep Learning]] and [[Attention]]']], '/p/Deep%20Learning')
    const section = await refs()
    await userEvent.click(within(section).getByRole('link', { name: 'Attention' }))
    await waitFor(() => expect(window.location.pathname).toBe('/p/Attention'))
    window.history.replaceState(null, '', '/p/Deep%20Learning')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await userEvent.click(within(await refs()).getByRole('link', { name: /^Open see/ }))
    await waitFor(() => expect(window.location.pathname).toBe('/b/a'))
    window.history.replaceState(null, '', '/')
  })

  it('a match under a collapsed match shows on its own, and the count has every match', async () => {
    await open(
      [
        ['a', 'daily-2026-11-24', null, 'V', 'read [[Deep Learning]]'],
        ['b', 'daily-2026-11-24', 'a', 'V', 'see [[Deep Learning]] ch.3'],
        ['c', 'daily-2026-11-24', null, 'W', 'also [[Deep Learning]]'],
        ['d', 'daily-2026-11-24', 'c', 'V', 'nested [[Deep Learning]]'],
      ],
      '/p/Deep%20Learning',
    )
    await applyLocal([{ kind: 'block', id: 'a', set: { collapsed: 1 } }])
    const section = await refs()
    await waitFor(() => expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Linked references (4)'))
    for (const name of ['read', 'see', 'also', 'nested']) {
      expect(within(section).getAllByRole('link', { name: new RegExp(`^Open ${name}`) })).toHaveLength(1)
    }
  })

  it('the bullet is the link; the text is plain content with its own links', async () => {
    await open([['a', 'daily-2026-11-24', null, 'V', 'see [[Deep Learning]]']], '/p/Deep%20Learning')
    const open_ = within(await refs()).getByRole('link', { name: 'Open see [[Deep Learning]]' })
    expect(open_).toHaveAttribute('href', '/b/a')
    expect(within(open_).queryByRole('link')).toBeNull()
    expect(open_.textContent).toBe('')
  })

  it('a drag that selects text in a row does not open the block', async () => {
    await open([['a', 'daily-2026-11-24', null, 'V', 'see [[Deep Learning]] here']], '/p/Deep%20Learning')
    const section = await refs()
    const text = within(section).getByText(/here/)
    window.getSelection()!.selectAllChildren(text)
    fireEvent.click(text)
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
    window.getSelection()!.removeAllRanges()
    fireEvent.click(text)
    await waitFor(() => expect(window.location.pathname).toBe('/b/a'))
    window.history.replaceState(null, '', '/')
  })

  it("a day's page lists the blocks that link its date", async () => {
    await open([['a', 'daily-2026-11-25', null, 'V', 'follow up on [[2026-11-24]]']], '/p/2026-11-24')
    const section = await refs()
    expect(within(section).getByRole('link', { name: 'Open follow up on [[2026-11-24]]' })).toBeInTheDocument()
  })

  it('unlinked mentions scan only when opened, and Link links one', async () => {
    await open(
      [
        ['m', 'daily-2026-11-24', null, 'V', 'deep learning is everywhere'],
        ['x', 'daily-2026-11-24', null, 'W', 'deeper learning'],
      ],
      '/p/Deep%20Learning',
    )
    const toggle = await screen.findByRole('button', { name: 'Unlinked mentions' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const mentions = screen.getByRole('region', { name: 'Unlinked mentions' })
    expect(within(mentions).queryByRole('link', { name: /^Open/ })).toBeNull()
    await userEvent.click(toggle)
    const row = await within(mentions).findByRole('link', { name: 'Open deep learning is everywhere' })
    expect(within(row.closest('li')!).getByText('deep learning').tagName).toBe('MARK')
    expect(within(mentions).queryByRole('link', { name: 'Open deeper learning' })).toBeNull()
    await userEvent.click(within(mentions).getByRole('button', { name: 'Link mention in deep learning is everywhere' }))
    await waitFor(async () => expect((await db.blocks.get('m'))!.text).toBe('[[deep learning]] is everywhere'))
    expect(await within(await refs()).findByRole('link', { name: 'Open [[deep learning]] is everywhere' })).toBeInTheDocument()
    expect(await within(mentions).findByText('No unlinked mentions.')).toBeInTheDocument()
  })

  it('Link is disabled when linking would pass the text bound', async () => {
    const long = 'deep learning '.repeat(1428)
    await open([['m', 'daily-2026-11-24', null, 'V', long]], '/p/Deep%20Learning')
    await userEvent.click(await screen.findByRole('button', { name: 'Unlinked mentions' }))
    expect(await screen.findByRole('button', { name: /^Link mention in/ })).toBeDisabled()
  })
})

describe('M35 leftovers', () => {
  it('a modified or middle click on a row or its page is left to the browser', async () => {
    await open([['a', 'daily-2026-11-24', null, 'V', 'read [[Deep Learning]]']], '/p/Deep%20Learning')
    const section = await refs()
    const prevented: boolean[] = []
    // After React's handler: note whether it took the click, then stop
    // jsdom's own navigation.
    const note = (e: Event) => {
      prevented.push(e.defaultPrevented)
      e.preventDefault()
    }
    window.addEventListener('click', note)
    const bullet = within(section).getByRole('link', { name: /^Open read/ })
    const page = within(section).getByRole('link', { name: friendlyDay('2026-11-24') })
    fireEvent.click(bullet, { ctrlKey: true })
    fireEvent.click(bullet, { metaKey: true })
    fireEvent.click(bullet, { shiftKey: true })
    fireEvent.click(bullet, { button: 1 })
    fireEvent.click(page, { ctrlKey: true })
    fireEvent.click(page, { button: 1 })
    fireEvent.click(within(section).getByText(/^read/), { shiftKey: true })
    window.removeEventListener('click', note)
    expect(prevented).toEqual([false, false, false, false, false, false, false])
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('a block left on a deleted or never-written page is not a reference or a mention', async () => {
    // Written before the screen opens, so the first render already has them.
    await applyLocal([
      { kind: 'page', id: 't-gone', set: { title: 'Gone' } },
      { kind: 'block', id: 'g', set: { page_id: 't-gone', parent_id: null, sort_key: 'V', text: 'gone [[Deep Learning]]', collapsed: 0 } },
      { kind: 'block', id: 'm', set: { page_id: 't-missing', parent_id: null, sort_key: 'V', text: 'missing [[Deep Learning]]', collapsed: 0 } },
      { kind: 'block', id: 'gm', set: { page_id: 't-gone', parent_id: null, sort_key: 'W', text: 'gone deep learning', collapsed: 0 } },
      { kind: 'block', id: 'mm', set: { page_id: 't-missing', parent_id: null, sort_key: 'W', text: 'missing deep learning', collapsed: 0 } },
    ])
    await applyLocal([{ kind: 'page', id: 't-gone', tombstone: true }])
    await open([['a', 'daily-2026-11-24', null, 'V', 'read [[Deep Learning]]']], '/p/Deep%20Learning')
    const section = await refs()
    expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Linked references (1)')
    expect(within(section).queryByText('Untitled page')).toBeNull()
    expect(within(section).queryByText(/^gone|^missing/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Unlinked mentions/ }))
    expect(await screen.findByText('No unlinked mentions.')).toBeInTheDocument()
  })
})
