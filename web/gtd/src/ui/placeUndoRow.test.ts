import { describe, expect, it } from 'vitest'
import type { ItemRow } from '../db/schema'
import { placeUndoRow } from './placeUndoRow'

// `items` and `anchor`/`pending` are two independent async sources in
// ItemList.tsx (Dexie's liveQuery vs. plain React state set synchronously by
// `deleteRow`) with no ordering guarantee between them. Under load, `items`
// can still contain the just-deleted row for a render or two after its undo
// row starts showing — a real occurrence caught by a full-suite run, not a
// hypothetical. These tests feed exactly that adversarial input (the anchor's
// row still present in `items`) rather than trying to reproduce the timing.
const row = (id: string, createdAt: string): ItemRow =>
  ({ id, created_at: createdAt }) as ItemRow

const pendingDelete = (id: string) => ({
  kind: 'delete',
  refs: [{ kind: 'item', id }],
})

describe('placeUndoRow', () => {
  it('dropsTheAnchoredRowEvenWhenItemsHasNotCaughtUp', () => {
    // The exact adversarial case: 'c' was deleted, but the stale `items` array
    // still contains it (the liveQuery has not re-run yet).
    const items = [
      row('e', '105'),
      row('d', '104'),
      row('c', '103'), // stale — already tombstoned
      row('b', '102'),
      row('a', '101'),
    ]
    const { visible } = placeUndoRow(
      items,
      { id: 'c', createdAt: '103' },
      pendingDelete('c'),
    )
    expect(visible.map((it) => it.id)).toEqual(['e', 'd', 'b', 'a'])
  })

  it('placesAtTheAnchoredRowsOriginalIndexOnceItemsHasCaughtUp', () => {
    // The row is already gone from `items` (the ordinary, non-racy case).
    const items = [row('e', '105'), row('d', '104'), row('b', '102'), row('a', '101')]
    const { visible, at } = placeUndoRow(
      items,
      { id: 'c', createdAt: '103' },
      pendingDelete('c'),
    )
    expect(visible.map((it) => it.id)).toEqual(['e', 'd', 'b', 'a'])
    expect(at).toBe(2) // between 'd' (104) and 'b' (102)
  })

  it('placesAtTheEndWhenTheAnchoredRowWasTheOldestOnScreen', () => {
    const items = [row('e', '105'), row('d', '104'), row('b', '102')]
    const { at } = placeUndoRow(
      items,
      { id: 'a', createdAt: '101' },
      pendingDelete('a'),
    )
    expect(at).toBe(items.length)
  })

  it('placesAtTheStartWhenTheAnchoredRowWasTheNewestOnScreen', () => {
    const items = [row('d', '104'), row('b', '102'), row('a', '101')]
    const { at } = placeUndoRow(
      items,
      { id: 'e', createdAt: '105' },
      pendingDelete('e'),
    )
    expect(at).toBe(0)
  })

  it('isANoOpWithNoPendingUndo', () => {
    const items = [row('a', '101')]
    expect(placeUndoRow(items, null, null)).toEqual({ visible: items, at: 0 })
  })

  it('isANoOpWhenThePendingUndoIsForADifferentRow', () => {
    // The anchor and the pending undo are tied by id on purpose: a stale
    // anchor left over from a previous delete must never suppress a row that
    // is not the one currently being undone.
    const items = [row('a', '101'), row('b', '102')]
    const { visible, at } = placeUndoRow(
      items,
      { id: 'a', createdAt: '101' },
      pendingDelete('b'), // undoing a DIFFERENT row than the stale anchor names
    )
    expect(visible).toBe(items)
    expect(at).toBe(0)
  })

  it('isANoOpForACompletionUndoEvenIfAnAnchorIsSet', () => {
    // placeUndoRow only ever positions a DELETE undo; ItemList has no
    // "complete" verb (see the file header), but the guard is here in case one
    // is ever added without updating this function to match.
    const items = [row('a', '101')]
    const { visible, at } = placeUndoRow(
      items,
      { id: 'a', createdAt: '101' },
      { kind: 'complete', refs: [{ kind: 'item', id: 'a' }] },
    )
    expect(visible).toBe(items)
    expect(at).toBe(0)
  })
})
