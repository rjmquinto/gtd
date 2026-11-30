import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { blockEls, blockText } from '../test/blocks'
import { applyLocal } from '../db/mutate'
import { signIn } from '../test/helpers'
import { dailyId, friendlyDay, localToday } from '../domain/dates'

async function setup() {
  await signIn()
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const page = dailyId(localToday())
  await applyLocal([
    { kind: 'page', id: page, set: { title: localToday() } },
    { kind: 'block', id: 'p', set: { page_id: page, parent_id: null, sort_key: 'V', text: 'Prior art', collapsed: 0 } },
    { kind: 'block', id: 'c', set: { page_id: page, parent_id: 'p', sort_key: 'V', text: 'US 9,999,999', collapsed: 0 } },
    { kind: 'block', id: 'g', set: { page_id: page, parent_id: 'c', sort_key: 'V', text: 'claim 1', collapsed: 0 } },
  ])
}

describe('zoom', () => {
  it('bulletZoomsShowsBreadcrumbAndBackReturns', async () => {
    window.history.replaceState(null, '', '/')
    await setup()
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Zoom into US 9,999,999' }))
    await waitFor(() => expect(window.location.pathname).toBe('/b/c'))
    expect(blockText(await screen.findByLabelText('Zoomed block'))).toBe('US 9,999,999')
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(crumbs).toHaveTextContent(friendlyDay(localToday()))
    expect(crumbs).toHaveTextContent('Prior art')
    expect(blockEls().map(blockText)).toEqual(['claim 1'])
    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(await screen.findByRole('heading', { name: friendlyDay(localToday()) })).toBeInTheDocument()
  })

  it('zoomedDeletedBlockShowsNotice', async () => {
    await setup()
    window.history.replaceState(null, '', '/b/nope')
    render(<App />)
    expect(await screen.findByText('This block was deleted.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to daily notes' }))
    await waitFor(() => expect(window.location.pathname).toBe('/'))
  })

  it('a leaf block zoomed shows a placeholder that creates its first child', async () => {
    await setup()
    window.history.replaceState(null, '', '/b/g')
    render(<App />)
    const first = await screen.findByRole('textbox', { name: /^First note of claim 1/ })
    await userEvent.type(first, 'detail')
    await waitFor(() => expect(blockText(screen.getByLabelText(/^Note 1 of claim 1/))).toBe('detail'))
    window.history.replaceState(null, '', '/')
  })
})
