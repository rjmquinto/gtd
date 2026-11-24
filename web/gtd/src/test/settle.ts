// Shared settle helpers for component tests.
//
// The suite fails on ANY React "not wrapped in act(...)" warning (see setup.ts
// and web/DOX.md). Almost every such warning here is a `useLiveQuery` resolving
// after a test's last `await`. settle() flushes that pending Dexie / liveQuery
// work inside act() so the update lands before the test returns.
//
// Hygiene rules (web/DOX.md) — a settle() in the wrong place hides a real race:
//   1. settle() runs AFTER the test's own assertions, or as the awaited form of
//      an action the test then asserts on. It is never the assertion.
//   2. It never replaces a findBy* — a claim about content stays a findBy/getBy.
//   3. It is never wrapped in try/catch, and never a long-timeout waitFor that
//      papers over a slow path.
//   4. It is never added to a test that is failing. Fix the test, don't settle it.

import { act, screen } from '@testing-library/react'

// settle flushes pending microtasks and timers (Dexie transactions, liveQuery
// re-runs, post-await setState in async handlers) inside act().
export async function settle(ms = 50): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

// settleApp waits until App's deferred children (SyncStatus, ItemList, Login)
// have rendered and their liveQueries have resolved, then flushes the tail.
export async function settleApp(
  opts: { hasItem?: boolean; signedOut?: boolean } = {},
): Promise<void> {
  const { hasItem = false, signedOut = true } = opts
  await screen.findByRole('button', { name: 'Sync now' })
  await screen.findByText(hasItem ? 'pending' : 'Nothing captured yet.')
  if (signedOut) await screen.findByLabelText('Password')
  await settle()
}
