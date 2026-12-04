# M33: Strata rename, delete and All pages (v1.27.0)

## Why
After M32 every page showed its linked references, but a page could not be
renamed or deleted, and nothing listed every page. M33 adds all three. Like
M31 and M32 it is client-only: no Go, wire, server or Dexie-version change.
The server keeps last-writer-wins per row and has no title uniqueness.

## User decisions (2026-12-04)
- **Rename re-keys the page.** Page ids stay `pageIdFor(title)`, so an id
  always matches its title.
- **Rename rewrites every `[[link]]`, `#tag` and `#[[tag]]`** that points at
  the old title.
- **Renaming onto a title that already has a page is refused.** No merge.
- **Delete** tombstones the page and all its blocks after a confirmation.
  Links to it stay as text and open an empty (virtual) page.

## Design
- **`renamePage(pageId, newTitle)`** (`db/mutate.ts`) returns `''` when done
  and otherwise the reason it refused, writing nothing. It refuses:
  - a virtual (unwritten) page or a daily page;
  - a title that fails `validTitle`, or has `[[`/`]]` or a bracket at either
    end (`bracketSafe`, the rule `mentionMatcher` uses: `foo]` would make
    `[[foo]]]`, which parses as `foo`);
  - an ISO date ("Dates are daily notes");
  - a title another live page has: the row at `pageIdFor(new)`, or a key
    match at another id, as in `pageForTitle`;
  - a rewrite that would pass the 20 000-character bound. The message quotes
    the start of the block.
- **The same key** ("deep learning" → "Deep Learning") keeps the id, so only
  the page's `title` is set.
- **Otherwise one `applyLocal`**, so it is one undo step and one sync batch:
  - the row at `pageIdFor(new)` is written live (a page tombstoned there
    earlier is revived; its old blocks stay tombstoned);
  - every block of the old page, live and tombstoned, gets the new
    `page_id`, so undoing an earlier block delete still lands on the page;
  - the old page row is tombstoned;
  - every live block whose `refs` hold the old key is rewritten with
    `retitleLinks` (`domain/links.ts`, on `parseLinks` tokens): `[[old]]` →
    `[[New]]`, `#[[old]]` → `#[[New]]`, `#old` → `#New`, or `#[[New]]` when
    the new title is not a bare tag word.
  - Its `precondition` re-checks inside the transaction: the old page is
    still live with the same title and the same block rows, the new title is
    still free, and every rewritten text is unchanged. Otherwise nothing is
    written and the UI says "The page changed; try again."
- **Undo** needs nothing new: `applyLocal` snapshots only the fields it
  writes, so undo puts back the `page_id`s, the old row, the old texts, and
  tombstones the new row (or restores the tombstone it revived).
- **`deletePage(pageId)`** tombstones the page and every live block on it in
  one `applyLocal`, with a precondition that the live blocks are the ones
  read. Not for virtual or daily pages; a day's blocks are still removed one
  by one.
- **All pages** (`/pages`, `ui/AllPages.tsx`): `allPages()` (`db/queries.ts`)
  reads every live block once and counts in memory, for every live non-daily
  page, its live blocks, its linked references (live blocks on other pages
  whose `refs` hold its key) and its last edit (the newest `updated_at` of the
  page and its blocks). It runs only while the screen is open, the cost model
  of unlinked mentions. `pageList` filters by a case-ignored substring of the
  title and sorts by last edit (the default), title or references. Each row
  links to `pagePath(title)`. The header links to it, with a 44 px hit area.
  `/pages` is extension-less, so the server's SPA fallback and the service
  worker's `navigateFallback` already serve it cold; `WithRoutes` is unchanged.
- **The page view** (`ui/PageView.tsx`, `ui/PageMenu.tsx`): a "⋯" button
  beside the heading of a written, non-daily page opens Rename and Delete.
  - Rename turns the heading into an input: Enter saves, Esc or a blur
    cancels, and a refusal shows inline (`role="alert"`). On success the page
    opens at its new title, replacing the history entry, so Back does not
    land on the old title.
  - Delete asks inline ("Delete "Title" and its N blocks?"), never with
    `window.confirm`, then opens All pages.
- **Undo outside an editor:** Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z or Ctrl+Y now
  also work when no text field has focus (`ui/App.tsx`), so a delete can be
  undone from All pages, which has no editor.

## Known gap
A device that is offline during a rename or a delete may add a block to the
old page id. After sync, that block is live on a tombstoned page, and no view
shows it. It is rare for one user on two devices; a later milestone can
surface such blocks.

## M32 leftovers
- **Schema patch versions:** the `versionchange` notice and the `ready`
  heal-skip compared raw IndexedDB versions, so a Dexie schema patch (version
  × 10 + 1) looked like an upgrade. Both now compare
  `schemaVersionOf(v) = Math.floor(v / 10)` with `SCHEMA_VERSION`.
- **The linear-mention timing test** used a 500 ms wall-clock bound that a
  slow core could miss; it is now 2000 ms, still far below the quadratic
  case.

## Tests
- `db/pages.test.ts`: a rename moves live and tombstoned blocks, rewrites
  `[[ ]]`, `#tag` and `#[[ ]]` on other pages and on the page itself, and
  undoes in one step; a same-key rename only sets the title; a tombstoned row
  at the new id is revived; each refusal (an existing title or key match, a
  date, a daily or virtual page, an empty, long or bracketed title, the text
  bound); the precondition when a text changed mid-rename; the old title then
  opens a fresh virtual page; delete and its undo; `allPages` counts and the
  last edit; `pageList` sorting and filtering.
- `domain/links.test.ts`: `retitleLinks`.
- `db/links.test.ts`: a schema patch is no upgrade notice, and the heal still
  runs on a patched database.
- `ui/pages.test.tsx`: a cold `/pages` deep link, filter, sort, a row opening
  its page, the header link and the empty state; no menu on a daily or
  virtual page; rename by Enter (history replaced, links follow), a refusal
  inline and Esc; delete's confirmation, Cancel, and Ctrl+Z on All pages.

## Next
Search, then the GTD hand-off, SilverBullet import and Markdown export.
