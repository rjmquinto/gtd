import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { db } from '../db/schema'
import { signIn } from '../test/helpers'
import { dailyId, friendlyDay, localToday } from '../domain/dates'

const day = () => localToday()
const PAGE = () => dailyId(day())

// seed writes an outline for today: [id, parent, key, text, collapsed?].
async function seed(rows: [string, string | null, string, string, (0 | 1)?][]) {
  await applyLocal([
    { kind: 'page', id: PAGE(), set: { title: day() } },
    ...rows.map(([id, parent_id, sort_key, text, collapsed]) => ({
      kind: 'block' as const,
      id,
      set: { page_id: PAGE(), parent_id, sort_key, text, collapsed: collapsed ?? 0 },
    })),
  ])
}

async function open(rows: [string, string | null, string, string, (0 | 1)?][]) {
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  await seed(rows)
  render(<App />)
  await screen.findByRole('heading', { name: friendlyDay(day()) })
  await screen.findAllByRole('textbox', { name: /^Note / })
}

// outline lists the editors in order as "path:text", path from the label.
function outline(): string[] {
  return screen.getAllByRole('textbox', { name: /^Note / }).map((el) => {
    const path = /^Note ([\d.]+) of/.exec(el.getAttribute('aria-label')!)![1]
    return `${path}:${(el as HTMLTextAreaElement).value}`
  })
}

const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${id}"]`)!

function caretAt(id: string, pos: number) {
  const el = box(id)
  act(() => {
    el.focus()
    el.setSelectionRange(pos, pos)
  })
  return el
}

describe('outline editing', () => {
  it('tabIndentsAndShiftTabOutdentsKeepingFocusAndCaret', async () => {
    await open([['a', null, 'V', 'Alpha'], ['b', null, 'W', 'Beta']])
    caretAt('b', 2)
    await userEvent.keyboard('{Tab}')
    await waitFor(() => expect(outline()).toEqual(['1:Alpha', '1.1:Beta']))
    await waitFor(() => expect(box('b')).toHaveFocus())
    expect(box('b').selectionStart).toBe(2)
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    await waitFor(() => expect(outline()).toEqual(['1:Alpha', '2:Beta']))
    await waitFor(() => expect(box('b')).toHaveFocus())
  })

  it('enterMidTextSplitsAndFocusesTailAtStart', async () => {
    await open([['a', null, 'V', 'Hello world']])
    caretAt('a', 5)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(outline()).toEqual(['1:Hello', '2: world']))
    const tail = screen.getByRole('textbox', { name: /^Note 2 of/ }) as HTMLTextAreaElement
    await waitFor(() => expect(tail).toHaveFocus())
    expect(tail.selectionStart).toBe(0)
  })

  it('backspaceAtStartMergesIntoPreviousAtTheJoin', async () => {
    await open([['a', null, 'V', 'Hello'], ['b', null, 'W', ' world']])
    caretAt('b', 0)
    await userEvent.keyboard('{Backspace}')
    await waitFor(() => expect(outline()).toEqual(['1:Hello world']))
    await waitFor(() => expect(box('a')).toHaveFocus())
    expect(box('a').selectionStart).toBe(5)
  })

  it('arrowUpDownMoveBetweenVisibleBlocksKeepingColumn', async () => {
    await open([['a', null, 'V', 'first line'], ['a1', 'a', 'V', 'hidden', 0], ['b', null, 'W', 'second']])
    caretAt('b', 3)
    await userEvent.keyboard('{ArrowUp}')
    await waitFor(() => expect(box('a1')).toHaveFocus())
    expect(box('a1').selectionStart).toBe(3)
    await userEvent.keyboard('{ArrowUp}')
    await waitFor(() => expect(box('a')).toHaveFocus())
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    await waitFor(() => expect(box('b')).toHaveFocus())
  })

  it('altShiftArrowsMoveBlock', async () => {
    await open([['a', null, 'V', 'A'], ['b', null, 'W', 'B']])
    caretAt('b', 0)
    await userEvent.keyboard('{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}')
    await waitFor(() => expect(outline()).toEqual(['1:B', '2:A']))
    await waitFor(() => expect(box('b')).toHaveFocus())
  })

  it('collapseArrowHidesChildrenAndOnlyShowsWithChildren', async () => {
    await open([['a', null, 'V', 'Parent'], ['a1', 'a', 'V', 'Child'], ['b', null, 'W', 'Leaf']])
    expect(screen.queryByRole('button', { name: 'Collapse Leaf' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Collapse Parent' }))
    await waitFor(() => expect(outline()).toEqual(['1:Parent', '2:Leaf']))
    expect((await db.blocks.get('a'))!.collapsed).toBe(1)
    await userEvent.click(screen.getByRole('button', { name: 'Expand Parent' }))
    await waitFor(() => expect(outline()).toEqual(['1:Parent', '1.1:Child', '2:Leaf']))
  })

  it('ctrlZUndoesLastTypingPauseThenStructure', async () => {
    await open([['a', null, 'V', 'A'], ['b', null, 'W', 'B']])
    caretAt('b', 1)
    await userEvent.keyboard('{Tab}')
    await waitFor(() => expect(outline()).toEqual(['1:A', '1.1:B']))
    caretAt('b', 1)
    await userEvent.keyboard('ee')
    await userEvent.keyboard('{Control>}z{/Control}') // the typing (saved first)
    await waitFor(() => expect(box('b').value).toBe('B'))
    await userEvent.keyboard('{Control>}z{/Control}') // then the indent
    await waitFor(() => expect(outline()).toEqual(['1:A', '2:B']))
    await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}') // redo the indent
    await waitFor(() => expect(outline()).toEqual(['1:A', '1.1:B']))
  })

  it('pastingAnOutlineCreatesNestedBlocks', async () => {
    await open([['a', null, 'V', 'Read ']])
    const el = caretAt('a', 5)
    fireEvent.paste(el, { clipboardData: { getData: () => 'paper\n  claims\n  figures\nsecond paper' } })
    await waitFor(() => expect(outline()).toEqual(['1:Read paper', '1.1:claims', '1.2:figures', '2:second paper']))
  })
})
