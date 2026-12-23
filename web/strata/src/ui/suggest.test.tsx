import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useSuggestions } from './suggest'

// Tag names resolve only when the test says so, to hold the window in which
// useLiveQuery still has the previous kind's result (review round 1, PR #56).
let releaseTags: (names: string[]) => void = () => {}
vi.mock('../db/queries', async (actual) => ({
  ...(await actual<typeof import('../db/queries')>()),
  linkTitles: async () => ['Deep Learning'],
  tagCounts: () =>
    new Promise((r) => (releaseTags = (names: string[]) => r(names.map((name) => ({ key: name, name, count: 1 }))))),
}))

describe('useSuggestions', () => {
  it('a switch from [[ to # never offers the last kind\'s titles', async () => {
    const { result, rerender } = renderHook(({ q, kind }: { q: string; kind: 'link' | 'tag' }) => useSuggestions(q, kind), {
      initialProps: { q: 'Dee', kind: 'link' },
    })
    await waitFor(() => expect(result.current.map((s) => s.title)).toEqual(['Deep Learning', 'Dee']))
    rerender({ q: 'dee', kind: 'tag' })
    // Until the tags arrive: nothing, never the page titles.
    expect(result.current).toEqual([])
    await new Promise((r) => setTimeout(r, 50))
    expect(result.current).toEqual([])
    await act(async () => releaseTags(['deep-work']))
    await waitFor(() =>
      expect(result.current).toEqual([
        { title: 'deep-work', isNew: false },
        { title: 'dee', isNew: true },
      ]),
    )
    // And back: no tags offered inside [[.
    rerender({ q: 'dee', kind: 'link' })
    expect(result.current.map((s) => s.title)).not.toContain('deep-work')
    await waitFor(() => expect(result.current.map((s) => s.title)).toEqual(['Deep Learning', 'dee']))
  })
})
