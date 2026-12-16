import { describe, expect, it, vi } from 'vitest'
import { applyLocal, saveBlock, setBlockText } from './mutate'
import { MAX_PAGE_RESULTS, MAX_RESULTS, search } from './queries'
import { db } from './schema'
import { pageIdFor } from '../domain/links'

const DL = pageIdFor('Deep Learning')
const DAY = 'daily-2026-11-24'

type B = [string, string, string, (string | null)?] // id, page, text, parent

async function seed(pages: [string, string][], blocks: B[]) {
  await applyLocal([
    ...pages.map(([id, title]) => ({ kind: 'page' as const, id, set: { title } })),
    ...blocks.map(([id, page_id, text, parent], i) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id: parent ?? null, sort_key: 'V' + String(i).padStart(3, '0'), text, collapsed: 0 as const },
    })),
  ])
}

// touch re-saves blocks, one edit each, so they are newer than the rest in
// the order given.
async function touch(...ids: string[]) {
  for (const id of ids) await applyLocal([{ kind: 'block', id, set: { text: (await db.blocks.get(id))!.text } }])
}

describe('search', () => {
  it('an empty query finds nothing and reads nothing', async () => {
    await seed([[DL, 'Deep Learning']], [['a', DL, 'deep']])
    expect(await search('  "" ')).toEqual({ q: '  "" ', title: '', pages: [], groups: [], marks: {}, total: 0, pageTotal: 0, exact: false })
  })

  it('the offered title drops quotes and a leading #; a daily friendly name is exact', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [DAY, '2026-11-24'],
      ],
      [],
    )
    expect(await search('"Deep  Learning"')).toMatchObject({ title: 'Deep Learning', exact: true })
    expect(await search('#zebra')).toMatchObject({ title: 'zebra', exact: false })
    expect(await search('tuesday, 24 november 2026')).toMatchObject({ exact: true })
    expect(await search('[[deep learning]]')).toMatchObject({ title: 'deep learning', exact: true })
    expect(await search('#[[Deep Learning]]')).toMatchObject({ title: 'Deep Learning', exact: true })
    expect(await search('[[Zebra]]')).toMatchObject({ title: 'Zebra', exact: false })
    // Only the quotes at the ends go: an inner one stays in the title.
    expect(await search('foo"bar')).toMatchObject({ title: 'foo"bar' })
    expect(await search('"foo bar"')).toMatchObject({ title: 'foo bar' })
    // A page the query names is listed even when its raw terms miss the title.
    expect((await search('[[Deep Learning]]')).pages.map((p) => p.title)).toEqual(['Deep Learning'])
    expect((await search('#deep learning')).pages[0]).toMatchObject({ title: 'Deep Learning', titleMarks: [] })
  })

  it('pages: an exact title first, then the most recently edited', async () => {
    const deep = pageIdFor('Deep')
    const dn = pageIdFor('Deep Nets')
    await seed(
      [
        [deep, 'Deep'],
        [DL, 'Deep Learning'],
        [dn, 'Deep Nets'],
        [pageIdFor('Shallow'), 'Shallow'],
      ],
      [
        ['a', DL, 'x'],
        ['b', dn, 'y'],
      ],
    )
    await touch('a')
    const r = await search('DEEP')
    expect(r.pages.map((p) => p.title)).toEqual(['Deep', 'Deep Learning', 'Deep Nets'])
    expect(r.pages[1].titleMarks).toEqual([[0, 4]])
    expect(r.exact).toBe(true)
    expect((await search('deep l')).exact).toBe(false)
  })

  it('a daily page matches by its ISO date or its friendly name', async () => {
    await seed([[DAY, '2026-11-24']], [['a', DAY, 'x']])
    const byName = await search('tuesday nov')
    expect(byName.pages).toEqual([{ id: DAY, title: '2026-11-24', day: '2026-11-24', titleMarks: [], dayMarks: [[0, 7], [12, 15]] }])
    expect((await search('2026-11')).pages[0].titleMarks).toEqual([[0, 7]])
    expect((await search('wednesday')).pages).toEqual([])
  })

  it('blocks: grouped by page with breadcrumbs, the newest edited first; tombstones excluded', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [DAY, '2026-11-24'],
      ],
      [
        ['p', DL, 'Parent'],
        ['c', DL, 'child about #deep things', 'p'],
        ['d', DAY, 'read [[Deep Learning]]'],
        ['gone', DAY, 'deep but deleted'],
        ['other', DAY, 'nothing here'],
      ],
    )
    await applyLocal([{ kind: 'block', id: 'gone', tombstone: true }])
    await touch('d')
    const r = await search('deep')
    expect(r.total).toBe(2)
    expect(r.groups.map((g) => [g.pageId, g.entries.map((e) => e.block.id)])).toEqual([
      [DAY, ['d']],
      [DL, ['c']],
    ])
    expect(r.groups[1].entries[0].trail).toEqual([{ id: 'p', text: 'Parent' }])
    expect(r.groups[1].entries[0].children).toEqual([])
    expect(r.marks).toEqual({ d: [[7, 11]], c: [[13, 17]] })
  })

  it('a tombstoned page is not a result', async () => {
    await seed([[DL, 'Deep Learning']], [])
    await applyLocal([{ kind: 'page', id: DL, tombstone: true }])
    const r = await search('deep learning')
    expect(r.pages).toEqual([])
    expect(r.exact).toBe(false)
  })

  it(`caps blocks at ${MAX_RESULTS} (the newest) and pages at ${MAX_PAGE_RESULTS}, and counts them all`, async () => {
    const blocks: B[] = Array.from({ length: MAX_RESULTS + 5 }, (_, i) => [`b${i}`, DL, `deep ${i}`])
    const pages: [string, string][] = Array.from({ length: MAX_PAGE_RESULTS + 3 }, (_, i) => [`t-${i}`, `deep ${i}`])
    await seed([[DL, 'Deep Learning'], ...pages], blocks)
    await touch('b0')
    const r = await search('deep')
    expect(r.total).toBe(MAX_RESULTS + 5)
    expect(Object.keys(r.marks)).toHaveLength(MAX_RESULTS)
    expect(r.groups[0].entries.some((e) => e.block.id === 'b0')).toBe(true)
    expect(r.pages).toHaveLength(MAX_PAGE_RESULTS)
    expect(r.pageTotal).toBe(MAX_PAGE_RESULTS + 4)
    expect(r.pages[0].title).toBe('Deep Learning') // b0, the newest edit, is on it
  })
})

describe('saving typing (review round 4)', () => {
  it('setBlockText writes only into a live block and says so', async () => {
    await seed([[DL, 'Deep Learning']], [['a', DL, 'x']])
    expect(await setBlockText('a', 'y')).toBe(true)
    await applyLocal([{ kind: 'block', id: 'a', tombstone: true }])
    expect(await setBlockText('a', 'z')).toBe(false)
    expect((await db.blocks.get('a'))!).toMatchObject({ live: 0, text: 'y' })
  })

  it('saveBlock re-creates a block tombstoned between its read and the write', async () => {
    await seed([[DL, 'Deep Learning']], [['a', DL, 'x']])
    const stale = (await db.blocks.get('a'))!
    await applyLocal([{ kind: 'block', id: 'a', tombstone: true }])
    // saveBlock's read and setBlockText's read both still see the live row;
    // the check inside the write's transaction sees the tombstone.
    const get = db.blocks.get.bind(db.blocks)
    vi.spyOn(db.blocks, 'get')
      .mockImplementationOnce((async () => stale) as never)
      .mockImplementationOnce((async () => stale) as never)
      .mockImplementation(get as never)
    await saveBlock({ pageId: DL, rootId: null }, 'a', 'typed')
    expect((await db.blocks.get('a'))!).toMatchObject({ live: 1, text: 'typed' })
  })
})

