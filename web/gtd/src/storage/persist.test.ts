import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestPersistence } from './persist'
import { db } from '../db/schema'
import { getMeta } from '../db/meta'
import { captureItem } from '../db/mutate'

function stubStorage(storage: unknown): void {
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    get: () => storage,
  })
}

// Drive `(display-mode: standalone)` so a test can move between "browser tab"
// and "installed app" the way a real install does.
function stubDisplayMode(installed: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({
      matches: q.includes('standalone') ? installed : false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  )
}

afterEach(() => {
  if (Object.getOwnPropertyDescriptor(navigator, 'storage')) {
    delete (navigator as unknown as { storage?: unknown }).storage
  }
})

describe('E21 persist.test.ts / requested once on first load', () => {
  it('asks exactly once and records the grant', async () => {
    const persist = vi.fn().mockResolvedValue(true)
    stubStorage({ persist })

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(await getMeta('persist_granted')).toBe(true)
    expect(await getMeta('persist_requested')).toBe(true)

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)
  })
})

describe('E22 persist.test.ts / denial does not block', () => {
  it('records the denial, still initialises, and lets capture proceed', async () => {
    stubStorage({ persist: vi.fn().mockResolvedValue(false) })

    await requestPersistence()
    expect(await getMeta('persist_granted')).toBe(false)

    const id = await captureItem('still works')
    expect(await db.items.get(id)).toBeDefined()
  })
})

describe('E23 persist.test.ts / missing Storage API', () => {
  it('does not throw and records persist_granted = null', async () => {
    // navigator.storage is absent (jsdom default; nothing stubbed)
    await expect(requestPersistence()).resolves.toBeUndefined()
    expect(await getMeta('persist_granted')).toBe(null)
  })
})

describe('persist.test.ts / the answer is re-asked after install', () => {
  it('persistenceIsReAskedOnceTheAppIsInstalled', async () => {
    // The exact sequence a phone goes through. Chrome does not prompt: it
    // grants from heuristics that a browser tab on its first visit fails and an
    // installed app passes. Asking only once, in the browser, recorded a
    // permanent `denied` on the device where eviction actually costs captures.
    const persist = vi.fn().mockResolvedValue(false)
    const persisted = vi.fn().mockResolvedValue(false)
    stubStorage({ persist, persisted })
    stubDisplayMode(false)

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(await getMeta('persist_granted')).toBe(false)

    // Still a browser tab: do not nag. Firefox would prompt on every one.
    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)

    // The user installs the PWA. Same origin, same IndexedDB — so the old
    // `denied` is still on disk — but the browser's answer has changed.
    stubDisplayMode(true)
    persist.mockResolvedValue(true)

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(2)
    expect(await getMeta('persist_granted')).toBe(true)
    expect(await getMeta('persist_requested_installed')).toBe(true)
  })

  it('persistenceIsAskedAtMostOncePerDisplayMode', async () => {
    // Bounded: two modes, two asks, ever. A Firefox user sees at most one
    // prompt as a tab and one as an installed app, never one per launch.
    const persist = vi.fn().mockResolvedValue(false)
    stubStorage({ persist, persisted: vi.fn().mockResolvedValue(false) })

    stubDisplayMode(true)
    await requestPersistence()
    await requestPersistence()
    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)

    stubDisplayMode(false)
    await requestPersistence()
    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(2)
  })

  it('alreadyPersistedIsReportedWithoutAsking', async () => {
    // persisted() never prompts, so it runs on every launch. It is also what
    // corrects a stale `false` written before the grant happened elsewhere.
    const persist = vi.fn().mockResolvedValue(false)
    stubStorage({ persist, persisted: vi.fn().mockResolvedValue(true) })
    stubDisplayMode(false)

    await requestPersistence()
    expect(persist).not.toHaveBeenCalled()
    expect(await getMeta('persist_granted')).toBe(true)
    // No ask happened, so nothing was consumed: a later mode change is free.
    expect(await getMeta('persist_requested')).toBeUndefined()
  })

  it('displayStateStaysHonestWhenAlreadyAskedInThisMode', async () => {
    // Second launch as an installed app, still not persisted. The value on
    // screen must reflect this mode, not a leftover from the other one.
    const persist = vi.fn().mockResolvedValue(false)
    stubStorage({ persist, persisted: vi.fn().mockResolvedValue(false) })
    stubDisplayMode(true)

    await requestPersistence()
    expect(await getMeta('persist_granted')).toBe(false)

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(await getMeta('persist_granted')).toBe(false)
  })

  it('aThrowingPersistedFallsBackToAsking', async () => {
    const persist = vi.fn().mockResolvedValue(true)
    stubStorage({
      persist,
      persisted: vi.fn().mockRejectedValue(new Error('nope')),
    })
    stubDisplayMode(false)

    await requestPersistence()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(await getMeta('persist_granted')).toBe(true)
  })
})
