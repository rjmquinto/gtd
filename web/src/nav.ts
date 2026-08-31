// The only DOM-touching part of routing. `routes.ts` stays pure; everything that
// reads or writes window.history / window.location lives here.
//
// There is still no router library. navigate() does a pushState (or replaceState)
// and fires an internal event; useRoute() re-parses the location on that event
// and on the browser's own popstate (back/forward).

import { useEffect, useState } from 'react'
import { readRoute, type Route } from './routes'

const NAV_EVENT = 'gtd:navigate'

// navigate changes the URL without a reload. `replace: true` swaps the current
// history entry instead of pushing a new one (used for filter changes on
// /engage, which should not each add a back-button step).
export function navigate(path: string, opts?: { replace?: boolean }): void {
  if (opts?.replace) {
    window.history.replaceState(null, '', path)
  } else {
    window.history.pushState(null, '', path)
  }
  window.dispatchEvent(new Event(NAV_EVENT))
}

// useRoute tracks the current route. It takes the already-parsed initial route so
// nothing reads window.location during the first render.
export function useRoute(initial: Route): Route {
  const [route, setRoute] = useState<Route>(initial)
  useEffect(() => {
    const update = () => setRoute(readRoute(window.location))
    window.addEventListener('popstate', update)
    window.addEventListener(NAV_EVENT, update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener(NAV_EVENT, update)
    }
  }, [])
  return route
}
