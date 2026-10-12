import { beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { navigate, useLeaveGuard, useRoute } from './nav'
import { readRoute } from './routes'

describe('nav', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('navigatePushesAndPops', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))
    expect(result.current).toEqual({ kind: 'app' })

    act(() => navigate('/engage'))
    await waitFor(() =>
      expect(result.current).toEqual({
        kind: 'engage',
        // no ?list means the default, Scheduled since 1.6.1
        filters: { list: 'scheduled', contextIds: [], untagged: false },
      }),
    )

    act(() => {
      window.history.back()
    })
    await waitFor(() => expect(result.current).toEqual({ kind: 'app' }))
  })

  it('navigateReplaceDoesNotGrowHistory', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))

    act(() => navigate('/inbox')) // one real push
    act(() => navigate('/engage', { replace: true }))
    act(() => navigate('/projects', { replace: true }))
    act(() => navigate('/more', { replace: true }))
    await waitFor(() => expect(result.current).toEqual({ kind: 'more' }))

    // history is now ['/', '/more'] — a single back returns to the origin
    act(() => {
      window.history.back()
    })
    await waitFor(() => expect(result.current).toEqual({ kind: 'app' }))
  })

  // --- M18: the leave guard ---------------------------------------------

  it('guardBlocksNavigate', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))
    const blocked: (() => void)[] = []
    renderHook(() => useLeaveGuard(true, (proceed) => blocked.push(proceed)))

    act(() => navigate('/inbox'))
    await waitFor(() => expect(blocked).toHaveLength(1))
    expect(window.location.pathname).toBe('/')
    expect(result.current).toEqual({ kind: 'app' })
  })

  it('proceedClearsGuardAndNavigates', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))
    const blocked: (() => void)[] = []
    renderHook(() => useLeaveGuard(true, (proceed) => blocked.push(proceed)))

    act(() => navigate('/inbox'))
    act(() => blocked[0]())
    await waitFor(() => expect(result.current).toEqual({ kind: 'inbox' }))
    // The guard is gone: the next navigation is not intercepted.
    act(() => navigate('/more'))
    await waitFor(() => expect(result.current).toEqual({ kind: 'more' }))
    expect(blocked).toHaveLength(1)
  })

  it('guardRestoresOnPopstate', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))
    act(() => navigate('/engage/item/x?list=next', { state: { fromList: true } }))
    await waitFor(() => expect(result.current.kind).toBe('engageItem'))

    const blocked: (() => void)[] = []
    renderHook(() => useLeaveGuard(true, (proceed) => blocked.push(proceed)))

    act(() => window.history.back())
    await waitFor(() => expect(blocked).toHaveLength(1))
    // The pop was undone before the route listener re-parsed the location.
    expect(window.location.pathname).toBe('/engage/item/x')
    expect(result.current.kind).toBe('engageItem')
    expect(window.history.state).toEqual({ fromList: true })

    act(() => blocked[0]())
    await waitFor(() => expect(result.current).toEqual({ kind: 'app' }))
  })

  it('inactiveGuardIsTransparent', async () => {
    const { result } = renderHook(() => useRoute(readRoute(window.location)))
    const blocked: (() => void)[] = []
    const guard = renderHook(
      ({ on }) => useLeaveGuard(on, (proceed) => blocked.push(proceed)),
      { initialProps: { on: false } },
    )
    act(() => navigate('/inbox'))
    await waitFor(() => expect(result.current).toEqual({ kind: 'inbox' }))

    // Held, then released by the returned callback: transparent again.
    guard.rerender({ on: true })
    act(() => guard.result.current())
    act(() => navigate('/more'))
    await waitFor(() => expect(result.current).toEqual({ kind: 'more' }))

    // Held, then unmounted: transparent again.
    guard.rerender({ on: true })
    guard.unmount()
    act(() => navigate('/projects'))
    await waitFor(() => expect(result.current).toEqual({ kind: 'projects' }))
    expect(blocked).toHaveLength(0)
  })
})
