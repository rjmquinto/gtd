# M42: A page rename saves when the title box loses focus (v1.40.0)

## Why
Strata's rename (M33) saved only on Enter; a click outside the title box
threw the typed title away. The user wants a click away to save, as most
title fields do.

## Design
Client-only (`web/strata/src/ui/PageMenu.tsx`, `RenameTitle`): no server,
wire or schema change.

- A blur calls the same `save()` as Enter. An unchanged title (after
  `normalizeTitle`) closes with no write.
- Esc cancels: it sets a `closed` ref first, so the blur that follows (the
  unmount, or focus moving) does not save. A finished save sets it too, and
  `busy` keeps Enter plus its blur to one save.
- A refused title (empty, `[[`, a date, taken, an orphan, PAGE_CHANGED)
  keeps the input open with its inline error and the typed text, as Enter
  does.
- A blur while the window has no focus (`document.hasFocus()` false, or the
  page hidden) is an app or tab switch, not a click away: it does not save,
  and the input stays open. The browser gives focus back to it on return.
- A click on a link blurs the input before the click navigates, and the save
  is async. After a successful save the page navigates to its new title only
  if `readRoute()` still shows the page the save started on; otherwise only
  the rename is written and the user stays where they went.
- A click into the page's own outline: the redirect to the new title
  remounts `PageView` (keyed by title, and the page id changes with the
  title, so no key survives a rename), which would drop the editor the user
  just opened. Block ids survive a rename, so the save asks `requestFocus`
  for that block after navigating: the focused editor's block and caret, or
  the block view the blur went to (caret at the end). Re-keying `PageView`
  was the riskier option: every flow that relies on a fresh view per title
  would need re-checking.
- A rename that lands after the user left (a click on a link, or the
  unmount save) is noted in `ui/renamed.ts` (in memory, old title key → new
  title; earlier entries that led to the old title are repointed, so chains
  resolve in one step). Enter and the stayed path already replaced the
  entry, so they note nothing. On Back or forward only
  (`cameFromHistory()`), `PageView` on a virtual page with no blocks whose
  title is noted, and whose new title is a written page, replaces the
  history entry with the new title. So Back after a rename saved by a link
  click (or by leaving) opens the renamed page, not an empty one, while a
  link or "New page: <old>" from Search still opens the old title so it can
  be written. An undone rename makes the old page written again, and a block
  at the old id (a device offline during the rename) gives it content:
  neither redirects.
- A blur on a pointer-down (desktop: blur fires on mouse-down) waits for the
  pointer-up and its click, plus a macrotask, before writing. The write moves
  the page's blocks to the new id, emptying its outline, so writing first
  would pull the link or block out from under the pointer and lose the click.
- Every rename write (blur, Enter, unmount) goes through `trackSave`, so the
  header's reload waits for it.
- Leaving with no blur (Firefox fires none when a focused element is
  removed, e.g. on Back): the unmount saves the typed title unless `closed`
  or `busy`, and never navigates.
- A refusal after leaving by a link is dropped: Strata has no app-wide
  notice or toast to show it in.
- Undo is unchanged: `renamePage` is one `rename page` step.

## Tests (`src/ui/pages.test.tsx`, "M42: a rename saves on blur")
A click outside saves and replaces the history entry; an unchanged title
closes with no write; Esc then a blur saves nothing; a refused title keeps
the input and error, then Enter saves the fixed one; Enter saves once; a blur
with the window unfocused saves nothing; a link click mid-rename saves and
lands on the link's page. jsdom's `document.hasFocus()` is false whenever no
element has focus, so the tests stub it.

Review round 1 added ("M42 review"): a click into a block mid-rename keeps
editing it on the renamed page; Back after a link-click rename opens the
renamed page; an undone rename, or an old title with blocks again, is not
redirected; leaving with no blur saves without navigating.

Review round 2 added: after an Enter rename, "New page" from Search opens
the old title and typing creates it; after a link-click rename, a [[old]]
link opens the old title; a blur on a mouse-down on a link writes only after
the click, which follows the link; a reload (settleSaves) waits for a blur's
rename; `renamed.test.ts` checks chains and a rename back.
