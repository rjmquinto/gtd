# web/strata

Sub-root: Strata's frontend is its own npm project with its own build. It
inherits every root DOX rule and does not weaken any.

## Purpose
The Strata PWA: an offline-first outliner that is both the web app (the
user's browser-only work laptop) and the installed Android app. All reads and
writes go to IndexedDB (Dexie); a background loop reconciles with `stratad`
through `GET`/`POST /api/sync`. The UI never awaits the network.

## Ownership
Owns everything under `web/strata/`: `src/`, `index.html`, the Vite / TS /
Tailwind / ESLint config, `public/` (hand-written manifest, `icon.svg`,
committed `icons/*.png` from `npm run icons`), `scripts/gen-icons.mjs`, the
committed `dist/`, and `web.go` (package `stratweb`, `//go:embed all:dist`,
used by `cmd/stratad`).

Not owned: the wire contract and the merge (`../../internal/strata`), the
HLC's normative definition (`../../internal/platform/hlc`).

## Local Contracts
- **Toolchain:** the same exactly-pinned dependencies as `../gtd`
  (`npm ci` only). The two projects never import each other.
- **Copied from `../gtd`, keep in step** (the sibling-app rule in
  `../DOX.md`):
  - `src/sync/hlc.ts` is **byte-identical** to gtd's (`hlcCopyIsIdenticalToGtds`);
  - `src/sync/client.ts`, `src/pwa/register.ts`, `src/storage/persist.ts`
    and `src/version.ts` are verbatim;
  - `src/sync/loop.ts`, `src/db/applyRemote.ts`, `src/db/meta.ts` and
    `src/ui/Login.tsx` are adapted copies.
  
  A sync-guarantee fix in one belongs in both.
- **Sync guarantees (gtd's):**
  - one Dexie transaction per pulled page, cursor included;
  - push then pull;
  - compare-and-clear;
  - a losing local row is adopted, never re-stamped;
  - a `reset` pull re-enqueues locally newer rows at their existing HLC;
  - the service worker caches **no** API response (`runtimeCaching: []`, the
    `/api/` and `/healthz` deny list).
- **One write path:** `src/db/mutate.ts`. Every write stamps an HLC, validates
  the row exactly as the server will (`domain/validate.ts`, the shared fixture
  `../../internal/strata/store/testdata/validate_fixture.json`), and upserts
  one outbox entry, all in one transaction. Screens read through
  `src/db/queries.ts` inside `useLiveQuery`. The one exception is a
  client-only derived field: `healDerived` (`db/schema.ts`) rewrites only
  `refs` and `tags` — no HLC, no validation, no outbox entry — since they
  never sync.
- **Daily notes:** a daily page's id is `daily-YYYY-MM-DD`, its title the ISO
  date; the heading shows `friendlyDay` ("Tuesday, 24 November 2026",
  hand-formatted, no locale data).
  - An empty day shows one placeholder block and writes nothing.
  - The placeholder's id is minted up front, so the placeholder and the block
    it becomes are one editor (same key, same list): the caret and the typed
    text survive the rows being created on the first keystroke.
- **Sort keys** (`domain/sortKey.ts`) are base-62 fractions; plain string
  order is numeric order. `between(a, null)` (an append) steps one digit
  rather than halving, so the key grows one character per ~61 appends; inserts
  between two blocks halve the gap. 64 characters is the server's bound.
  The SilverBullet import (M36) mints sibling keys in Go
  (`../../internal/strata/importsb` `SortKeys`); `domain.test.ts` asserts
  that `compareKeys` orders them and `between` fits around them, from
  `../../internal/strata/importsb/testdata/sortkeys_fixture.json`. The GTD
  hand-off (M40) appends a day's link with a Go port of the append branch
  (`KeyAfter`); `domain.test.ts` asserts `between(a, null)` against the same
  pairs, `../../internal/strata/importsb/testdata/keyafter_fixture.json`, so
  a change to the append goes into both. The empty-day placeholder's `"V"`
  is the hand-off's floor too.
- **The tree is repaired for display only** (`domain/tree.ts`): a block whose
  parent is missing, tombstoned, on another page or in a cycle is drawn at the
  top level. The export draws the same tree with a Go copy
  (`../../internal/strata/export`); both assert
  `../../internal/strata/export/testdata/tree_fixture.json`, so a change to
  `buildTree` or `compareKeys` goes into both.
- **Outline edits (M30) are computed, then written.** `domain/outline.ts` is
  pure: indent, outdent, move, split, mergeUp/mergeDown, setCollapsed and
  paste each return row patches plus where the caret goes. They work on the
  display tree, so a repaired orphan behaves as top level and its effective
  parent is written back when the user touches it. `db/mutate.ts` loads the
  page's live blocks, computes, and writes in ONE `applyLocal` (one
  transaction, one undo step). The rules:
  - `indent` → the last child of the previous sibling (expanding it);
    `outdent` → the sibling right after the parent, with following siblings
    staying put (Roam's rule); neither crosses the zoom root;
  - `move` swaps with a sibling and never crosses into another parent;
  - `split`: at the end of a block with expanded children → a new first
    child; at the end → a new next sibling; at caret 0 of a non-empty block → a
    new block ABOVE (a block never hands its identity to a copy); mid-text →
    the tail moves to the new block;
  - `mergeUp` (Backspace at 0): an empty childless block is deleted; otherwise
    its text joins the previous visible block, its children move to that
    block's end, and it is tombstoned. `mergeDown` is mergeUp of the next
    visible block;
  - paste: tabs or 2-space steps nest, `- `/`* `/`1. ` markers are stripped,
    blank lines dropped, text over 20 000 characters split; the first line
    joins at the caret and the text after the caret ends up on the last
    pasted block — unless joining would pass the bound, in which case that
    part starts its own block.
- **Undo is a forward write** (`db/undo.ts`). `applyLocal` reads every row
  it touches inside its transaction and snapshots **only the fields its ops
  write** (plus `deleted_at` when it tombstones); undo writes those back at
  fresh HLCs (a row that did not exist is tombstoned), so undo syncs like any
  edit and never reverts a field the edit did not touch — such as text another
  device changed meanwhile. 200 steps, session only, cleared
  on sign-out. Every structural edit and every typing pause is one step.
- **The editor saves in order** (`BlockEditor`'s promise chain): 300 ms after
  typing stops, on blur, and before any command runs. It takes a stored change
  (a pull, or a command's own result) unless there is unsaved typing, and
  re-places a requested caret after that change renders. A focus request is
  consumed once acted on (`consumeFocus`), so a remount never replays it. A
  command that throws is caught. An editor unmounted while focused (a route
  change; Firefox fires no blur on removal) saves its typing with
  `setBlockText` — into a live block only, re-checked in the transaction, so
  a block deleted by a pull or merged away is never brought back (it returns
  false then; `saveBlock` instead re-creates, as for a tombstone it read) — and
  releases the active editor (`releaseActive`, only if it is still this
  one), so the toolbar never targets a gone editor.
- **`saveBlock` (re-)creates** a missing or tombstoned row — an empty scope's
  placeholder keeps its id, and undo may have tombstoned that block.
- **Keymap** (all through `BlockEditor` → `Outline`'s one `run`): Enter
  split (never a newline; nothing in an empty placeholder) · Shift+Enter
  newline · Tab / Shift+Tab indent / outdent · Backspace at
  start merge up · Delete at end merge down · ↑ on the first / ↓ on the last
  *visual* line (a hidden mirror measures where the caret's line sits, so a
  wrapped paragraph is navigable; without layout it falls back to newlines)
  previous / next visible block at the same column · Alt+Shift+↑/↓
  move · Ctrl+↑/↓ collapse / expand · Ctrl/Cmd+Z undo · Ctrl/Cmd+Shift+Z or
  Ctrl+Y redo · a paste with newlines becomes an outline.
- **The phone toolbar** (`ui/Toolbar.tsx`) shows only while a block is
  edited, sits above the on-screen keyboard (`visualViewport`), and has six
  44 px buttons that act on pointer-down with the default prevented, so the
  textarea keeps focus. It runs the active editor's command (`ui/editing.ts`).
- **Rows:** a collapse arrow only when the block has children; a bullet that
  zooms in (a collapsed block's bullet wears a ring). Both have a hit area
  enlarged past their 24 px box.
- **Routes** (`src/nav.ts`, no library): `/` daily notes, `/b/<id>` a zoomed
  block (breadcrumb, editable heading — undo and redo work there, and a paste
  goes in as text — its children as the outline, a placeholder when it has
  none; a gone block, or a malformed link, says so), `/p/<title>` a page
  (M31) — by title, since a linked page may not be written yet —
  `/pages` All pages (M33) and `/search?q=…&tag=…` search (M34, tags M39). `readRoute` reads
  the path and the query string; `navigate(path, { replace })` replaces the
  history entry (a rename, a search query as it is typed) and is a no-op
  only when path and query are unchanged. Every route is extension-less or
  under `WithRoutes`, so it opens cold and offline.
- **Links and tags (M31)** (`domain/links.ts`; `parseLinks`, `titleKey`
  and `pageIdFor` have a Go copy in `../../internal/strata/export/links.go`
  for the export's link rewrite, both asserting
  `../../internal/strata/export/testdata/links_fixture.json` — change both): `[[Title]]`, `#tag` (letters,
  digits, `_ - /`, at the start or after whitespace or an opening bracket) and
  `#[[Multi word]]`. Only `[[Title]]` links to a page; a tag is no page
  (M39, below). Malformed syntax, URL
  `#fragments` and titles over 500 characters stay plain text. Titles match
  ignoring case and spacing (`titleKey`); a page keeps the casing it was first
  written with.
- **Tags (M39)** come from the text: a tag exists while a live block's text
  carries it, with no table and no row. Its key is `titleKey(name)`,
  compared only, never hashed into an id (`pageIdFor` is for pages).
  `tagKeys` gives a text's keys; `refKeys`, `linkedTitles` and
  `retitleLinks` cover `[[links]]` only, so a tag is no linked reference, no
  All pages reference, never rewritten by a rename and never offered by `[[`
  autocomplete. `mentionMatcher` still treats a tag's span as taken. Pages
  that once existed only through a tag stay ordinary pages.
- **Page ids are deterministic:** `pageIdFor(title)` is `daily-YYYY-MM-DD`
  for an ISO date (so `[[2026-11-24]]` is that day's note) and otherwise `t-` +
  the first 32 hex of SHA-256 of the title key (`domain/sha256.ts`, pure —
  `crypto.subtle` needs a secure context). Two devices writing on one new
  page write one row. `pageForTitle` falls back to a key match (a page whose
  id is not its title's) and then to a **virtual** page.
- **A page is stored with its first block** (`saveBlock` with a `title`
  scope writes the page row in the same transaction). A link alone — or a
  half-typed one — never creates a page.
- **Display and edit modes:** a block not being edited renders (`BlockView`)
  its text exactly, links and tags as links (a link to `/p/<title>`, a tag
  to `/search?tag=<key>`), brackets shown faintly; the view
  is a focusable element named like the editor. A tap outside a link (caret
  where the tap landed, via `caretPositionFromPoint`/`caretRangeFromPoint`,
  else the end), Enter or Space on the view itself (not on a link inside it,
  so Enter follows a focused link), or a focus request switches to the
  textarea; blur switches back.
  The empty-scope placeholder is always a textarea.
- **Autocomplete:** `[[` closes itself; while the caret is in an unclosed
  `[[…` (`openLinkAt` `kind: 'link'`), up to 8 titles from
  `linkTitles()` (live pages plus linked-only titles, one per key) show —
  an exact key match first, then prefix, then substring matches — plus
  "New page: …". In a `#tag` or `#[[…` being typed (`kind: 'tag'`; `#[[`
  only where `parseLinks` starts a tag — `todo:#[[x` is a link) the list
  opens only once a keystroke inserts or deletes text in the tag (the
  editor's `typed`), never because the caret landed there (edit mode, a
  tap, arrow keys); the caret leaving the tag, or a stored change such as
  undo, ends that typing, and only at the tag's end (the word's end, by code
  point, or right before its `]]`): inside a finished tag it stays shut, so
  Enter and Tab split or indent. The block's own tag, whole in the text
  before that typing began, counts as an exact match and goes first, so
  Enter keeps it rather than taking a longer tag. The
  list ("Tag suggestions") offers existing tags instead (the tag filter's order,
  shown as `#name`; a zero-use `#inbox` is a Search chip only, never offered
  here), then "New tag: …" when no tag has the typed key — taking it keeps
  what was typed and closes an unclosed `#[[`. The
  block being edited counts from the editor's text minus the tag being typed
  (`tagCounts(skip)` + `withTextTags`), never from its stored row, so a
  half-typed tag saved after a pause is never offered as an existing one. While open, ↑/↓, Enter/Tab and
  Esc belong to it. A tag that is not all tag-word characters (a space, `C++`;
  `bareTag`) becomes `#[[…]]`. A pick or Esc closes
  the list until the text next changes (moving the caret keeps it closed;
  editing the query reopens it). When taking the selection would change
  nothing — the tag is typed in full, case ignored — Enter/Tab close it and
  split or indent instead. A pick inside an
  unclosed `[[` only consumes a `]]` that comes before any later `[[`. Rows act on
  pointer-down so the keyboard stays up.
- **The `refs` and `tags` indexes (M32 Dexie version 2, M39 version 3):** a
  block mirror row carries client-only `refs`, the title keys its text links
  to (`refKeys`, `[[links]]` only), and `tags`, the keys of the tags it
  carries (`tagKeys`), both indexed multi-entry. `derive()` in
  `db/schema.ts` sets them with `live` on every write into the mirror (local,
  pull, push echo), and `toWireRow` strips all three. Never set any by hand;
  versions 1 and 2 are never edited (the version 3 upgrade re-derives both,
  dropping M32's tag keys from `refs`). `derive` (and the upgrades) stores a
  block text that is not a string as `''`, so the mirror
  only holds string text (the server never sends another; a throw would stall
  a pull for good). After every open, a background job (`healDerivedQuietly`,
  never on the open path, errors caught) re-derives missing or stale `refs`
  and `tags`: one read, then only the changed rows whose text is unchanged
  since. It is skipped when the opened database is newer than this code's
  schema.
- **Schema upgrades from another tab:** Dexie closes this tab's connection
  and reopens it, at the newer version, on the next call. From the next
  schema bump on, an M32-or-later tab then shows "Strata was updated in
  another tab" with a Reload button, which blurs the editor and waits for
  every save in flight (`ui/editing.ts` `trackSave`/`reloadAfterSaves`)
  before reloading; the app never reloads by itself. For version 1 → 2 the
  heal is the only protection: a pre-M32 tab has no notice and writes blocks
  without (or with stale) `refs`, so until the next open they are missing
  from linked references or misjudged as mentions, since `refs` never
  syncs. A rename finds links through `refs`, so it heals them first
  (`healDerived`). Versions compare by `schemaVersionOf` (IndexedDB's
  version ÷ 10, floored) against `SCHEMA_VERSION`, so a Dexie schema patch
  (×10 + 1) is no upgrade.
- **References (M32, `ui/References.tsx`):** under a page (not a zoom, not the
  daily stream), "Linked references" lists blocks on *other* pages whose
  `refs` hold the asked title's or the stored title's key, grouped by source
  page (most recently edited first, outline order, a match nested in another
  shown inside it — unless a collapsed block on the way hides it, then it is
  an entry of its own), each with its ancestor trail and children. The
  heading counts every matching block, nested ones included. "Unlinked
  mentions" is closed by default and scans every block only while open
  (`mentionMatcher`, one pattern per title, a block it misses never parsed:
  the whole phrase, case and spacing ignored, outside links and URL-like runs
  (the whitespace-free run around `://` or `www.`, found in linear time), not
  touching a letter, digit or bracket, not joined to a word by `.` `/` `:`
  `@` `-`; never for a title with `[[`/`]]` or a bracket at either end; a
  block that already links the page is a linked reference, not a mention; at
  most 100, newest first). Both are read-only:
  the bullet is the row's one link to `/b/<id>` (a tap on the text outside a
  link opens it too, unless it was a drag that selected text); the text is plain content whose links are reached on
  their own. **Link** (`linkMentionsInBlock`) wraps the block's mentions in
  `[[…]]` as typed, one undoable edit, disabled when that would pass the
  20 000 bound, and re-checks the text inside the write's transaction
  (`applyLocal`'s `precondition`): text a pull changed meanwhile is never
  overwritten.
- **Rename (M33, `renamePage`)** keeps `id = pageIdFor(title)`. A new title
  with the same key only sets `title`. Any other is ONE `applyLocal` (one
  undo step): the row at the new id written live (reviving a tombstoned
  one), every block of the old page — tombstoned ones too — moved to it, the
  old row tombstoned, and every block — live or tombstoned — whose `refs`
  hold the old key rewritten by `retitleLinks` (`[[old]]` → `[[New]]`; tags
  stay as typed, M39; a tombstoned one past the bound is left
  as it is). Links are rewritten only if they open this page: a key-matched
  page (id not its title's) leaves them to a live page at that id. It runs
  `healDerived` first, since `refs` is how it finds links. It returns a refusal
  reason and writes nothing for a virtual or daily page, an invalid title,
  one with `[[`/`]]` or a bracket at either end (`bracketSafe`), an ISO date,
  a title another live page has (no merge), a title whose deleted page still
  has live blocks, or a live rewrite past 20 000 characters. Its
  `precondition` re-checks the old row, its block rows, the free title, link
  ownership, every rewritten text and that no new block links the old title,
  inside the transaction; a change refuses with "The page changed; try
  again."
- **The rename input (M33, M42, `RenameTitle`):** Enter or a blur saves, Esc
  cancels (a `closed` ref stops the blur that follows from saving); an
  unchanged title closes with no write. A refusal shows inline
  (`role="alert"`, `aria-invalid`) and keeps the input and its text. A blur
  while the window has no focus (`document.hasFocus()` false, or hidden)
  does not save, so an app switch commits nothing. On success the page opens
  at its new title, replacing the history entry — only if the route is still
  the one the save started on: a click on a link blurs the input first, and
  the user lands on the link's page with the rename written. A click into the
  page's own outline keeps editing that block: the new title remounts
  `PageView` (keyed by title; the page id changes too), so the save asks
  `requestFocus` for the clicked block (its editor's caret, or the end).
  A blur on a pointer-down waits for the pointer-up and its click (the next
  macrotask) before writing: the write empties the page's outline, which
  would pull the link or block out from under the pointer. Unmounting with
  unsaved typing and no blur (Firefox's Back) renames on the way out, never
  navigating. Every rename write goes through `trackSave`, so the reload
  notice waits for it. A rename that lands after the user left (the link
  path, or the unmount save) is noted in `ui/renamed.ts`, an in-memory map
  from old title key to new title (chains repointed, so A → B → C resolves
  in one step). On Back or forward only (`cameFromHistory()`), `PageView`
  replaces an old title's entry with the new one when it is a virtual page
  with no blocks and the new title is written. A link or "New page" to the
  old title opens it as usual, so it can still be written; an undone rename
  or a block at the old id is left alone. A refusal after leaving by a link
  is dropped: there is no app-wide notice to show it in. Tests stub `document.hasFocus`: jsdom reports false whenever no
  element has focus.
- **Delete (M33, `deletePage`)** tombstones a written, non-daily page and its
  live blocks in one `applyLocal`; links to it stay text and open a virtual
  page. The UI asks inline first, never `window.confirm`, then replaces the
  history entry with `/pages`.
- **Known gaps (M33):**
  - a device offline during a rename or delete may add a block to the old
    page id; after sync it is live on a tombstoned page, reached only by
    opening the old title again;
  - a rename writes every block of the page and every linking block at a
    fresh HLC, so under whole-row LWW an earlier offline edit to one of them
    that syncs later is lost.
- **All pages (M33, `/pages`):** `allPages()` reads every live block once,
  only while the screen is open, and counts per live non-daily page its live
  blocks, its linked references (live blocks on other pages whose `refs`
  hold its key) and its last edit; `pageList` filters (title substring, case
  ignored) and sorts (last edited, title, references). A block on a deleted
  or never-written page counts as no reference (M35).
- **Search (M34, `/search`):**
  - Matching (`domain/search.ts`, pure): a query is words and `"phrases"`
    (an unclosed quote runs to the end), at most 10 terms; a text matches
    when every term is found, in any order, case and accents ignored.
    `fold` works per code point: lowercase, NFD minus accents (combining
    diacritics, Hebrew points, Arabic harakat; Indic/Thai vowel signs stay),
    `ς` → `σ`, and by table `ß` → `ss`, `ł ŀ ø đ ħ ı` → `l l o d h i`,
    `æ œ` → `ae oe`, with an offset map so highlights land on the
    original text. A term starting with a letter, mark or digit must start a
    word (nothing in `\p{L}\p{M}\p{N}` before it: `learn` finds "Learning",
    not "relearn") — unless it is in a script written without spaces (Han,
    kana, Thai, Lao, Khmer, Myanmar); a character of such a script before it
    is a boundary ("3" in "第3章"). A phrase's space matches any whitespace
    run. Link and tag syntax is plain text to it.
  - Cost model (`search` in `db/queries.ts`): one scan of every live block,
    as `allPages`/`unlinkedMentions`, only while the screen is open with a
    query that has terms (150 ms debounce). No index.
  - Results: live pages whose title (a daily one also by `friendlyDay`)
    matches, or whose key the query names (below) — that one first, then
    last edit, at most 20 ("Showing the first 20 of N pages"); then the
    newest 100 matching blocks (`MAX_RESULTS`, with the total) grouped by
    `groupRefs` (`nest = false`) and shown with References' `Group`,
    read-only, matches marked (`BlockView` marks clip to link pieces and
    merge when they overlap). Results show only for the query they were
    computed for.
  - The query as a title: the quotes at its ends and a surrounding `[[ ]]`
    dropped (M39: a leading `#` or `#[[ ]]` names no page; `#inbox` typed in
    the box is a plain text term). "New page: …" offers it when
    no live title (nor a daily page's friendly name) has its key and it is a
    valid, bracket-safe title with no inner quote that does not start with
    `#` and is not a date (ISO,
    or a friendly name, `parseFriendlyDay`), and never while a tag is picked.
  - The query lives in `?q=`, written from the debounced value with
    `replaceState` (WebKit refuses over 100 history calls in 30 s; `navigate`
    catches a refusal), and from the box's current value when a click lands
    in the results; opening a result pushes, so Back returns to the results.
    A modified click (Ctrl/Cmd/Shift/Alt) on a result row or the header's
    search icon is left to the browser (new tab).
  - Shortcuts (`App`, through `openSearch` in `nav.ts`): Ctrl+K — Cmd+K on a
    Mac, where Ctrl+K is a text field's "delete to end of line"; by `e.key`,
    or by `e.code === 'KeyK'` when `e.key` is no Latin letter (a Cyrillic
    layout; Colemak's Ctrl+E stays Ctrl+E) — anywhere (even in a block's
    textarea, which is blurred first; not mid-IME composition, nor in a
    plain text input such as a page rename), and `/` outside a text field,
    select or contenteditable; on `/search` they focus and select the box.
    The box focuses on mount unless Back/forward brought the screen back
    (`cameFromHistory`). The header has a 44 px "Search" icon whose tooltip
    names ⌘K on a Mac. ↓ from the box (not while an IME composes) focuses
    the first result.
- **The tag filter (M39, `/search`):**
  - Chips between the box and the results (`TagChips`), from `tagCounts()`:
    one scan of live blocks on live pages while the screen is open (a block
    with no `tags` is never parsed), each tag's key, its name as typed in the
    most recently edited block carrying it, and its count. `#inbox`
    (`INBOX_TAG`, the GTD hand-off's) is first even with 0 uses; the rest go
    by count, then key A–Z. Picked chips first (`aria-pressed`, ✕), then the
    first 12 others and "More tags (N)". 44 px toggles.
  - Picked tags live in a repeated `?tag=<key>` (`searchPath(q, tags)`;
    `readRoute` keys them with `titleKey`, drops empty ones and repeats), so
    a key with `,` or `/` stays whole. A pick replaces the history entry at
    once, with the box's current query; the flushes below write both.
  - `search(q, tags)`: blocks carrying every picked key by their own text
    (`tagKeys`, as `tagCounts` reads them), narrowed through the `tags` index
    on the first key, live and on live pages;
    with words, they must match too and are marked. Grouped by `groupRefs`
    with nesting, as under References (children shown, a nested match drawn
    in its parent with its marks, `RefRow` `childMarks`), newest 100. No
    Pages section and no "New page" while a tag is picked.
  - Empty: "No blocks tagged #a and #b" (with "match "words"" for words) and
    "Clear tags".
- **Finding a tag (M41, `/search`):** `matchTags(counts, q, picked, mode)`
  (`db/queries.ts`, pure) over `tagCounts`' list, picked tags left out,
  folded as search (`fold`, `compile`); at most `MAX_TAG_MATCHES` (8), with
  the total; ties keep `orderTags`' order.
  - The box is a `combobox`. The `#` token is the one the caret ends
    (`hashToken`, `ui/hashToken.ts`): `#wor` at the text's start or after
    whitespace, or `#[[Big Pr`. With the caret inside a `#[[`, the token
    runs to its closing `]]` (a pick cuts the whole tag), or with none to
    the end of the caret's word; the name is the text before the caret.
    The caret is read on change, select, keyup, click and focus; a
    selection (start ≠ end) is no caret and opens no list, nor does a caret
    before a `#` or inside the `#[[` itself. A `#word` after the `#[[`
    (a `#` after whitespace) is its own token and wins, so an abandoned
    `#[[a b` never swallows a later `#er`. Its name
    (`'name'` mode): an exact name, then a prefix, then a substring; a bare
    `#` lists every tag, a zero-use `#inbox` included.
  - The list (`TagList`, `listbox` "Tags", 44 px options with `#name` and
    the count) opens while the box has focus and the caret ends a token.
    ↑/↓ move the highlight, Enter picks it (the first when none), a tap
    picks (mousedown keeps focus): the key joins `picked` through `setTags`
    (the URL replaced at once), the token and one space beside it leave the
    box, and the caret stays where the token was (set only while the box
    has focus: on WebKit `setSelectionRange` could focus it and raise the
    keyboard, so a Tags-section tap never does). Escape (not the browser's
    clear) shuts it while the caret stays in that token, typing included
    (an abandoned `#[[x milk` stops showing "No tags match"); leaving the
    token or starting another lifts that. A blur shuts it. No
    match: "No tags match #xyz", no "New tag" row. Mid-IME-composition every
    key is left alone (`isComposing`, or `keyCode` 229: WebKit's committing
    Enter). With no list open ↓ still focuses the first result.
    An unpicked `#word` still searches text.
  - The Tags section (`'words'` mode: every term starts a word of the name;
    an exact name, then one the match starts, then the rest) sits above
    Pages while the query has terms and a tag matches, rows marked with
    `Highlighted`, "and N more" past 8. A tap adds the chip and clears the
    words (kept, they would narrow the tagged blocks). "Nothing matches"
    needs no tag match either.
- **Search leftovers (M35):** `searchPath` makes the query well-formed
  first (`wellFormed`: a lone surrogate → U+FFFD; `encodeURIComponent`
  throws on one). `SearchView` flushes the box (and the picked tags, M39) into the URL before any
  `navigate` push (`onBeforeNavigate`), on a click in the results and on
  `pagehide`, so a query typed within the debounce survives leaving. Past
  `MAX_TERMS` (10) words it says "Only the first 10 words are searched."
  (`queryTerms` is `parseQuery` uncapped). Search results, linked references
  and unlinked mentions leave out blocks whose page row is missing or
  tombstoned (`onLivePages`, `groupRefs`), as All pages and the export do.
- **In-app links and modified clicks:** every in-app `<a>` that navigates
  (the header, All pages rows, daily headings, links in a block, References,
  search) checks `plainClick` (`nav.ts`) first; a Ctrl/Cmd/Shift/Alt or non-main
  button click is the browser's (new tab or window). On a References row's
  text, which is no link, such a click does nothing.
- **Export (M35, All pages):** an "Export" button (44 px) fetches
  `GET /api/export` with the bearer token (`ui/exportDownload.ts` —
  `sync/client.ts` stays gtd's verbatim copy) and saves the zip through an
  object URL and `<a download>`, revoked 40 s later (as FileSaver.js). The server builds the
  zip from what it has: with outbox entries the screen says "N edits on this
  device haven't synced yet and won't be in the export." and still allows
  it. Offline (`useOnline`, shared with the header) the button is disabled
  with "Export needs a connection."; while it runs it is disabled and reads
  "Exporting…". A 401 sets `auth_state` to `signed_out`, as the sync loop
  does; any other failure shows as `role="alert"` — an `ExportError`'s
  message, else "Export failed. Try again." (never a raw error). After an
  export it says how many blocks on deleted or missing pages were left out
  (`X-Strata-Skipped-Blocks`). The mapping is `../../internal/strata`'s.
- **Undo outside an editor (M33):** `App` runs Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z
  and Ctrl+Y (not Cmd+Y) when focus is not in a text field, select or contenteditable
  (inside a textarea `BlockEditor` runs them itself).
- **`manifest.webmanifest`'s `id: "/"` is permanent** — changing it makes an
  installed Strata a different app.

## Verification
- `npm --prefix web/strata ci`, then `run typecheck`, `run lint`, `run test`
  (also `taskset -c 0`; no test over the 1.5 s `slowTestThreshold`), and
  `make build-web` leaving `dist/` clean.

## Feature Map
- **Daily notes (M29)** — today first, then other days with notes, each an
  outline. Start: `src/ui/DailyNotes.tsx`. Files: `src/db/queries.ts`,
  `src/domain/dates.ts`.
- **Outliner editing (M30)** — nested outline, keys, collapse, merge/split,
  move, paste, undo. Start: `src/ui/Outline.tsx`. Files:
  `src/ui/BlockEditor.tsx`, `src/domain/outline.ts`, `src/db/mutate.ts`,
  `src/db/undo.ts`, `src/ui/editing.ts`, `src/ui/EditingProvider.tsx`.
- **Zoom (M30)** — `/b/<id>`. Start: `src/ui/ZoomView.tsx`. Files:
  `src/nav.ts`.
- **Phone toolbar (M30)** — Start: `src/ui/Toolbar.tsx`.
- **Links, tags and pages (M31)** — parsing, deterministic page ids,
  rendering, autocomplete, the page view. Start: `src/domain/links.ts`. Files:
  `src/domain/sha256.ts`, `src/ui/BlockView.tsx`, `src/ui/LinkSuggest.tsx`,
  `src/ui/suggest.ts`, `src/ui/PageView.tsx`, `src/db/queries.ts`
  (`pageForTitle`, `linkTitles`), `src/db/mutate.ts` (`saveBlock`).
- **Linked references and unlinked mentions (M32)** — under every page.
  Start: `src/ui/References.tsx`. Files: `src/db/queries.ts`
  (`linkedReferences`, `unlinkedMentions`), `src/db/schema.ts` (`refs`,
  `derive`), `src/domain/links.ts` (`refKeys`, `mentionMatcher`,
  `findMentions`, `linkMentions`), `src/db/mutate.ts` (`linkMentionsInBlock`).
- **Rename, delete and All pages (M33, M42)** — the page menu and `/pages`.
  Start: `src/ui/PageMenu.tsx`. Files: `src/ui/renamed.ts`, `src/ui/AllPages.tsx`,
  `src/ui/PageView.tsx`, `src/ui/Header.tsx`, `src/ui/App.tsx` (undo keys),
  `src/nav.ts`, `src/db/mutate.ts` (`renamePage`, `deletePage`),
  `src/db/queries.ts` (`allPages`, `pageList`), `src/domain/links.ts`
  (`retitleLinks`, `bracketSafe`).
- **Search (M34)** — `/search`, the header icon and Ctrl/Cmd+K / `/`.
  Start: `src/ui/SearchView.tsx`. Files: `src/domain/search.ts`,
  `src/db/queries.ts` (`search`, `groupRefs`), `src/ui/References.tsx`
  (`Group`), `src/ui/BlockView.tsx` (marks), `src/ui/Header.tsx`,
  `src/ui/App.tsx` (keys), `src/nav.ts` (`searchPath`, `wellFormed`,
  `openSearch`, `onBeforeNavigate`, `plainClick`).
- **Tags and the tag filter (M39, M41)** — tags as their own thing, the `tags`
  index, tag links, tag autocomplete, the chips in `/search`, and finding a
  tag there by `#` or by words (M41: `TagList`, the Tags section,
  `src/ui/hashToken.ts`, `matchTags`). Start:
  `src/ui/SearchView.tsx` (`TagChips`). Files: `src/domain/links.ts`
  (`tagKeys`), `src/db/schema.ts` (`tags`, `derive`, `healDerived`),
  `src/db/queries.ts` (`tagCounts`, `withTextTags`, `matchTags`, `search`),
  `src/ui/BlockView.tsx`, `src/ui/suggest.ts`, `src/ui/LinkSuggest.tsx`,
  `src/ui/References.tsx` (`childMarks`), `src/nav.ts` (`searchPath`,
  `readRoute`).
- **Export (M35)** — the All pages "Export" button and its download.
  Start: `src/ui/AllPages.tsx` (`ExportButton`). Files:
  `src/ui/exportDownload.ts`, `src/ui/useOnline.ts`. The zip itself:
  `../../internal/strata/export`.
- **Outline data** — sort keys and the display tree. Start:
  `src/domain/sortKey.ts`. Files: `src/domain/tree.ts`.
- **Offline sync** — mirror, outbox, loop, remote apply. Start:
  `src/sync/loop.ts`. Files: `src/db/schema.ts`, `src/db/applyRemote.ts`,
  `src/sync/client.ts`, `src/sync/hlc.ts`.
- **Sign-in and header** — the GTD account, the sync dot. Start:
  `src/ui/App.tsx`. Files: `src/ui/Login.tsx`, `src/ui/Header.tsx`,
  `src/ui/useOnline.ts`.
- **Install** — manifest, icons, service worker. Start:
  `public/manifest.webmanifest`. Files: `vite.config.ts`,
  `scripts/gen-icons.mjs`, `src/pwa/register.ts`.

## Child DOX Index
- (none)
