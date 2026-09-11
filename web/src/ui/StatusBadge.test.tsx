// M7 §8.7 — the StatusBadge chip, plus the two Engage pins: the delegate name
// becomes visible on the Waiting list, and Engage's `⋯` still opens only the
// date editor (the deliberate scope line in §5.7).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StatusBadge } from './StatusBadge'
import { Engage } from './engage/Engage'
import { emptyRow, type ItemRow } from '../db/schema'
import { seedItem, seedProject, settle } from '../test/seed'

function item(over: Partial<ItemRow>): ItemRow {
  return { ...(emptyRow('item', 'x') as ItemRow), ...over }
}

describe('StatusBadge', () => {
  it('statusBadgeRendersWaitingWithWho', () => {
    render(<StatusBadge item={item({ status: 'waiting_for', delegated_to: 'Alex' })} />)
    expect(screen.getByText('waiting · Alex')).toBeInTheDocument()
  })

  it('statusBadgeRendersBareWaitingWithoutWho', () => {
    render(<StatusBadge item={item({ status: 'waiting_for', delegated_to: '' })} />)
    const el = screen.getByText('waiting')
    expect(el.textContent).toBe('waiting')
  })

  it('statusBadgeRendersSomeday', () => {
    render(<StatusBadge item={item({ status: 'someday' })} />)
    expect(screen.getByText('someday')).toBeInTheDocument()
  })

  it('statusBadgeRendersNothingForOtherStatuses', () => {
    for (const status of ['inbox', 'next_action', 'reference', 'done', 'trash']) {
      const { container, unmount } = render(<StatusBadge item={item({ status })} />)
      expect(container).toBeEmptyDOMElement()
      unmount()
    }
  })
})

describe('Engage — M7 pins', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  })

  it('engageWaitingRowShowsTheDelegate', async () => {
    await seedProject({ id: 'P', title: 'Proj P' })
    await seedItem({
      id: 'w',
      title: 'chase the vendor',
      status: 'waiting_for',
      project_id: 'P',
      delegated_to: 'Alex',
    })

    render(<Engage filters={{ list: 'waiting', contextIds: [] }} />)
    await screen.findByText('chase the vendor')
    expect(screen.getByText('waiting · Alex')).toBeInTheDocument()
    await settle()
  })

  it('engageEllipsisStillOpensOnlyTheDateEditor', async () => {
    await seedItem({ id: 'n', title: 'plain action', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('plain action')

    await userEvent.click(screen.getByRole('button', { name: 'Edit dates for plain action' }))
    await screen.findByLabelText('Defer until')
    expect(screen.getByRole('tablist', { name: 'When mode' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Due')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Waiting for…' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Someday' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Move up' })).toBeNull()
    await settle()
  })
})
