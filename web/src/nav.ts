// The only DOM-touching part of routing. `routes.ts` stays pure; everything that
// reads or writes window.history / window.location lives here.
//
// There is still no router library. navigate() does a pushState (or replaceState)
// and fires an internal event; useRoute() re-parses the location on that event
// and on the browser's own popstate (back/forward).

import { useCallback, useEffect, useRef, useState } from 'react'
import { readRoute, type Route } from './routes'

const NAV_EVENT = 'gtd:navigate'

// navigate changes the URL without a reload. `replace: true` swaps the current
// history entry instead of pushing a new one (used for filter changes on
// /engage, which should not each add a back-button step). `state` is stored on
// the entry (M18: the editor marks an entry it pushed from the list, so leaving
// can pop it instead of stacking a second list entry).
//
// While a leave guard is held (useLeaveGuard), navigate does NOT navigate: it
// hands the guard a `proceed` callback that releases the guard and performs
// this exact navigation.
export function navigate(
  path: string,
  opts?: { replace?: boolean; state?: unknown },
): void {
  const g = guard
  if (g) {
    g.onBlocked.current(() => {
      if (guard === g) guard = null
      go(path, opts)
    })
    return
  }
  go(path, opts)
}

function go(path: string, opts?: { replace?: boolean; state?: unknown }): void {
  const state = opts?.state ?? null
  if (opts?.replace) {
    window.history.replaceState(state, '', path)
  } else {
    window.history.pushState(state, '', path)
  }
  window.dispatchEvent(new Event(NAV_EVENT))
}

// --- the leave guard (M18) -------------------------------------------------
//
// One screen at a time may hold it — the task editor, while it has unsaved
// changes. It catches every way of leaving: navigate() (the tab bar, g-chords,
// any in-app link) and the browser's own back/forward (Android's back
// gesture). A popstate cannot be cancelled, so the guard UNDOES it: it pushes
// the guarded URL straight back before any route listener re-parses the
// location, then asks. Proceeding releases the guard and pops for real.

type Blocked = (proceed: () => void) => void

interface Guard {
  url: string
  state: unknown
  onBlocked: { current: Blocked }
}

let guard: Guard | null = null
// The popstate already intercepted. Every useRoute instance sees the same event;
// only the first may push the URL back.
let interceptedPop: Event | null = null

function interceptPop(e: Event): boolean {
  if (interceptedPop === e) return true
  const g = guard
  if (!g) return false
  interceptedPop = e
  window.history.pushState(g.state, '', g.url)
  g.onBlocked.current(() => {
    if (guard === g) guard = null
    window.history.back()
  })
  return true
}

// useLeaveGuard holds the guard while `active`. `onBlocked` is called with a
// `proceed` callback whenever something tries to leave. The returned
// `release` drops the guard synchronously — for a screen that is about to leave
// on its own terms (a successful save, a confirmed discard).
export function useLeaveGuard(active: boolean, onBlocked: Blocked): () => void {
  const ref = useRef(onBlocked)
  ref.current = onBlocked
  const mine = useRef<Guard | null>(null)

  useEffect(() => {
    if (!active) return
    const g: Guard = {
      url: window.location.pathname + window.location.search,
      state: window.history.state,
      onBlocked: ref,
    }
    guard = g
    mine.current = g
    const onUnload = (e: BeforeUnloadEvent) => {
      if (guard !== g) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      if (guard === g) guard = null
      mine.current = null
    }
  }, [active])

  return useCallback(() => {
    if (mine.current && guard === mine.current) guard = null
    mine.current = null
  }, [])
}

// useRoute tracks the current route. It takes the already-parsed initial route so
// nothing reads window.location during the first render.
export function useRoute(initial: Route): Route {
  const [route, setRoute] = useState<Route>(initial)
  useEffect(() => {
    const update = () => setRoute(readRoute(window.location))
    const onPop = (e: Event) => {
      if (interceptPop(e)) return
      update()
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener(NAV_EVENT, update)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener(NAV_EVENT, update)
    }
  }, [])
  return route
}
