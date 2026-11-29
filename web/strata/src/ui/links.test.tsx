import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { db } from '../db/schema'
import { signIn } from '../test/helpers'
import { blockEls, blockText, box, editAt, el } from '../test/blocks'
import { dailyId, friendlyDay, localToday } from '../domain/dates'
import { pageIdFor } from '../domain/links'
import { suggestionsFor } from './suggest'

async function open(rows: [string, string][], path = '/') {
  window.history.replaceState(null, '', path)
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const page = dailyId(localToday())
  await applyLocal([
    { kind: 'page', id: page, set: { title: localToday() } },
    { kind: 'page', id: pageIdFor('Deep Learning'), set: { title: 'Deep Learning' } },
    ...rows.map(([id, text], i) => ({
      kind: 'block' as const,
      id,
      set: { page_id: page, parent_id: null, sort_key: 'VWXYZ'[i], text, collapsed: 0 as const },
    })),
  ])
  render(<App />)
  if (path === '/') await screen.findAllByLabelText(/^Note /)
}

describe('links and pages', () => {
  it('unfocusedBlockRendersLinksAndTagsAsLinks', async () => {
    await open([['a', 'Read [[Deep Learning]] and #papers today']])
    const view = el('a')
    expect(view.tagName).toBe('DIV')
    expect(blockText(view)).toBe('Read [[Deep Learning]] and #papers today')
    const links = within(view).getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual(['Deep Learning', '#papers'])
    expect(links[0]).toHaveAttribute('href', '/p/Deep%20Learning')
  })

  it('tappingTextEntersEditModeAndBlurLeavesIt', async () => {
    await open([['a', 'plain [[Deep Learning]]']])
    await userEvent.click(el('a'))
    await waitFor(() => expect(box('a')).toHaveFocus())
    expect(box('a').value).toBe('plain [[Deep Learning]]')
    expect(box('a').selectionStart).toBe(box('a').value.length)
    act(() => box('a').blur())
    await waitFor(() => expect(el('a').tagName).toBe('DIV'))
  })

  it('clickingALinkOpensItsPageEvenIfNeverWritten', async () => {
    await open([['a', 'see [[Attention]]']])
    await userEvent.click(within(el('a')).getByRole('link', { name: 'Attention' }))
    await waitFor(() => expect(window.location.pathname).toBe('/p/Attention'))
    expect(await screen.findByRole('heading', { name: 'Attention' })).toBeInTheDocument()
    expect(await screen.findByLabelText(/^First note of Attention/)).toBeInTheDocument()
    expect(await db.pages.get(pageIdFor('Attention'))).toBeUndefined() // still virtual
  })

  it('virtualPageBecomesRealOnFirstKeystroke', async () => {
    await open([], '/p/Attention')
    const first = await screen.findByLabelText(/^First note of Attention/)
    await userEvent.type(first, 'is all you need')
    await waitFor(async () => expect(await db.pages.get(pageIdFor('attention'))).toMatchObject({ title: 'Attention', live: 1 }))
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['is all you need']))
  })

  it('doubleBracketAutoClosesAndSuggestionsFilter', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' [[[[') // user-event: [[ types one literal [
    await waitFor(() => expect(box('a').value).toBe('x [[]]'))
    expect(box('a').selectionStart).toBe(4)
    await userEvent.keyboard('dee')
    const list = await screen.findByRole('listbox', { name: 'Link suggestions' })
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Deep Learning', 'New page: dee'])
  })

  it('enterAcceptsSuggestionAndNewPageOption', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' [[[[dee')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x [[Deep Learning]]'))
    expect(box('a').selectionStart).toBe('x [[Deep Learning]]'.length)
    expect(screen.queryByRole('listbox')).toBeNull()
    await userEvent.keyboard(' [[[[Brand new{ArrowDown}{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x [[Deep Learning]] [[Brand new]]'))
  })

  it('hashSuggestionInsertsBracketedTagForSpaces', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' #deep')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Tab}')
    await waitFor(() => expect(box('a').value).toBe('x #[[Deep Learning]]'))
  })

  it('escClosesSuggestionsAndEnterSplitsAgain', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' #note')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().length).toBe(2))
  })

  it('dailyHeadingLinksToTheDayPage', async () => {
    await open([['a', 'hello']])
    await userEvent.click(screen.getByRole('link', { name: friendlyDay(localToday()) }))
    await waitFor(() => expect(window.location.pathname).toBe(`/p/${localToday()}`))
    expect(await screen.findByRole('heading', { level: 1, name: friendlyDay(localToday()) })).toBeInTheDocument()
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['hello']))
    window.history.replaceState(null, '', '/')
  })
})

// Regression tests for the PR #44 review findings.
describe('links review fixes', () => {
  it('Enter after a fully typed #tag splits, and after a picked tag too', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' #papers')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['x #papers', '']))
    await userEvent.keyboard('#deep')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Tab}')
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['x #papers', '#[[Deep Learning]]']))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().length).toBe(3))
  })

  it('a picked single-word tag closes the list so the next Enter splits', async () => {
    await open([['a', 'x']])
    await applyLocal([{ kind: 'page', id: pageIdFor('papers'), set: { title: 'Papers' } }])
    editAt('a', 1)
    await userEvent.keyboard(' #pap')
    await screen.findByRole('option', { name: 'Papers' })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x #Papers'))
    expect(screen.queryByRole('listbox')).toBeNull()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().length).toBe(2))
  })

  it('picking in an unclosed [[ never eats a later link', async () => {
    await open([['a', 'x [[F and [[Bar]] end']])
    editAt('a', 5)
    await userEvent.keyboard('o')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x [[Fo]] and [[Bar]] end'))
    expect(box('a').selectionStart).toBe('x [[Fo]]'.length)
  })

  it('Enter on a focused link follows it instead of editing the block', async () => {
    await open([['a', 'read [[Deep Learning]]']])
    act(() => within(el('a')).getByRole('link').focus())
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(window.location.pathname).toBe('/p/Deep%20Learning'))
    window.history.replaceState(null, '', '/')
  })

  it('tapping a block puts the caret where the tap landed', async () => {
    await open([['a', 'hello [[Deep Learning]] world']])
    const view = el('a')
    // jsdom has no layout: stand in for the browser's hit test with the text
    // node after the link, 3 characters in ("wor|ld").
    const after = [...view.querySelectorAll('span')].find((s) => s.textContent === ' world')!.firstChild!
    const d = document as Document & { caretRangeFromPoint: (x: number, y: number) => Range }
    d.caretRangeFromPoint = () => {
      const r = document.createRange()
      r.setStart(after, 3)
      return r
    }
    try {
      await userEvent.click(view)
      await waitFor(() => expect(box('a')).toHaveFocus())
      expect(box('a').selectionStart).toBe('hello [[Deep Learning]] wo'.length)
    } finally {
      Reflect.deleteProperty(d, 'caretRangeFromPoint')
    }
  })

  it('editing a picked link reopens suggestions', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' [[[[dee')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x [[Deep Learning]]'))
    expect(screen.queryByRole('listbox')).toBeNull()
    editAt('a', 'x [[Deep Learning'.length)
    await userEvent.keyboard('{Backspace>7/}')
    await waitFor(() => expect(box('a').value).toBe('x [[Deep L]]'))
    expect(await screen.findByRole('option', { name: 'Deep Learning' })).toBeInTheDocument()
  })

  it('Esc then typing reopens suggestions', async () => {
    await open([['a', 'x']])
    editAt('a', 1)
    await userEvent.keyboard(' #dee')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    await userEvent.keyboard('p')
    expect(await screen.findByRole('option', { name: 'Deep Learning' })).toBeInTheDocument()
  })

  it('Enter after a tag typed in another case splits without rewriting it', async () => {
    await open([['a', 'x']])
    await applyLocal([{ kind: 'page', id: pageIdFor('errand'), set: { title: 'errand' } }])
    editAt('a', 1)
    await userEvent.keyboard(' #Errand')
    await screen.findByRole('option', { name: 'errand' })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['x #Errand', '']))
  })

  it('an exact title is offered before older, longer ones', () => {
    const all = ['Deep Learning Book', 'deep learning', 'Deeper']
    expect(suggestionsFor(all, 'Deep Learning').map((s) => s.title)).toEqual(['deep learning', 'Deep Learning Book'])
  })

  it('Enter after a fully typed tag takes it, not an older longer tag', async () => {
    await open([['a', 'x']])
    await applyLocal([{ kind: 'page', id: pageIdFor('errands'), set: { title: 'errands' } }])
    await applyLocal([{ kind: 'page', id: pageIdFor('errand'), set: { title: 'errand' } }])
    editAt('a', 1)
    await userEvent.keyboard(' #errand')
    await screen.findByRole('option', { name: 'errands' })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(blockEls().map(blockText)).toEqual(['x #errand', '']))
  })

  it('Enter after a fully typed link takes that page, not an older longer one', async () => {
    await open([['a', 'x']])
    await applyLocal([{ kind: 'page', id: pageIdFor('Deep Learning Book'), set: { title: 'Deep Learning Book' } }])
    await db.pages.update(pageIdFor('Deep Learning Book'), { created_at: '0' })
    editAt('a', 1)
    await userEvent.keyboard(' [[[[Deep Learning')
    await screen.findByRole('option', { name: 'Deep Learning Book' })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(box('a').value).toBe('x [[Deep Learning]]'))
  })
})
