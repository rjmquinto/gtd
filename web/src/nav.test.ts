import { beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { navigate, useRoute } from './nav'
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
})
