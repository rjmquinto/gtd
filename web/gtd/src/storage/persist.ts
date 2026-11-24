// navigator.storage.persist() decides whether the browser may evict this
// origin's IndexedDB under storage pressure. For an offline-first app that is
// data loss, not a cache miss: the outbox is the only copy of anything captured
// since the last sync.
//
// The rule is "ask once per display mode, but always report the truth".
//
// Why not simply once, ever: Chrome never prompts — it grants from heuristics
// (installed, bookmarked, engaged) and otherwise returns false silently. On the
// very first page load none of those hold, so the answer is `false`. Installing
// the PWA is exactly what flips the heuristic, and it necessarily happens after
// that first load. An app that asked once, in the browser, recorded a permanent
// `denied` and never learned the answer had changed — on the one device where
// eviction actually costs unsynced captures. Re-asking once the app is running
// installed is the whole fix.
//
// Why not ask on every launch: Firefox DOES prompt, and a prompt on every cold
// start is exactly the kind of nag this app refuses to put in front of capture.
// Display mode is the honest trigger — it changes precisely when the answer
// might.

import { getMeta, setMeta } from '../db/meta'
import type { MetaKey } from '../db/meta'

// True when running as an installed app rather than a browser tab.
function isInstalled(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches
    )
  } catch {
    return false
  }
}

function askedKey(installed: boolean): MetaKey {
  return installed ? 'persist_requested_installed' : 'persist_requested'
}

export async function requestPersistence(): Promise<void> {
  const storage =
    typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!storage || typeof storage.persist !== 'function') {
    await setMeta('persist_granted', null)
    console.warn('storage: persistence API unavailable; continuing unprotected')
    return
  }

  // persisted() is a read-only check and never prompts, so it is safe on every
  // launch. It is also what corrects a stale `false` recorded before install.
  if (typeof storage.persisted === 'function') {
    try {
      if (await storage.persisted()) {
        await setMeta('persist_granted', true)
        return
      }
    } catch {
      // Fall through and try to request; a broken persisted() is not fatal.
    }
  }

  const key = askedKey(isInstalled())
  if (await getMeta(key)) {
    // Already asked in this mode and still not persisted. Keep the displayed
    // state honest rather than leaving a stale value from another mode.
    await setMeta('persist_granted', false)
    return
  }
  await setMeta(key, true)

  try {
    const granted = await storage.persist()
    await setMeta('persist_granted', granted)
    if (!granted) {
      console.warn('storage: persistence denied; data may be evicted under pressure')
    }
  } catch (err) {
    await setMeta('persist_granted', null)
    console.warn('storage: persist() threw; continuing unprotected', err)
  }
}

export async function storageEstimate(): Promise<StorageEstimate | null> {
  const storage =
    typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!storage || typeof storage.estimate !== 'function') return null
  try {
    return await storage.estimate()
  } catch {
    return null
  }
}
