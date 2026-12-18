import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { applyLocal } from '../db/mutate'
import { getMeta } from '../db/meta'
import { signIn } from '../test/helpers'
import { filenameOf, FALLBACK_NAME, REVOKE_AFTER_MS, skippedOf } from './exportDownload'

const ZIP_NAME = 'strata-export-2026-12-17.zip'

interface Calls {
  urls: string[]
  auth: (string | null)[]
}

// open: /pages, signed in, with fetch answering /api/export through answer
// (and 503 for the sync loop).
async function open(answer: () => Promise<Response> | Response): Promise<Calls> {
  window.history.replaceState(null, '', '/pages')
  await signIn()
  const calls: Calls = { urls: [], auth: [] }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url !== '/api/export') return new Response('{}', { status: 503 })
    calls.urls.push(url)
    calls.auth.push(new Headers(init?.headers).get('Authorization'))
    return answer()
  })
  render(<App />)
  return calls
}

const zip = (skipped = '0') =>
  new Response('PK', {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${ZIP_NAME}"`,
      'X-Strata-Skipped-Blocks': skipped,
    },
  })

// The download: object URLs (jsdom has none) and the <a download> click.
function catchDownloads() {
  const made: Blob[] = []
  const revoked: string[] = []
  const saved: { href: string; name: string }[] = []
  URL.createObjectURL = (b: Blob | MediaSource) => {
    made.push(b as Blob)
    return `blob:test/${made.length}`
  }
  URL.revokeObjectURL = (u: string) => {
    revoked.push(u)
  }
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ href: this.href, name: this.download })
  })
  return { made, revoked, saved, restore: () => click.mockRestore() }
}

const button = () => screen.findByRole('button', { name: /^Export/ })

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
})

describe('export', () => {
  it('downloads the zip the server builds, with the bearer token, and revokes the URL', async () => {
    const dl = catchDownloads()
    // The revoke is scheduled REVOKE_AFTER_MS later: catch it and run it.
    const real = window.setTimeout
    const later: { fn: () => void; ms: number }[] = []
    vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === REVOKE_AFTER_MS) {
        later.push({ fn, ms })
        return 0
      }
      return real(fn, ms)
    }) as typeof window.setTimeout)
    const calls = await open(() => zip())
    await userEvent.click(await button())
    await waitFor(() => expect(dl.saved).toEqual([{ href: 'blob:test/1', name: ZIP_NAME }]))
    expect(calls.urls).toEqual(['/api/export'])
    expect(calls.auth).toEqual(['Bearer tok'])
    expect(dl.made[0].size).toBe(2)
    expect(dl.revoked).toEqual([])
    expect(later).toHaveLength(1)
    later[0].fn()
    expect(dl.revoked).toEqual(['blob:test/1'])
    vi.mocked(window.setTimeout).mockRestore()
    expect(await button()).toHaveTextContent('Export')
    expect(screen.queryByRole('alert')).toBeNull()
    dl.restore()
  })

  it('reads "Exporting…" and is disabled while the request runs', async () => {
    const dl = catchDownloads()
    let release: (r: Response) => void = () => {}
    await open(() => new Promise<Response>((r) => (release = r)))
    await userEvent.click(await button())
    const busy = await screen.findByRole('button', { name: 'Exporting…' })
    expect(busy).toBeDisabled()
    await act(async () => release(zip()))
    await waitFor(() => expect(dl.saved).toHaveLength(1))
    expect(await button()).toBeEnabled()
    dl.restore()
  })

  it('a server error shows inline as an alert', async () => {
    await open(() => new Response('{"error":"internal error"}', { status: 500 }))
    await userEvent.click(await button())
    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed (HTTP 500). Try again.')
  })

  it('no connection to the server shows inline as an alert', async () => {
    await open(() => Promise.reject(new TypeError('Failed to fetch')))
    await userEvent.click(await button())
    expect(await screen.findByRole('alert')).toHaveTextContent('the server could not be reached')
  })

  it('a 401 signs the device out, as the sync loop does', async () => {
    await open(() => new Response('{"error":"unauthorized"}', { status: 401 }))
    await userEvent.click(await button())
    await waitFor(async () => expect(await getMeta('auth_state')).toBe('signed_out'))
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument()
  })

  it('offline it is disabled and says it needs a connection', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    await open(() => zip())
    expect(await button()).toBeDisabled()
    expect(screen.getByText('Export needs a connection.')).toBeInTheDocument()
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(async () => expect(await button()).toBeEnabled())
    expect(screen.queryByText('Export needs a connection.')).toBeNull()
  })

  it('warns that edits not yet synced are not in it, and still allows it', async () => {
    const dl = catchDownloads()
    await open(() => zip())
    expect(await button()).toBeEnabled()
    expect(screen.queryByText(/haven't synced yet/)).toBeNull()
    await act(async () => {
      await applyLocal([
        { kind: 'page', id: 't-x', set: { title: 'X' } },
        { kind: 'block', id: 'b', set: { page_id: 't-x', parent_id: null, sort_key: 'V', text: 'x', collapsed: 0 } },
      ])
    })
    expect(
      await screen.findByText("2 edits on this device haven't synced yet and won't be in the export."),
    ).toBeInTheDocument()
    await userEvent.click(await button())
    await waitFor(() => expect(dl.saved).toHaveLength(1))
    dl.restore()
  })

  it('names the file from Content-Disposition, or a fallback', () => {
    expect(filenameOf(`attachment; filename="${ZIP_NAME}"`)).toBe(ZIP_NAME)
    expect(filenameOf(null)).toBe(FALLBACK_NAME)
    expect([skippedOf('3'), skippedOf(null), skippedOf('x'), skippedOf('-1')]).toEqual([3, 0, 0, 0])
  })

  it('after an export, says how many blocks on deleted pages were left out', async () => {
    const dl = catchDownloads()
    await open(() => zip('3'))
    await userEvent.click(await button())
    expect(await screen.findByText('3 blocks on deleted or missing pages were not exported.')).toBeInTheDocument()
    expect(dl.saved).toHaveLength(1)
    dl.restore()
  })

  it('a download cut off mid-body, or a failing save, shows a friendly alert', async () => {
    const cut = () => {
      const r = zip()
      vi.spyOn(r, 'blob').mockRejectedValue(new TypeError('network error'))
      return r
    }
    await open(cut)
    await userEvent.click(await button())
    expect(await screen.findByRole('alert')).toHaveTextContent('the download was interrupted')
    cleanup()

    const dl = catchDownloads()
    URL.createObjectURL = () => {
      throw new Error('createObjectURL: raw internal detail')
    }
    await open(() => zip())
    await userEvent.click(await button())
    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed. Try again.')
    expect(screen.queryByText(/raw internal detail/)).toBeNull()
    dl.restore()
  })
})
