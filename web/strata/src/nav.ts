// A minimal router (M30): no library. navigate() pushes a history entry and
// tells useRoute() to re-read the location; Back/forward arrive as popstate.
// The service worker's navigateFallback and the server's SPA fallback both
// serve the shell for /b/<id>, /p/<title>, /pages and /search, so a deep link works cold and offline.

import { useEffect, useState } from 'react'
import { titleKey } from './domain/links'

export type Route =
  | { kind: 'daily' }
  | { kind: 'block'; id: string }
  | { kind: 'page'; title: string }
  | { kind: 'pages' }
  | { kind: 'search'; q: string; tags: string[] }

const EVENT = 'strata:navigate'

export function readRoute(path: string = window.location.pathname, search: string = window.location.search): Route {
  const m = /^\/b\/([^/]+)\/?$/.exec(path)
  // A malformed escape (/b/%zz) must not blank the app: keep the raw text,
  // which matches no block, so the "deleted" notice shows.
  if (m) return { kind: 'block', id: safeDecode(m[1]) }
  const p = /^\/p\/(.+?)\/?$/.exec(path)
  if (p) {
    return { kind: 'page', title: safeDecode(p[1]) }
  }
  if (/^\/pages\/?$/.test(path)) return { kind: 'pages' }
  // URLSearchParams never throws on a malformed escape; it keeps the text.
  if (/^\/search\/?$/.test(path)) {
    const params = new URLSearchParams(search)
    return { kind: 'search', q: params.get('q') ?? '', tags: searchTags(params.getAll('tag')) }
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

// pagesPath: All pages (M33).
export function pagesPath(): string {
  return '/pages'
}

// searchPath: the search screen (M34), the query in ?q= and each picked tag
// key (M39) in a repeated ?tag= (so a key with "," or "/" stays whole), so
// Back and a reload keep them. A lone surrogate (half of a pasted emoji)
// would make encodeURIComponent throw a URIError, so it becomes U+FFFD first.
export function searchPath(q: string, tags: string[] = []): string {
  const parts = [
    ...(q === '' ? [] : [`q=${encodeURIComponent(wellFormed(q))}`]),
    ...searchTags(tags).map((t) => `tag=${encodeURIComponent(wellFormed(t))}`),
  ]
  return parts.length === 0 ? '/search' : `/search?${parts.join('&')}`
}

// searchTags: tag keys as the URL carries them — keyed (titleKey: case and
// spacing ignored), empty ones dropped, once each, in order.
function searchTags(tags: string[]): string[] {
  return [...new Set(tags.map(titleKey).filter((t) => t !== ''))]
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

// wellFormed replaces every lone surrogate with U+FFFD (String.prototype
// .toWellFormed, which this build's targets do not all have).
export function wellFormed(s: string): string {
  return s.replace(LONE_SURROGATE, '\uFFFD')
}

// plainClick: a click the app takes for in-app navigation. A modified one
// (Ctrl, Cmd, Shift or Alt) or one with another button (middle) is the
// browser's — a new tab or window, a download — so the handler leaves it be.
export function plainClick(e: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey
}

// navigate pushes a history entry; with replace it overwrites the current one
// (a renamed page's old title should not be one Back away; a search's query
// as it is typed). The path may carry a query string.
export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  if (path === window.location.pathname + window.location.search) return
  // A leaving screen first writes what its entry should hold (M35: a search
  // query typed within the debounce).
  if (!opts.replace) for (const f of [...beforeLeave]) f()
  try {
    if (opts.replace) window.history.replaceState(null, '', path)
    else window.history.pushState(null, '', path)
  } catch (err) {
    // WebKit throws a SecurityError past 100 history calls in 30 s. The URL
    // stays as it was; the app must not break over it.
    console.warn('strata: history update refused', err)
    return
  }
  window.dispatchEvent(new Event(EVENT))
}

const beforeLeave = new Set<() => void>()

// onBeforeNavigate runs f just before navigate() pushes a new entry, while the
// current one is still the location, so f may replace it. It returns the
// unsubscribe.
export function onBeforeNavigate(f: () => void): () => void {
  beforeLeave.add(f)
  return () => {
    beforeLeave.delete(f)
  }
}

// fromHistory: the current route came from Back or forward (popstate), not
// from navigate() or a load.
let fromHistory = false

export function cameFromHistory(): boolean {
  return fromHistory
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => readRoute())
  useEffect(() => {
    fromHistory = false
    const update = () => {
      fromHistory = false
      setRoute(readRoute())
    }
    const pop = () => {
      fromHistory = true
      setRoute(readRoute())
    }
    window.addEventListener(EVENT, update)
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener(EVENT, update)
      window.removeEventListener('popstate', pop)
    }
  }, [])
  return route
}

export const FOCUS_SEARCH = 'strata:focus-search'

// openSearch (M34): the header's search icon, Ctrl/Cmd+K and "/". On the
// search screen it focuses and selects the box; elsewhere it opens /search
// (whose box focuses on mount).
export function openSearch(): void {
  if (readRoute().kind === 'search') window.dispatchEvent(new Event(FOCUS_SEARCH))
  else navigate(searchPath(''))
}
