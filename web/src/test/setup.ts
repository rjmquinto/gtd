import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { resetDatabase } from '../db/schema'
import { __resetClockForTests, initClock } from '../db/meta'
import { __resetSyncStateForTests } from '../sync/loop'

// Every test starts from an empty mirror and a fresh, initialised clock. The
// ensureClock memo is cleared too, so a test can exercise the lazy-init path.
beforeEach(async () => {
  __resetSyncStateForTests()
  __resetClockForTests()
  await resetDatabase()
  await initClock()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
