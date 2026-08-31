import { useState } from 'react'
import { setMeta } from '../db/meta'
import { syncOnce } from '../sync/loop'

// Login exists only because /api/sync needs a bearer token. The token lives in
// the Dexie meta table.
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
          device_name: 'gtd web',
        }),
      })
      if (!res.ok) {
        setError('Login failed.')
        return
      }
      const body = (await res.json()) as { token: string }
      await setMeta('token', body.token)
      await setMeta('auth_state', 'active')
      void syncOnce()
    } catch {
      setError('Network error.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto max-w-sm space-y-3">
      <h1 className="text-lg font-semibold">Sign in</h1>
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
