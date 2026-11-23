// Hand-written service-worker registration. We do not use `virtual:pwa-register`
// (vitest would have to resolve it) or workbox-window.
//
//   - registers /sw.js at most once per page, with updateViaCache: 'none' so a
//     stale SW cannot pin itself through the browser HTTP cache;
//   - on a visible tab, calls registration.update() at most once per hour, so a
//     new deploy reaches a long-lived installed client without a cold start;
//   - NEVER reloads on controllerchange. A reload mid-typing loses the thought;
//     the new SW takes over silently on the next launch.

const HOUR_MS = 60 * 60 * 1000

let registered = false
let lastUpdate = Number.NEGATIVE_INFINITY
let visibilityListener: (() => void) | null = null

export async function registerServiceWorker(
  nav: Navigator | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): Promise<ServiceWorkerRegistration | null> {
  if (registered) return null
  if (import.meta.env.DEV) return null
  if (!nav || !('serviceWorker' in nav)) return null
  registered = true

  try {
    const registration = await nav.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    })
    const doc = typeof document !== 'undefined' ? document : undefined
    if (doc) {
      visibilityListener = () => {
        if (doc.visibilityState !== 'visible') return
        const now = Date.now()
        if (now - lastUpdate < HOUR_MS) return
        lastUpdate = now
        void registration.update()
      }
      doc.addEventListener('visibilitychange', visibilityListener)
    }
    return registration
  } catch (err) {
    console.warn('sw: registration failed; continuing without it', err)
    return null
  }
}

export function __resetRegisterStateForTests(): void {
  registered = false
  lastUpdate = Number.NEGATIVE_INFINITY
  if (visibilityListener && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityListener)
  }
  visibilityListener = null
}
