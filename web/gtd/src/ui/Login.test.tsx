import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Login } from './Login'
import { getMeta } from '../db/meta'
import { db } from '../db/schema'
import { jsonResponse } from '../test/helpers'

// Login had no test at all until a real deployment could not sign in. The form
// is the one screen a user cannot work around: if it silently drops the
// credentials, every other feature is unreachable.

beforeEach(async () => {
  await db.delete()
  await db.open()
})

// A successful login starts a sync through the same stubbed fetch, and on a
// slow runner its request can land before an assertion. Count the login posts,
// never every fetch.
function loginCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/auth/login')
}

describe('Login', () => {
  it('TestLoginPostsTheTypedCredentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ token: 'tok-1', device_name: 'gtd web', id: 'id-1' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    render(<Login />)
    await userEvent.type(screen.getByLabelText('Username'), 'me')
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))

    expect(loginCalls(fetchMock)).toHaveLength(1)
    const [, init] = loginCalls(fetchMock)[0] as [string, RequestInit]
    expect(init.method).toBe('POST')
    // The exact bytes the server parses. A field that arrives empty or under a
    // different name is a 400/401 that looks like a wrong password.
    expect(JSON.parse(init.body as string)).toEqual({
      username: 'me',
      password: 'correct horse',
      device_name: 'gtd web',
    })
  })

  it('TestLoginStoresTheTokenAndMarksTheSessionActive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ token: 'tok-1' })),
    )

    render(<Login />)
    await userEvent.type(screen.getByLabelText('Username'), 'me')
    await userEvent.type(screen.getByLabelText('Password'), 'pw')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await getMeta<string>('token')).toBe('tok-1')
    expect(await getMeta<string>('auth_state')).toBe('active')
  })

  it('TestLoginSubmitsOnEnterInThePasswordField', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ token: 'tok-1' }))
    vi.stubGlobal('fetch', fetchMock)

    render(<Login />)
    await userEvent.type(screen.getByLabelText('Username'), 'me')
    await userEvent.type(screen.getByLabelText('Password'), 'pw{Enter}')

    expect(loginCalls(fetchMock)).toHaveLength(1)
  })

  it('TestLoginReportsARejectionAndStoresNothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'invalid credentials' }, 401)),
    )

    render(<Login />)
    await userEvent.type(screen.getByLabelText('Username'), 'me')
    await userEvent.type(screen.getByLabelText('Password'), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /incorrect username or password/i,
    )
    expect(await getMeta<string>('token')).toBeUndefined()
  })

  async function attempt(res: Response | Error): Promise<HTMLElement> {
    vi.stubGlobal(
      'fetch',
      vi.fn(res instanceof Error ? () => Promise.reject(res) : () => Promise.resolve(res)),
    )
    render(<Login />)
    await userEvent.type(screen.getByLabelText('Username'), 'me')
    await userEvent.type(screen.getByLabelText('Password'), 'pw')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))
    return screen.findByRole('alert')
  }

  // The four cases below are one bug, not four: an offline-first PWA loads its
  // whole shell from the service worker with the backend dead, so a stopped
  // container renders a perfectly normal login screen. Every distinct cause
  // must say something distinct, or the user cannot tell a typo from an outage.

  it('TestLoginDistinguishesADeadServerFromABadPassword', async () => {
    expect(await attempt(jsonResponse({}, 502))).toHaveTextContent(
      /not answering \(HTTP 502\).*down, restarting, or failing to start/i,
    )
  })

  it('TestLoginDistinguishesALockoutAndSaysHowLong', async () => {
    const res = new Response(JSON.stringify({ error: 'too many' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '120' },
    })
    const alert = await attempt(res)
    expect(alert).toHaveTextContent(/temporarily locked/i)
    expect(alert).toHaveTextContent(/120s/)
  })

  it('TestLoginDistinguishesAnUnreachableServer', async () => {
    expect(await attempt(new TypeError('Failed to fetch'))).toHaveTextContent(
      /cannot reach the gtd server/i,
    )
  })

  it('TestLoginRejectsA200ThatCarriesNoToken', async () => {
    // A proxy interstitial or the SPA fallback answering with 200 and HTML.
    // The old code stored `undefined` as the token and set auth_state=active:
    // no error, no session, and the app stuck on the login screen forever.
    const alert = await attempt(
      new Response('<!doctype html><title>hi</title>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    )
    expect(alert).toHaveTextContent(/did not return a session token/i)
    expect(await getMeta<string>('token')).toBeUndefined()
    expect(await getMeta<string>('auth_state')).toBeUndefined()
  })
})
