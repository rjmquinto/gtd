import { describe, expect, it, vi } from 'vitest'
import { applyLocal, saveBlock, setBlockText } from './mutate'
import { matchTags, MAX_PAGE_RESULTS, MAX_RESULTS, MAX_TAG_MATCHES, search, tagCounts, withTextTags, type TagCount } from './queries'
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
    expect(await search('  "" ')).toEqual({ q: '  "" ', tags: [], title: '', pages: [], groups: [], marks: {}, total: 0, pageTotal: 0, exact: false })
  })

  it('the offered title drops quotes and a surrounding [[ ]], not a #; a daily friendly name is exact', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [DAY, '2026-11-24'],
      ],
      [],
    )
    expect(await search('"Deep  Learning"')).toMatchObject({ title: 'Deep Learning', exact: true })
    // A tag is no page (M39): a leading # stays, and names no page.
    expect(await search('#zebra')).toMatchObject({ title: '#zebra', exact: false })
    expect(await search('#deep learning')).toMatchObject({ title: '#deep learning', exact: false, pages: [] })
    expect(await search('tuesday, 24 november 2026')).toMatchObject({ exact: true })
    expect(await search('[[deep learning]]')).toMatchObject({ title: 'deep learning', exact: true })
    expect(await search('#[[Deep Learning]]')).toMatchObject({ title: '#[[Deep Learning]]', exact: false })
    expect(await search('[[Zebra]]')).toMatchObject({ title: 'Zebra', exact: false })
    // Only the quotes at the ends go: an inner one stays in the title.
    expect(await search('foo"bar')).toMatchObject({ title: 'foo"bar' })
    expect(await search('"foo bar"')).toMatchObject({ title: 'foo bar' })
    // A page the query names is listed even when its raw terms miss the title.
    expect((await search('[[Deep Learning]]')).pages.map((p) => p.title)).toEqual(['Deep Learning'])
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

describe('tags (M39)', () => {
  it('tagCounts puts #inbox first even unused, then the most used, ties A–Z, named as last typed', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [DAY, '2026-11-24'],
      ],
      [
        ['a', DAY, '#Work and #zeta'],
        ['b', DAY, '#work #[[Read  Later]]'],
        ['c', DL, '#alpha #WORK #alpha'],
        ['gone', DAY, '#gone'],
        ['off', 'daily-2026-11-30', '#orphan'], // on a never-written page
      ],
    )
    await applyLocal([{ kind: 'block', id: 'gone', tombstone: true }])
    await touch('b')
    expect(await tagCounts()).toEqual([
      { key: 'inbox', name: 'inbox', count: 0 },
      { key: 'work', name: 'work', count: 3 }, // b is the newest edit
      { key: 'alpha', name: 'alpha', count: 1 },
      { key: 'read later', name: 'Read Later', count: 1 },
      { key: 'zeta', name: 'zeta', count: 1 },
    ])
    await seed([], [['i', DAY, '#Inbox · captured'], ['j', DAY, '#inbox']])
    const counts = await tagCounts()
    expect(counts[0]).toEqual({ key: 'inbox', name: 'inbox', count: 2 })
    expect(counts.map((t) => t.name)).toEqual(['inbox', 'work', 'alpha', 'Read Later', 'zeta'])
    // Skipping the block being edited, then counting its editor text instead.
    const skipped = await tagCounts('c')
    expect(skipped.find((t) => t.key === 'alpha')).toBeUndefined()
    expect(skipped.find((t) => t.key === 'work')!.count).toBe(2)
    expect(withTextTags(skipped, '#Alpha #new #work #work').map((t) => [t.name, t.count])).toEqual([
      ['inbox', 2],
      ['work', 3],
      ['Alpha', 1],
      ['new', 1],
      ['Read Later', 1],
      ['zeta', 1],
    ])
  })

  it('a tag filter keeps blocks carrying every picked tag, by their own text, and lists no pages', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [DAY, '2026-11-24'],
      ],
      [
        ['a', DAY, '#inbox read the paper'],
        ['a1', DAY, 'a child, no tag', 'a'],
        ['b', DAY, '#inbox #[[Deep Work]] plan'],
        ['b1', DAY, 'nested #inbox #deep-work', 'b'],
        ['c', DL, '#deep-work only'],
        ['gone', DAY, '#inbox #[[deep  work]] deleted'],
      ],
    )
    await applyLocal([{ kind: 'block', id: 'gone', tombstone: true }])
    const one = await search('', ['Inbox'])
    expect(one).toMatchObject({ tags: ['Inbox'], pages: [], pageTotal: 0, total: 3 })
    // A block's children show under it; a match nested in another is drawn
    // within it, and counted.
    expect(one.groups.map((g) => g.entries.map((e) => e.block.id))).toEqual([['a', 'b']])
    expect(one.groups[0].entries[0].children.map((n) => n.block.id)).toEqual(['a1'])
    expect(one.groups[0].hits).toBe(3)
    // AND: both tags, case and spacing ignored; #deep-work is another tag.
    const both = await search('', ['inbox', 'deep work'])
    expect(both.total).toBe(1)
    expect(both.groups.flatMap((g) => g.entries.map((e) => e.block.id))).toEqual(['b'])
    // Tags plus words: both must match, and the words are marked.
    const words = await search('paper', ['inbox'])
    expect(words.total).toBe(1)
    expect(words.marks).toEqual({ a: [[16, 21]] })
    expect(await search('plan', ['inbox'])).toMatchObject({ total: 1, pages: [] })
    expect((await search('zebra', ['inbox'])).total).toBe(0)
    // A page whose title matches is not listed while a tag is picked.
    expect((await search('deep learning', [])).pages.map((p) => p.title)).toEqual(['Deep Learning'])
    expect((await search('deep learning', ['deep-work'])).pages).toEqual([])
  })

  it('a tag filter goes by the text, so stale tags left by older code never disagree with the counts', async () => {
    await seed([[DAY, '2026-11-24']], [['a', DAY, '#inbox one'], ['b', DAY, 'no tag now']])
    // Written raw, past derive(): b's index still says #inbox.
    await db.blocks.update('b', { tags: ['inbox'] })
    expect((await search('', ['inbox'])).groups.flatMap((g) => g.entries.map((e) => e.block.id))).toEqual(['a'])
    expect((await tagCounts())[0]).toEqual({ key: 'inbox', name: 'inbox', count: 1 })
  })

  it('a tag filter leaves out blocks on a deleted page', async () => {
    await seed([[DL, 'Deep Learning']], [['a', DL, '#inbox x']])
    await applyLocal([{ kind: 'page', id: DL, tombstone: true }])
    expect((await search('', ['inbox'])).total).toBe(0)
    expect(await tagCounts()).toEqual([{ key: 'inbox', name: 'inbox', count: 0 }])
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


describe('matchTags (M41)', () => {
  // In orderTags order: #inbox, then by count.
  const tags: TagCount[] = [
    { key: 'inbox', name: 'inbox', count: 0 },
    { key: 'superhero', name: 'superhero', count: 9 },
    { key: 'errands', name: 'Errands', count: 5 },
    { key: 'hero', name: 'hero', count: 3 },
    { key: 'café', name: 'Café', count: 2 },
    { key: 'her', name: 'her', count: 1 },
    { key: 'big project', name: 'Big Project', count: 1 },
    { key: 'project/x', name: 'project/x', count: 1 },
  ]
  const keys = (m: { tags: TagCount[] }) => m.tags.map((t) => t.key)

  it('name mode: exact, then prefix, then substring, ties in the order given', () => {
    expect(keys(matchTags(tags, 'her', [], 'name'))).toEqual(['her', 'hero', 'superhero'])
    expect(keys(matchTags(tags, 'er', [], 'name'))).toEqual(['errands', 'superhero', 'hero', 'her'])
  })

  it('folds case and accents, both ways, and marks the match in the name', () => {
    expect(keys(matchTags(tags, 'CAFE', [], 'name'))).toEqual(['café'])
    expect(keys(matchTags(tags, 'errAnds', [], 'name'))).toEqual(['errands'])
    const m = matchTags([{ key: 'café', name: 'Café', count: 1 }], 'fe', [], 'name')
    expect(m.tags[0].marks).toEqual([[2, 4]])
    expect(keys(matchTags([{ key: 'cafe', name: 'cafe', count: 1 }], 'café', [], 'name'))).toEqual(['cafe'])
  })

  it('an empty name lists every tag, #inbox first, picked ones left out', () => {
    expect(keys(matchTags(tags, '', ['hero'], 'name'))).toEqual(['inbox', 'superhero', 'errands', 'café', 'her', 'big project', 'project/x'])
    expect(keys(matchTags(tags, 'her', ['her'], 'name'))).toEqual(['hero', 'superhero'])
  })

  it('a multi-word name, as typed after #[[', () => {
    expect(keys(matchTags(tags, 'big p', [], 'name'))).toEqual(['big project'])
    expect(keys(matchTags(tags, 'Big  Project', [], 'name'))).toEqual(['big project'])
  })

  it('at most MAX_TAG_MATCHES, with the total', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ key: `t${i}`, name: `t${i}`, count: 1 }))
    const m = matchTags(many, 't', [], 'name')
    expect(m.tags).toHaveLength(MAX_TAG_MATCHES)
    expect(m.total).toBe(12)
    expect(keys(m)).toEqual(many.slice(0, 8).map((t) => t.key))
  })

  it('words mode: every word must start a word of the name', () => {
    expect(keys(matchTags(tags, 'proj', [], 'words'))).toEqual(['project/x', 'big project'])
    expect(keys(matchTags(tags, 'project big', [], 'words'))).toEqual(['big project'])
    // "ero" starts no word of "hero" or "superhero".
    expect(keys(matchTags(tags, 'ero', [], 'words'))).toEqual([])
    expect(keys(matchTags(tags, 'x', [], 'words'))).toEqual(['project/x'])
    // A #… term needs a # in the name: none has one.
    expect(keys(matchTags(tags, '#hero', [], 'words'))).toEqual([])
    expect(matchTags(tags, '  ', [], 'words')).toEqual({ tags: [], total: 0 })
    expect(matchTags(tags, 'hero', [], 'words').tags[0].marks).toEqual([[0, 4]])
    expect(keys(matchTags(tags, 'her', ['her'], 'words'))).toEqual(['hero'])
  })
})
