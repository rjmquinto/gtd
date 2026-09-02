// M5 §9.7 — undo of a recurring completion in Clarify. The completion mints the
// next instance; undo must tombstone exactly that instance — and nothing when
// the soft guard suppressed the mint.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import { db } from '../../db/schema'
import { seedItem, settle, ts } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

describe('Clarify — recurring completion undo', () => {
  it('undoOfRecurringCompletionTombstonesMintedInstance', async () => {
    await seedItem({
      id: 'x',
      title: 'recurring chore',
      status: 'inbox',
      created_at: ts(1),
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    // a second item keeps the clarify queue non-empty so the `u` undo key is live
    await seedItem({ id: 'keep', title: 'still here', status: 'inbox', created_at: ts(2) })

    render(<Clarify />)
    await screen.findByText('recurring chore')
    await userEvent.keyboard('a')
    await screen.findByText('Do it now')
    await userEvent.keyboard('d')

    await waitFor(async () => {
      const items = await db.items.where('series_id').equals('S').toArray()
      expect(items).toHaveLength(2)
    })
    await screen.findByText('still here')
    const minted = (await db.items.where('series_id').equals('S').toArray()).find(
      (i) => i.id !== 'x',
    )!
    expect(minted.status).toBe('next_action')

    await userEvent.keyboard('u')

    await waitFor(async () => {
      expect((await db.items.get(minted.id))!.deleted_at).not.toBeNull()
    })
    const src = await db.items.get('x')
    expect(src!.status).toBe('inbox')
    expect(src!.completed_at).toBeNull()
    await settle()
  })

  it('undoDoesNotTombstoneAPreExistingInstanceWhenGuardSuppressedTheMint', async () => {
    await seedItem({
      id: 'x',
      title: 'recurring chore',
      status: 'inbox',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-02T00:00',
    })
    await seedItem({
      id: 'sib',
      title: 'sibling instance',
      status: 'next_action',
      series_id: 'S',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2099-01-05T00:00',
    })
    await seedItem({ id: 'keep', title: 'still here', status: 'inbox', created_at: ts(9) })
    const sibBefore = await db.items.get('sib')

    render(<Clarify />)
    await screen.findByText('recurring chore')
    await userEvent.keyboard('a')
    await screen.findByText('Do it now')
    await userEvent.keyboard('d')

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('done'),
    )
    await screen.findByText('still here')
    // guard fired: no new instance minted
    expect(await db.items.where('series_id').equals('S').count()).toBe(2)

    await userEvent.keyboard('u')

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('inbox'),
    )
    const sib = await db.items.get('sib')
    expect(sib!.deleted_at).toBeNull()
    expect(sib!.updated_at).toBe(sibBefore!.updated_at)
    expect(sib!.status).toBe('next_action')
    await settle()
  })
})
