// M38: pin one Next task to the top. Each item carries a pin marker (pin_at,
// pinned); the newest marker wins. The write path (pinItem, unpinItem and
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

async function marker(id: string): Promise<[string | null, boolean] | undefined> {
  const r = await db.items.get(id)
  return r ? [r.pin_at, r.pinned] : undefined
}

const H1 = '000000000001-0000-AAAAAAAAAAAAAAAA'
const H2 = '000000000002-0000-BBBBBBBBBBBBBBBB'
const H9 = '000000000009-0000-AAAAAAAAAAAAAAAA'
const H10 = '000000000010-0000-AAAAAAAAAAAAAAAA'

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
    expect(row.pinned).toBe(true)
    // Stamped with the op's own HLC, like completed_at.
    expect(row.pin_at).toBe(row.updated_at)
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
    // device's offline edit); the newer marker simply outranks it.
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
    expect(await db.items.orderBy('pin_at').count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    // The project's leader IS in Next, so it can be pinned.
    await pinItem('lead')
    expect(await pinnedNextId()).toBe('lead')
  })

  it('anOpNeverSetsThePinMarkerByValue', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    for (const set of [{ pin_at: 'whenever' }, { pin_at: null }, { pinned: true }]) {
      await expect(applyLocal([{ kind: 'item', id: 'a', set }])).rejects.toThrow(/pin marker/)
    }
    expect(await marker('a')).toEqual([null, false])
  })

  it('unpinItemStampsAnUnpinMarker', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    await unpinItem('a')
    const row = (await db.items.get('a'))!
    expect(row.pinned).toBe(false)
    expect(row.pin_at).toBe(row.updated_at)
    expect(await pinnedNextId()).toBeNull()
    // Unpinning a row that is not pinned writes nothing.
    const before = await db.outbox.count()
    await unpinItem('a')
    expect(await db.outbox.count()).toBe(before)
  })

  it('unpinWritesOnlyTheTappedRow', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await seedItem({ id: 'c', status: 'next_action' })
    await pinItem('a')
    await pinItem('b')
    await pinItem('c')
    const a = (await db.items.get('a'))!
    const b = (await db.items.get('b'))!
    await db.outbox.clear()
    await unpinItem('c')
    expect((await db.outbox.toArray()).map((e) => [e.kind, e.id])).toEqual([['item', 'c']])
    expect(await db.items.get('a')).toEqual(a)
    expect(await db.items.get('b')).toEqual(b)
    // The newer unpin beats both older pins.
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['a', 'b', 'c'])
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
    // The older pin on b does not surface: a's unpin marker outranks it.
    expect(await marker('a')).toEqual([expect.any(String), false])
    expect(await nextIds()).toEqual(['b'])
  })

  it('reopeningByHandDoesNotRepinAndUndoDoes', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const { spawned } = await setItemStatus('a', 'done')
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: spawned, referenceIds: [], wasPinned: true,
    })
    expect(await pinnedNextId()).toBe('a') // undo restores the pin
    await setItemStatus('a', 'someday')
    expect(await pinnedNextId()).toBeNull()
    await setItemStatus('a', 'next_action') // a user edit back into Next
    expect(await marker('a')).toEqual([expect.any(String), false])
    expect(await pinnedNextId()).toBeNull()
    // An undo of a row that was not the pin does not pin it.
    const done = await setItemStatus('a', 'done')
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: done.spawned, referenceIds: [],
    })
    expect(await pinnedNextId()).toBeNull()
  })

  it('undoingAMoveToSomedayRestoresThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    await setItemStatus('a', 'someday')
    expect(await pinnedNextId()).toBeNull()
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: [], referenceIds: [], wasPinned: true,
    })
    expect(await pinnedNextId()).toBe('a')
  })

  it('undoingADeleteRestoresThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const refs = await deleteItem('a')
    expect(await pinnedNextId()).toBeNull()
    await undoDelete(refs, 'a')
    expect(await pinnedNextId()).toBe('a')
    // Without repinId, an undone delete comes back unpinned.
    const again = await deleteItem('a')
    await undoDelete(again)
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['a'])
  })

  it('completingAPinnedChoreUnpinsItAndTheNextInstanceIsNotPinned', async () => {
    await seedItem({
      id: 'c', status: 'next_action', rrule: 'AFTER=7;UNIT=DAY', series_id: 'c',
      occurrence_date: `${TODAY}T00:00`,
    })
    await pinItem('c')
    const { mintedId } = await setItemStatus('c', 'done')
    expect(mintedId).not.toBeNull()
    expect(await marker(mintedId!)).toEqual([null, false])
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
    expect(await marker('a')).toEqual([expect.any(String), false])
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
    // L was not in the batch, so it is not rewritten: the unpin marker went
    // onto M, the row the promote wrote.
    expect(await db.items.get('L')).toEqual(l)
    expect(await marker('M')).toEqual([expect.any(String), false])
  })

  it('displacedLeaderStaysUnpinnedAfterRegainingLeadership', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'A', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'B', status: 'next_action', project_id: 'P', sort_key: 2 })
    await pinItem('A')
    await promoteNextAction('B')
    expect(await pinnedNextId()).toBeNull()
    // Completing the new leader makes A the leader again: still unpinned.
    await setItemStatus('B', 'done')
    expect(await nextIds()).toEqual(['A'])
    expect(await pinnedNextId()).toBeNull()
  })

  it('reenteringNextDoesNotResurfaceAReplacedPin', async () => {
    await seedItem({ id: 'A', status: 'next_action' })
    await seedItem({ id: 'B', status: 'next_action' })
    await pinItem('A')
    await pinItem('B')
    await setItemStatus('B', 'someday')
    expect(await pinnedNextId()).toBeNull()
    await setItemStatus('B', 'next_action')
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['A', 'B'])
  })

  it('aChoreDateDoesNotUnpin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const pin = await marker('a')
    await setWhen('a', {
      kind: 'repeat', rrule: 'AFTER=14;UNIT=DAY', occurrenceDate: `${TOMORROW}T00:00`,
      occurrenceMinutes: null,
    })
    expect(await marker('a')).toEqual(pin)
    expect(await pinnedNextId()).toBe('a')
  })

  it('editingTitleKeepsThePin', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    const pin = await marker('a')
    await updateItemText('a', { title: 'renamed' })
    expect(await marker('a')).toEqual(pin)
    // The sweep wrote nothing extra: one outbox entry for the one row.
    expect(await db.outbox.count()).toBe(1)
  })
})

describe('M38 db / changes the sweep never saw, and undo', () => {
  it('aPinHiddenByARemoteMoveStaysUnpinnedWhenMovedBack', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await pinItem('a')
    // A pulled edit (or a REST PATCH) moves it to Someday: no sweep runs.
    await db.items.update('a', { status: 'someday' })
    expect(await pinnedNextId()).toBeNull()
    await db.outbox.clear()
    await setItemStatus('a', 'next_action')
    expect(await marker('a')).toEqual([expect.any(String), false])
    expect(await pinnedNextId()).toBeNull()
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['a'])
  })

  it('aSiblingsCompletionDoesNotResurfaceAHiddenPin', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'X', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'Y', status: 'next_action', project_id: 'P', sort_key: 3 })
    await pinItem('X')
    const x = (await db.items.get('X'))!
    // Another device that never saw the pin moves Y ahead of X (a pull).
    await db.items.update('Y', { sort_key: 1 })
    expect(await pinnedNextId()).toBeNull()
    await db.outbox.clear()
    // Completing Y makes X the leader again: still unpinned, and X itself
    // is not rewritten — the unpin marker goes onto Y.
    await setItemStatus('Y', 'done')
    expect(await nextIds()).toEqual(['X'])
    expect(await pinnedNextId()).toBeNull()
    expect(await db.items.get('X')).toEqual(x)
    expect(await marker('Y')).toEqual([expect.any(String), false])
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['Y'])
  })

  it('undoDoesNotStealAPinMadeAfterwards', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await pinItem('a')
    const { spawned } = await setItemStatus('a', 'done')
    await pinItem('b')
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: spawned, referenceIds: [], wasPinned: true,
    })
    expect(await pinnedNextId()).toBe('b')
    expect(await nextIds()).toEqual(['b', 'a'])

    // The delete undo too.
    await pinItem('a')
    const refs = await deleteItem('a')
    await pinItem('b')
    await undoDelete(refs, 'a')
    expect(await pinnedNextId()).toBe('b')
  })

  it('undoRepinsWhenThePinWasOnlyUnpinnedSince', async () => {
    await seedItem({ id: 'a', status: 'next_action' })
    await seedItem({ id: 'b', status: 'next_action' })
    await pinItem('a')
    const { spawned } = await setItemStatus('a', 'done')
    await pinItem('b')
    await unpinItem('b')
    await undoComplete({
      sourceId: 'a', priorStatus: 'next_action', priorCompletedAt: null,
      spawnedIds: spawned, referenceIds: [], wasPinned: true,
    })
    expect(await pinnedNextId()).toBe('a')
  })
})

describe('M38 db / unpinning after an offline double pin', () => {
  it('unpinningTheWinnerDoesNotSurfaceTheStalePin', async () => {
    await seedItem({ id: 'a', status: 'next_action', pin_at: H1, pinned: true })
    await seedItem({ id: 'b', status: 'next_action', pin_at: H2, pinned: true })
    expect(await pinnedNextId()).toBe('b')
    await unpinItem('b')
    expect(await pinnedNextId()).toBeNull()
    // a keeps its old marker; b's newer unpin outranks it.
    expect(await marker('a')).toEqual([H1, true])
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['b'])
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

  it('editingAnOutrankedPinnedRowLeavesItsMarker', async () => {
    await seedItem({ id: 'a', status: 'next_action', pin_at: H1, pinned: true })
    await seedItem({ id: 'b', status: 'next_action', pin_at: H2, pinned: true })
    await updateItemText('a', { title: 'touched' })
    expect(await marker('a')).toEqual([H1, true])
    expect(await marker('b')).toEqual([H2, true])
    expect((await db.outbox.toArray()).map((e) => e.id)).toEqual(['a'])
    expect(await pinnedNextId()).toBe('b')
  })

  it('twoPinsLatestPinAtWins', async () => {
    await seedItem({ id: 'a', status: 'next_action', pin_at: H1, pinned: true })
    await seedItem({ id: 'b', status: 'next_action', pin_at: H2, pinned: true })
    await seedItem({ id: 'c', status: 'next_action' })
    expect(await pinnedNextId()).toBe('b')
    expect(await nextIds()).toEqual(['b', 'a', 'c'])
    // No repair write.
    expect(await db.outbox.count()).toBe(0)
  })

  it('aNewerMarkerHidesOlderPins', async () => {
    await seedItem({ id: 'a', status: 'next_action', pin_at: H1, pinned: true })
    await seedItem({ id: 'd', status: 'done', pin_at: H2, pinned: true })
    expect(await pinnedNextId()).toBeNull()
    // An unpin marker in Next hides the older pin too.
    await db.items.update('d', { status: 'next_action', pinned: false })
    expect(await pinnedNextId()).toBeNull()
  })

  it('pinOutsideNextIsNotShownAsPinned', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'lead', status: 'next_action', project_id: 'P', sort_key: 1, created_at: ts(1) })
    await seedItem({
      id: 'peer', status: 'next_action', project_id: 'P', sort_key: 2,
      pin_at: H9, pinned: true,
    })
    await seedItem({
      id: 'w', status: 'waiting_for', delegated_to: 'Bob',
      pin_at: H10, pinned: true,
    })
    await seedItem({ id: 'x', status: 'next_action', created_at: ts(2) })
    expect(await pinnedNextId()).toBeNull()
    expect(await nextIds()).toEqual(['lead', 'x'])
  })
})
