import { describe, expect, it, vi } from 'vitest'
import { act, cleanup as cleanupApp, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { signIn } from '../test/helpers'
import { editAt } from '../test/blocks'
import { pageIdFor } from '../domain/links'
import { friendlyDay } from '../domain/dates'
import { db } from '../db/schema'
import { BlockView } from './BlockView'
import { applyPage } from '../db/applyRemote'
import { readRoute, searchPath } from '../nav'
import { hashToken } from './hashToken'

const DL = pageIdFor('Deep Learning')
const DAY = 'daily-2026-11-24'

async function open(path: string, blocks: [string, string, string][] = []) {
  window.history.replaceState(null, '', path)
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  await applyLocal([
    { kind: 'page', id: DL, set: { title: 'Deep Learning' } },
    { kind: 'page', id: DAY, set: { title: '2026-11-24' } },
    ...blocks.map(([id, page_id, text], i) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id: null, sort_key: 'VWXYZ'[i], text, collapsed: 0 as const },
    })),
  ])
  render(<App />)
}

const box = () => screen.findByRole('combobox', { name: 'Search notes' })
const blocksSection = () => screen.findByRole('region', { name: 'Blocks' })
const here = () => window.location.pathname + window.location.search

describe('opening search', () => {
  it('the header icon opens /search with the box focused', async () => {
    await open('/')
    await userEvent.click(await screen.findByRole('link', { name: 'Search' }))
    await waitFor(() => expect(here()).toBe('/search'))
    expect(await box()).toHaveFocus()
    expect(screen.getByText('Type to search pages and notes')).toBeInTheDocument()
  })

  it('Ctrl+K opens it from anywhere, even a block being edited; on /search it focuses and selects the box', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    editAt('a', 2)
    await userEvent.keyboard('{Control>}k{/Control}')
    await waitFor(() => expect(here()).toBe('/search'))
    const input = (await box()) as HTMLInputElement
    expect(input).toHaveFocus()
    await userEvent.type(input, 'deep')
    act(() => input.blur())
    await userEvent.keyboard('{Control>}k{/Control}')
    expect(input).toHaveFocus()
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4])
  })

  it('"/" opens it outside a text field, but is typed inside a block', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    const t = editAt('a', 5)
    await userEvent.keyboard('/')
    expect(t.value).toBe('hello/')
    expect(here()).toBe('/p/Deep%20Learning')
    act(() => t.blur())
    await userEvent.keyboard('/')
    await waitFor(() => expect(here()).toBe('/search'))
    expect(await box()).toHaveFocus()
  })
})

describe('the search screen', () => {
  it('typing updates ?q= without adding history entries', async () => {
    await open('/search')
    const before = window.history.length
    await userEvent.type(await box(), 'deep "x y"')
    await waitFor(() => expect(here()).toBe('/search?q=deep%20%22x%20y%22'))
    expect(window.history.length).toBe(before)
  })

  it('shows pages, then blocks grouped by page with the matches marked', async () => {
    await open('/search', [
      ['a', DAY, 'notes on deep nets'],
      ['b', DL, 'nothing'],
    ])
    await userEvent.type(await box(), 'deep')
    const blocks = await blocksSection()
    expect(within(blocks).getByRole('heading', { name: /Blocks/ })).toHaveTextContent('Blocks (1)')
    expect([...blocks.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['deep'])
    const pages = screen.getByRole('region', { name: 'Pages' })
    expect(within(pages).getByRole('link', { name: 'Deep Learning' })).toHaveAttribute('href', '/p/Deep%20Learning')
    expect(pages.querySelector('mark')).toHaveTextContent('Deep')
    // Pages come before blocks.
    expect(pages.compareDocumentPosition(blocks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText('nothing')).toBeNull()
  })

  it('a tap on a block opens /b/<id>, and Back returns to the results with the query', async () => {
    await open('/search', [['a', DAY, 'notes on deep nets']])
    await userEvent.type(await box(), 'nets')
    // jsdom splits the text at the <mark>; a tap on it is a tap on the text.
    await userEvent.click(within(await blocksSection()).getByText('nets'))
    await waitFor(() => expect(here()).toBe('/b/a'))
    act(() => window.history.back())
    await waitFor(() => expect(here()).toBe('/search?q=nets'))
    expect(await box()).toHaveValue('nets')
    // Back does not refocus the box (a phone's keyboard would hide the results).
    expect(await box()).not.toHaveFocus()
    expect(within(await blocksSection()).getByText('nets')).toBeInTheDocument()
  })

  it('a link inside a result follows the link', async () => {
    await open('/search', [['a', DAY, 'see [[Attention]] for deep']])
    await userEvent.type(await box(), 'atten')
    // (jsdom names it "Atten tion": it treats <mark> as a block.)
    const link = (await blocksSection()).querySelector<HTMLElement>('a[data-link-title="Attention"]')!
    expect(link.querySelector('mark')).toHaveTextContent('Atten')
    await userEvent.click(link)
    await waitFor(() => expect(here()).toBe('/p/Attention'))
    expect(await screen.findByRole('heading', { name: 'Attention' })).toBeInTheDocument()
  })

  it('"New page" opens the page, and is hidden when a title matches exactly', async () => {
    await open('/search')
    await userEvent.type(await box(), 'deep learning')
    await screen.findByRole('link', { name: 'Deep Learning' })
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    await userEvent.type(await box(), ' 2')
    await userEvent.click(await screen.findByRole('link', { name: 'New page: deep learning 2' }))
    await waitFor(() => expect(here()).toBe('/p/deep%20learning%202'))
    expect(await screen.findByRole('heading', { name: 'deep learning 2' })).toBeInTheDocument()
  })

  it('with no matches it says so and offers the new page', async () => {
    await open('/search')
    await userEvent.type(await box(), 'zebra')
    expect(await screen.findByText('Nothing matches “zebra”.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New page: zebra' })).toBeInTheDocument()
  })

  it('a cold load of /search?q=deep shows results; ↓ moves into them', async () => {
    await open('/search?q=deep', [['a', DAY, 'deep thoughts']])
    expect(within(await blocksSection()).getByText('deep')).toBeInTheDocument()
    const input = (await box()) as HTMLInputElement
    expect(input).toHaveValue('deep')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getByRole('link', { name: 'New page: deep' })).toHaveFocus()
  })
})

describe('review round 1', () => {
  it('Ctrl+K while typing in a block saves the typing and puts the toolbar away', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    editAt('a', 5)
    await userEvent.keyboard(' world')
    expect(screen.getByRole('toolbar', { name: 'Block actions' })).toBeInTheDocument()
    await userEvent.keyboard('{Control>}k{/Control}')
    await waitFor(() => expect(here()).toBe('/search'))
    await waitFor(async () => expect((await db.blocks.get('a'))!.text).toBe('hello world'))
    expect(screen.queryByRole('toolbar', { name: 'Block actions' })).toBeNull()
  })

  it('a block editor unmounted while focused (no blur) saves its typing and releases the toolbar', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    const t = editAt('a', 5)
    await userEvent.keyboard('!')
    // Firefox fires no blur when a focused element is removed: make sure
    // nothing here does either, then change the route under the editor.
    t.blur = () => {}
    t.addEventListener('blur', (e) => e.stopImmediatePropagation(), true)
    t.addEventListener('focusout', (e) => e.stopImmediatePropagation(), true)
    act(() => {
      window.history.pushState(null, '', '/pages')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: 'All pages' })).toBeInTheDocument()
    await waitFor(async () => expect((await db.blocks.get('a'))!.text).toBe('hello!'))
    expect(screen.queryByRole('toolbar', { name: 'Block actions' })).toBeNull()
  })

  it('a quoted title or a daily page\'s friendly name is an exact match: no "New page"', async () => {
    await open('/search')
    await userEvent.type(await box(), '"Deep Learning"')
    await screen.findByRole('link', { name: 'Deep Learning' })
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    await userEvent.clear(await box())
    await userEvent.type(await box(), friendlyDay('2026-11-24'))
    await screen.findByRole('link', { name: `${friendlyDay('2026-11-24')} 2026-11-24` })
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    await userEvent.clear(await box())
    await userEvent.type(await box(), '"Project X"')
    expect(await screen.findByRole('link', { name: 'New page: Project X' })).toHaveAttribute('href', '/p/Project%20X')
  })

  it('on a Mac, Cmd+K opens search and Ctrl+K stays the text field\'s own key', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    editAt('a', 2)
    await userEvent.keyboard('{Control>}k{/Control}')
    expect(here()).toBe('/p/Deep%20Learning')
    await userEvent.keyboard('{Meta>}k{/Meta}')
    await waitFor(() => expect(here()).toBe('/search'))
  })

  it('a #tag query names no page (M39); [[Title]] still does', async () => {
    await open('/search')
    // "#deep" is a plain term now: no page "Deep Learning" is named, and a
    // title starting with # is never offered as new.
    await userEvent.type(await box(), '#deep learning')
    expect(await screen.findByText(/Nothing matches/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Deep Learning' })).toBeNull()
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    // (userEvent reads "[[" as an escaped "[": set the value directly.)
    fireEvent.change(await box(), { target: { value: '[[Deep Learning]]' } })
    expect(await screen.findByRole('link', { name: 'Deep Learning' })).toBeInTheDocument()
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
    await userEvent.clear(await box())
    await userEvent.type(await box(), '#zebra')
    expect(await screen.findByText('Nothing matches “#zebra”.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
  })

  it('overlapping marks draw the text once', () => {
    const { container } = render(<BlockView text="see Foo Bar now" marks={[[4, 7], [4, 11], [11, 12]]} />)
    expect(container.textContent).toBe('see Foo Bar now')
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['Foo Bar '])
  })

  it("never shows a new query with the last query's results", async () => {
    await open('/search?q=zebra', [['a', DAY, 'deep thoughts']])
    await screen.findByText('Nothing matches “zebra”.')
    const seen: string[] = []
    const obs = new MutationObserver(() => {
      if (document.body.textContent?.includes('Nothing matches “deep”')) seen.push('stale')
    })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })
    // From one query straight to another, as a paste would.
    fireEvent.change(await box(), { target: { value: 'deep' } })
    await blocksSection()
    obs.disconnect()
    expect(seen).toEqual([])
  })
})

describe('review round 2', () => {
  // dirtyEditor: block "a" being edited with a keystroke not yet saved.
  async function dirtyEditor() {
    await open('/p/Deep%20Learning', [
      ['a', DL, 'hello'],
      ['b', DL, 'other'],
    ])
    await screen.findByText('hello')
    const t = editAt('a', 5)
    await userEvent.keyboard('!')
    // As in Firefox: removing the focused textarea fires no blur.
    t.addEventListener('blur', (e) => e.stopImmediatePropagation(), true)
    t.addEventListener('focusout', (e) => e.stopImmediatePropagation(), true)
  }
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 400)))

  it('a block deleted by a pull while typing in it stays deleted', async () => {
    await dirtyEditor()
    const local = (await db.blocks.get('a'))!
    const later = '0FFFFFFFFFFF-0000-00000000000000BB'
    await act(() =>
      applyPage([{ kind: 'block', row: { ...local, refs: undefined, live: undefined, updated_at: later, deleted_at: later, server_seq: 9 } as never }], 9),
    )
    await waitFor(() => expect(document.querySelector('[data-block-id="a"]')).toBeNull())
    await settle()
    expect((await db.blocks.get('a'))!.live).toBe(0)
    expect((await db.outbox.toArray()).some((o) => o.id === 'a')).toBe(false)
  })

  it('a block merged away (tombstoned) while its typing is unsaved is not brought back', async () => {
    await dirtyEditor()
    await act(() => applyLocal([{ kind: 'block', id: 'a', tombstone: true }]))
    await waitFor(() => expect(document.querySelector('[data-block-id="a"]')).toBeNull())
    await settle()
    expect((await db.blocks.get('a'))!.live).toBe(0)
  })

  it('Ctrl+K is ignored mid-IME-composition and in the page rename input', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    const t = editAt('a', 5)
    fireEvent.keyDown(t, { key: 'k', ctrlKey: true, isComposing: true })
    expect(here()).toBe('/p/Deep%20Learning')
    act(() => t.blur())
    await userEvent.click(screen.getByRole('button', { name: 'Page actions' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Page title' })
    await userEvent.type(input, ' 2')
    await userEvent.keyboard('{Control>}k{/Control}')
    expect(here()).toBe('/p/Deep%20Learning')
    expect(input).toHaveValue('Deep Learning 2')
  })

  it('the header tooltip names the platform shortcut', async () => {
    await open('/')
    expect(await screen.findByRole('link', { name: 'Search' })).toHaveAttribute('title', 'Search (Ctrl+K or /)')
    cleanupApp()
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<App />)
    expect(await screen.findByRole('link', { name: 'Search' })).toHaveAttribute('title', 'Search (⌘K or /)')
  })

  it('more matching pages than shown says how many', async () => {
    window.history.replaceState(null, '', '/search?q=deep')
    await signIn()
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    await applyLocal(Array.from({ length: 23 }, (_, i) => ({ kind: 'page' as const, id: `t-${i}`, set: { title: `deep ${i}` } })))
    render(<App />)
    expect(await screen.findByText('Showing the first 20 of 23 pages.')).toBeInTheDocument()
  })
})

describe('review round 3', () => {
  it('the URL follows the debounced query, not every keystroke', async () => {
    await open('/search')
    const spy = vi.spyOn(window.history, 'replaceState')
    await userEvent.type(await box(), 'abcdefghij')
    await waitFor(() => expect(here()).toBe('/search?q=abcdefghij'))
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('a refused history call does not break navigation', async () => {
    await open('/search')
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new DOMException('too many calls', 'SecurityError')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await userEvent.type(await box(), 'deep')
    expect(await screen.findByRole('link', { name: 'Deep Learning' })).toBeInTheDocument()
    expect(here()).toBe('/search')
  })

  it('↓ while an IME is composing stays in the box', async () => {
    await open('/search?q=deep')
    const input = await box()
    await screen.findByRole('link', { name: 'Deep Learning' })
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    expect(input).toHaveFocus()
  })

  it('no "New page" for a daily friendly name or a title with an inner quote', async () => {
    await open('/search')
    await userEvent.type(await box(), 'Tuesday, 8 December 2026')
    await screen.findByText(/Nothing matches/)
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    await userEvent.clear(await box())
    await userEvent.type(await box(), 'foo"bar')
    await screen.findByText(/Nothing matches/)
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    await userEvent.clear(await box())
    await userEvent.type(await box(), '"foo bar"')
    expect(await screen.findByRole('link', { name: 'New page: foo bar' })).toBeInTheDocument()
  })

  it('Ctrl+K works on a non-Latin layout (by the key code)', async () => {
    await open('/')
    await screen.findByRole('link', { name: 'Search' })
    fireEvent.keyDown(document.body, { key: 'л', code: 'KeyK', ctrlKey: true })
    await waitFor(() => expect(here()).toBe('/search'))
  })
})

describe('review round 4', () => {
  it('Ctrl+K by key code only when the key is no Latin letter (Colemak Ctrl+E stays)', async () => {
    await open('/p/Deep%20Learning', [['a', DL, 'hello']])
    await screen.findByText('hello')
    const t = editAt('a', 5)
    // Colemak: the K position types "e"; Ctrl+E is not search.
    expect(fireEvent.keyDown(t, { key: 'e', code: 'KeyK', ctrlKey: true })).toBe(true)
    expect(here()).toBe('/p/Deep%20Learning')
    expect(t).toHaveFocus()
    fireEvent.keyDown(t, { key: 'л', code: 'KeyK', ctrlKey: true })
    await waitFor(() => expect(here()).toBe('/search'))
  })

  it('opening a result within the debounce keeps the typed query for Back', async () => {
    await open('/search?q=deep', [['a', DAY, 'deep thoughts']])
    const row = await screen.findByRole('link', { name: 'Deep Learning' })
    fireEvent.change(await box(), { target: { value: 'deep le' } })
    await userEvent.click(row)
    await waitFor(() => expect(here()).toBe('/p/Deep%20Learning'))
    act(() => window.history.back())
    await waitFor(() => expect(here()).toBe('/search?q=deep%20le'))
    expect(await box()).toHaveValue('deep le')
  })

  it('a modified click on the search icon or a result is left to the browser', async () => {
    await open('/search?q=deep')
    const prevented: boolean[] = []
    // After React's handler: note whether it took the click, then stop
    // jsdom's own navigation.
    const note = (e: Event) => {
      prevented.push(e.defaultPrevented)
      e.preventDefault()
    }
    window.addEventListener('click', note)
    const row = await screen.findByRole('link', { name: 'Deep Learning' })
    fireEvent.click(row, { ctrlKey: true })
    fireEvent.click(row, { metaKey: true })
    fireEvent.click(screen.getByRole('link', { name: 'Search' }), { shiftKey: true })
    window.removeEventListener('click', note)
    expect(prevented).toEqual([false, false, false])
    expect(here()).toBe('/search?q=deep')
  })
})


describe('M35 leftovers', () => {
  it('a lone surrogate in the query does not throw; it is written as U+FFFD', async () => {
    expect(searchPath('a\uD83D')).toBe('/search?q=a%EF%BF%BD')
    expect(searchPath('\uDE00b')).toBe('/search?q=%EF%BF%BDb')
    expect(searchPath('😀')).toBe('/search?q=%F0%9F%98%80')
    await open('/search')
    fireEvent.change(await box(), { target: { value: 'deep\uD83D' } })
    await waitFor(() => expect(here()).toBe('/search?q=deep%EF%BF%BD'))
  })

  it('leaving within the debounce keeps the typed query for Back', async () => {
    await open('/search?q=deep')
    await screen.findByRole('link', { name: 'Deep Learning' })
    fireEvent.change(await box(), { target: { value: 'deep le' } })
    fireEvent.click(screen.getByRole('link', { name: 'All pages' }))
    await waitFor(() => expect(here()).toBe('/pages'))
    act(() => window.history.back())
    await waitFor(() => expect(here()).toBe('/search?q=deep%20le'))
    expect(await box()).toHaveValue('deep le')
  })

  it('a query past 10 words says only the first 10 are searched', async () => {
    await open('/search')
    fireEvent.change(await box(), { target: { value: 'a b c d e f g h i j' } })
    await waitFor(() => expect(here()).toBe('/search?q=a%20b%20c%20d%20e%20f%20g%20h%20i%20j'))
    expect(screen.queryByText(/Only the first 10 words/)).toBeNull()
    fireEvent.change(await box(), { target: { value: 'a b c d e f g h i j "k l"' } })
    expect(await screen.findByText('Only the first 10 words are searched.')).toBeInTheDocument()
  })

  it('blocks of a deleted or never-written page are not results', async () => {
    // Written before the screen opens, so the first results already have them.
    await applyLocal([
      { kind: 'page', id: 't-gone', set: { title: 'Gone' } },
      { kind: 'block', id: 'g', set: { page_id: 't-gone', parent_id: null, sort_key: 'V', text: 'deep gone', collapsed: 0 } },
      { kind: 'block', id: 'm', set: { page_id: 't-missing', parent_id: null, sort_key: 'V', text: 'deep missing', collapsed: 0 } },
    ])
    await applyLocal([{ kind: 'page', id: 't-gone', tombstone: true }])
    await open('/search?q=deep', [['a', DAY, 'deep one']])
    const blocks = await blocksSection()
    expect(within(blocks).getByRole('heading', { level: 2 })).toHaveTextContent('Blocks (1)')
    expect(within(blocks).queryByText(/deep gone|deep missing/)).toBeNull()
    expect(within(blocks).queryByText('Untitled page')).toBeNull()
  })
})

describe('the tag filter (M39)', () => {
  const chips = () => screen.findByRole('group', { name: 'Filter by tag' })
  const chipNames = async () => within(await chips()).getAllByRole('button').map((b) => b.textContent)
  const shown = async () => [...(await blocksSection()).querySelectorAll('[data-ref-id]')].map((a) => a.getAttribute('data-ref-id'))

  it('chips: #inbox first even unused, then the most used; picking two narrows to blocks with both', async () => {
    await open('/search', [
      ['a', DAY, '#work one'],
      ['b', DAY, '#work #home two'],
      ['c', DL, '#home #work #Errand three'],
    ])
    await waitFor(async () => expect(await chipNames()).toEqual(['#inbox 0', '#work 3', '#home 2', '#Errand 1']))
    expect(screen.getByText('Type to search pages and notes')).toBeInTheDocument()
    await userEvent.click(within(await chips()).getByRole('button', { name: /^#work/ }))
    await waitFor(() => expect(here()).toBe('/search?tag=work'))
    await waitFor(async () => expect((await shown()).sort()).toEqual(['a', 'b', 'c']))
    // Picked chips come first, with ✕.
    await userEvent.click(within(await chips()).getByRole('button', { name: /^#home/ }))
    await waitFor(() => expect(here()).toBe('/search?tag=work&tag=home'))
    await waitFor(async () => expect((await chipNames()).slice(0, 2)).toEqual(['#work ✕', '#home ✕']))
    await waitFor(async () => expect((await shown()).sort()).toEqual(['b', 'c']))
    expect(screen.queryByRole('region', { name: 'Pages' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '#work, remove filter' }))
    await waitFor(() => expect(here()).toBe('/search?tag=home'))
  })

  it('tags plus words: both must match, words marked; none says so and clears', async () => {
    await open('/search?q=paper&tag=inbox', [
      ['a', DAY, '#inbox read the paper'],
      ['b', DAY, '#inbox other'],
      ['c', DAY, 'paper, no tag'],
    ])
    await waitFor(async () => expect(await shown()).toEqual(['a']))
    expect((await blocksSection()).querySelector('mark')).toHaveTextContent('paper')
    // No "New page" while a tag is picked.
    expect(screen.queryByRole('link', { name: /^New page/ })).toBeNull()
    fireEvent.change(await box(), { target: { value: 'zebra' } })
    expect(await screen.findByText(/No blocks tagged #inbox match/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear tags' }))
    await waitFor(() => expect(here()).toBe('/search?q=zebra'))
    expect(await screen.findByRole('link', { name: 'New page: zebra' })).toBeInTheDocument()
  })

  it('the URL keeps tag keys with "/" and "," whole, and a cold load filters by them', async () => {
    expect(searchPath('x', ['2026/Q4', 'a,b', ' 2026/q4 '])).toBe('/search?q=x&tag=2026%2Fq4&tag=a%2Cb')
    expect(readRoute('/search', '?q=x&tag=2026%2Fq4&tag=a%2Cb')).toEqual({ kind: 'search', q: 'x', tags: ['2026/q4', 'a,b'] })
    expect(readRoute('/search', '?tag=&tag=A%20%20B')).toEqual({ kind: 'search', q: '', tags: ['a b'] })
    await open('/search?tag=2026%2Fq4', [
      ['a', DAY, 'plan #2026/Q4'],
      ['b', DAY, 'plan #2026'],
    ])
    await waitFor(async () => expect(await shown()).toEqual(['a']))
    expect(within(await chips()).getByRole('button', { pressed: true })).toHaveTextContent('#2026/Q4')
  })

  it('Back from a result returns to the picked tags', async () => {
    await open('/search?tag=work', [['a', DAY, '#work item']])
    await waitFor(async () => expect(await shown()).toEqual(['a']))
    await userEvent.click((await blocksSection()).querySelector<HTMLElement>('[data-ref-id="a"]')!)
    await waitFor(() => expect(here()).toBe('/b/a'))
    act(() => window.history.back())
    await waitFor(() => expect(here()).toBe('/search?tag=work'))
    await waitFor(async () => expect(await shown()).toEqual(['a']))
  })

  it('past 12 other tags, "More tags (N)" shows the rest', async () => {
    const text = Array.from({ length: 14 }, (_, i) => `#t${String(i).padStart(2, '0')}`).join(' ')
    await open('/search', [['a', DAY, text]])
    await waitFor(async () => expect(await chipNames()).toHaveLength(13))
    // #inbox plus 11 of the 14, then the toggle: 15 tags, 12 shown.
    expect((await chipNames()).slice(-1)).toEqual(['More tags (3)'])
    await userEvent.click(screen.getByRole('button', { name: 'More tags (3)' }))
    await waitFor(async () => expect(await chipNames()).toHaveLength(16))
    expect((await chipNames()).slice(-1)).toEqual(['Fewer tags'])
  })
})

describe('finding a tag from the box (M41)', () => {
  const list = () => screen.findByRole('listbox', { name: 'Tags' })
  const optionNames = async () => within(await list()).getAllByRole('option').map((o) => o.textContent)
  const chips = () => screen.findByRole('group', { name: 'Filter by tag' })
  const tagsSection = () => screen.findByRole('region', { name: 'Tags' })
  const seed: [string, string, string][] = [
    ['a', DAY, '#errands milk'],
    ['b', DAY, '#errands #work bread'],
    ['c', DL, '#work #[[Big Project]] plan'],
    ['d', DL, '#hero'],
  ]

  it('hashToken finds the # token the caret ends', () => {
    expect(hashToken('milk #er', 8)).toEqual({ start: 5, end: 8, name: 'er' })
    expect(hashToken('#', 1)).toEqual({ start: 0, end: 1, name: '' })
    expect(hashToken('milk #er bread', 8)).toEqual({ start: 5, end: 8, name: 'er' })
    // The caret inside a word, or no # at the word's start: none.
    expect(hashToken('#errands', 3)).toBeNull()
    expect(hashToken('a#er', 4)).toBeNull()
    expect(hashToken('milk', 4)).toBeNull()
    // #[[ for names with spaces; a ]] right after the caret is part of it.
    expect(hashToken('x #[[Big Pr', 11)).toEqual({ start: 2, end: 11, name: 'Big Pr' })
    expect(hashToken('#[[Big Pr]] y', 9)).toEqual({ start: 0, end: 11, name: 'Big Pr' })
    expect(hashToken('#[[Big Pr]]', 11)).toEqual({ start: 0, end: 11, name: 'Big Pr' })
    expect(hashToken('#[[', 3)).toEqual({ start: 0, end: 3, name: '' })
    expect(hashToken('#[', 2)).toEqual({ start: 0, end: 2, name: '' })
    // A closed #[[…]] with the caret past a later word is not it.
    expect(hashToken('#[[a]] b', 8)).toBeNull()
  })

  it('#er lists #errands; ↓ then Enter makes it a chip, cuts #er, keeps the other words', async () => {
    await open('/search', seed)
    const input = (await box()) as HTMLInputElement
    await userEvent.type(input, 'milk #er')
    // Prefix before substring: #errands, then #hero.
    await waitFor(async () => expect(await optionNames()).toEqual(['#errands2', '#hero1']))
    expect(input).toHaveAttribute('aria-expanded', 'true')
    const before = window.history.length
    await userEvent.keyboard('{ArrowDown}')
    const first = within(await list()).getAllByRole('option')[0]
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', first.id)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(here()).toBe('/search?q=milk%20&tag=errands'))
    expect(input).toHaveValue('milk ')
    expect(input.selectionStart).toBe(5)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(within(await chips()).getByRole('button', { pressed: true })).toHaveTextContent('#errands')
    // A pick replaces the history entry: Back still leaves search in one step.
    expect(window.history.length).toBe(before)
    await waitFor(async () => expect([...(await blocksSection()).querySelectorAll('[data-ref-id]')].map((x) => x.getAttribute('data-ref-id'))).toEqual(['a']))
  })

  it('a tap on a row picks it; the token goes with one space', async () => {
    await open('/search', seed)
    const input = (await box()) as HTMLInputElement
    await userEvent.type(input, '#wo milk')
    // The caret ends "milk": no list. Back to the token's end.
    expect(screen.queryByRole('listbox')).toBeNull()
    input.setSelectionRange(3, 3)
    fireEvent.select(input)
    await userEvent.click(within(await list()).getByRole('option', { name: /#work/ }))
    await waitFor(() => expect(here()).toBe('/search?q=milk&tag=work'))
    expect(input).toHaveValue('milk')
    expect(input).toHaveFocus()
  })

  it('exact, then prefix, then substring; a multi-word tag through #[[', async () => {
    await open('/search', [...seed, ['e', DAY, '#er #superhero']])
    await userEvent.type(await box(), '#er')
    await waitFor(async () => expect(await optionNames()).toEqual(['#er1', '#errands2', '#hero1', '#superhero1']))
    fireEvent.change(await box(), { target: { value: '#[[big p' } })
    await waitFor(async () => expect(await optionNames()).toEqual(['#Big Project1']))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(here()).toBe('/search?tag=big%20project'))
    expect(await box()).toHaveValue('')
  })

  it('Escape closes the list and keeps the text; typing opens it again', async () => {
    await open('/search', seed)
    const input = await box()
    await userEvent.type(input, '#er')
    await list()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input).toHaveValue('#er')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    // It stays shut while the caret is in that token, typing included…
    await userEvent.type(input, 'r')
    expect(input).toHaveValue('#err')
    expect(screen.queryByRole('listbox')).toBeNull()
    // …and a new token opens it again.
    await userEvent.type(input, ' #er')
    expect(await optionNames()).toEqual(['#errands2', '#hero1'])
    expect(within(await list()).getByRole('option', { name: '#errands (2)' })).toBeInTheDocument()
  })

  it('no match says so, with no "New tag" row', async () => {
    await open('/search', seed)
    await userEvent.type(await box(), '#xyz')
    expect(await screen.findByText('No tags match #xyz')).toBeInTheDocument()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByText(/New tag/)).toBeNull()
  })

  it('a bare # lists the top tags: #inbox, then the most used; picked ones left out', async () => {
    await open('/search?tag=work', seed)
    await userEvent.type(await box(), '#')
    await waitFor(async () => expect(await optionNames()).toEqual(['#inbox0', '#errands2', '#Big Project1', '#hero1']))
  })

  it('keys mid-IME-composition are left alone; ↓ with no list still moves into the results', async () => {
    await open('/search', seed)
    const input = await box()
    await userEvent.type(input, '#er')
    await list()
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    for (const o of within(await list()).getAllByRole('option')) expect(o).toHaveAttribute('aria-selected', 'false')
    expect(here()).not.toContain('tag=')
    // No # token: ↓ goes to the first result, as before.
    fireEvent.change(input, { target: { value: 'milk' } })
    await blocksSection()
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(input)
    expect(document.activeElement?.closest('main')).toBeTruthy()
  })

  it('a blur closes the list', async () => {
    await open('/search', seed)
    const input = await box()
    await userEvent.type(input, '#er')
    await list()
    act(() => input.blur())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('plain words list the tags they match in a Tags section; a tap adds the chip and clears the box', async () => {
    await open('/search', seed)
    await userEvent.type(await box(), 'errand')
    const section = await tagsSection()
    expect(within(section).getByRole('button')).toHaveTextContent('#errands 2')
    expect(within(section).getByRole('button')).toHaveAccessibleName('#errands (2)')
    expect(section.querySelector('mark')).toHaveTextContent('errand')
    // Above Pages and Blocks.
    const pages = screen.getByRole('region', { name: 'Pages' })
    expect(section.compareDocumentPosition(pages) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const before = window.history.length
    await userEvent.click(within(section).getByRole('button', { name: /#errands/ }))
    await waitFor(() => expect(here()).toBe('/search?tag=errands'))
    expect(await box()).toHaveValue('')
    expect(window.history.length).toBe(before)
    expect(within(await chips()).getByRole('button', { pressed: true })).toHaveTextContent('#errands')
  })

  it('picked tags are not listed, and no section when no tag matches', async () => {
    await open('/search?q=work&tag=work', seed)
    await blocksSection()
    expect(screen.queryByRole('region', { name: 'Tags' })).toBeNull()
    fireEvent.change(await box(), { target: { value: 'bread' } })
    await waitFor(() => expect(here()).toBe('/search?q=bread&tag=work'))
    await blocksSection()
    expect(screen.queryByRole('region', { name: 'Tags' })).toBeNull()
  })

  it('"Nothing matches" is not shown when only a tag matches', async () => {
    // #inbox is offered even with no block carrying it, so "inbox" matches
    // that tag and nothing else.
    await open('/search', [['a', DAY, 'unrelated']])
    await userEvent.type(await box(), 'inbox')
    expect(within(await tagsSection()).getByRole('button')).toHaveAccessibleName('#inbox (0)')
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
    fireEvent.change(await box(), { target: { value: 'zzz' } })
    expect(await screen.findByText('Nothing matches “zzz”.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tags' })).toBeNull()
  })

  describe('review round 1', () => {
    it('hashToken: the caret inside a #[[…]] takes the whole tag; inside an open one, the word', () => {
      expect(hashToken('#[[Big Project]] milk', 6)).toEqual({ start: 0, end: 16, name: 'Big' })
      expect(hashToken('#[[Big Pro milk', 9)).toEqual({ start: 0, end: 10, name: 'Big Pr' })
      expect(hashToken('#[[Big Project]]x', 6)).toBeNull()
    })

    it('a pick with the caret inside a closed #[[…]] cuts the whole tag', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      fireEvent.change(input, { target: { value: '#[[Big Project]] milk' } })
      input.setSelectionRange(6, 6)
      fireEvent.select(input)
      await userEvent.click(within(await list()).getByRole('option', { name: /Big Project/ }))
      await waitFor(() => expect(here()).toBe('/search?q=milk&tag=big%20project'))
      expect(input).toHaveValue('milk')
    })

    it('the Enter that commits an IME composition (keyCode 229, WebKit) picks nothing', async () => {
      await open('/search', seed)
      const input = await box()
      await userEvent.type(input, '#er')
      await list()
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
      fireEvent.keyDown(input, { key: 'ArrowDown', keyCode: 229 })
      expect(input).toHaveValue('#er')
      expect(here()).not.toContain('tag=')
      for (const o of within(await list()).getAllByRole('option')) expect(o).toHaveAttribute('aria-selected', 'false')
    })

    it('a Tags pick that leaves the box as it was does not move the caret later', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      await userEvent.type(input, 'errand')
      const section = await tagsSection()
      // Cleared within the debounce: the section still shows; tap it.
      await userEvent.clear(input)
      fireEvent.click(within(section).getByRole('button'))
      await waitFor(() => expect(here()).toBe('/search?tag=errands'))
      await userEvent.type(input, 'ab')
      expect(input).toHaveValue('ab')
    })

    it('a selection, not a caret, opens no list', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      await userEvent.type(input, '#errands milk')
      input.setSelectionRange(8, 13)
      fireEvent.select(input)
      await screen.findByRole('group', { name: 'Filter by tag' })
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(screen.queryByText(/No tags match/)).toBeNull()
    })
  })

  describe('review round 2', () => {
    it('hashToken: a caret before a # or #[[ opens no token', () => {
      for (const c of [0, 1, 2]) expect(hashToken('#[[Big Project]] notes', c)).toBeNull()
      expect(hashToken('#[[', 2)).toBeNull()
      expect(hashToken('#er', 0)).toBeNull()
      expect(hashToken('x #er', 2)).toBeNull()
      expect(hashToken('#[[a]] #[[b', 7)).toBeNull()
      expect(hashToken('#[[a]] #[[b', 8)).toBeNull()
      expect(hashToken('x #[[b', 2)).toBeNull()
      expect(hashToken('x #[[b', 3)).toBeNull()
      expect(hashToken('x #[[b', 5)).toEqual({ start: 2, end: 6, name: '' })
    })

    it('Home in "#[[Big Project]] notes" opens no list', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      fireEvent.change(input, { target: { value: '#[[Big Project]] notes' } })
      await screen.findByRole('group', { name: 'Filter by tag' })
      input.setSelectionRange(0, 0)
      fireEvent.select(input)
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(input).toHaveValue('#[[Big Project]] notes')
      expect(here()).not.toContain('tag=')
    })

    it('a Tags-section tap leaves an unfocused box unfocused, its selection untouched', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      await userEvent.type(input, 'errand')
      const section = await tagsSection()
      act(() => input.blur())
      // On the element: user-event wraps it there. On WebKit a call here
      // could focus the box and raise the keyboard.
      const spy = vi.spyOn(input, 'setSelectionRange')
      try {
        fireEvent.click(within(section).getByRole('button'))
        await waitFor(() => expect(here()).toBe('/search?tag=errands'))
        expect(input).toHaveValue('')
        expect(input).not.toHaveFocus()
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('review round 3', () => {
    it('hashToken: a later #word wins over an unclosed #[[ before it', () => {
      expect(hashToken('#[[a b #er', 10)).toEqual({ start: 7, end: 10, name: 'er' })
      expect(hashToken('#[[a #b]]', 9)).toBeNull()
      // With no later #, an abandoned #[[ is still an open name.
      expect(hashToken('#[[x milk eggs', 14)).toEqual({ start: 0, end: 14, name: 'x milk eggs' })
    })

    it('"#[[a b #er" offers #errands, and a pick cuts only #er', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      fireEvent.change(input, { target: { value: '#[[a b #er' } })
      input.setSelectionRange(10, 10)
      fireEvent.select(input)
      expect(await optionNames()).toEqual(['#errands2', '#hero1'])
      await userEvent.keyboard('{Enter}')
      await waitFor(() => expect(here()).toBe('/search?q=%23%5B%5Ba%20b%20&tag=errands'))
      expect(input).toHaveValue('#[[a b ')
    })

    it('an abandoned #[[: Escape shuts "No tags match" while the caret stays in it; leaving reopens nothing until a new token', async () => {
      await open('/search', seed)
      const input = (await box()) as HTMLInputElement
      fireEvent.change(input, { target: { value: '#[[x milk' } })
      input.setSelectionRange(9, 9)
      fireEvent.select(input)
      expect(await screen.findByText('No tags match #x milk')).toBeInTheDocument()
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(screen.queryByText(/No tags match/)).toBeNull()
      expect(input).toHaveValue('#[[x milk')
      // More words, same token: still shut.
      fireEvent.change(input, { target: { value: '#[[x milk eggs' } })
      input.setSelectionRange(14, 14)
      fireEvent.select(input)
      expect(screen.queryByText(/No tags match/)).toBeNull()
      // A new # token opens the list again.
      fireEvent.change(input, { target: { value: '#[[x milk eggs #er' } })
      input.setSelectionRange(18, 18)
      fireEvent.select(input)
      expect(await optionNames()).toEqual(['#errands2', '#hero1'])
    })
  })
})
