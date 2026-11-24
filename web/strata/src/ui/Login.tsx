import { useState } from 'react'
import { setMeta } from '../db/meta'
import { syncOnce } from '../sync/loop'

// Why these messages are specific: this app is offline-first and installs as a
// PWA, so the whole shell loads from the service worker cache with the backend
// completely dead. A stopped container therefore looks exactly like a login
// screen — and a single "Login failed." for every status made a crash-looping
// server indistinguishable from a typo, which is precisely how a real
// deployment lost an afternoon. The status code is the only signal the user
// has; spend it.
function failureMessage(res: Response): string {
  if (res.status === 401) {
    return 'Incorrect username or password.'
  }
  if (res.status === 429) {
    const secs = Number(res.headers.get('Retry-After'))
    const wait = Number.isFinite(secs) && secs > 0 ? ` Try again in ${secs}s.` : ''
    // The lockout is per-account AND per-IP, and every attempt while locked
    // extends the backoff — so "keep trying" is the one thing not to do.
    return `Too many attempts — the account is temporarily locked.${wait}`
  }
  if (res.status === 400) {
    return 'Username and password are both required.'
  }
  if (res.status >= 500) {
    return `The Strata server is not answering (HTTP ${res.status}). It may be down, restarting, or failing to start.`
  }
  return `Login failed (HTTP ${res.status}).`
}

// Login (copied from web/gtd, M29). Strata signs in with the GTD account: the
// login goes to Strata's own /api/auth/login, which checks the shared auth.db.
// The token lives in the Dexie meta table.
export function Login() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          device_name: 'Strata · web',
        }),
      })
      if (!res.ok) {
        setError(failureMessage(res))
        return
      }
      // A 200 that is not the login payload means something other than stratad
      // answered — a proxy interstitial, or the SPA fallback if the API route
      // ever stopped matching. Storing `undefined` as the token would leave the
      // app "active" but signed out, with no error shown, forever.
      const body = (await res.json().catch(() => null)) as { token?: string } | null
      if (!body || typeof body.token !== 'string' || body.token === '') {
        setError('The server did not return a session token. Check that Strata is what answered.')
        return
      }
      await setMeta('token', body.token)
      await setMeta('auth_state', 'active')
      void syncOnce()
    } catch {
      // fetch() only rejects on a transport failure: offline, DNS, TLS, or
      // nothing listening at all.
      setError('Cannot reach the Strata server. It may be offline or not running.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto max-w-sm space-y-3">
      <h1 className="text-lg font-semibold">Sign in</h1>
      <p className="text-sm text-gray-600">Use your GTD account.</p>
      <input
        className="w-full rounded border px-3 py-2"
        type="text"
        autoComplete="username"
        placeholder="Username"
        aria-label="Username"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
      />
      <input
        className="w-full rounded border px-3 py-2"
        type="password"
        autoComplete="current-password"
        placeholder="Password"
        aria-label="Password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded bg-black px-4 py-2 text-white"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  )
}
