// M8 §8.6 — Engage safe completion: the inert title, the leading checkbox, the
// `dates` label, and the screen-local UndoBar (no timer, single level, survives
// a filter change, dies on navigation).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { Engage } from './Engage'
import undoBarSource from '../UndoBar.tsx?raw'
import useUndoSource from '../useUndo.ts?raw'
import actionListSource from './ActionList.tsx?raw'
import { db } from '../../db/schema'
import { getMeta } from '../../db/meta'
import { duplicateSeriesIds } from '../../db/queries'
import { readRoute } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, settle, ts } from '../../test/seed'
import type { BootState } from '../../boot'
import type { EngageFilters } from '../../routes'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }
const nextFilters: EngageFilters = { list: 'next', contextIds: [], untagged: false }

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  await signIn()
  window.history.replaceState(null, '', '/')
})

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

function key(k: string) {
  fireEvent.keyDown(document.body, { key: k, bubbles: true, cancelable: true })
}

describe('Engage — the inert title and the checkbox', () => {
  it('engageTitleIsNotAButton', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    const title = await screen.findByText('email Alex')

    expect(title.tagName).toBe('SPAN')
    expect(title).not.toHaveAttribute('role')
    expect(screen.queryByRole('button', { name: 'email Alex' })).toBeNull()
    await settle()
  })

  it('clickingTheEngageTitleWritesNothing', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    const title = await screen.findByText('email Alex')
    const before = await db.items.get('x')
    const hlcBefore = await getMeta<string>('hlc')

    await userEvent.click(title)
    await settle()

    expect(screen.getByText('email Alex')).toBeInTheDocument() // still there
    expect(await db.items.get('x')).toEqual(before) // byte-identical
    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta<string>('hlc')).toEqual(hlcBefore)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('engageRowHasACompletionCheckbox', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')

    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(1)
    expect(boxes[0]).toHaveAccessibleName('Complete email Alex')
    expect(boxes[0]).not.toBeChecked()
    await settle()
  })

  it('checkingTheBoxCompletesTheRow', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))

    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('done')
      expect(r!.completed_at).not.toBeNull()
    })
    await waitFor(() => expect(screen.queryByText('email Alex')).toBeNull())
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  it('engageEnterStillCompletesTheFocusedRow', async () => {
    await seedItem({ id: 'a', title: 'row a', status: 'next_action', created_at: ts(10) })
    await seedItem({ id: 'b', title: 'row b', status: 'next_action', created_at: ts(20) })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('row a')

    key('j') // focus row 2 (index 1 = b)
    key('Enter')

    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('done'))
    expect((await db.items.get('a'))!.status).toBe('next_action')
    await settle()
  })

  it('engageEllipsisIsNowLabelledDates', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')

    const btn = screen.getByRole('button', { name: 'Edit dates for email Alex' })
    expect(btn).toHaveTextContent('dates')
    expect(document.body).not.toHaveTextContent('⋯')
    await settle()
  })

  it('engageEllipsisStillOpensOnlyTheDateEditor', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')

    await userEvent.click(screen.getByRole('button', { name: 'Edit dates for email Alex' }))

    await screen.findByLabelText('Defer until')
    expect(screen.queryByRole('button', { name: 'Waiting for…' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Someday' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Move up' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    await settle()
  })
})

describe('Engage — the UndoBar', () => {
  it('undoBarAppearsAfterACompletion', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))

    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Completed “email Alex”')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    await settle()
  })

  it('undoRestoresTheRowToTheList', async () => {
    const seeded = await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })
    const beforeComplete = seeded.updated_at

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))
    const afterComplete = (await db.items.get('x'))!.updated_at
    expect(afterComplete > beforeComplete).toBe(true) // write #1: the completion

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('next_action')
      expect(r!.completed_at).toBeNull()
    })
    await screen.findByText('email Alex')
    expect(screen.queryByRole('status')).toBeNull()
    // write #2: the undo — a fresh HLC strictly greater than the completion's
    expect((await db.items.get('x'))!.updated_at > afterComplete).toBe(true)
    await settle()
  })

  it('undoFromTheWaitingTabRestoresWaitingFor', async () => {
    await seedItem({
      id: 'w',
      title: 'chase invoice',
      status: 'waiting_for',
      delegated_to: 'Alex',
    })

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    await screen.findByText('chase invoice')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete chase invoice' }))
    await screen.findByRole('button', { name: 'Undo' })

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => {
      const r = await db.items.get('w')
      expect(r!.status).toBe('waiting_for')
    })
    const r = await db.items.get('w')
    expect(r!.delegated_to).toBe('Alex')
    expect(r!.completed_at).toBeNull()
    await screen.findByText('chase invoice')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'w']).count()).toBe(1)
    await settle()
  })

  it('undoOfARecurringCompletionRemovesTheMintedInstance', async () => {
    await seedItem({
      id: 'x',
      title: 'weekly chore',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedContext('c1', '@home')
    await seedLink('lx', 'x', 'c1')

    render(<Engage filters={nextFilters} />)
    await screen.findByText('weekly chore')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete weekly chore' }))

    await waitFor(async () =>
      expect(await db.items.where('series_id').equals('S').count()).toBe(2),
    )
    const minted = (await db.items.where('series_id').equals('S').toArray()).find(
      (i) => i.id !== 'x',
    )!
    const mintedLink = (
      await db.item_contexts.where('[live+item_id]').equals([1, minted.id]).toArray()
    )[0]

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
    expect((await db.items.get(minted.id))!.live).toBe(0)
    expect((await db.item_contexts.get(mintedLink.id))!.live).toBe(0)
    expect((await db.item_contexts.get('lx'))!.live).toBe(1) // source's own link
    expect((await duplicateSeriesIds()).size).toBe(0)
    await settle()
  })

  it('undoOfAGuardSuppressedCompletionTombstonesNothing', async () => {
    await seedItem({
      id: 'x',
      title: 'weekly chore',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedItem({
      id: 'sib',
      title: 'future instance',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2099-01-05T00:00',
    })
    const sibBefore = await db.items.get('sib')
    const countBefore = await db.items.count()

    render(<Engage filters={nextFilters} />)
    await screen.findByText('weekly chore')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete weekly chore' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))
    expect(await db.items.count()).toBe(countBefore) // guard suppressed the mint

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
    expect(await db.items.get('sib')).toEqual(sibBefore) // byte-identical
    expect(await db.items.count()).toBe(countBefore)
    await settle()
  })

  it('undoAfterAPushWinsOnHlc', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))
    const completedAt = (await db.items.get('x'))!.updated_at
    await db.outbox.clear() // a successful push cleared the entry

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
    expect((await db.items.get('x'))!.updated_at > completedAt).toBe(true)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    await settle()
  })

  it('undoLeavesNoOrphanOutboxEntries', async () => {
    await seedItem({
      id: 'x',
      title: 'weekly chore',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedContext('c1', '@home')
    await seedLink('lx', 'x', 'c1')

    render(<Engage filters={nextFilters} />)
    await screen.findByText('weekly chore')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete weekly chore' }))
    await waitFor(async () =>
      expect(await db.items.where('series_id').equals('S').count()).toBe(2),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )

    const entries = await db.outbox.toArray()
    const keys = entries.map((e) => `${e.kind}|${e.id}`)
    expect(new Set(keys).size).toBe(keys.length) // no id appears twice
    // source item, minted item, minted link — exactly three touched ids
    expect(keys).toHaveLength(3)
    expect(keys).not.toContain('item_context|lx') // untouched, no entry
    await settle()
  })

  it('undoBarIsReplacedByTheNextCompletion', async () => {
    await seedItem({ id: 'a', title: 'row a', status: 'next_action', created_at: ts(10) })
    await seedItem({ id: 'b', title: 'row b', status: 'next_action', created_at: ts(20) })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('row a')

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete row a' }))
    await screen.findByText('Completed “row a”')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete row b' }))
    await screen.findByText('Completed “row b”')

    expect(screen.queryByText('Completed “row a”')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('next_action'))
    const a = await db.items.get('a')
    expect(a!.status).toBe('done') // A stays applied — it is now unreachable
    expect(a!.completed_at).not.toBeNull()
    await settle()
  })

  it('undoBarIsClearedByDismiss', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))
    await screen.findByRole('status')
    const rowAfterComplete = await db.items.get('x')
    const outboxAfterComplete = await db.outbox.toArray()

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(screen.queryByRole('status')).toBeNull()
    // Dismiss writes NOTHING — whole-row and whole-outbox snapshots, not a count
    // (upsertOutboxEntry coalesces on [kind+id], so a spurious re-stamp would
    // leave the count unchanged).
    expect(await db.items.get('x')).toEqual(rowAfterComplete)
    expect(await db.outbox.toArray()).toEqual(outboxAfterComplete)
    await settle()
  })

  it('undoBarDoesNotSurviveLeavingTheScreen', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    // Not a test of the default view: ask for Next explicitly (1.6.1).
    renderAppAt('/engage?list=next')
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))
    await screen.findByRole('button', { name: 'Undo' })

    await userEvent.click(screen.getByRole('button', { name: 'Projects' }))
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
    await userEvent.click(screen.getByRole('button', { name: 'Engage' }))
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect((await db.items.get('x'))!.status).toBe('done')
    await settle()
  })

  it('undoBarSurvivesAFilterChange', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    // Not a test of the default view: ask for Next explicitly (1.6.1).
    renderAppAt('/engage?list=next')
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))
    await screen.findByText('Completed “email Alex”')

    await userEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    await waitFor(() => expect(window.location.search).toBe('?list=waiting'))

    expect(screen.getByRole('status')).toHaveTextContent('Completed “email Alex”')
    await settle()
  })

  it('undoBarUsesNoTimer', () => {
    for (const src of [undoBarSource, useUndoSource, actionListSource]) {
      expect(src).not.toMatch(/setTimeout|setInterval|requestIdleCallback/)
    }
  })

  it('undoBarIsALiveRegion', async () => {
    await seedItem({ id: 'x', title: 'email Alex', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('email Alex')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete email Alex' }))

    const bar = await screen.findByRole('status')
    expect(bar).toHaveAttribute('aria-live', 'polite')
    await settle()
  })

  it('engageIssuesZeroFetches', async () => {
    await seedItem({ id: 'a', title: 'row a', status: 'next_action', created_at: ts(10) })
    await seedItem({ id: 'b', title: 'row b', status: 'next_action', created_at: ts(20) })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('row a')

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete row a' }))
    await screen.findByRole('button', { name: 'Undo' })
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('row a')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete row a' }))
    await screen.findByRole('button', { name: 'Dismiss' })
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })
})
