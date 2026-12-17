// The Markdown export (M35): GET /api/export returns a zip that stratad builds
// from strata.db; this saves it as a download. Not through sync/client.ts,
// which is a verbatim copy of gtd's and knows only /api/sync.

import { getMeta, setMeta } from '../db/meta'

export const FALLBACK_NAME = 'strata-export.zip'

// ExportError carries the message the screen shows.
export class ExportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportError'
  }
}

// filenameOf reads Content-Disposition's filename="…", else the fallback.
export function filenameOf(disposition: string | null): string {
  const m = /filename="([^"]+)"/.exec(disposition ?? '')
  return m ? m[1] : FALLBACK_NAME
}

// fetchExport asks the server for the zip with this device's token. A 401
// signs the device out the way the sync loop does (auth_state), so the app
// shows the sign-in form; it then throws, like any other failure.
export async function fetchExport(): Promise<{ blob: Blob; name: string }> {
  const token = await getMeta<string>('token')
  let res: Response
  try {
    res = await fetch('/api/export', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ExportError('Export failed: the server could not be reached. Try again.')
  }
  if (res.status === 401) {
    await setMeta('auth_state', 'signed_out')
    throw new ExportError('Signed out: sign in again to export.')
  }
  if (!res.ok) throw new ExportError(`Export failed (HTTP ${res.status}). Try again.`)
  return { blob: await res.blob(), name: filenameOf(res.headers.get('Content-Disposition')) }
}

// REVOKE_AFTER_MS: the object URL outlives the click a little; some browsers
// (older Safari) read it after the click returns.
const REVOKE_AFTER_MS = 100

// saveBlob downloads blob as name through an object URL and <a download>.
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.appendChild(a)
  try {
    a.click()
  } finally {
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
  }
}
