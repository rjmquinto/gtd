# M34: Strata search (v1.28.0)

## Why
After M33 a note could be reached by date, by link, by its references or
from All pages, but not by what it says. M34 adds offline full-text search
over page titles and block text. Like M31–M33 it is client-only: no Go,
wire, server or Dexie-version change.

## User decisions (2026-12-08)
- **Where:** a `/search` screen, opened from a header icon, Ctrl/Cmd+K or
  `/`. The query lives in the URL.
- **Matching:** every word must match, in any order, as a word prefix,
  ignoring case and accents. A `"quoted phrase"` must match as typed.
- **Results:** matching pages first, with "New page: …" when no title is the
  query, then matching blocks grouped by page in the References look. Blocks
  are read-only; a tap opens `/b/<id>`.

## Design
- **Matching** (`domain/search.ts`, pure):
  - `fold(text)` lowercases and strips accents (NFD, accent marks removed — not vowel signs — then NFC
    again so Hangul stays composed) code point by code point; `ß`/`ẞ` fold to
    `ss`, `ς` to `σ`, and `ł ŀ ø đ ħ ı æ œ` by table. It records, for every folded UTF-16 unit, where its source
    character starts (`map`) and ends (`ends`). A character that folds to
    nothing (a combining mark) widens the one before it, so a highlight
    covers the mark too.
  - `parseQuery(q)`: words split on whitespace; `"…"` is a phrase, an
    unclosed quote runs to the end. Terms are folded, a phrase's whitespace
    collapsed; empty ones are dropped; at most 10.
  - `compile(terms).match(text)` / `matchText(text, terms)` return the
    highlight ranges in the original text, or `null` when any term is
    missing. A term that starts with a letter or digit must start a word (no
    `\p{L}\p{N}` directly before it): `learn` finds "Learning", not
    "relearn". A term starting with punctuation (`#deep`, `[[deep`), or in a
    script written without spaces (Han, Hiragana, Katakana, Thai, Lao,
    Khmer, Myanmar: "深度" in "我喜欢深度学习"), may start anywhere. A phrase's space matches any run of whitespace. Every
    occurrence of every term is highlighted, mapped back, merged and sorted.
  - Link and tag syntax is plain text to the matcher, so `deep` finds
    `[[Deep Learning]]` and `#deep`.
  - Cost: a block is folded without the offset map (ASCII text is just
    lowercased) and each term is pre-tested with `includes`; only a block
    that matches every term is folded again with the map.
- **Query** (`search(q)`, `db/queries.ts`) → `{ pages, groups, marks, total,
  exact }`:
  - pages: live pages whose title matches, a daily page also by
    `friendlyDay` (the row shows the friendly name with the ISO date beside
    it, each with its own marks); an exact key match first, then the newest
    edit of the page or its blocks; at most 20;
  - blocks: one scan of the live blocks (`where('live').equals(1)`), the
    newest edited 100 (`MAX_RESULTS`) grouped by the exported `groupRefs`
    with `nest = false` (ancestor trail, no children); `total` counts all;
  - `exact`: a live page's `titleKey` is the query's.
  - No index. A token index would need Dexie version 3 and a `derive()`
    change; it can come later if the scan gets slow. The scan runs only while
    the search screen is open with a query that has terms.
- **Route** (`nav.ts`): `{ kind: 'search', q }` from `/search` and `?q=`;
  `searchPath(q)`; `readRoute` reads `location.search` too, and `navigate`
  compares path and query. The debounced query replaces the history entry, so Back leaves
  search in one step; opening a result pushes, so Back returns to the
  results with the query. `/search` is extension-less, so the SPA fallback
  and the service worker's `navigateFallback` serve it cold.
- **Entry points:** a 44 px search icon ("Search") in the header beside All
  pages; in `App`, Ctrl+K (Cmd+K on a Mac) anywhere (even while editing a
  block, whose textarea is blurred first) and `/`
  outside a text field, select or contenteditable. Both go through
  `openSearch()`: elsewhere it opens `/search`, whose box focuses on mount;
  on `/search` it focuses and selects the box.
- **Screen** (`ui/SearchView.tsx`): `<input type="search">` "Search notes",
  focused on mount, a 150 ms debounce before `search` runs in
  `useLiveQuery`. "Type to search pages and notes" with no terms; "Nothing
  matches “…”" when nothing does. The offered title is the query with
  quotes and a leading `#` dropped, normalized; "New page: <title>" shows
  when no live title — nor a daily page's friendly name — has its key and it
  is a valid, bracket-safe title that is not an ISO date. Results carry
  their query and render only when it is the current one, so a new query
  never shows the last one's results. Blocks render with
  References' exported `Group`/`Entry`/`RefRow`, given `marks`; `BlockView`
  now clips marks to every piece of a link (brackets, `#`, inner text), so a
  match inside a link is highlighted. Over the cap: "Showing the 100 most
  recently edited of N". ↓ from the box focuses the first result; rows are
  ordinary links (no custom roving focus).

## Tests
- `domain/search.test.ts`: fold offsets for `é`, a combining mark, `ß`,
  `İ` and an astral character; quotes, an unclosed quote and the 10-term
  cap; `learn` matching "Learning" but not "relearn"; every term required in
  any order; a phrase across a run of whitespace; `deep` inside
  `[[Deep Learning]]` and `#deep`; accents and case; ranges merged.
- `db/search.test.ts`: an empty query; an exact title first, then the last
  edit; a daily page by friendly name and by ISO date; blocks grouped by
  page with breadcrumbs, newest first, tombstones excluded; a tombstoned
  page; both caps and the total.
- `ui/search.test.tsx`: the header icon, Ctrl+K (from inside a block being
  edited, and Cmd+K selecting the box on `/search`) and `/` opening search
  focused; `/` typed inside a block stays text; typing replacing `?q=`
  without new history entries; pages before blocks, with marks; a tap on a
  block opening `/b/<id>` and Back returning to the results; a link inside a
  result followed (and highlighted); "New page" opening the page and hidden
  on an exact match; the no-match message; a cold `/search?q=deep` and ↓
  into the results.

## Review round 1
- **Typing lost to Ctrl/Cmd+K.** `BlockEditor`'s unmount only cleared the
  300 ms save timer, so keys typed just before a route change were dropped,
  and with no blur (Firefox, on removal) the toolbar kept targeting the gone
  editor. The unmount now flushes and calls `releaseActive` (a no-op if
  another editor took focus meanwhile); Ctrl/Cmd+K also blurs the textarea.
- **Ctrl+K on a Mac** is a text field's "delete to end of line": there only
  Cmd+K opens search.
- **"New page" from a quoted or tag query** (`"Project X"`, `#deep`)
  offered a title with the quotes or `#`; a daily page's friendly name was
  offered as a new page. Both fixed in `search()` (`title`, `exact`).
- **Stale results** for a new query while its scan ran: results now carry
  `q` and render only when it matches.
- **CJK:** the word-start rule is skipped for scripts written without
  spaces.
- **Overlapping marks** (pre-existing in `BlockView`): merged, so no text is
  drawn twice.
- Tests: `ui/search.test.tsx` "review round 1" (Ctrl+K saves the typing; an
  editor unmounted with no blur saves and releases the toolbar; quoted and
  friendly-name queries; a `#tag` query; Mac keys; overlapping marks; no
  stale results), `domain/search.test.ts` (no-space scripts).

## Review round 2
- **The unmount save revived gone blocks.** Round 1's unmount flush went
  through `saveBlock`, which re-creates a missing or tombstoned row, so a
  block deleted by a pull, or merged away, while its typing was unsaved came
  back. The unmount now uses `setBlockText`, which writes only into a live
  block and re-checks that inside the transaction (`precondition`);
  `saveBlock` keeps re-creating for the placeholder and undo.
- **Words after CJK text:** a character of a script written without spaces
  now ends a word, so "Python" in "新しいPythonで" and "3" in "第3章" are
  found.
- **Only accents fold away:** combining diacritics (U+0300–036F and the
  extended blocks), Hebrew points and Arabic harakat. Indic and Thai vowel
  signs stay, so "कताब" no longer finds "किताब".
- **The offered title** also drops a surrounding `[[ ]]` or `#[[ ]]`.
- **Page cap:** `pageTotal`, and "Showing the first 20 of N pages".
- **Ctrl/Cmd+K** is ignored mid-IME-composition and in a plain text input
  (a page rename in progress would be lost); search boxes still take it.
- **Back to search** does not refocus the box (`cameFromHistory` in
  `nav.ts`), so a phone's keyboard does not cover the results.
- **Tooltip:** ⌘K on a Mac (`ui/platform.ts`, shared with `App`).
- **Dismissed:** "the ASCII fast path is all-or-nothing, so one smart quote
  sends the whole block through normalize". `foldChar` returns
  `c.toLowerCase()` for an ASCII character before any `normalize`, so only
  the non-ASCII characters are normalized; what remains is a per-character
  loop, linear in the text.
- Tests: `ui/search.test.tsx` "review round 2" (a pull deleting the block
  being typed in; a merged-away block; IME and the rename input; the
  tooltip; the page count) and Back not refocusing; `domain/search.test.ts`
  (after CJK, vowel signs, Hebrew points); `db/search.test.ts` (`[[ ]]`
  titles, `pageTotal`).

## Review round 3
- **A page the query names was missing.** `[[Deep Learning]]`,
  `#[[Deep Learning]]` or `#deep learning` set `exact` (no offer) but the
  raw terms (`[[deep`, `#deep`) missed the title, so "Nothing matches". A
  page whose key the query names is now always listed (unmarked if the
  terms miss).
- **History rate limit.** `replaceState` ran on every keystroke; WebKit
  throws after 100 calls in 30 s. The URL now follows the debounced query,
  and `navigate` catches a refused history call (the URL stays, nothing
  breaks).
- **Marks are word characters.** With vowel signs kept, a letter after one
  counted as a word start ("ताब" inside "किताब"); `\p{M}` now joins
  `\p{L}\p{N}`.
- **Final sigma** `ς` folds to `σ`, so "ΛΌΓΟΣ" finds "λόγος".
- **↓ while an IME composes** is left to the IME.
- **A friendly day name** ("Tuesday, 8 December 2026") is never offered as
  a new page (`parseFriendlyDay`, `domain/dates.ts`): that day is a daily
  note.
- **Ctrl/Cmd+K by key code** too (`e.code === 'KeyK'`), for non-Latin
  layouts.
- **Inner quotes:** only the quotes at the query's ends are dropped from the
  offered title; a title with an inner quote (`foo"bar`, searched as `foo`
  and the phrase `bar`) is not offered.
- Tests: `ui/search.test.tsx` "review round 3" and the updated `#tag` test;
  `domain/search.test.ts` (marks, final sigma); `domain/domain.test.ts`
  (`parseFriendlyDay`); `db/search.test.ts` (inner quotes, named pages).

## Review round 4
- **Ctrl/Cmd+K by key code** fired on Colemak Ctrl+E and Dvorak Ctrl+T
  (their K position). `e.code === 'KeyK'` now counts only when `e.key` is
  not a Latin letter (a Cyrillic layout).
- **A save racing a tombstone.** Round 2's in-transaction live check in
  `setBlockText` also applied under `saveBlock`, which ignored the refusal:
  typing into a block tombstoned between the read and the write was lost.
  `setBlockText` now returns whether it wrote; on a refusal `saveBlock`
  takes its re-create path, as it does for a tombstone it reads. The
  unmount save stays live-only.
- **Back after a quick click.** A result opened within the 150 ms debounce
  left the older `?q=` in history. A click inside the results now first
  writes the box's query (`onClickCapture`).
- **Modified clicks** (Ctrl/Cmd/Shift/Alt, or not the main button) on the
  header's search icon and the result rows are left to the browser.
- **Letters with no decomposition** fold by table: `ł ŀ ø đ ħ ı` → `l l o d
  h i`, `æ œ` → `ae oe` (two units, both mapped to the one source letter),
  beside `ß` → `ss`.
- Tests: `ui/search.test.tsx` "review round 4"; `db/search.test.ts`
  (`setBlockText`'s result, `saveBlock` after a mid-save tombstone);
  `domain/search.test.ts` (the table and its offsets).

## Next
M35: Markdown export (`docs/m35-strata-export-design.md`); then the
SilverBullet import and the GTD hand-off.
