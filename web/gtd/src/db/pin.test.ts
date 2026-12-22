// M38: pin one Next task to the top. The write path (pinItem, unpinItem and
// applyLocal's auto-unpin sweep) and the read path (engageList's pin rule,
// pinnedNextId).
import { describe, expect, it } from 'vitest'
import { db } from './schema'
import { engageList, localToday, pinnedNextId, untaggedCount } from './queries'
import {
  applyLocal,
  delegateItem,
  deleteItem,
  pinItem,
  promoteNextAction,
  setItemStatus,
  setWhen,
  undoComplete,
  undoDelete,
  unpinItem,
  updateItemText,
} from './mutate'
import { addDays } from '../domain/dates'
import { seedContext, seedItem, seedLink, seedProject, ts } from '../test/seed'

const TODAY = localToday()
const TOMORROW = addDays(TODAY, 1)

async function pinnedAt(id: string): Promise<string | null | undefined> {
  return (await db.items.get(id))?.pinned_at
}

async function nextIds(over: { contextIds?: string[]; untagged?: boolean } = {}): Promise<string[]> {
  const rows = await engageList(
    { list: 'next', contextIds: over.contextIds ?? [], untagged: over.untagged ?? false },
    TODAY,
  )
  return rows.map((r) => r.id)
}

describe('M38 db / pinItem and unpinItem', () => {
  it('pinItemPinsANextRow', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const row = (await db.items.get('a'))!
    expect(row.pinned_at).not.toBeNull()
    // Stamped with the op's own HLC, like completed_at.
    expect(row.pinned_at).toBe(row.updated_at)
    const outbox = await db.outbox.toArray()
    expect(outbox.map((e) => [e.kind, e.id])).toEqual([['item', 'a']])
    expect(await pinnedNextId()).toBe('a')
  })

  it('pinItemReplacesThePreviousPin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await pinItem('a')
    const a = (await db.items.get('a'))!
    await db.outbox.clear()
    await pinItem('b')
    // The old row is NOT rewritten (whole-row LWW would risk another
    // device's offline edit); the newer stamp simply outranks it.
    expect(await db.items.get('a')).toEqual(a)
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['b'])
    expect(await pinnedNextId()).toBe('b')
    expect(await nextIds()).toEqual(['b', 'a'])
  })

  it('pinItemRejectsARowNotInNext', async () => {
    await seedItem({ id: 'w', status: 'waiting_for', delegated_to: 'Bob' })
    await seedItem({ id: 's', status: 'someday' })
    await seedItem({ id: 'in', status: 'inbox' })
    await seedItem({ id: 'sched', status: 'next_action', occurrence_date: `${TOMORROW}T09:00` })
    await seedProject({ id: 'P' })
    await seedItem({ id: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'peer', status: 'next_action', project_id: 'P', sort_key: 2 })
    for (const id of ['w', 's', 'in', 'sched', 'peer', 'missing']) {
      await expect(pinItem(id)).rejects.toThrow(/Next/)
    }
    expect(await db.items.orderBy('pinned_at').count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    // The project's leader IS in Next, so it can be pinned.
    await pinItem('lead')
    expect(await pinnedNextId()).toBe('lead')
  })

  it('anOpCanOnlyClearPinnedAtNeverSetIt', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await expect(
      applyLocal([{ kind: 'item', id: 'a', set: { pinned_at: 'whenever' } }]),
    ).rejects.toThrow(/pinned_at/)
    expect(await pinnedAt('a')).toBeNull()
  })

  it('unpinItemClearsThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    await unpinItem('a')
    expect(await pinnedAt('a')).toBeNull()
    expect(await pinnedNextId()).toBeNull()
    // Unpinning a row that is not pinned writes nothing.
    const before = await db.outbox.count()
    await unpinItem('a')
    expect(await db.outbox.count()).toBe(before)
  })
})

describe('M38 db / the auto-unpin sweep', () => {
  it('completingThePinnedRowUnpinsIt', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await pinItem('b')
    await pinItem('a')
    await setItemStatus('a', 'done')
    expect(await pinnedNextId()).toBeNull()
    // The older pin on b does not surface: a's hidden stamp still outranks it.
    expect(await nextIds()).toEqual(['b'])
  })

  it('reopeningByHandDoesNotRepinAndUndoDoes', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const { spawned } = await setItemStatus('a', 'done')
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: spawned, referenceIds: [],
    })
    expect(await pinnedNextId()).toBe('a') // undo restores the pin
    await setItemStatus('a', 'someday')
    expect(await pinnedNextId()).toBeNull()
    await setItemStatus('a', 'next_action') // a user edit back into Next
    expect(await pinnedAt('a')).toBeNull()
    expect(await pinnedNextId()).toBeNull()
  })

  it('undoingADeleteRestoresThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const refs = await deleteItem('a')
    expect(await pinnedNextId()).toBeNull()
    await undoDelete(refs)
    expect(await pinnedNextId()).toBe('a')
  })

  it('completingAPinnedChoreUnpinsItAndTheNextInstanceIsNotPinned', async () => {
    await seedItem({
      id: 'c', status: 'next_action', rrule: 'AFTER=7;UNIT=DAY', series_id: 'c',
      occurrence_date: `${TODAY}T00:00`,
    })
    await pinItem('c')
    const { mintedId } = await setItemStatus('c', 'done')
    expect(mintedId).not.toBeNull()
    expect(await pinnedAt(mintedId!)).toBeNull()
    expect(await pinnedNextId()).toBeNull()
  })

  it('deletingThePinnedRowUnpinsIt', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    await deleteItem('a')
    expect((await db.items.get('a'))!.live).toBe(0)
    expect(await pinnedNextId()).toBeNull()
  })

  it('movingToSomedayOrWaitingUnpins', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await pinItem('a')
    await setItemStatus('a', 'someday')
    expect(await pinnedNextId()).toBeNull()
    await pinItem('b')
    await delegateItem('b', 'Ann')
    expect(await pinnedNextId()).toBeNull()
  })

  it('givingItAScheduledDateUnpins', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    await setWhen('a', { kind: 'once', occurrenceDate: `${TOMORROW}T10:00`, occurrenceMinutes: null })
    expect(await pinnedNextId()).toBeNull()
    // Clearing the date brings it back into Next by hand: still unpinned.
    await setWhen('a', { kind: 'none' })
    expect(await pinnedAt('a')).toBeNull()
    expect(await nextIds()).toEqual(['a'])
    expect(await pinnedNextId()).toBeNull()
  })

  it('promotingAnotherProjectActionHidesTheOldLeadersPin', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'M', status: 'next_action', project_id: 'P', sort_key: 2 })
    await pinItem('L')
    const l = (await db.items.get('L'))!
    await promoteNextAction('M')
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['M'])
    // L was not in the batch, so it is not rewritten.
    const after = (await db.items.get('L'))!
    expect(after.pinned_at).toBe(l.pinned_at)
  })

  it('aChoreDateDoesNotUnpin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const pin = await pinnedAt('a')
    await setWhen('a', {
      kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: `${TOMORROW}T00:00`,
      occurrenceMinutes: null,
    })
    expect(await pinnedAt('a')).toBe(pin)
    expect(await pinnedNextId()).toBe('a')
  })

  it('editingTitleKeepsThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const pin = await pinnedAt('a')
    await updateItemText('a', { title: 'renamed' })
    expect(await pinnedAt('a')).toBe(pin)
    // The sweep wrote nothing extra: one outbox entry for the one row.
    expect(await db.outbox.count()).toBe(1)
  })
})

describe('M38 db / unpinning after an offline double pin', () => {
  it('unpinningTheWinnerDoesNotSurfaceTheStalePin', async () => {
    await seedItem({ id: 'a', status: 'next_action', pinned_at: '000000000001-0000-AAAAAAAAAAAAAAAA' })
    await seedItem({ id: 'b', status: 'next_action', pinned_at: '000000000002-0000-BBBBBBBBBBBBBBBB' })
    expect(await pinnedNextId()).toBe('b')
    await unpinItem('b')
    expect(await pinnedNextId()).toBeNull()
    expect(await db.items.orderBy('pinned_at').count()).toBe(0)
  })
})

describe('M38 db / reading the pin', () => {
  it('pinnedRowSortsFirstEvenWhenDeferred', async () => {
    await seedItem({ id: 'old', status: 'next_action', created_at: ts(1) })
    await seedItem({ id: 'mid', status: 'next_action', created_at: ts(2) })
    await seedItem({ id: 'later', status: 'next_action', defer_date: TOMORROW, created_at: ts(3) })
    expect(await nextIds()).toEqual(['old', 'mid', 'later'])
    await pinItem('later')
    expect(await nextIds()).toEqual(['later', 'old', 'mid'])
    // Still deferred: the pin moves it, it does not change its dates.
    expect((await db.items.get('later'))!.defer_date).toBe(TOMORROW)
  })

  it('pinnedRowShowsDespiteContextFilter', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    await seedItem({ id: 'h', status: 'next_action' })
    await seedItem({ id: 'p', status: 'next_action' })
    await seedLink('l1', 'h', 'home')
    await seedLink('l2', 'p', 'work')
    await pinItem('p')
    expect(await nextIds({ contextIds: ['home'] })).toEqual(['p', 'h'])
    // The None chip too, and the untagged count is unchanged by the pin.
    await seedItem({ id: 'u', status: 'next_action' })
    expect(await nextIds({ untagged: true })).toEqual(['p', 'u'])
    expect(await untaggedCount('next', TODAY)).toBe(1)
  })

  it('editingAnOutrankedPinnedRowClearsItsStaleStamp', async () => {
    await seedItem({ id: 'a', status: 'next_action', pinned_at: '000000000001-0000-AAAAAAAAAAAAAAAA' })
    await seedItem({ id: 'b', status: 'next_action', pinned_at: '000000000002-0000-BBBBBBBBBBBBBBBB' })
    await updateItemText('a', { title: 'touched' })
    expect(await pinnedAt('a')).toBeNull()
    expect(await pinnedAt('b')).toBe('000000000002-0000-BBBBBBBBBBBBBBBB')
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['a'])
  })

  it('twoPinsLatestPinnedAtWins', async () => {
    await seedItem({ id: 'a', status: 'next_action', pinned_at: '000000000001-0000-AAAAAAAAAAAAAAAA' })
    await seedItem({ id: 'b', status: 'next_action', pinned_at: '000000000002-0000-BBBBBBBBBBBBBBBB' })
    await seedItem({ id: 'c', status: 'next_action' })
    expect(await pinnedNextId()).toBe('b')
    expect(await nextIds()).toEqual(['b', 'a', 'c'])
    // No repair write.
    expect(await db.outbox.count()).toBe(0)
  })

  it('aNewerStampOutsideNextHidesOlderPins', async () => {
    await seedItem({ id: 'a', status: 'next_action', pinned_at: '000000000001-0000-AAAAAAAAAAAAAAAA' })
    await seedItem({ id: 'd', status: 'done', pinned_at: '000000000002-0000-AAAAAAAAAAAAAAAA' })
    expect(await pinnedNextId()).toBeNull()
  })

  it('pinOutsideNextIsNotShownAsPinned', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'lead', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(1) })
    await seedItem({
      id: 'peer', status: 'next_action', project_id: 'P', sort_key: 2,
      pinned_at: '000000000009-0000-AAAAAAAAAAAAAAAA',
    })
    await seedItem({
      id: 'w', status: 'waiting_for', delegated_to: 'Bob',
      pinned_at: '000000000010-0000-AAAAAAAAAAAAAAAA',
    })
    await seedItem({ id: 'x', status: 'next_action', created_at: ts(2) })
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['lead', 'x'])
  })
})
