import { describe, expect, it } from 'vitest'
import { db } from './schema'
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
