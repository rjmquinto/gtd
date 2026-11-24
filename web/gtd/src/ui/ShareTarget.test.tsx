import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { App } from '../App'
import { db } from '../db/schema'
import { readRoute, type Route } from '../routes'
import { __resetShareTargetForTests } from './ShareTarget'
import type { BootState } from '../boot'

// These tests are about the share ingest path, not the item list / sync header.
// Stubbing them keeps their Dexie liveQueries out of the picture.
vi.mock('./ItemList', () => ({ ItemList: () => null }))
vi.mock('./SyncStatus', () => ({ SyncStatus: () => null }))

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

const shareRoute: Route = {
  kind: 'share',
  payload: { title: 'T', text: 'body text', url: 'https://example.com/z' },
}

beforeEach(() => {
  __resetShareTargetForTests()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ShareTarget', () => {
  it('TestShareRouteCreatesOneItemOnMount', async () => {
    const replaceSpy = vi.spyOn(history, 'replaceState')

    render(
      <StrictMode>
        <App route={shareRoute} boot={emptyBoot} />
      </StrictMode>,
    )

    await screen.findByText(/Saved/)
    expect(await db.items.count()).toBe(1)
    const row = (await db.items.toArray())[0]
    expect(row.title).toBe('T')
    expect(row.note).toContain('https://example.com/z')

    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/')
  })

  it('TestShareRouteDoubleMountCreatesOneItem', async () => {
    const { unmount } = render(<App route={shareRoute} boot={emptyBoot} />)
    await screen.findByText(/Saved/)
    expect(await db.items.count()).toBe(1)
    unmount()

    render(<App route={shareRoute} boot={emptyBoot} />)
    await screen.findByText(/Saved/)

    expect(await db.items.count()).toBe(1)
  })

  it('TestShareRouteRendersCaptureInputImmediately', () => {
    render(<App route={shareRoute} boot={emptyBoot} />)
    expect(screen.getByLabelText('Capture')).toBeInTheDocument()
  })

  it('TestShareRouteWithNoPayloadWritesNothing', async () => {
    const route = readRoute({ pathname: '/share', search: '' })
    render(<App route={route} boot={emptyBoot} />)
    await screen.findByLabelText('Capture')
    await new Promise((r) => setTimeout(r, 20))

    expect(await db.items.count()).toBe(0)
    expect(screen.getByLabelText('Capture')).toBeInTheDocument()
  })

  it('TestShareRouteNeverCallsFetch', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    render(<App route={shareRoute} boot={emptyBoot} />)
    await screen.findByText(/Saved/)

    expect(await db.items.count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('TestShareRouteWorksSignedOut', async () => {
    render(<App route={shareRoute} boot={emptyBoot} />)

    // The share ingests and confirms with no token present — Login is not a
    // gate in front of it (it renders below, if at all).
    await screen.findByText(/Saved/)
    expect(await db.items.count()).toBe(1)
    expect(await db.outbox.count()).toBe(1)
    expect(screen.getByLabelText('Capture')).toBeInTheDocument()
  })
})
