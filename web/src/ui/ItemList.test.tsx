// M8 §8.8 — ItemList (the Capture-tab "recently captured" strip). This file had
// NO test at all since M0. The two unlabelled buttons gain accessible names and
// route through the screen-local UndoBar.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ItemList } from './ItemList'
import undoBarSource from './UndoBar.tsx?raw'
import itemListSource from './ItemList.tsx?raw'
import useUndoSource from './useUndo.ts?raw'
import { db } from '../db/schema'
import { seedItem, settle } from '../test/seed'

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
      screen.getByRole('checkbox', { name: 'Complete buy milk' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Delete buy milk' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('done')).toBeNull()
    expect(screen.queryByText('delete')).toBeNull()
    expect(screen.queryByRole('button', { name: 'delete' })).toBeNull()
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

  it('itemListCompleteIsUndoable', async () => {
    await seedItem({ id: 'x', title: 'buy milk', status: 'inbox' })

    render(<ItemList />)
    await screen.findByText('buy milk')

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Complete buy milk' }),
    )
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('done'),
    )
    await screen.findByText('Completed “buy milk”')

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('inbox'),
    )
    expect((await db.items.get('x'))!.completed_at).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  // The bar is sized to a 60px row (see undoBarIsExactlyOneRowTallMinusTheGap).
  // These rows sat at ~40px — text plus py-2, no 44px control — so completing an
  // item still shifted the list here after the Engage fix landed. The cause was
  // a row-contract violation, not the bar: these controls were `text-xs
  // underline` micro-links that M8 gave aria-labels to but never converted.
  // Fixing the contract fixes the height, which is why there is no ItemList-
  // specific height number anywhere.
  it('itemListRowsMatchTheUndoBarHeight', () => {
    const row = (itemListSource.match(/<li key=\{it\.id\} className="([^"]+)"/) ?? [])[1] ?? ''
    expect(row).not.toBe('')
    expect(row).toMatch(/\bpy-2\b/) // 16px, same as an Engage row
    // A 44px control is what takes the row to 60px and matches the bar.
    expect(itemListSource).toMatch(/min-h-\[2\.75rem\][^"]*min-w-\[2\.75rem\]/)
  })

  it('itemListControlsMeetTheRowContract', () => {
    // src/ui/DOX.md: a row body is never a control, and a destructive verb is a
    // named control of at least 44px.
    expect(itemListSource).not.toMatch(/text-xs underline/)
    expect(itemListSource).toMatch(/type="checkbox"/)
    // Delete keeps its own >=44px minimum rather than riding on the checkbox's.
    const deleteBtn = itemListSource.match(/className="([^"]*)"\s*\n\s*aria-label=\{`Delete/)
    expect(deleteBtn?.[1] ?? '').toMatch(/min-h-\[2\.75rem\]/)
  })

  it('undoBarImportsOnlyReact', () => {
    const specifiers = [
      ...undoBarSource.matchAll(/from\s+["']([^"']+)["']/g),
    ].map((m) => m[1])
    expect(specifiers.every((s) => s === 'react')).toBe(true) // react, or none
    expect(undoBarSource).not.toMatch(/\.\.\/db\//)
    expect(undoBarSource).not.toMatch(/\bfetch\(/)
    expect(undoBarSource).not.toMatch(/setTimeout|setInterval|requestIdleCallback/)
  })

  // The bar takes the place of a row that has just left the list. If its box is
  // not exactly a row's, completing the first item shifts everything below it —
  // which is what makes ticking several rows in a row hard on a phone.
  //
  // A row is `py-2` (16px) around a 44px control = 60px, and every screen puts
  // the bar in a `space-y-2` container above the list, so the 8px gap leaves the
  // bar exactly 52px. These assert the arithmetic that produces that.
  // Scope the scans to the container's own className. Reading the whole source
  // would match the explanatory comment above the markup, which names the row's
  // `py-2` — a scan that passes on prose is a scan that asserts nothing.
  const undoBarRootClass = (undoBarSource.match(/aria-live="polite"\s*\n\s*className="([^"]+)"/) ?? [])[1] ?? ''

  it('undoBarIsExactlyOneRowTallMinusTheGap', () => {
    expect(undoBarRootClass).not.toBe('')
    // 3.25rem = 52px. 52 + the 8px space-y-2 gap = 60px = one row.
    expect(undoBarRootClass).toMatch(/h-\[3\.25rem\]/)
    // py-1 (8px) around the 44px buttons is what adds up to 52.
    expect(undoBarRootClass).toMatch(/\bpy-1\b/)
    expect(undoBarRootClass).not.toMatch(/\bpy-2\b/)
    // A border is +2px of height for decoration; the background carries it.
    expect(undoBarRootClass).not.toMatch(/\bborder\b/)
  })

  it('undoBarLabelCannotWrapToASecondLine', () => {
    // Without truncate + min-w-0 a long task title takes a second line and the
    // bar's height changes per task, so the list shifts by a different amount
    // on every completion. min-w-0 is required for truncate on a flex child.
    expect(undoBarSource).toMatch(/min-w-0[^"]*truncate|truncate[^"]*min-w-0/)
    expect(undoBarSource).toMatch(/overflow-hidden/)
  })

  it('undoBarButtonsKeepTheFortyFourPixelMinimum', () => {
    // The row contract in src/ui/DOX.md outranks the height arithmetic. 44 plus
    // py-1 is 52, so the two agree exactly — they are not in tension.
    const mins = undoBarSource.match(/min-h-\[2\.75rem\]/g) ?? []
    expect(mins).toHaveLength(2) // Undo and Dismiss
    expect(undoBarSource).toMatch(/shrink-0/) // never squeezed below it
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
