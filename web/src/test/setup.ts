import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { resetDatabase } from '../db/schema'
import { initClock } from '../db/meta'
import { __resetSyncStateForTests } from '../sync/loop'

// Every test starts from an empty mirror and a fresh, initialised clock.
beforeEach(async () => {
  __resetSyncStateForTests()
  await resetDatabase()
  await initClock()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
