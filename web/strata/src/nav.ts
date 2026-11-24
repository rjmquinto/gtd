// A minimal router (M30): no library. navigate() pushes a history entry and
// tells useRoute() to re-read the location; Back/forward arrive as popstate.
// The service worker's navigateFallback and the server's SPA fallback both
// serve the shell for /b/<id>, so a deep link works cold and offline.

import { useEffect, useState } from 'react'

export type Route = { kind: 'daily' } | { kind: 'block'; id: string }

const EVENT = 'strata:navigate'

export function readRoute(path: string = window.location.pathname): Route {
  const m = /^\/b\/([^/]+)\/?$/.exec(path)
  if (m) return { kind: 'block', id: decodeURIComponent(m[1]) }
  return { kind: 'daily' }
}

export function blockPath(id: string): string {
  return `/b/${encodeURIComponent(id)}`
}

export function navigate(path: string): void {
  if (path === window.location.pathname) return
  window.history.pushState(null, '', path)
  window.dispatchEvent(new Event(EVENT))
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => readRoute())
  useEffect(() => {
    const update = () => setRoute(readRoute())
    window.addEventListener(EVENT, update)
    window.addEventListener('popstate', update)
    return () => {
      window.removeEventListener(EVENT, update)
      window.removeEventListener('popstate', update)
    }
  }, [])
  return route
}
