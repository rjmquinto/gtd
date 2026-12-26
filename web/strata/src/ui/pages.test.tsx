import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { db } from '../db/schema'
import { signIn } from '../test/helpers'
import { settleSaves } from './editing'
import { dailyId, friendlyDay, localToday } from '../domain/dates'
import { pageIdFor } from '../domain/links'

const DL = pageIdFor('Deep Learning')
const DAY = 'daily-2026-11-24'

// Two titled pages and a day, with blocks: [id, page, text].
async function open(path: string, blocks: [string, string, string][] = []) {
  window.history.replaceState(null, '', path)
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  await applyLocal([
    { kind: 'page', id: DL, set: { title: 'Deep Learning' } },
    { kind: 'page', id: pageIdFor('Attention'), set: { title: 'Attention' } },
    { kind: 'page', id: DAY, set: { title: '2026-11-24' } },
    ...blocks.map(([id, page_id, text], i) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id: null, sort_key: 'VWXYZ'[i], text, collapsed: 0 as const },
    })),
  ])
  render(<App />)
}

const rows = async () =>
  within(await screen.findByRole('list', { name: 'Pages' }))
    .getAllByRole('link')
    .map((a) => a.querySelector('span')!.textContent)

describe('All pages', () => {
  it('a cold /pages deep link lists the written pages, not daily notes, with counts', async () => {
    await open('/pages', [
      ['a', DL, 'one'],
      ['b', DL, 'two'],
      ['r', DAY, 'see [[Deep Learning]]'],
    ])
    expect(await screen.findByRole('heading', { name: 'All pages' })).toBeInTheDocument()
    await waitFor(async () => expect(await rows()).toEqual(['Deep Learning', 'Attention']))
    const dl = screen.getByRole('link', { name: /^Deep Learning/ })
    expect(dl).toHaveAttribute('href', '/p/Deep%20Learning')
    expect(dl).toHaveTextContent('2 blocks · 1 reference · edited')
    expect(screen.queryByText('2026-11-24')).toBeNull()
  })

  it('filters and sorts, and a row opens its page', async () => {
    await open('/pages', [['r', DAY, '[[Attention]]']])
    await screen.findByRole('list', { name: 'Pages' })
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'title')
    expect(await rows()).toEqual(['Attention', 'Deep Learning'])
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'refs')
    expect(await rows()).toEqual(['Attention', 'Deep Learning'])
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter pages' }), 'DEEP')
    expect(await rows()).toEqual(['Deep Learning'])
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter pages' }), 'zz')
    expect(await screen.findByText(/No pages match/)).toBeInTheDocument()
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter pages' }))
    await userEvent.click(await screen.findByRole('link', { name: /^Deep Learning/ }))
    await waitFor(() => expect(window.location.pathname).toBe('/p/Deep%20Learning'))
    expect(await screen.findByRole('heading', { name: 'Deep Learning' })).toBeInTheDocument()
  })

  it('the header links to it, and with no pages it says how to make one', async () => {
    window.history.replaceState(null, '', '/')
    await signIn()
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    render(<App />)
    await userEvent.click(await screen.findByRole('link', { name: 'All pages' }))
    await waitFor(() => expect(window.location.pathname).toBe('/pages'))
    expect(await screen.findByText(/No pages yet/)).toBeInTheDocument()
  })
})

describe('the page menu', () => {
  it('shows only on a written page that is not a daily note', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    expect(await screen.findByRole('button', { name: 'Page actions' })).toBeInTheDocument()
    window.history.pushState(null, '', '/p/2026-11-24')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: friendlyDay('2026-11-24') })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Page actions' })).toBeNull()
    window.history.pushState(null, '', '/p/Never%20Written')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: 'Never Written' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Page actions' })).toBeNull()
  })

  it('rename: Enter saves and replaces the history entry; links follow', async () => {
    await open('/p/Deep%20Learning', [
      ['a', DL, 'x'],
      ['r', DAY, 'see [[Deep Learning]]'],
    ])
    const before = window.history.length
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Page title' })
    expect(input).toHaveFocus()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    expect(window.history.length).toBe(before)
    expect(await screen.findByRole('heading', { name: 'Neural Nets' })).toBeInTheDocument()
    expect((await db.blocks.get('r'))!.text).toBe('see [[Neural Nets]]')
    expect(await screen.findByRole('region', { name: 'Linked references' })).toBeInTheDocument()
  })

  it('rename: a refusal shows inline, and Esc cancels', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Page title' })
    await userEvent.clear(input)
    await userEvent.type(input, 'attention{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('A page called "attention" already exists.')
    expect(input).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Page title' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Deep Learning' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
    expect((await db.pages.get(DL))!.live).toBe(1)
  })

  it('delete asks first, then opens All pages; Ctrl+Z there brings it back', async () => {
    await open('/p/Deep%20Learning', [
      ['a', DL, 'one'],
      ['b', DL, 'two'],
    ])
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete page' })
    await waitFor(() => expect(dialog).toHaveTextContent('Delete “Deep Learning” and its 2 blocks?'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect((await db.pages.get(DL))!.live).toBe(1)

    await userEvent.click(screen.getByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const before = window.history.length
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(window.location.pathname).toBe('/pages'))
    expect(window.history.length).toBe(before) // Back does not reopen the deleted page
    await waitFor(async () => expect(await rows()).toEqual(['Attention']))
    expect((await db.blocks.get('a'))!.live).toBe(0)

    await userEvent.keyboard('{Control>}z{/Control}')
    await waitFor(async () => expect(await rows()).toEqual(['Deep Learning', 'Attention']))
    expect((await db.blocks.get('a'))!.live).toBe(1)
    // Cmd+Y is the browser's (macOS History); Ctrl+Y redoes, as in the editor.
    await userEvent.keyboard('{Meta>}y{/Meta}')
    expect((await db.blocks.get('a'))!.live).toBe(1)
    await userEvent.keyboard('{Control>}y{/Control}')
    await waitFor(async () => expect((await db.blocks.get('a'))!.live).toBe(0))
  })

  it('Enter or Esc while an IME is composing belongs to the IME', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Page title' })
    fireEvent.change(input, { target: { value: '日本' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('textbox', { name: 'Page title' })).toBeInTheDocument()
    expect((await db.pages.get(DL))!.title).toBe('Deep Learning')    // Close it, so the unmount at cleanup has no typing to save.
    fireEvent.keyDown(input, { key: 'Escape' })
  })

  it('the menu closes on a pointer-down outside it', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })
})

describe('M42: a rename saves on blur', () => {
  // jsdom's document.hasFocus() is false whenever no element has focus, even
  // mid-blur; a real browser keeps it true for a click within the page.
  const pageHasFocus = (yes: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(yes)

  const startRename = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    return screen.getByRole('textbox', { name: 'Page title' })
  }

  it('a click outside saves and replaces the history entry', async () => {
    await open('/p/Deep%20Learning', [
      ['a', DL, 'x'],
      ['r', DAY, 'see [[Deep Learning]]'],
    ])
    pageHasFocus(true)
    const before = window.history.length
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    await userEvent.click(document.body)
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    expect(window.history.length).toBe(before)
    expect(await screen.findByRole('heading', { name: 'Neural Nets' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Page title' })).toBeNull()
    expect((await db.blocks.get('r'))!.text).toBe('see [[Neural Nets]]')
  })

  it('an unchanged title closes on blur with no write and no navigation', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const stamp = (await db.pages.get(DL))!.updated_at
    const queued = await db.outbox.count()
    const before = window.history.length
    const input = await startRename()
    await userEvent.type(input, '  ')
    await userEvent.click(document.body)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Page title' })).toBeNull())
    expect(screen.getByRole('heading', { name: 'Deep Learning' })).toBeInTheDocument()
    expect((await db.pages.get(DL))!.updated_at).toBe(stamp)
    expect(await db.outbox.count()).toBe(queued)
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
    expect(window.history.length).toBe(before)
  })

  it('Esc cancels even though a blur follows', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.type(input, ' two')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Page title' })).toBeNull()
    await userEvent.click(document.body)
    expect((await db.pages.get(DL))!.title).toBe('Deep Learning')
    expect(await db.pages.get(pageIdFor('Deep Learning two'))).toBeUndefined()
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('a refused title keeps the input with its error; fixing it and pressing Enter saves', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'attention')
    await userEvent.click(document.body)
    expect(await screen.findByRole('alert')).toHaveTextContent('A page called "attention" already exists.')
    expect(screen.getByRole('textbox', { name: 'Page title' })).toHaveValue('attention')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect((await db.pages.get(DL))!.title).toBe('Deep Learning')
    await userEvent.clear(input)
    await userEvent.type(input, 'Attention Span{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Attention%20Span'))
    expect((await db.pages.get(pageIdFor('Attention Span')))!.live).toBe(1)
  })

  it('Enter saves exactly once, not again on the blur that follows', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const mutate = await import('../db/mutate')
    const rename = vi.spyOn(mutate, 'renamePage')
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    await userEvent.click(document.body)
    expect(rename).toHaveBeenCalledTimes(1)
  })

  it('a blur while the window has no focus does not save, and the input stays', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Half typ')
    pageHasFocus(false)
    fireEvent.blur(input)
    expect(screen.getByRole('textbox', { name: 'Page title' })).toHaveValue('Half typ')
    expect((await db.pages.get(DL))!.title).toBe('Deep Learning')
    // Back in the window: Enter still saves it.
    pageHasFocus(true)
    input.focus()
    await userEvent.type(input, 'ed{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Half%20typed'))
  })

  it('clicking a link mid-rename saves the rename and lands on the link\'s page', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    await userEvent.click(screen.getByRole('link', { name: 'Attention' }))
    await waitFor(async () => expect((await db.pages.get(pageIdFor('Neural Nets')))?.live).toBe(1))
    expect(await screen.findByRole('heading', { level: 1, name: 'Attention' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/p/Attention')
    expect((await db.blocks.get('a'))!.page_id).toBe(pageIdFor('Neural Nets'))
  })
})

describe('M42 review', () => {
  const pageHasFocus = (yes: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(yes)

  const startRename = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    return screen.getByRole('textbox', { name: 'Page title' })
  }

  it('a click into the outline mid-rename keeps editing that block on the renamed page', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'first']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    const view = (await screen.findByText('first')).closest<HTMLElement>('[data-block-id="a"]')!
    await userEvent.click(view)
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-block-id', 'a'))
    expect(document.activeElement!.tagName).toBe('TEXTAREA')
    await userEvent.keyboard(' more')
    await waitFor(async () => expect((await db.blocks.get('a'))!.text).toBe('first more'))
    expect((await db.blocks.get('a'))!.page_id).toBe(pageIdFor('Neural Nets'))
  })

  it('Back after a rename saved by a link click opens the renamed page, not an empty one', async () => {
    window.history.replaceState(null, '', '/pages')
    window.history.pushState(null, '', '/p/Deep%20Learning')
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    await userEvent.click(screen.getByRole('link', { name: 'Attention' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Attention' })).toBeInTheDocument()
    await waitFor(async () => expect((await db.pages.get(pageIdFor('Neural Nets')))?.live).toBe(1))
    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Neural Nets' })).toBeInTheDocument()
    expect(await screen.findByText('Attention')).toBeInTheDocument()
  })

  // Rename Deep Learning by typing and clicking the [[Attention]] link in its
  // block: the save lands after the user left, so the rename is noted.
  const renameByLink = async (to: string) => {
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, to)
    await userEvent.click(screen.getByRole('link', { name: 'Attention' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Attention' })).toBeInTheDocument()
    await waitFor(async () => expect((await db.pages.get(pageIdFor(to)))?.live).toBe(1))
  }

  const back = (path: string) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  it('an old title that has content again is not redirected', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    await renameByLink('Neural Nets')
    // Undo the rename: Deep Learning is a written page again.
    await userEvent.keyboard('{Control>}z{/Control}')
    await waitFor(async () => expect((await db.pages.get(DL))!.live).toBe(1))
    back('/p/Deep%20Learning')
    expect(await screen.findByRole('heading', { level: 1, name: 'Deep Learning' })).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 100))
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('an old title with blocks again (a device offline during the rename) is not redirected', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    await renameByLink('Neural Nets')
    await applyLocal([{ kind: 'block', id: 'late', set: { page_id: DL, parent_id: null, sort_key: 'V', text: 'late note', collapsed: 0 } }])
    back('/p/Deep%20Learning')
    expect(await screen.findByText('late note')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 100))
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('after an Enter rename, "New page" from Search opens the old title, and typing creates it', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    window.history.pushState(null, '', '/search?q=Deep%20Learning')
    window.dispatchEvent(new Event('strata:navigate'))
    await userEvent.click(await screen.findByRole('link', { name: /New page: Deep Learning/ }))
    await waitFor(() => expect(window.location.pathname).toBe('/p/Deep%20Learning'))
    await userEvent.type(await screen.findByLabelText(/^First note of Deep Learning/), 'fresh')
    await waitFor(async () => expect((await db.pages.get(DL))?.live).toBe(1))
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('after a link-click rename, a [[old]] link opens the old title, not the new one', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    await renameByLink('Neural Nets')
    await applyLocal([
      { kind: 'block', id: 'n', set: { page_id: pageIdFor('Attention'), parent_id: null, sort_key: 'V', text: 'back to [[Deep Learning]]', collapsed: 0 } },
    ])
    await userEvent.click(await screen.findByRole('link', { name: 'Deep Learning' }))
    await waitFor(() => expect(window.location.pathname).toBe('/p/Deep%20Learning'))
    expect(await screen.findByLabelText(/^First note of Deep Learning/)).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 100))
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
  })

  it('a blur on a mouse-down on a link waits for the click before writing, and the click follows the link', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'see [[Attention]]']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    const link = screen.getByRole('link', { name: 'Attention' })
    fireEvent.pointerDown(link)
    fireEvent.mouseDown(link)
    fireEvent.blur(input)
    await new Promise((r) => setTimeout(r, 100))
    // Still waiting for the click: nothing written, the link still there.
    expect(await db.pages.get(pageIdFor('Neural Nets'))).toBeUndefined()
    expect(window.location.pathname).toBe('/p/Deep%20Learning')
    expect(link).toBeInTheDocument()
    fireEvent.pointerUp(link)
    fireEvent.mouseUp(link)
    fireEvent.click(link)
    await waitFor(() => expect(window.location.pathname).toBe('/p/Attention'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Attention' })).toBeInTheDocument()
    await waitFor(async () => expect((await db.pages.get(pageIdFor('Neural Nets')))?.live).toBe(1))
    expect(window.location.pathname).toBe('/p/Attention')
  })

  it('a reload waits for a rename saved by a blur', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    pageHasFocus(true)
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    fireEvent.blur(input)
    await settleSaves()
    expect((await db.pages.get(pageIdFor('Neural Nets')))?.live).toBe(1)
  })

  it('leaving with no blur (Firefox Back) saves the typed title without navigating', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'x']])
    // No hasFocus stub: jsdom's is false mid-blur, so a blur here never saves;
    // only the unmount can.
    const input = await startRename()
    await userEvent.clear(input)
    await userEvent.type(input, 'Neural Nets')
    window.history.pushState(null, '', '/pages')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: 'All pages' })).toBeInTheDocument()
    await waitFor(async () => expect((await db.pages.get(pageIdFor('Neural Nets')))?.live).toBe(1))
    expect(window.location.pathname).toBe('/pages')
    // Forward to the old title lands on the renamed page.
    back('/p/Deep%20Learning')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Neural%20Nets'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Neural Nets' })).toBeInTheDocument()
  })
})

describe('M35 review', () => {
  it('a block on a deleted or never-written page is no reference in All pages', async () => {
    await applyLocal([
      { kind: 'page', id: 't-gone', set: { title: 'Gone' } },
      { kind: 'block', id: 'g', set: { page_id: 't-gone', parent_id: null, sort_key: 'V', text: 'see [[Deep Learning]]', collapsed: 0 } },
      { kind: 'block', id: 'm', set: { page_id: 't-missing', parent_id: null, sort_key: 'V', text: 'see [[Deep Learning]]', collapsed: 0 } },
    ])
    await applyLocal([{ kind: 'page', id: 't-gone', tombstone: true }])
    await open('/pages', [['r', DAY, 'see [[Deep Learning]]']])
    const dl = await screen.findByRole('link', { name: /^Deep Learning/ })
    expect(dl).toHaveTextContent('0 blocks · 1 reference')
  })
})

describe('M35 review: modified clicks', () => {
  it('the header, All pages rows, daily headings and links in a block leave a modified click to the browser', async () => {
    const today = localToday()
    await open('/', [
      ['t', dailyId(today), 'see [[Attention]]'],
      ['a', DL, 'one'],
    ])
    const prevented: boolean[] = []
    // After React's handler (on the root container, where React listens;
    // a link inside a block stops the click there): note whether it took
    // the click, then stop jsdom's own navigation.
    const root = document.body.firstElementChild!
    const note = (e: Event) => {
      prevented.push(e.defaultPrevented)
      e.preventDefault()
    }
    const heading = await screen.findByRole('link', { name: friendlyDay(today) })
    const link = await screen.findByRole('link', { name: 'Attention' })
    root.addEventListener('click', note)
    fireEvent.click(screen.getByRole('link', { name: 'Strata' }), { ctrlKey: true })
    fireEvent.click(screen.getByRole('link', { name: 'All pages' }), { metaKey: true })
    fireEvent.click(heading, { button: 1 })
    fireEvent.click(link, { shiftKey: true })
    root.removeEventListener('click', note)
    expect(prevented).toEqual([false, false, false, false])
    expect(window.location.pathname).toBe('/')
    // A link's modified click does not start editing the block either.
    expect(screen.queryByRole('textbox', { name: /see/ })).toBeNull()

    window.history.replaceState(null, '', '/pages')
    window.dispatchEvent(new PopStateEvent('popstate'))
    const row = await screen.findByRole('link', { name: /^Deep Learning/ })
    root.addEventListener('click', note)
    fireEvent.click(row, { ctrlKey: true })
    root.removeEventListener('click', note)
    expect(prevented).toEqual([false, false, false, false, false])
    expect(window.location.pathname).toBe('/pages')
  })
})
