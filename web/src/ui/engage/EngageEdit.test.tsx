// M11 — the row Edit panel (title, note, contexts) on Engage, plus the
// Enter/Space-yields-to-a-focused-control fix (§2.7) that ships in the same
// milestone. See docs/m11-edit-contexts-design.md.
//
// Scope every chip query: <Engage> also renders FilterBar, whose chips are
// buttons with the SAME names and their own aria-pressed. Every panel query
// goes through `within(getByRole('group', { name: 'Editing <title>' }))`, and
// every row query through `within(<that row's listitem>)`.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { seedItem, settle } from '../../test/seed'
import { signIn } from '../../test/helpers'
import type { EngageFilters } from '../../routes'

const nextFilters: EngageFilters = { list: 'next', contextIds: [] }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
})

describe('M11 §2.7 — Enter yields to a focused control on Engage', () => {
  it('enterOnAFocusedFilterTabCompletesNothing', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    await seedItem({ id: 'y', title: 'Y', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')
    await screen.findByText('Y')

    // `/` focuses the filter bar's first button — the "Next" tab.
    const nextTab = screen.getByRole('tab', { name: 'Next' })
    nextTab.focus()
    fireEvent.keyDown(document.body, { key: 'Enter', bubbles: true, cancelable: true })
    await settle()

    expect((await db.items.get('x'))?.status).toBe('next_action')
    expect((await db.items.get('y'))?.status).toBe('next_action')
    expect(screen.queryByRole('status')).toBeNull() // no UndoBar
    expect(await db.outbox.count()).toBe(0)
  })
})
