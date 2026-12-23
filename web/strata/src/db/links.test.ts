import { describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import Dexie from 'dexie'
import { __setSchemaStaleForTests, db, derive, healDerived, schemaStaleStore, schemaVersionOf, StrataDB, toWireRow, type BlockRow } from './schema'
import { applyPage } from './applyRemote'
import { applyLocal, linkMentionsInBlock, saveBlock, setBlockText, undo, writeFirstBlock } from './mutate'
import { linkedReferences, linkTitles, pageForTitle, unlinkedMentions } from './queries'
import { pageIdFor } from '../domain/links'

describe('pages from links', () => {
  it('pageForTitleFindsTheRowOrAKeyMatchOrVirtual', async () => {
    expect(await pageForTitle('Deep Learning')).toEqual({ id: pageIdFor('Deep Learning'), title: 'Deep Learning', virtual: true })
    await saveBlock({ pageId: pageIdFor('Deep Learning'), rootId: null, title: 'Deep Learning' }, 'b1', 'notes')
    const row = await pageForTitle('deep   LEARNING')
    expect(row).toMatchObject({ id: pageIdFor('Deep Learning'), title: 'Deep Learning', live: 1 })
    // A page whose id is not the title's (renamed in M33) is found by key.
    await applyLocal([{ kind: 'page', id: 'legacy-1', set: { title: 'Old Name' } }])
    expect(await pageForTitle('old name')).toMatchObject({ id: 'legacy-1' })
    // A daily title is that day's page.
    expect((await pageForTitle('2026-11-24')).id).toBe('daily-2026-11-24')
  })

  it('linkTitlesIncludesPagesAndLinkedOnlyTitlesDeduplicated', async () => {
    await saveBlock({ pageId: pageIdFor('Deep Learning'), rootId: null, title: 'Deep Learning' }, 'b1', 'x')
    await writeFirstBlock('2026-11-24', 'read [[deep learning]] and #Transformers, [[Attention]]')
    const titles = await linkTitles()
    expect(titles).toContain('Deep Learning')
    expect(titles).not.toContain('deep learning')
    // A tag is no page (M39): autocomplete for [[ never offers it.
    expect(titles).not.toContain('Transformers')
    expect(titles).toContain('Attention')
    expect(titles).toContain('2026-11-24')
  })

  it('firstBlockOnAVirtualPageCreatesItInOneTransaction', async () => {
    const id = pageIdFor('Attention')
    await saveBlock({ pageId: id, rootId: null, title: '  Attention ' }, 'first', 'is all you need')
    expect(await db.pages.get(id)).toMatchObject({ title: 'Attention', live: 1 })
    const out = await db.outbox.toArray()
    expect(out.map((o) => `${o.kind}:${o.id}`).sort()).toEqual(['block:first', `page:${id}`])
    // A second block writes no second page op.
    await saveBlock({ pageId: id, rootId: null, title: 'Attention' }, 'second', 'more')
    expect(await db.outbox.where('kind').equals('page').count()).toBe(1)
  })

  it('twoDevicesWritingTheSameNewPageConverge', () => {
    // Both devices derive the same id from the title, whatever its casing.
    expect(pageIdFor('Prior Art')).toBe(pageIdFor('prior  art'))
  })

  it('aHalfTypedLinkCreatesNoPage', async () => {
    const b = await writeFirstBlock('2026-11-24', 'see [[Fo')
    await setBlockText(b, 'see [[Foo]]')
    expect(await db.pages.count()).toBe(1) // only the daily page
  })
})

describe('the refs and tags indexes', () => {
  it('a local write sets refs and tags and an edit updates them', async () => {
    const b = await writeFirstBlock('2026-11-24', 'see [[Deep Learning]] #Errand')
    expect((await db.blocks.get(b))!.refs).toEqual(['deep learning'])
    expect((await db.blocks.get(b))!.tags).toEqual(['errand'])
    expect(await db.blocks.where('tags').equals('errand').primaryKeys()).toEqual([b])
    await setBlockText(b, 'see [[Attention]] #[[Next  Week]]')
    expect((await db.blocks.get(b))!.refs).toEqual(['attention'])
    expect((await db.blocks.get(b))!.tags).toEqual(['next week'])
    expect(await db.blocks.where('refs').equals('attention').primaryKeys()).toEqual([b])
    expect(await db.blocks.where('tags').equals('errand').count()).toBe(0)
  })

  it('a pushed row carries neither refs nor tags', async () => {
    const b = await writeFirstBlock('2026-11-24', 'see [[A]] #b')
    const wire = toWireRow((await db.blocks.get(b))!) as unknown as Record<string, unknown>
    expect('refs' in wire || 'tags' in wire || 'live' in wire).toBe(false)
  })

  it('a pulled block gets refs and tags', async () => {
    const ua = '019B76DAA800-0000-00000000000000BB'
    await applyPage(
      [{ kind: 'block', row: { id: 'r1', page_id: 'daily-2026-11-24', parent_id: null, sort_key: 'V', text: 'x #Papers', collapsed: 0, created_at: ua, updated_at: ua, deleted_at: null, server_seq: 3 } }],
      3,
    )
    expect((await db.blocks.get('r1'))!.refs).toEqual([])
    expect((await db.blocks.get('r1'))!.tags).toEqual(['papers'])
  })

  it('opening a version 1 database fills refs and tags for every block', async () => {
    const name = 'strata-upgrade-test'
    const old = new Dexie(name)
    old.version(1).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id]',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    const row = { page_id: 'p', parent_id: null, sort_key: 'V', collapsed: 0, created_at: 'a', updated_at: 'a', server_seq: 0 }
    await old.table('blocks').bulkPut([
      { ...row, id: 'b1', text: 'see [[Deep Learning]]', deleted_at: null, live: 1 },
      { ...row, id: 'b2', text: 'gone #Errand', deleted_at: 'b', live: 0 },
      { ...row, id: 'b3', text: 'plain', deleted_at: null, live: 1 },
    ])
    old.close()
    const next = new StrataDB(name)
    try {
      expect((await next.blocks.get('b1'))!.refs).toEqual(['deep learning'])
      expect((await next.blocks.get('b2'))!.refs).toEqual([])
      expect((await next.blocks.get('b2'))!.tags).toEqual(['errand'])
      expect((await next.blocks.get('b3'))!.refs).toEqual([])
      expect(await next.blocks.where('refs').equals('deep learning').primaryKeys()).toEqual(['b1'])
      expect(await next.blocks.where('tags').equals('errand').primaryKeys()).toEqual(['b2'])
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })

  it('opening a version 2 database shrinks refs to links and fills tags', async () => {
    const name = 'strata-upgrade-v2-test'
    const old = new Dexie(name)
    old.version(2).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id], *refs',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    const row = { page_id: 'p', parent_id: null, sort_key: 'V', collapsed: 0, created_at: 'a', updated_at: 'a', server_seq: 0, deleted_at: null, live: 1 }
    // M32 counted a tag as a link.
    await old.table('blocks').bulkPut([
      { ...row, id: 'b1', text: '#inbox read [[Deep Learning]]', refs: ['inbox', 'deep learning'] },
      { ...row, id: 'b2', text: '#[[Next Week]] #inbox', refs: ['next week', 'inbox'] },
    ])
    old.close()
    const next = new StrataDB(name)
    try {
      expect(await next.blocks.get('b1')).toMatchObject({ refs: ['deep learning'], tags: ['inbox'] })
      expect(await next.blocks.get('b2')).toMatchObject({ refs: [], tags: ['next week', 'inbox'] })
      expect(await next.blocks.where('refs').equals('inbox').count()).toBe(0)
      expect((await next.blocks.where('tags').equals('inbox').primaryKeys()).sort()).toEqual(['b1', 'b2'])
      expect(await next.outbox.count()).toBe(0)
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })

  it('after every open, a background job heals refs and tags an older tab left missing or stale', async () => {
    const name = 'strata-heal-test'
    const first = new StrataDB(name)
    const row = { page_id: 'p', parent_id: null, sort_key: 'V', collapsed: 0, created_at: 'a', updated_at: 'a', server_seq: 0, deleted_at: null, live: 1 }
    // What older code writes after the upgrade: a pull without refs or tags,
    // an edit that kept the old ones, and M32's refs holding a tag. Written
    // raw, past derive().
    await first.blocks.bulkPut([
      { ...row, id: 'b1', text: 'see [[Deep Learning]] #todo' } as unknown as BlockRow,
      { ...row, id: 'b2', text: 'now [[Attention]]', refs: ['deep learning'], tags: [] } as BlockRow,
      { ...row, id: 'b3', text: 'fine [[X]]', refs: ['x'], tags: [] } as BlockRow,
      { ...row, id: 'b4', text: '#inbox [[Y]]', refs: ['inbox', 'y'] } as unknown as BlockRow,
    ])
    first.close()
    const next = new StrataDB(name)
    try {
      await waitFor(async () => expect((await next.blocks.get('b1'))!.refs).toEqual(['deep learning']))
      await waitFor(async () => expect((await next.blocks.get('b2'))!.refs).toEqual(['attention']))
      expect((await next.blocks.get('b1'))!.tags).toEqual(['todo'])
      expect((await next.blocks.get('b4'))!).toMatchObject({ refs: ['y'], tags: ['inbox'] })
      expect((await next.blocks.get('b2'))!.updated_at).toBe('a')
      expect(await next.outbox.count()).toBe(0)
      expect(await healDerived(next)).toBe(0)
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })

  it('no heal when another tab has upgraded the database past this code', async () => {
    const name = 'strata-heal-newer-test'
    const newer = new Dexie(name)
    newer.version(4).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id], *refs, *tags',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    await newer.table('blocks').put({ id: 'b', text: 'see [[A]]', refs: ['derived differently'], live: 1 })
    newer.close()
    const next = new StrataDB(name)
    try {
      expect((await next.blocks.get('b'))!.refs).toEqual(['derived differently'])
      expect(next.backendDB().version).toBe(40)
      await new Promise((r) => setTimeout(r, 50))
      expect((await next.blocks.get('b'))!.refs).toEqual(['derived differently'])
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })

  it('a failing heal never stops the database from opening', async () => {
    const name = 'strata-heal-fail-test'
    const next = new StrataDB(name)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const toArray = vi.spyOn(next.blocks, 'toArray').mockRejectedValue(new DOMException('full', 'QuotaExceededError'))
    try {
      await next.blocks.put({ id: 'b', text: 'x', refs: [] } as unknown as BlockRow)
      expect((await next.blocks.get('b'))!.text).toBe('x')
      await waitFor(() => expect(warn).toHaveBeenCalled())
      expect(next.isOpen()).toBe(true)
    } finally {
      toArray.mockRestore()
      warn.mockRestore()
      next.close()
      await Dexie.delete(name)
    }
  })

  it('a heal skips a row whose text changed after the scan', async () => {
    await db.blocks.put({ id: 'b', page_id: 'p', parent_id: null, sort_key: 'V', collapsed: 0, created_at: 'a', updated_at: 'a', server_seq: 0, deleted_at: null, live: 1, text: 'old [[A]]', refs: [], tags: [] })
    const real = db.blocks.toArray.bind(db.blocks)
    const toArray = vi.spyOn(db.blocks, 'toArray').mockImplementationOnce((async () => {
      const rows = await real()
      await db.blocks.update('b', { text: 'new [[B]]', refs: ['b'] })
      return rows
    }) as never)
    try {
      expect(await healDerived(db)).toBe(0)
      expect((await db.blocks.get('b'))!.refs).toEqual(['b'])
    } finally {
      toArray.mockRestore()
    }
  })

  it('an upgrade from another tab flags this one stale, and its database reopens', async () => {
    await db.blocks.count()
    const newer = new Dexie(db.name)
    newer.version(4).stores({ blocks: 'id, live, page_id, parent_id, [live+page_id], *refs, *tags' })
    try {
      await newer.open()
      expect(schemaStaleStore.get()).toBe(true)
      newer.close()
      expect(await db.blocks.count()).toBe(0)
    } finally {
      newer.close()
      __setSchemaStaleForTests(false)
    }
  })

  it('derive stores a non-string block text as empty', () => {
    const row = derive('block', { id: 'x', text: null, deleted_at: null } as unknown as BlockRow) as BlockRow
    expect(row.text).toBe('')
    expect(row.refs).toEqual([])
  })
})

// Blocks on pages, in one write: [id, page, parent, sort key, text].
async function seed(rows: [string, string, string | null, string, string][]) {
  const pages = [...new Set(rows.map((r) => r[1]))]
  await applyLocal([
    ...pages.map((p) => ({ kind: 'page' as const, id: p, set: { title: p.startsWith('daily-') ? p.slice(6) : p } })),
    ...rows.map(([id, page_id, parent_id, sort_key, text]) => ({
      kind: 'block' as const,
      id,
      set: { page_id, parent_id, sort_key, text, collapsed: 0 as const },
    })),
  ])
}

describe('references', () => {
  const dl = { id: pageIdFor('Deep Learning'), title: 'Deep Learning' }

  it('linkedReferences groups by page, newest first, in outline order, nesting matches', async () => {
    await seed([
      ['a1', 'daily-2026-11-24', null, 'V', 'read [[deep learning]]'],
      ['a2', 'daily-2026-11-24', 'a1', 'V', 'child #[[Deep Learning]]'],
      ['a3', 'daily-2026-11-24', 'a1', 'W', 'plain child'],
      ['a0', 'daily-2026-11-24', null, 'U', 'parent'],
      ['a4', 'daily-2026-11-24', 'a0', 'V', 'under a parent [[Deep Learning]]'],
      ['self', dl.id, null, 'V', 'on the page itself [[Deep Learning]]'],
      ['gone', 'daily-2026-11-24', null, 'Z', '[[Deep Learning]] deleted'],
    ])
    await applyLocal([{ kind: 'block', id: 'gone', tombstone: true }])
    await seed([['b1', 'daily-2026-11-25', null, 'V', 'later [[Deep Learning]]']])
    const groups = await linkedReferences(dl, 'Deep Learning')
    expect(groups.map((g) => g.title)).toEqual(['2026-11-25', '2026-11-24'])
    const day = groups[1].entries
    expect(day.map((e) => e.block.id)).toEqual(['a4', 'a1'])
    expect(day[0].trail).toEqual([{ id: 'a0', text: 'parent' }])
    expect(day[1].children.map((c) => c.block.id)).toEqual(['a2', 'a3'])
  })

  it('a match under a collapsed match is an entry of its own, and every match counts', async () => {
    await seed([
      ['a', 'daily-2026-11-24', null, 'V', 'read [[Deep Learning]]'],
      ['b', 'daily-2026-11-24', 'a', 'V', 'see [[Deep Learning]] ch.3'],
      ['c', 'daily-2026-11-24', null, 'W', 'open [[Deep Learning]]'],
      ['h', 'daily-2026-11-24', 'c', 'V', 'collapsed in between'],
      ['d', 'daily-2026-11-24', 'h', 'V', 'deep [[Deep Learning]]'],
      ['e', 'daily-2026-11-24', 'c', 'W', 'shown inside [[Deep Learning]]'],
    ])
    await applyLocal([
      { kind: 'block', id: 'a', set: { collapsed: 1 } },
      { kind: 'block', id: 'h', set: { collapsed: 1 } },
    ])
    const [g] = await linkedReferences(dl, 'Deep Learning')
    expect(g.entries.map((e) => e.block.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(g.entries[1].trail).toEqual([{ id: 'a', text: 'read [[Deep Learning]]' }])
    expect(g.entries[3].trail.map((t) => t.id)).toEqual(['c', 'h'])
    expect(g.entries[2].children.map((n) => n.block.id)).toEqual(['h', 'e'])
    expect(g.hits).toBe(5)
  })

  it('a day page lists blocks that link its date', async () => {
    await seed([['a1', 'daily-2026-11-25', null, 'V', 'see [[2026-11-24]]']])
    const page = await pageForTitle('2026-11-24')
    expect((await linkedReferences(page, '2026-11-24')).map((g) => g.entries.map((e) => e.block.id))).toEqual([['a1']])
  })

  it('unlinkedMentions finds plain mentions on other pages only', async () => {
    await seed([
      ['m1', 'daily-2026-11-24', null, 'V', 'deep learning is fun'],
      ['m2', 'daily-2026-11-24', null, 'W', 'linked [[Deep Learning]] only'],
      ['m3', dl.id, null, 'V', 'deep learning on its own page'],
      ['m4', 'daily-2026-11-24', null, 'X', 'deeper learning'],
    ])
    const { groups, total } = await unlinkedMentions(dl, 'deep learning')
    expect(total).toBe(1)
    expect(groups.flatMap((g) => g.entries.map((e) => e.block.id))).toEqual(['m1'])
  })

  it('unlinkedMentions leaves out a block that already links the page', async () => {
    await seed([
      ['m1', 'daily-2026-11-24', null, 'V', 'read [[Deep Learning]]; deep learning is hard'],
      ['m2', 'daily-2026-11-24', null, 'W', 'deep learning is fun'],
    ])
    const { groups, total } = await unlinkedMentions(dl, 'Deep Learning')
    expect(total).toBe(1)
    expect(groups.flatMap((g) => g.entries.map((e) => e.block.id))).toEqual(['m2'])
  })

  it('linkMentionsInBlock links the mentions in one undoable edit', async () => {
    await seed([['m1', 'daily-2026-11-24', null, 'V', 'deep learning is fun']])
    await linkMentionsInBlock('m1', ['Deep Learning'])
    expect((await db.blocks.get('m1'))!.text).toBe('[[deep learning]] is fun')
    expect((await linkedReferences(dl, 'Deep Learning')).length).toBe(1)
    await undo()
    expect((await db.blocks.get('m1'))!.text).toBe('deep learning is fun')
  })

  it('linkMentionsInBlock writes nothing when the text changed under it', async () => {
    await seed([['m1', 'daily-2026-11-24', null, 'V', 'deep learning is fun']])
    const stale = (await db.blocks.get('m1'))!
    // A pull lands between the read and the write: the stored text is newer.
    await db.blocks.update('m1', { text: 'deep learning, edited elsewhere' })
    vi.spyOn(db.blocks, 'get').mockResolvedValueOnce(stale)
    await linkMentionsInBlock('m1', ['Deep Learning'])
    vi.restoreAllMocks()
    expect((await db.blocks.get('m1'))!.text).toBe('deep learning, edited elsewhere')
    expect(await applyLocal([{ kind: 'block', id: 'm1', set: { text: 'x' } }], { precondition: async () => false })).toBe(false)
    expect((await db.blocks.get('m1'))!.text).toBe('deep learning, edited elsewhere')
  })

  it('linkMentionsInBlock writes nothing past the text bound', async () => {
    const long = 'deep learning '.repeat(1428) // 19992 characters; linking adds 4 each
    await seed([['m1', 'daily-2026-11-24', null, 'V', long]])
    await linkMentionsInBlock('m1', ['Deep Learning'])
    expect((await db.blocks.get('m1'))!.text).toBe(long)
  })
})

describe('schema versions', () => {
  it('reads a Dexie schema patch (×10 + 1) as the same version', () => {
    expect(schemaVersionOf(20)).toBe(2)
    expect(schemaVersionOf(21)).toBe(2)
    expect(schemaVersionOf(30)).toBe(3)
  })

  it('a schema patch from another tab is no upgrade notice', async () => {
    await db.blocks.count()
    const patched = new Dexie(db.name)
    patched.version(3.1).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id], *refs, *tags',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    try {
      await patched.open()
      expect(patched.backendDB().version).toBe(31)
      expect(schemaStaleStore.get()).toBe(false)
    } finally {
      patched.close()
      __setSchemaStaleForTests(false)
    }
  })

  it('the index heal still runs on a schema-patched database', async () => {
    const name = 'strata-heal-patch-test'
    const patched = new Dexie(name)
    patched.version(3.1).stores({
      pages: 'id, live, [live+title]',
      blocks: 'id, live, page_id, parent_id, [live+page_id], *refs, *tags',
      outbox: '++seq, kind, id, [kind+id]',
      meta: 'key',
    })
    await patched.table('blocks').put({ id: 'b', text: 'see [[A]]', refs: [], tags: [], live: 1 } as Partial<BlockRow>)
    patched.close()
    const next = new StrataDB(name)
    try {
      await waitFor(async () => expect((await next.blocks.get('b'))!.refs).toEqual(['a']))
      expect(next.backendDB().version).toBe(31)
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })
})
