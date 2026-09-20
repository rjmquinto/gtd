// M7 §8.7 — the StatusBadge chip, plus the two Engage pins: the delegate name
// becomes visible on the Waiting list, and Engage's `⋯` still opens only the
// date editor (the deliberate scope line in §5.7).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StatusBadge } from './StatusBadge'
import { Engage } from './engage/Engage'
import { emptyRow, type ItemRow } from '../db/schema'
import { seedItem, seedProject, settle } from '../test/seed'

function item(over: Partial<ItemRow>): ItemRow {
  return { ...(emptyRow('item', 'x') as ItemRow), ...over }
}

describe('StatusBadge', () => {
  // C37 — statusBadgeRendersNothingForWaitingFor. REPLACES
  // statusBadgeRendersWaitingWithWho and statusBadgeRendersBareWaitingWithoutWho:
  // the waiting_for branch (and the who) moved to item/WhoChip.tsx (M12).
  it('statusBadgeRendersNothingForWaitingFor', () => {
    for (const delegated_to of ['Alex', '']) {
      const { container, unmount } = render(
        <StatusBadge item={item({ status: 'waiting_for', delegated_to })} />,
      )
      expect(container).toBeEmptyDOMElement()
      unmount()
    }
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

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    await screen.findByText('chase the vendor')
    const alex = screen.getByText('Alex')
    const chip = alex.parentElement!
    expect(chip.textContent).toBe('Waiting for Alex')
    const row = screen.getByText('chase the vendor').closest('li')!
    expect(within(row).queryByText(/waiting · /)).toBeNull()
    await settle()
  })

  it('engageEllipsisStillOpensOnlyTheDateEditor', async () => {
    await seedItem({ id: 'n', title: 'plain action', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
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
