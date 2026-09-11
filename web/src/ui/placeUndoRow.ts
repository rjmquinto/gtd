import type { ItemRow } from '../db/schema'

// placeUndoRow is ItemList's undo-row placement logic, pulled into its own
// pure module for two reasons.
//
// First, correctness: `items` (from Dexie's liveQuery) and `anchor`/
// `undo.pending` (plain React state, set synchronously by `deleteRow` the
// instant `deleteItem` resolves) are updated by two INDEPENDENT async
// sources with no ordering guarantee between them — there is no guarantee
// the liveQuery has already dropped a just-tombstoned row by the time its
// undo row starts showing, so `items` can still contain it for a render or
// two. The anchor's id is filtered out of `visible` UNCONDITIONALLY (not
// only when found), so the row and its undo placeholder are never both on
// screen: one is a pure function of the other's state rather than of a
// second, independent data source. This module exists so that invariant is
// pinned by a deterministic unit test instead of relying on a real timing
// race to show up (or not) in an integration test.
//
// Second, the react-refresh boundary: a component file that also exports a
// plain function trips `react-refresh/only-export-components`. Same fix as
// `src/ui/dates/whenSeed.ts` for the identical reason.
export function placeUndoRow(
  items: ItemRow[],
  anchor: { id: string; createdAt: string } | null,
  pending: { kind: string; refs?: { kind: string; id: string }[] } | null,
): { visible: ItemRow[]; at: number } {
  const isAnchored =
    pending?.kind === 'delete' &&
    anchor !== null &&
    (pending.refs ?? []).some((r) => r.kind === 'item' && r.id === anchor.id)
  if (!isAnchored || anchor === null) {
    return { visible: items, at: 0 }
  }
  const visible = items.filter((it) => it.id !== anchor.id)
  // `items` is newest-first, so the deleted row sat just before the first item
  // older than it. Nothing older on screen -> it was the last row.
  const i = visible.findIndex((it) => it.created_at < anchor.createdAt)
  return { visible, at: i === -1 ? visible.length : i }
}
