import { describe, expect, it, vi } from 'vitest'
import { applyLocal, deletePage, PAGE_CHANGED, renamePage, saveBlock, undo } from './mutate'
import { allPages, linkedReferences, pageForTitle, pageList, type PageSummary } from './queries'
import { db } from './schema'
import { undoDepth } from './undo'
import { pageIdFor } from '../domain/links'

const DL = pageIdFor('Deep Learning')
const NN = pageIdFor('Neural Nets')

// seed writes pages ([id, title]) and blocks ([id, page, text, tombstoned?])
// in one edit, then clears nothing: tests count undo steps from here.
async function seed(pages: [string, string][], blocks: [string, string, string, boolean?][]) {
  await applyLocal([
    ...pages.map(([id, title]) => ({ kind: 'page' as const, id, set: { title } })),
    ...blocks.map(([id, page_id, text], i) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id: null, sort_key: 'VWXYZabcdef'[i], text, collapsed: 0 as const },
    })),
  ])
  const gone = blocks.filter((b) => b[3]).map((b) => ({ kind: 'block' as const, id: b[0], tombstone: true }))
  if (gone.length) await applyLocal(gone)
}

const text = async (id: string) => (await db.blocks.get(id))!.text
const pageOf = async (id: string) => (await db.blocks.get(id))!.page_id

describe('renamePage', () => {
  it('re-keys the page, moves every block and rewrites every link, as one undo step', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['own', DL, 'see also [[deep learning]] itself'],
        ['old', DL, 'deleted before', true],
        ['r1', 'daily-2026-11-24', 'read [[Deep Learning]] and [[Attention]]'],
        ['r2', 'daily-2026-11-24', 'tags #[[deep learning]] (#Deep-Learning) #deep'],
        ['r3', 'daily-2026-11-24', 'plain deep learning stays'],
      ],
    )
    await applyLocal([{ kind: 'page', id: 'tag', set: { title: 'ml' } }])
    await applyLocal([{ kind: 'block', id: 'r4', set: { page_id: 'daily-2026-11-24', parent_id: null, sort_key: 'k', text: '#ml rocks', collapsed: 0 } }])
    const depth = undoDepth()
    expect(await renamePage(DL, '  Neural   Nets ')).toBe('')
    expect(undoDepth()).toBe(depth + 1)

    expect(await db.pages.get(NN)).toMatchObject({ title: 'Neural Nets', live: 1 })
    expect(await db.pages.get(DL)).toMatchObject({ live: 0 })
    expect(await pageOf('own')).toBe(NN)
    expect(await pageOf('old')).toBe(NN) // tombstoned blocks move too
    expect((await db.blocks.get('old'))!.live).toBe(0)
    expect(await text('own')).toBe('see also [[Neural Nets]] itself')
    expect(await text('r1')).toBe('read [[Neural Nets]] and [[Attention]]')
    // Tags are no links (M39): a rename leaves them as typed.
    expect(await text('r2')).toBe('tags #[[deep learning]] (#Deep-Learning) #deep')
    expect(await text('r3')).toBe('plain deep learning stays')
    expect((await linkedReferences({ id: NN, title: 'Neural Nets' }, 'Neural Nets')).map((g) => g.pageId)).toEqual(['daily-2026-11-24'])

    // A page named like a tag keeps its tag: renaming the page "ml" leaves #ml.
    const stamped = (await db.blocks.get('r4'))!.updated_at
    expect(await renamePage('tag', 'Machine Learning')).toBe('')
    expect(await db.blocks.get('r4')).toMatchObject({ text: '#ml rocks', updated_at: stamped })
    await undo()

    await undo()
    expect(await db.pages.get(DL)).toMatchObject({ title: 'Deep Learning', live: 1 })
    expect(await db.pages.get(NN)).toMatchObject({ live: 0 })
    expect(await pageOf('own')).toBe(DL)
    expect(await pageOf('old')).toBe(DL)
    expect((await db.blocks.get('old'))!.live).toBe(0)
    expect(await text('own')).toBe('see also [[deep learning]] itself')
    expect(await text('r1')).toBe('read [[Deep Learning]] and [[Attention]]')
    expect(await text('r2')).toBe('tags #[[deep learning]] (#Deep-Learning) #deep')
    expect(undoDepth()).toBe(depth)
  })

  it('a title with the same key only changes the title', async () => {
    await seed([[DL, 'deep learning']], [['own', DL, 'x [[deep learning]]']])
    const outbox = await db.outbox.count()
    expect(await renamePage(DL, 'Deep  Learning')).toBe('')
    expect(await db.pages.get(DL)).toMatchObject({ title: 'Deep Learning', live: 1 })
    expect(await text('own')).toBe('x [[deep learning]]')
    expect(await db.outbox.count()).toBe(outbox) // the page's entry, updated in place
    await undo()
    expect((await db.pages.get(DL))!.title).toBe('deep learning')
  })

  it('revives a page tombstoned at the new id, leaving its old blocks tombstoned', async () => {
    await seed(
      [
        [NN, 'Neural Nets'],
        [DL, 'Deep Learning'],
      ],
      [
        ['gone', NN, 'from before', true],
        ['own', DL, 'kept'],
      ],
    )
    await applyLocal([{ kind: 'page', id: NN, tombstone: true }])
    expect(await renamePage(DL, 'Neural Nets')).toBe('')
    expect(await db.pages.get(NN)).toMatchObject({ title: 'Neural Nets', live: 1 })
    expect((await db.blocks.get('gone'))!.live).toBe(0)
    expect(await pageOf('own')).toBe(NN)
  })

  it('refuses, writing nothing', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [NN, 'Neural Nets'],
        ['legacy', 'Old Name'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [['r', 'daily-2026-11-24', 'see [[Deep Learning]]']],
    )
    const outbox = await db.outbox.count()
    const depth = undoDepth()
    const refused = async (id: string, title: string) => {
      const why = await renamePage(id, title)
      expect(why).not.toBe('')
      return why
    }
    expect(await refused(DL, 'neural  NETS')).toMatch(/already exists/)
    expect(await refused(DL, 'old name')).toMatch(/already exists/) // a key match at another id
    expect(await refused(DL, '2026-12-01')).toMatch(/Dates are daily notes/)
    expect(await refused('daily-2026-11-24', 'Tuesday')).toMatch(/daily note/)
    expect(await refused(pageIdFor('Nowhere'), 'Somewhere')).toMatch(/no notes yet/)
    expect(await refused(DL, '   ')).toMatch(/1 to 500/)
    expect(await refused(DL, 'x'.repeat(501))).toMatch(/1 to 500/)
    expect(await refused(DL, 'a [[b]] c')).toMatch(/\[\[/)
    expect(await refused(DL, 'tail]')).toMatch(/\[\[/)
    expect(await db.outbox.count()).toBe(outbox)
    expect(undoDepth()).toBe(depth)
    expect((await db.pages.get(DL))!.title).toBe('Deep Learning')
  })

  it('refuses when a rewritten block would pass the text bound, naming it', async () => {
    const long = '[[a]] '.repeat(3333) // 19998 characters; each link grows by 4
    await seed(
      [
        ['a-page', 'a'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [['r', 'daily-2026-11-24', long]],
    )
    expect(await renamePage('a-page', 'abcde')).toMatch(/block "\[\[a\]\] \[\[a\]\].*" longer than 20000/)
    expect(await text('r')).toBe(long)
    expect((await db.pages.get('a-page'))!.live).toBe(1)
  })

  it('re-checks the texts inside the write and refuses when one changed', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['own', DL, 'x'],
        ['r', 'daily-2026-11-24', 'see [[Deep Learning]]'],
      ],
    )
    // A pull lands between the read and the write.
    const real = db.blocks.where.bind(db.blocks)
    vi.spyOn(db.blocks, 'where').mockImplementation(((idx: string) => {
      const c = real(idx)
      if (idx !== 'refs') return c
      return {
        equals: (k: string) => ({
          toArray: async () => {
            const rows = await c.equals(k).toArray()
            await db.blocks.update('r', { text: 'see [[Deep Learning]], edited elsewhere' })
            return rows
          },
        }),
      }
    }) as never)
    try {
      expect(await renamePage(DL, 'Neural Nets')).toBe(PAGE_CHANGED)
    } finally {
      vi.restoreAllMocks()
    }
    expect(await text('r')).toBe('see [[Deep Learning]], edited elsewhere')
    expect(await pageOf('own')).toBe(DL)
    expect((await db.pages.get(DL))!.live).toBe(1)
    expect(await db.pages.get(NN)).toBeUndefined()
  })

  it('refuses when a block starts linking the old title mid-rename', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [['own', DL, 'x']],
    )
    // A pull lands between the read and the write, with a new link.
    const real = db.blocks.where.bind(db.blocks)
    let once = true
    vi.spyOn(db.blocks, 'where').mockImplementation(((idx: string) => {
      const c = real(idx)
      if (idx !== 'refs' || !once) return c
      once = false
      return {
        equals: (k: string) => ({
          toArray: async () => {
            const rows = await c.equals(k).toArray()
            await db.blocks.put({ ...(await db.blocks.get('own'))!, id: 'late', page_id: 'daily-2026-11-24', text: 'see [[Deep Learning]]', refs: ['deep learning'] })
            return rows
          },
        }),
      }
    }) as never)
    try {
      expect(await renamePage(DL, 'Neural Nets')).toBe(PAGE_CHANGED)
    } finally {
      vi.restoreAllMocks()
    }
    expect(await text('late')).toBe('see [[Deep Learning]]')
    expect((await db.pages.get(DL))!.live).toBe(1)
  })

  it('rewrites links in deleted blocks too, so undoing the delete links the new title', async () => {
    const long = '[[Deep Learning]] '.repeat(1111) // 19998 characters
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['own', DL, 'x'],
        ['r', 'daily-2026-11-24', 'see [[Deep Learning]]', true],
        ['big', 'daily-2026-11-24', long, true],
      ],
    )
    const deleted = undoDepth()
    // A deleted block a rewrite would push past the bound is left as it is.
    expect(await renamePage(DL, 'Neural Networks')).toBe('')
    expect(await text('r')).toBe('see [[Neural Networks]]')
    expect((await db.blocks.get('r'))!.live).toBe(0)
    expect(await text('big')).toBe(long)
    expect(undoDepth()).toBe(deleted + 1)
  })

  it('refuses a title whose deleted page still has live notes', async () => {
    await seed(
      [
        [NN, 'Neural Nets'],
        [DL, 'Deep Learning'],
      ],
      [
        ['orphan', NN, 'written offline'],
        ['own', DL, 'x'],
      ],
    )
    await applyLocal([{ kind: 'page', id: NN, tombstone: true }]) // the page alone, as an offline add leaves it
    expect(await renamePage(DL, 'Neural Nets')).toMatch(/deleted page called "Neural Nets" still has notes/)
    expect((await db.pages.get(DL))!.live).toBe(1)
    expect(await pageOf('own')).toBe(DL)
  })

  it('a page whose id is not its title\'s leaves the links to the page that owns them', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['legacy', 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['own', 'legacy', 'x'],
        ['r', 'daily-2026-11-24', 'see [[Deep Learning]]'],
      ],
    )
    expect(await renamePage('legacy', 'Archive')).toBe('')
    expect(await pageOf('own')).toBe(pageIdFor('Archive'))
    expect(await text('r')).toBe('see [[Deep Learning]]')
    expect((await db.pages.get(DL))!.live).toBe(1)
  })

  it('finds links whose refs a tab running older code left stale', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [['own', DL, 'x']],
    )
    // Written raw, past derive(), as pre-M32 code would.
    await db.blocks.put({ ...(await db.blocks.get('own'))!, id: 'stale', page_id: 'daily-2026-11-24', text: 'see [[Deep Learning]]', refs: [] })
    expect(await renamePage(DL, 'Neural Nets')).toBe('')
    expect(await text('stale')).toBe('see [[Neural Nets]]')
  })

  it('after a rename, the old title opens a fresh virtual page', async () => {
    await seed([[DL, 'Deep Learning']], [['own', DL, 'x']])
    expect(await renamePage(DL, 'Neural Nets')).toBe('')
    expect(await pageForTitle('deep learning')).toEqual({ id: DL, title: 'deep learning', virtual: true })
    await saveBlock({ pageId: DL, rootId: null, title: 'Deep Learning' }, 'fresh', 'new notes')
    expect(await db.pages.get(DL)).toMatchObject({ title: 'Deep Learning', live: 1 })
    expect((await db.blocks.where('[live+page_id]').equals([1, DL]).toArray()).map((b) => b.id)).toEqual(['fresh'])
    expect(await pageOf('own')).toBe(NN)
  })
})

describe('deletePage', () => {
  it('tombstones the page and its blocks, and undoes in one step', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['a', DL, 'one'],
        ['b', DL, 'two'],
        ['old', DL, 'deleted before', true],
        ['r', 'daily-2026-11-24', 'see [[Deep Learning]]'],
      ],
    )
    const depth = undoDepth()
    expect(await deletePage(DL)).toBe('')
    expect(undoDepth()).toBe(depth + 1)
    expect((await db.pages.get(DL))!.live).toBe(0)
    expect((await db.blocks.bulkGet(['a', 'b', 'old'])).map((b) => b!.live)).toEqual([0, 0, 0])
    expect(await text('r')).toBe('see [[Deep Learning]]') // links stay as text
    expect(await pageForTitle('Deep Learning')).toMatchObject({ virtual: true })
    await undo()
    expect((await db.pages.get(DL))!.live).toBe(1)
    expect((await db.blocks.bulkGet(['a', 'b', 'old'])).map((b) => b!.live)).toEqual([1, 1, 0])
  })

  it('is refused for a daily or a virtual page', async () => {
    await seed([['daily-2026-11-24', '2026-11-24']], [['a', 'daily-2026-11-24', 'x']])
    expect(await deletePage('daily-2026-11-24')).toMatch(/daily note/)
    expect(await deletePage(pageIdFor('Nowhere'))).toMatch(/no notes yet/)
    expect((await db.blocks.get('a'))!.live).toBe(1)
  })
})

describe('allPages', () => {
  it('counts blocks and references and finds the last edit, without daily pages', async () => {
    await seed(
      [
        [DL, 'Deep Learning'],
        [NN, 'Neural Nets'],
        ['daily-2026-11-24', '2026-11-24'],
      ],
      [
        ['a', DL, 'one [[Neural Nets]]'],
        ['b', DL, 'two #[[neural nets]] [[Deep Learning]] #[[Neural Nets]]'],
        ['gone', DL, 'gone [[Neural Nets]]', true],
        ['r', 'daily-2026-11-24', '[[Deep Learning]] and [[neural nets]] and [[Neural Nets]]'],
      ],
    )
    const pages = await allPages()
    const by = new Map(pages.map((p) => [p.title, p]))
    expect([...by.keys()].sort()).toEqual(['Deep Learning', 'Neural Nets'])
    expect(by.get('Deep Learning')).toMatchObject({ blocks: 2, refs: 1 }) // its own block does not count
    // A tag is no reference (M39): block b counts nowhere.
    expect(by.get('Neural Nets')).toMatchObject({ blocks: 0, refs: 2 })
    const b = (await db.blocks.get('b'))!
    await applyLocal([{ kind: 'block', id: 'a', set: { text: 'edited' } }])
    const edited = (await allPages()).find((p) => p.id === DL)!.edited
    expect(edited > b.updated_at).toBe(true)
    expect(edited).toBe((await db.blocks.get('a'))!.updated_at)
  })

  it('sorts by last edit, title or references, and filters by title', () => {
    const s = (title: string, refs: number, edited: string): PageSummary => ({ id: title, title, blocks: 0, refs, edited })
    const pages = [s('beta', 1, '2'), s('Alpha', 3, '1'), s('gamma ray', 1, '3')]
    expect(pageList(pages, '', 'edited').map((p) => p.title)).toEqual(['gamma ray', 'beta', 'Alpha'])
    expect(pageList(pages, '', 'title').map((p) => p.title)).toEqual(['Alpha', 'beta', 'gamma ray'])
    expect(pageList(pages, '', 'refs').map((p) => p.title)).toEqual(['Alpha', 'beta', 'gamma ray'])
    expect(pageList(pages, 'A R', 'title').map((p) => p.title)).toEqual(['gamma ray'])
    expect(pageList(pages, 'ALP', 'title').map((p) => p.title)).toEqual(['Alpha'])
    expect(pageList(pages, 'zzz', 'title')).toEqual([])
  })
})
