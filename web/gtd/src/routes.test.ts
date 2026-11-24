import { describe, expect, it, vi } from 'vitest'
import {
  engageItemPath,
  engageProjectPath,
  engageSearch,
  parseEngageFilters,
  readRoute,
  sharedItemFields,
  type EngageFilters,
  type SharePayload,
} from './routes'

function loc(url: string): { pathname: string; search: string } {
  const u = new URL(url, 'http://x')
  return { pathname: u.pathname, search: u.search }
}

function payload(over: Partial<SharePayload> = {}): SharePayload {
  return { title: '', text: '', url: '', ...over }
}

describe('readRoute', () => {
  it('TestRouteAppForRoot', () => {
    expect(readRoute(loc('/'))).toEqual({ kind: 'app' })
  })

  it('TestRouteCaptureForCapturePath', () => {
    expect(readRoute(loc('/capture'))).toEqual({ kind: 'capture' })
    expect(readRoute(loc('/capture?focus=1'))).toEqual({ kind: 'capture' })
  })

  it('TestRouteShareWithParams', () => {
    expect(
      readRoute(loc('/share?title=T&text=X&url=https%3A%2F%2Fe.com')),
    ).toEqual({
      kind: 'share',
      payload: { title: 'T', text: 'X', url: 'https://e.com' },
    })
  })

  it('TestRouteShareWithNoParamsFallsBackToCapture', () => {
    expect(readRoute(loc('/share'))).toEqual({ kind: 'capture' })
    expect(readRoute(loc('/share?title=&text=&url='))).toEqual({ kind: 'capture' })
    expect(readRoute(loc('/share?text=%20%20'))).toEqual({ kind: 'capture' })
  })

  it('TestRouteUnknownPathIsApp', () => {
    expect(readRoute(loc('/whatever/deep'))).toEqual({ kind: 'app' })
  })

  it('readRouteTable', () => {
    const defaultFilters: EngageFilters = { list: 'scheduled', contextIds: [], untagged: false }
    const cases: [string, unknown][] = [
      ['/', { kind: 'app' }],
      ['/capture', { kind: 'capture' }],
      ['/share?title=T&text=X&url=https%3A%2F%2Fe.com', { kind: 'share', payload: { title: 'T', text: 'X', url: 'https://e.com' } }],
      ['/share', { kind: 'capture' }],
      ['/inbox', { kind: 'inbox' }],
      ['/clarify', { kind: 'clarify' }],
      ['/engage', { kind: 'engage', filters: defaultFilters }],
      ['/engage?list=waiting&ctx=a,b', { kind: 'engage', filters: { list: 'waiting', contextIds: ['a', 'b'], untagged: false } }],
      ['/projects', { kind: 'projects' }],
      ['/projects/', { kind: 'projects' }],
      ['/projects/0189-abc', { kind: 'project', id: '0189-abc' }],
      ['/nonsense', { kind: 'app' }],
    ]
    for (const [url, want] of cases) {
      expect(readRoute(loc(url)), url).toEqual(want)
    }
  })

  it('readRouteIsPure', () => {
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    const r1 = readRoute(loc('/engage?list=someday&ctx=x,y'))
    const r2 = readRoute(loc('/engage?list=someday&ctx=x,y'))
    expect(r1).toEqual(r2)
    expect(r1).toEqual({ kind: 'engage', filters: { list: 'someday', contextIds: ['x', 'y'], untagged: false } })
    expect(push).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    push.mockRestore()
    replace.mockRestore()
  })
})

describe('parseEngageFilters / engageSearch', () => {
  it('parseEngageFiltersDefaults', () => {
    const f = parseEngageFilters('')
    expect(f).toEqual({ list: 'scheduled', contextIds: [], untagged: false })
    expect(Object.keys(f).sort()).toEqual(['contextIds', 'list', 'untagged'])
  })

  it('parseEngageFiltersRejectsGarbage', () => {
    expect(parseEngageFilters('?list=zzz&ctx=')).toEqual({ list: 'scheduled', contextIds: [], untagged: false })
    // legacy time/energy params are silently ignored, never an error
    expect(() => parseEngageFilters('?time=15&energy=low&est=1')).not.toThrow()
    expect(parseEngageFilters('?time=15&energy=low&est=1')).toEqual({ list: 'scheduled', contextIds: [], untagged: false })
  })

  it('engageSearchRoundTrips', () => {
    const fixtures: EngageFilters[] = [
      { list: 'next', contextIds: [], untagged: false },
      { list: 'waiting', contextIds: ['a'], untagged: false },
      { list: 'someday', contextIds: ['a', 'b', 'c'], untagged: false },
      { list: 'next', contextIds: ['0189-abc', '0189-def'], untagged: false },
      { list: 'waiting', contextIds: [], untagged: false },
    ]
    for (const f of fixtures) {
      expect(parseEngageFilters(engageSearch(f))).toEqual(f)
    }
  })

  it('parseEngageFiltersAcceptsScheduled', () => {
    expect(parseEngageFilters('?list=scheduled').list).toBe('scheduled')
    // unknown / empty / legacy still fall back to the default, never throwing
    expect(parseEngageFilters('?list=zzz').list).toBe('scheduled')
    expect(parseEngageFilters('?list=').list).toBe('scheduled')
    expect(() => parseEngageFilters('?time=15&energy=low')).not.toThrow()
    expect(parseEngageFilters('?time=15&energy=low').list).toBe('scheduled')
  })

  it('engageSearchRoundTripsIncludingScheduled', () => {
    const fixtures: EngageFilters[] = [
      { list: 'scheduled', contextIds: [], untagged: false },
      { list: 'scheduled', contextIds: ['x'], untagged: false },
      { list: 'next', contextIds: [], untagged: false },
      { list: 'waiting', contextIds: ['a', 'b'], untagged: false },
      { list: 'someday', contextIds: [], untagged: false },
      { list: 'scheduled', contextIds: ['0189-abc', '0189-def'], untagged: false },
    ]
    for (const f of fixtures) {
      expect(parseEngageFilters(engageSearch(f))).toEqual(f)
    }
  })
})

// M13 — the "None" (untagged) filter's URL encoding: a separate parameter,
// never a sentinel inside ctx.
describe('parseEngageFilters / engageSearch — M13 untagged', () => {
  it('untaggedDefaultsToFalse', () => {
    expect(parseEngageFilters('').untagged).toBe(false)
    const listOnly = parseEngageFilters('?list=next')
    expect(listOnly).toEqual({ list: 'next', contextIds: [], untagged: false })
    const ctxOnly = parseEngageFilters('?ctx=a,b')
    expect(ctxOnly).toEqual({ list: 'scheduled', contextIds: ['a', 'b'], untagged: false })
  })

  it('untaggedRoundTripsThroughTheUrl', () => {
    const lists: EngageFilters['list'][] = ['scheduled', 'next', 'waiting', 'someday']
    const ctxVariants: string[][] = [[], ['a'], ['a', 'b']]
    for (const list of lists) {
      for (const contextIds of ctxVariants) {
        for (const untagged of [true, false]) {
          const f: EngageFilters = { list, contextIds, untagged }
          expect(parseEngageFilters(engageSearch(f))).toEqual(f)
        }
      }
    }
  })

  it('onlyTheCanonicalOneMeansUntagged', () => {
    expect(parseEngageFilters('?untagged=1').untagged).toBe(true)
    expect(parseEngageFilters('?untagged=0').untagged).toBe(false)
    expect(parseEngageFilters('?untagged=true').untagged).toBe(false)
    expect(parseEngageFilters('?untagged=yes').untagged).toBe(false)
    expect(parseEngageFilters('?untagged=').untagged).toBe(false)
    expect(parseEngageFilters('?untagged=1,1').untagged).toBe(false)
    expect(parseEngageFilters('').untagged).toBe(false)
  })

  it('engageSearchOmitsUntaggedWhenOff', () => {
    const search = engageSearch({ list: 'next', contextIds: ['home'], untagged: false })
    expect(search).toBe('?list=next&ctx=home')
  })
})

describe('sharedItemFields', () => {
  it('TestShareChromeLinkTitleAndUrl', () => {
    const f = sharedItemFields(
      payload({ title: 'Example Domain', text: 'Example Domain', url: 'https://example.com/a' }),
    )!
    expect(f.title).toBe('Example Domain')
    expect(f.note).toContain('https://example.com/a')
  })

  it('TestShareUrlInsideTextOnly', () => {
    const f = sharedItemFields(payload({ text: 'Cool video\nhttps://youtu.be/abc' }))!
    expect(f.title).toBe('Cool video')
    expect(f.note).toContain('https://youtu.be/abc')
    expect(f.title).not.toContain('http')
  })

  it('TestSharePlainTextNoUrl', () => {
    const f = sharedItemFields(payload({ text: 'buy milk' }))!
    expect(f.title).toBe('buy milk')
    expect(f.note).toBe('')
  })

  it('TestShareUrlOnly', () => {
    const f = sharedItemFields(payload({ url: 'https://example.com/x' }))!
    expect(f.title).toBe('https://example.com/x')
    expect(f.note).toContain('https://example.com/x')
  })

  it('TestShareTitleTruncatedTo500Runes', () => {
    const text = 'a'.repeat(1200)
    const f = sharedItemFields(payload({ text }))!
    expect(Array.from(f.title).length).toBe(500)
    expect(f.note).toContain(text)
  })

  it('TestShareTitleCountsRunesNotBytes', () => {
    const text = '\u{1F600}'.repeat(600)
    const f = sharedItemFields(payload({ text }))!
    expect(Array.from(f.title).length).toBe(500)
    const roundTripped = new TextDecoder().decode(new TextEncoder().encode(f.title))
    expect(roundTripped).toBe(f.title) // no lone surrogate survived the cut
    // M9: the shared ellipsize implementation ends a truncated title with
    // U+2026, not the last kept scalar. Intentional; do not revert.
    expect(f.title.endsWith('\u2026')).toBe(true)
  })

  it('TestShareNoteTruncatedTo100kRunes', () => {
    const text = 'b'.repeat(120_000)
    const f = sharedItemFields(payload({ text }))!
    expect(Array.from(f.note).length).toBe(100_000)
  })

  it('shareRejectsATitleBlankByTheCanonicalRule', () => {
    expect(sharedItemFields(payload({ title: '\u0085', text: '', url: '' }))).toBeNull()
  })

  it('shareStillWritesWhenOnlyAUrlIsPresent', () => {
    const f = sharedItemFields(payload({ url: 'https://example.com/z' }))!
    expect(f).not.toBeNull()
    expect(f.title).toContain('https://example.com/z')
    expect(f.note).toContain('https://example.com/z')
  })

  it('shareUsesTheSharedTruncateImplementation', async () => {
    const src = (await import('./routes.ts?raw')).default
    expect(src).not.toContain('truncateScalars')
    expect(src).not.toContain('Array.from')
    expect(src).toContain("from './domain/validate'")
  })

  it('shareTitleCollapseStillRuns', () => {
    const f = sharedItemFields(payload({ text: 'line one\nline two' }))!
    expect(f.title).toBe('line one line two')
  })

  it('TestShareCollapsesNewlinesInTitle', () => {
    const f = sharedItemFields(payload({ text: 'line one\nline two' }))!
    expect(f.title).toBe('line one line two')
    expect(f.note).toContain('\n')
  })

  it('TestShareAllBlankReturnsNull', () => {
    expect(sharedItemFields(payload())).toBeNull()
    expect(sharedItemFields(payload({ title: '  ', text: '\n', url: ' ' }))).toBeNull()
  })

  it('TestShareNoteAlwaysCarriesTheUrl', () => {
    const fixtures: SharePayload[] = [
      payload({ title: 'Example Domain', text: 'Example Domain', url: 'https://example.com/a' }),
      payload({ text: 'Cool video\nhttps://youtu.be/abc' }),
      payload({ url: 'https://example.com/x' }),
      payload({ title: 'T', text: 'read this https://news.example/story now', url: '' }),
    ]
    for (const fx of fixtures) {
      const f = sharedItemFields(fx)!
      const expected = fx.url.trim() || fx.text.match(/https?:\/\/\S+/)![0]
      expect(f.note).toContain(expected)
    }
  })
})

describe('M18 — the task editor route', () => {
  it('parsesEngageItemRoute', () => {
    const loc = (pathname: string, search = '') => ({ pathname, search })
    expect(readRoute(loc('/engage/item/abc', '?list=waiting&ctx=a'))).toEqual({
      kind: 'engageItem',
      id: 'abc',
      filters: { list: 'waiting', contextIds: ['a'], untagged: false },
    })
    // No id: the list itself, not an editor for "".
    expect(readRoute(loc('/engage/item/', '?list=next'))).toEqual({
      kind: 'engage',
      filters: { list: 'next', contextIds: [], untagged: false },
    })
  })

  it('engageItemPathRoundTrips', () => {
    const filters = { list: 'someday' as const, contextIds: ['x', 'y'], untagged: true }
    const path = engageItemPath('0190-ab', filters)
    const [pathname, search] = path.split('?')
    expect(readRoute({ pathname, search: '?' + search })).toEqual({
      kind: 'engageItem',
      id: '0190-ab',
      filters,
    })
  })
})

describe('M21 — the make-it-a-project route', () => {
  it('engageProjectRouteParsesIdAndFiltersNotAsItem', () => {
    expect(readRoute(loc('/engage/project/abc?list=waiting&ctx=a'))).toEqual({
      kind: 'engageToProject',
      id: 'abc',
      filters: { list: 'waiting', contextIds: ['a'], untagged: false },
    })
    // An item whose id is literally "project" still opens the editor.
    expect(readRoute(loc('/engage/item/project?list=next')).kind).toBe('engageItem')
    // No id: the list itself.
    expect(readRoute(loc('/engage/project/?list=next'))).toEqual({
      kind: 'engage',
      filters: { list: 'next', contextIds: [], untagged: false },
    })
  })

  it('engageProjectPathRoundTrips', () => {
    const filters = { list: 'scheduled' as const, contextIds: ['x'], untagged: true }
    const path = engageProjectPath('0190-ab', filters)
    const [pathname, search] = path.split('?')
    expect(readRoute({ pathname, search: '?' + search })).toEqual({
      kind: 'engageToProject',
      id: '0190-ab',
      filters,
    })
  })
})
