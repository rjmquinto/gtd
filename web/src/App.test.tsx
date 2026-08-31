import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { db } from './db/schema'
import { setMeta } from './db/meta'

describe('E24 app.test.tsx / capture never awaits the network', () => {
  it('persists the item and clears the input before any fetch settles', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {})) // never resolves
    vi.stubGlobal('fetch', fetchMock)

    await setMeta('token', 'test-token')
    await setMeta('auth_state', 'active')

    const { unmount } = render(<App />)

    const input = await screen.findByLabelText('Capture')
    await userEvent.type(input, 'buy milk')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    // the write lands and the input clears without any network round-trip
    expect(input).toHaveValue('')
    await screen.findByText('buy milk')

    const rows = await db.items.where('live').equals(1).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].title).toBe('buy milk')
    expect(fetchMock.mock.calls.length).toBe(0)

    unmount()
  })
})
