import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useToday } from './useToday'

describe('ui/dates/useToday', () => {
  afterEach(() => vi.useRealTimers())

  it('useTodayReRendersAtLocalMidnight', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 11, 23, 59, 30)) // 30 s before local midnight

    const { result } = renderHook(() => useToday())
    expect(result.current).toBe('2026-03-11')

    // cross local midnight + the hook's 1 s guard
    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    expect(result.current).toBe('2026-03-12')
  })

  it('useTodayReRendersOnVisibilityChange', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 11, 12, 0, 0))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })

    const { result } = renderHook(() => useToday())
    expect(result.current).toBe('2026-03-11')

    // tab suspended across midnight; the timer may not have fired
    vi.setSystemTime(new Date(2026, 2, 13, 9, 0, 0))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(result.current).toBe('2026-03-13')
  })

  it('useTodayWritesNothing', () => {
    // The hook only reads the clock and bumps React state — a source check that
    // it does not reach into Dexie, the HLC or fetch.
    // (The behavioural guarantee is covered by the integration test
    // engageDeferredRowAppearsAfterMidnight in the screens pass.)
    expect(useToday.toString()).not.toMatch(/db\.|fetch\(|ensureClock|writeOp/)
  })
})
