// ItemList — the Capture-tab "recently captured" strip. This file had NO test
// at all until M8. It is deliberately compact: one control (delete, undoable),
// and an undo row rendered inside the list from the same class string as an
// item row, so the two are the same height by construction. The shared
// UndoBar's own tests live in UndoBar.test.tsx.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ItemList } from './ItemList'
import itemListSource from './ItemList.tsx?raw'
import useUndoSource from './useUndo.ts?raw'
import { db } from '../db/schema'
import { seedItem, settle, ts } from '../test/seed'

// Source scans read the CODE, never the prose. ItemList.tsx explains itself in
// comments that name the very tokens these tests count (it says "an <li>
// inside the list"), and a scan that matches its own documentation asserts
// nothing — this repo has been bitten by exactly that four times.
const itemListCode = itemListSource
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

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
      screen.getByRole('button', { name: 'Delete buy milk' }),
    ).toBeInTheDocument()
    // No completion control of any kind — deciding what an item IS happens in
    // Clarify, not in this confirmation strip.
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /complete/i })).toBeNull()
    expect(screen.queryByText('done')).toBeNull()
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

  // Same height BY CONSTRUCTION. jsdom has no layout, so a pixel measurement is
  // impossible here; the honest proof is that both rows are built from the one
  // ROW class string and both carry the same base-size truncating label — the
  // element that sets a row's height. Everything else in either row is text-xs,
  // which is shorter, so it cannot make one row taller than the other.
  it('theUndoRowIsBuiltFromTheSameClassesAsAnItemRow', () => {
    const rowConst = itemListCode.match(/const ROW = '([^']+)'/)
    expect(rowConst?.[1]).toBe('flex items-center gap-3 py-2')
    // Exactly two <li>s, and both take className={ROW} — no literal row class
    // anywhere that could drift from the other.
    expect(itemListCode.match(/<li\b/g) ?? []).toHaveLength(2)
    expect(itemListCode.match(/<li[^>]*className=\{ROW\}/g) ?? []).toHaveLength(2)
    // Both rows' label spans are the same base-size, one-line element.
    expect(itemListCode.match(/className="min-w-0 flex-1 truncate"/g) ?? []).toHaveLength(2)
  })

  it('theUndoRowSitsInsideTheListNotAboveIt', async () => {
    // Above the list, the old bar sat in a space-y-2 container, so it added its
    // own height PLUS an 8px gap — that gap is what shifted the list. Inside
    // the <ul> there is no gap: the undo row is just one more row.
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })
    await seedItem({ id: 'y', title: 'call mum', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')
    await userEvent.click(screen.getByRole('button', { name: 'Delete buy milk' }))
    const status = await screen.findByRole('status')

    const undoLi = status.closest('li')!
    const itemLi = screen.getByText('call mum').closest('li')!
    expect(undoLi).not.toBeNull()
    expect(undoLi.parentElement).toBe(itemLi.parentElement) // same <ul>
    expect(undoLi.parentElement!.tagName).toBe('UL')
    expect(undoLi.className).toBe(itemLi.className) // identical row box
    await settle()
  })

  // THE SLOT. A real browser measured the first version of this: with the undo
  // row pinned to the TOP of the list, deleting the top row moved nothing, but
  // deleting a row further down pushed every row ABOVE it down by one (+40px).
  // The undo row now goes where the deleted row was. These pin the ORDER of
  // rows, which is what decides whether anything moves.

  // Five items captured a..e, oldest first. The list is newest-first, so it
  // shows e, d, c, b, a. Explicit created_at values decide that order.
  async function seedFive(): Promise<void> {
    for (const [i, id] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      await seedItem({ id, title: `item ${id}`, status: 'inbox', created_at: ts(100 + i) })
    }
  }
  const rowOrder = (): string[] =>
    [...document.querySelectorAll('ul li')].map((li) =>
      li.querySelector('[role="status"]') ? 'UNDO' : li.querySelector('span')!.textContent!,
    )

  it('theUndoRowTakesTheDeletedRowsSlot', async () => {
    await seedFive()
    render(<ItemList />)
    await screen.findByText('item a')
    expect(rowOrder()).toEqual(['item e', 'item d', 'item c', 'item b', 'item a'])

    // Delete a MIDDLE row: the case the top-pinned version got wrong.
    await userEvent.click(screen.getByRole('button', { name: 'Delete item c' }))
    await screen.findByRole('status')
    // Every other row keeps its index: nothing above it moved down.
    expect(rowOrder()).toEqual(['item e', 'item d', 'UNDO', 'item b', 'item a'])
    await settle()
  })

  it('theUndoRowTakesTheTopSlotAndTheBottomSlotToo', async () => {
    await seedFive()
    render(<ItemList />)
    await screen.findByText('item a')

    await userEvent.click(screen.getByRole('button', { name: 'Delete item e' }))
    await screen.findByRole('status')
    expect(rowOrder()).toEqual(['UNDO', 'item d', 'item c', 'item b', 'item a'])

    // Undo, then delete the OLDEST shown row — nothing is older on screen, so
    // its slot is the end of the list.
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('item e')
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Delete item a' }))
    await screen.findByRole('status')
    expect(rowOrder()).toEqual(['item e', 'item d', 'item c', 'item b', 'UNDO'])
    await settle()
  })

  it('aNewCaptureWhileUndoIsShowingSortsAboveTheUndoRow', async () => {
    // Placing by created_at rather than by index is what makes this hold: a new
    // capture is newer than everything, so it sorts in at the top, and the undo
    // row stays between the same two neighbours it had.
    await seedFive()
    render(<ItemList />)
    await screen.findByText('item a')
    await userEvent.click(screen.getByRole('button', { name: 'Delete item c' }))
    await screen.findByRole('status')

    await seedItem({ id: 'f', title: 'item f', status: 'inbox', created_at: ts(200) })
    await screen.findByText('item f')
    expect(rowOrder()).toEqual(['item f', 'item e', 'item d', 'UNDO', 'item b', 'item a'])
    await settle()
  })

  it('undoRestoresTheRowIntoTheSameSlot', async () => {
    await seedFive()
    render(<ItemList />)
    await screen.findByText('item a')
    await userEvent.click(screen.getByRole('button', { name: 'Delete item c' }))
    await screen.findByRole('status')

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('item c')
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(rowOrder()).toEqual(['item e', 'item d', 'item c', 'item b', 'item a'])
    await settle()
  })

  it('titlesAndTheUndoLabelCannotWrap', () => {
    // A wrapped title is a taller row: deleting it would swap a two-line row for
    // a one-line undo row and shift everything below. min-w-0 is required for
    // truncate to work on a flex child at all.
    expect(itemListCode).not.toMatch(/<span className="flex-1">/)
    expect(itemListCode).toMatch(/min-w-0 flex-1 truncate[^"]*"\s*>\s*\{it\.title\}/)
  })

  it('undoRowStillAppearsAfterDeletingTheLastItem', async () => {
    // With nothing left in the list, the strip must still offer undo rather
    // than falling through to "Nothing captured yet." and losing it.
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')
    await userEvent.click(screen.getByRole('button', { name: 'Delete buy milk' }))
    await screen.findByText('Deleted “buy milk”')

    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(screen.queryByText('Nothing captured yet.')).toBeNull()
    await settle()
  })

  // R3 only touches the Engage and project rows' shared meta line — this
  // strip is not one of the shared row components, so both words stay.
  it('captureStripStillShowsSyncedAndPending', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })
    await db.outbox.add({
      kind: 'item',
      id: 'x',
      updated_at: (await db.items.get('x'))!.updated_at,
      attempts: 0,
      last_error: null,
    })

    render(<ItemList />)
    const row = (await screen.findByText('buy milk')).closest('li')!
    const pendingWord = await within(row).findByText('pending')
    expect(pendingWord.className).toMatch(/\btext-amber-600\b/)

    // Mirror a push's compare-and-clear.
    await db.outbox.where('[kind+id]').equals(['item', 'x']).delete()

    const syncedWord = await within(row).findByText('synced')
    expect(syncedWord.className).toMatch(/\btext-green-600\b/)
    await settle()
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
