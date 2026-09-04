// navigator.storage.persist() is asked exactly once, on first load, guarded by
// meta.persist_requested. The result goes in meta.persist_granted
// (true | false | null). Denial or a missing Storage API is a warning, never a
// blocker — capture must always work.

import { getMeta, setMeta } from '../db/meta'

export async function requestPersistence(): Promise<void> {
  if (await getMeta('persist_requested')) return
  await setMeta('persist_requested', true)

  const storage =
    typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!storage || typeof storage.persist !== 'function') {
    await setMeta('persist_granted', null)
    console.warn('storage: persistence API unavailable; continuing unprotected')
    return
  }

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
