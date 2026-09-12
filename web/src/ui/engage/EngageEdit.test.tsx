// M11 — the row Edit panel (title, note, contexts) on Engage, plus the
// Enter/Space-yields-to-a-focused-control fix (§2.7) that ships in the same
// milestone. See docs/m11-edit-contexts-design.md.
//
// Scope every chip query: <Engage> also renders FilterBar, whose chips are
// buttons with the SAME names and their own aria-pressed. Every panel query
// goes through `within(getByRole('group', { name: 'Editing <title>' }))`, and
// every row query through `within(<that row's listitem>)`.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { ROW_LINE, ROW_META, ROW_TITLE } from '../item/rowLayout'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'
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

describe('M11 §2.9 — the Engage row is a fixed one-line row', () => {
  it('engageRowTitleTruncatesAndMetaLineNeverWraps', async () => {
    const bigTitle = 'x'.repeat(500)
    const who = 'w'.repeat(200)
    await seedProject({ id: 'P', title: 'Kitchen renovation project' })
    await seedItem({
      id: 'x',
      title: bigTitle,
      status: 'waiting_for',
      delegated_to: who,
      project_id: 'P',
      occurrence_date: '2026-03-10T14:00',
      rrule: null,
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
      ['c4', '@d'],
      ['c5', '@e'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }

    render(<Engage filters={{ list: 'waiting', contextIds: [] }} />)
    const titleSpan = await screen.findByTitle(bigTitle)
    const row = titleSpan.closest('li')!

    expect(row.className).not.toMatch(/flex-wrap/)
    const lineDiv = row.firstElementChild as HTMLElement
    expect(lineDiv.className).toBe(ROW_LINE)

    expect(titleSpan.className).toContain(ROW_TITLE)
    expect(titleSpan.parentElement!.className).toMatch(/\bmin-w-0\b/)

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('waiting · ' + who).closest('div')!
    expect(metaLine.className).toBe(ROW_META)
    const chips = Array.from(metaLine.querySelectorAll('span')).filter(
      (s) => s.textContent?.startsWith('@') || s.textContent?.startsWith('+'),
    )
    const visibleText = (el: Element): string =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
    expect(chips.map(visibleText)).toEqual(['@a', '@b', '+3'])

    const projectChip = within(metaLine).getByText('Kitchen renovation project')
    expect(projectChip.className).toMatch(/max-w-\[8rem\]/)
    expect(projectChip.className).toMatch(/\btruncate\b/)

    await settle()
  })
})
