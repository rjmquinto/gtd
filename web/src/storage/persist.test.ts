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
