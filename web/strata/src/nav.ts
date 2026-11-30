// A minimal router (M30): no library. navigate() pushes a history entry and
// tells useRoute() to re-read the location; Back/forward arrive as popstate.
// The service worker's navigateFallback and the server's SPA fallback both
// serve the shell for /b/<id>, so a deep link works cold and offline.

import { useEffect, useState } from 'react'

export type Route = { kind: 'daily' } | { kind: 'block'; id: string } | { kind: 'page'; title: string }

const EVENT = 'strata:navigate'

export function readRoute(path: string = window.location.pathname): Route {
  const m = /^\/b\/([^/]+)\/?$/.exec(path)
  // A malformed escape (/b/%zz) must not blank the app: keep the raw text,
  // which matches no block, so the "deleted" notice shows.
  if (m) return { kind: 'block', id: safeDecode(m[1]) }
  const p = /^\/p\/(.+?)\/?$/.exec(path)
  if (p) {
    return { kind: 'page', title: safeDecode(p[1]) }
  }
  return { kind: 'daily' }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function blockPath(id: string): string {
  return `/b/${encodeURIComponent(id)}`
}

// pagePath: the page a title opens (M31). The title, not an id: a linked
// page may not be written yet.
export function pagePath(title: string): string {
  return `/p/${encodeURIComponent(title)}`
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
