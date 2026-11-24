# M30: Strata outliner editing (v1.24.0)

## Why
M29's daily notes were flat blocks. An outliner is its structural editing, so
M30 adds nesting, split and merge, moving, collapse, zoom, outline paste and
undo, on the laptop keyboard and on the phone. It's client-only: the M29 data
model (`parent_id`, `sort_key`, `collapsed`) already carried all of it. No
Go, wire, migration or Dexie-version change.

## User decisions
- The bullet zooms in; an arrow beside it (only with children) collapses.
- The phone gets a toolbar above the keyboard: outdent, indent, move up and
  down, undo, redo.
- Enter at the end of a block with expanded children starts a first child.

## Design
- **`domain/outline.ts` is pure.** Each edit returns row patches and the next
  caret, computed on the display tree, so a repaired orphan behaves as top
  level and the repair is written back on touch.
- **`db/mutate.ts` writes each edit as one transaction.**
- **Undo:** `applyLocal` snapshots every touched row inside the transaction.
  Undo replays those states as a new edit at fresh HLCs (never a rollback), so
  it syncs and LWW holds. 200 steps, session only.
- **Split at caret 0** inserts above rather than moving the text to a copy:
  M31's block references will point at block ids, and a block must not hand
  its identity away.
- **Outdent** leaves the following siblings under the old parent, as Roam
  does.
- **Routing** is two routes, `/` and `/b/<id>`, handled by a few lines of
  `pushState`; the existing SPA fallbacks already serve `/b/…`.

## Found while building
- **Pasted text lost its trailing space at the join:** "paper two " +
  "later" came out as "paper twolater". Pasted lines now keep their text as
  pasted.
- **A command's own text change didn't show in the focused block.** Split,
  merge, undo and paste all appeared not to work, because the editor ignored
  stored changes while focused. It now ignores them only while there is
  unsaved typing; commands save first, so their results show.
- **After a merge the caret jumped to the end**, because the merged text
  rendered after focus was placed. The requested caret is now re-applied
  after that render, until the user types.
- **The empty-scope placeholder remounted** when its row was created, losing
  focus, because it was rendered by a different component. It now renders
  through the same `Row` as a real block.

## Not in M30
- multi-block selection;
- drag and drop;
- moving a block across parents with Alt+Shift (it stops at the sibling
  list's ends; indent/outdent cross levels);
- sort-key renumbering (unreachable in normal use).

## Next
M31: `[[links]]` and `#tags` (tags are pages), the page view, and linking
creates the page.
