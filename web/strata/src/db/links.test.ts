import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { db, StrataDB } from './schema'
import { applyPage } from './applyRemote'
import { applyLocal, saveBlock, setBlockText, writeFirstBlock } from './mutate'
import { linkTitles, pageForTitle } from './queries'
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
    expect(titles).toContain('Transformers')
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

describe('the refs index', () => {
  it('a local write sets refs and an edit updates them', async () => {
    const b = await writeFirstBlock('2026-11-24', 'see [[Deep Learning]] #Errand')
    expect((await db.blocks.get(b))!.refs).toEqual(['deep learning', 'errand'])
    await setBlockText(b, 'see [[Attention]]')
    expect((await db.blocks.get(b))!.refs).toEqual(['attention'])
    expect(await db.blocks.where('refs').equals('attention').primaryKeys()).toEqual([b])
    expect(await db.blocks.where('refs').equals('errand').count()).toBe(0)
  })

  it('a pulled block gets refs', async () => {
    const ua = '019B76DAA800-0000-00000000000000BB'
    await applyPage(
      [{ kind: 'block', row: { id: 'r1', page_id: 'daily-2026-11-24', parent_id: null, sort_key: 'V', text: 'x #Papers', collapsed: 0, created_at: ua, updated_at: ua, deleted_at: null, server_seq: 3 } }],
      3,
    )
    expect((await db.blocks.get('r1'))!.refs).toEqual(['papers'])
  })

  it('opening a version 1 database fills refs for every block', async () => {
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
      expect((await next.blocks.get('b2'))!.refs).toEqual(['errand'])
      expect((await next.blocks.get('b3'))!.refs).toEqual([])
      expect(await next.blocks.where('refs').equals('deep learning').primaryKeys()).toEqual(['b1'])
    } finally {
      next.close()
      await Dexie.delete(name)
    }
  })
})
