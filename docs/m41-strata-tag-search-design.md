# M41: Find a tag from the search box (v1.39.0)

## Why
M39 put tag chips on `/search`: `#inbox`, the 12 most used, and the rest
behind "More tags (N)". As tags pile up, scanning chips stops working. The
user wants to type to find a tag and filter by it.

## User decisions (2026-12-24)
- **`#` in the search box:** `#wor` lists matching tags under the box. A
  pick (Enter or a tap) adds the tag as a chip and removes the `#word` from
  the box. Plain words still search text.
- **A Tags section for plain words:** above Pages, the tags whose names the
  words match. A tap adds the chip.

## Design
Client-only (`web/strata`): no server, wire or schema change.

- **`matchTags(counts, q, picked, mode)`** (`db/queries.ts`, pure), over
  the list `tagCounts` already loads for the chips. Picked tags are left
  out; case and accents fold as in search. At most 8, with the total; ties
  keep `orderTags`' order (`#inbox`, then most used, then A–Z).
  - `'name'` (after `#`): an exact name, then a prefix, then a substring.
    Empty lists every tag; a zero-use `#inbox` is included, as it is a chip.
  - `'words'` (the box's query): every term must start a word of the name,
    through search's own `compile(parseQuery(q))`.
- **The `#` token** (`hashToken`, `ui/hashToken.ts`): the token the caret
  ends, at the text's start or after whitespace: `#wor`, or `#[[Big Pr` for
  a name with spaces. Inside a `#[[` it runs to the closing `]]`, or to the
  end of the caret's word when there is none, so a pick cuts the whole tag.
  A selection is no caret and opens no list, nor does a caret before a `#`
  or inside the `#[[` itself. A later `#word` (a `#` after whitespace) is
  its own token and wins over an unclosed `#[[` before it.
- **The list** under the box, which becomes a `combobox`: ↑/↓ move, Enter
  picks the highlighted (or first) tag, a tap picks. A pick adds the key
  through `setTags` (the URL replaced at once, so Back still leaves search
  in one step), cuts the token and one space beside it, and leaves the caret
  where the token was. The caret is only set in a focused box: on WebKit
  `setSelectionRange` could focus it and raise the keyboard. Escape closes
  it without clearing the box, for as long as the caret stays in that token
  (so an abandoned `#[[x milk` stops showing "No tags match"); leaving the
  token or starting another reopens it. A blur closes it. "No tags match #xyz", with no "New tag" row: a filter on a tag
  nothing carries finds nothing. IME keys are left alone, WebKit's
  committing Enter (`keyCode` 229) included. An unpicked
  `#word` still searches text.
- **The Tags section** in Results: while the query has terms and a tag
  matches; matched parts highlighted; "and N more" past 8. A tap adds the
  chip and clears the words, which found the tag and would otherwise narrow
  the tagged blocks. "Nothing matches" needs no tag match either.

## Tests
- `db/search.test.ts`, `matchTags (M41)`: the order, folding, picked tags,
  the cap and total, multi-word names, word starts.
- `ui/search.test.tsx`, `finding a tag from the box (M41)`: `hashToken`; the
  list and both kinds of pick (chip, box, caret, URL, history); Escape;
  blur; no match; a bare `#`; IME keys; ↓ into results with no list; the
  Tags section, its pick, picked tags left out, and "Nothing matches" when
  only a tag matches.
