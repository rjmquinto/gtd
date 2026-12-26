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
- Undo is unchanged: `renamePage` is one `rename page` step.

## Tests (`src/ui/pages.test.tsx`, "M42: a rename saves on blur")
A click outside saves and replaces the history entry; an unchanged title
closes with no write; Esc then a blur saves nothing; a refused title keeps
the input and error, then Enter saves the fixed one; Enter saves once; a blur
with the window unfocused saves nothing; a link click mid-rename saves and
lands on the link's page. jsdom's `document.hasFocus()` is false whenever no
element has focus, so the tests stub it.
