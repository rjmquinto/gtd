import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'
// Opt out of Testing Library's automatic per-test cleanup so this file can order
// it explicitly: flush late React work INSIDE act(), THEN unmount, THEN check for
// act warnings. With auto-cleanup the unmount races the flush.
import '@testing-library/react/dont-cleanup-after-each'
import { act, cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, vi } from 'vitest'
import { resetDatabase } from '../db/schema'
import { __resetClockForTests, initClock } from '../db/meta'
import { __resetSyncStateForTests } from '../sync/loop'
import { __resetRenamesForTests } from '../ui/renamed'

// --- act() warning collector ----------------------------------------------
//
// React logs "An update to X inside a test was not wrapped in act(...)" through
// console.error. The suite fails on ANY such warning: it is a binary invariant
// (the count is timing-dependent and drifts run to run, so "no growth" cannot be
// enforced). See web/strata/DOX.md. The settle in afterEach below flushes the
// common cause — a useLiveQuery resolving after a test's last await.

const actWarnings: string[] = []
const realConsoleError = console.error.bind(console)

console.error = (...args: unknown[]): void => {
  const msg = args
    .map((a) => (typeof a === 'string' ? a : String(a)))
    .join(' ')
  if (/not wrapped in act/.test(msg)) actWarnings.push(msg)
  realConsoleError(...(args as Parameters<typeof console.error>))
}

function flushActWarnings(when: string): void {
  if (actWarnings.length === 0) return
  const seen = actWarnings.splice(0)
  throw new Error(
    `${seen.length} React "not wrapped in act(...)" warning(s) ${when}:\n` +
      seen.map((m) => `  - ${m}`).join('\n'),
  )
}

// __actWarningsForTests exposes the collector to the hygiene test (§10.8).
export function __actWarningsForTests(): string[] {
  return actWarnings
}

// Every test starts from an empty mirror and a fresh, initialised clock. The
// ensureClock memo is cleared too, so a test can exercise the lazy-init path.
beforeEach(async () => {
  __resetSyncStateForTests()
  __resetRenamesForTests()
  __resetClockForTests()
  await resetDatabase()
  await initClock()
})

afterEach(async () => {
  vi.useRealTimers()
  // Flush any late useLiveQuery / Dexie-completion update inside act() while the
  // tree is still mounted, then unmount, then check. Skipped when nothing was
  // rendered so pure-logic tests pay nothing.
  if (typeof document !== 'undefined' && document.body.childElementCount > 0) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
  }
  cleanup()
  vi.unstubAllGlobals()
  flushActWarnings('after this test')
})

afterAll(() => {
  flushActWarnings('after the last test in this file')
})
