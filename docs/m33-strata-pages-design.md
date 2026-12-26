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
  - a title whose deleted page still has live blocks (the offline-add gap
    below): reviving its row would pull them into the renamed page. They
    show at that title's virtual page, where they can be moved or removed;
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
  - every block whose `refs` hold the old key, live or tombstoned, is
    rewritten with
    `retitleLinks` (`domain/links.ts`, on `parseLinks` tokens): `[[old]]` →
    `[[New]]`, `#[[old]]` → `#[[New]]`, `#old` → `#New`, or `#[[New]]` when
    the new title is not a bare tag word. A tombstoned block is rewritten so
    that undoing its delete brings back a link to the new title; one the
    rewrite would push past the bound is left as it is instead of refusing.
  - Links are rewritten only when they open this page. A page whose id is not
    its title's (a key match), while a live page holds that id, leaves them
    to that page and only moves itself.
  - `healRefs` runs first: the `refs` index is how links are found, and a
    tab running pre-M32 code can leave it stale.
  - Its `precondition` re-checks inside the transaction: the old page is
    still live with the same title and the same block rows, the new title is
    still free (no live row, no live blocks), the links still belong to the
    page, every rewritten text is unchanged, and no other block has started
    linking the old title. Otherwise nothing is written and the UI says "The
    page changed; try again."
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
  - Rename turns the heading into an input: Enter saves, Esc cancels (and
    since M42 a blur saves too; see `m42-strata-rename-on-blur.md`), and a
    refusal shows inline (`role="alert"`). On success the page
    opens at its new title, replacing the history entry, so Back does not
    land on the old title.
  - Delete asks inline ("Delete "Title" and its N blocks?"), never with
    `window.confirm`, then opens All pages, replacing the history entry so
    Back does not reopen the deleted page as an empty one.
  - The menu closes on a pointer-down outside it (Safari does not focus a
    clicked button, so a blur can't tell), or when Tab moves focus out.
  - The title input ignores Enter and Esc while an IME is composing.
- **Undo outside an editor:** Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z or Ctrl+Y (not
  Cmd+Y, as in the editor) now
  also work when no text field has focus (`ui/App.tsx`), so a delete can be
  undone from All pages, which has no editor.

## Known gaps
Both are rare for one user on two devices; a later milestone can address them.
- **A block added offline to a renamed or deleted page.** A device that is
  offline during a rename or a delete may add a block to the old page id.
  After sync, that block is live on a tombstoned page: no list or link leads
  to it, and it shows only if the old title is opened again.
- **An offline edit lost to a rename.** Sync is whole-row last-writer-wins,
  and a rename writes every block of the page (its `page_id`) and every block
  that links to it (its text) at a fresh HLC. An edit another device made
  offline to one of those blocks before the rename, and syncs after it, loses
  to the rename's row. Any rename that rewrites rows has this under whole-row
  LWW; it comes with the chosen design (re-key and rewrite links).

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
  bound, a deleted target with live blocks); the precondition when a text
  changed or a new link appeared mid-rename; tombstoned links rewritten (and
  one past the bound skipped); a key-matched page leaving the links to the
  page that owns them; stale `refs` healed first; the old title then
  opens a fresh virtual page; delete and its undo; `allPages` counts and the
  last edit; `pageList` sorting and filtering.
- `domain/links.test.ts`: `retitleLinks`.
- `db/links.test.ts`: a schema patch is no upgrade notice, and the heal still
  runs on a patched database.
- `ui/pages.test.tsx`: a cold `/pages` deep link, filter, sort, a row opening
  its page, the header link and the empty state; no menu on a daily or
  virtual page; rename by Enter (history replaced, links follow), a refusal
  inline and Esc; Enter and Esc ignored mid-IME-composition; the menu closing
  on a pointer-down outside; delete's confirmation, Cancel, the replaced
  history entry, and Ctrl+Z / Ctrl+Y (not Cmd+Y) on All pages.

## Fixes after review
- Rewrites tombstoned linking blocks too (undoing their delete linked the
  old title).
- Re-checks for blocks newly linking the old title inside the transaction.
- Refuses a title whose deleted page still has live blocks.
- A key-matched page no longer takes another page's links.
- Heals `refs` before finding links.
- The IME guard, delete's history replace, Ctrl+Y only, and closing the menu
  on a pointer-down outside.
- The offline-edit-lost gap is documented (above).

## Next
M34: search — done (`docs/m34-strata-search-design.md`). Then the GTD
hand-off, SilverBullet import and Markdown export.
