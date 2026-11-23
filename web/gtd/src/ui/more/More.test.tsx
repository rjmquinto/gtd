import { describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { More } from './More'
import { db } from '../../db/schema'
import { seedItem } from '../../test/seed'

describe('More: notes hand-off (M26)', () => {
  it('moreShowsWaitingReferencesOnlyWhenAny', async () => {
    await seedItem({ id: 'n', status: 'next_action' })
    const { unmount } = render(<More />)
    await screen.findByRole('heading', { name: 'Project templates' })
    expect(screen.queryByRole('heading', { name: 'Notes hand-off' })).toBeNull()

    await seedItem({ id: 'r1', status: 'reference' })
    await seedItem({ id: 'r2', status: 'reference' })
    await screen.findByText(/2 references waiting to send to your notes/)
    expect(screen.getByRole('heading', { name: 'Notes hand-off' })).toBeInTheDocument()

    // The exporter's tombstone arrives by pull: the row goes, the count follows.
    await db.items.update('r1', { live: 0, deleted_at: 'x' })
    await screen.findByText(/1 reference waiting to send to your notes/)
    await db.items.update('r2', { live: 0, deleted_at: 'x' })
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Notes hand-off' })).toBeNull(),
    )
    unmount()
  })
})
