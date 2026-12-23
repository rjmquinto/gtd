# M39: Strata tags are their own thing, with a tag filter in Search (v1.36.0)

## Why
Since M31 a `#tag` (and `#[[multi word]]`) was a link to the page with the
same title, as in Roam. The user only tags to group and filter, and the
production data has no useful pages reached through `#`. The GTD hand-off
(M37) tags every imported reference `#inbox`, so that is the tag the user
most wants to filter by. M39 makes tags their own thing and adds a tag
filter to Search. It is client-only, except one Go change in the export's
link rewrite: no server, wire or validation change.

## User decisions (2026-12-22)
- **Tags come from the text.** A tag exists while some live block's text
  carries it. There is no tags table.
- **The filter is a row of chips in `/search`.** Picked chips keep blocks
  that carry ALL of them, and the text query still applies. A tap on a
  `#tag` in a block opens search with that chip on.
- **Chip order:** `#inbox` first, always. Then by the number of blocks
  carrying the tag, ties A–Z.
- **Old tag-made pages stay ordinary pages**, reached through `[[ ]]` and
  All pages. Tags stop pointing at them; nothing is deleted.

## Design
- **Syntax and identity** (`domain/links.ts`): the syntax is unchanged —
  `#word` (letters, digits, `_ - /`) and `#[[Multi word]]` — and so is
  `parseLinks`, which keeps its `tag` token, so the shared
  `links_fixture.json` holds as it is. A tag's key is `titleKey(name)` (case
  and spacing ignored). Keys are only compared, never hashed into an id:
  `pageIdFor` has nothing to do with tags.
  - `tagKeys(text)` gives a text's tag keys, once each.
  - `refKeys` / `linkedTitles` cover `[[links]]` only, so tags leave
    linked references, All pages' reference counts, rename and
    `linkTitles` (`[[` autocomplete).
  - `retitleLinks` rewrites `[[old]]` only: a page rename leaves `#old` and
    `#[[old]]` as typed.
  - `mentionMatcher` still treats a tag's span as taken, so `#inbox` is
    never an unlinked mention of a page "inbox".
- **Index (Dexie version 3,** `db/schema.ts`**):** the blocks store is
  `'…, *refs, *tags'`. `BlockRow` gains client-only `tags`, set by
  `derive()` next to `refs` and stripped by `toWireRow`. The version 3
  upgrade re-derives both, so `refs` shrinks (its tags drop out) and `tags`
  fills. Versions 1 and 2 stay as shipped.
  - `healRefs` became `healDerived`: the same background job (one read,
    only rows whose text has not changed since) re-derives `refs` and
    `tags` together. A rename still runs it first.
  - The "Strata was updated in another tab" notice covers this bump.
- **Display** (`ui/BlockView.tsx`): a tag is a link to
  `/search?tag=<key>` (`searchPath`), not `/p/<title>`, with the same
  `plainClick` rules. It carries `data-tag`, a `[[link]]` `data-link-title`.
- **Autocomplete** (`ui/suggest.ts`, `ui/LinkSuggest.tsx`,
  `ui/BlockEditor.tsx`): when `openLinkAt` says `kind: 'tag'` the list
  ("Tag suggestions") offers the **existing tags** (in the chips' order,
  shown as `#name`), then a **"New tag: …"** row (never "New page") when no
  tag has the typed key, as the page row works: taking it keeps what was
  typed and closes an unclosed `#[[…`, wrapped per `bareTag`. A zero-use
  `#inbox` is a Search chip only and is never offered here, so a typed
  `#in` in a fresh database never becomes `#inbox`.
  - The tag list opens only once a keystroke inserts or deletes text inside
    the tag, never because the caret lands there (entering edit mode with
    the caret at the end, a tap, arrow keys); once open it stays open while
    typing goes on. The block's own tag, whole in the text before that
    typing began (a letter of `#errand` deleted and typed again), counts as
    an exact match and goes first, so Enter keeps it rather than taking
    `#errands`. Tag-word characters are read by code point (`tagWordEnd`:
    `#𠮷野家`), and the tag being typed is cut out of the block's text with a
    control character in its place, so its neighbours never join into a
    phantom tag (`foo #wor#bar` has no `#bar`).
  - It opens only at the end of a tag: the end of a `#word`, or
    right before the `]]` of a `#[[…]]` (where typing `[[` leaves the caret,
    since `[[` closes itself) or in an unclosed `#[[…`. Inside a finished tag
    it stays shut, so Enter and Tab split or indent rather than replace the
    tag. `#[[` counts as a tag only where `parseLinks` starts one (`todo:#[[x`
    offers pages, as it saves as a page link). The block being edited is left out of the counts
  (`tagCounts(skip)`) and its other tags are counted from the editor's text
  minus the tag being typed (`withTextTags`): otherwise a half-typed `#wor`,
  saved 300 ms after a pause, would be offered first as an existing tag and
  Enter would split instead of completing `#work`. A picked tag that is not all tag-word characters (a space,
  `C++`, `Q&A`; `bareTag`) becomes `#[[…]]`. `[[`
  keeps offering pages.
- **The tag filter** (`ui/SearchView.tsx`, `db/queries.ts`, `nav.ts`):
  - URL: `/search?q=…&tag=inbox&tag=work` — a repeated `tag`, so a key with
    `,` or `/` stays whole. `readRoute` keys each one (`titleKey`), drops
    empty ones and repeats; `searchPath(q, tags)` writes them through
    `wellFormed`. Picking a chip replaces the history entry at once, with
    the box's current query; `onBeforeNavigate`, a click in the results and
    `pagehide` flush both, as they did `q`.
  - `tagCounts()`: one scan of live blocks on live pages (the search cost
    model, only while `/search` is open; a block with no `tags` is never
    parsed) returning `{key, name, count}`. The name is the tag as typed in
    the most recently edited block carrying it. `#inbox` (`INBOX_TAG`) is
    always first, even with 0 uses; the rest go by count, then key A–Z.
  - The chip row sits between the box and the results: picked chips first
    (`aria-pressed`, with ✕), then the others — the first 12 plus "More
    tags (N)" / "Fewer tags". Chips are 44 px toggles.
  - `search(q, tags)`: with tags, the blocks are read through the `tags`
    index on the first key and kept when they are live, on a live page and
    carry every key; with words too, they must also match, and the words
    are marked. A block matches by its own text only. They are grouped by
    `groupRefs` with nesting, as under References: a block's children show
    under it, and a match inside another match is drawn within it (its
    marks too, `RefRow`'s `childMarks`). Newest 100, with the total.
  - While a tag is picked, the Pages section and "New page: …" are hidden:
    the filter is about blocks.
  - The query as a title: a leading `#` or `#[[ ]]` no longer names a page;
    only `[[ ]]` or the bare words do. A typed `#inbox` in the box stays a
    plain text term (no automatic chip), so the matcher is unchanged. A
    title starting with `#` is never offered as "New page", since it reads
    as a tag.
  - Empty state: "No blocks tagged #a and #b" (plus "match "words"" with
    words) and a "Clear tags" button.
- **Export** (`internal/strata/export/links.go`): `linkRewriter` skips
  `TokTag`, so a tag is exported exactly as typed; SilverBullet reads `#tag`
  natively. `ParseLinks` is unchanged. The GTD hand-off is unchanged.
- **Import** (`internal/strata/importsb`): tags import exactly as typed. The
  M36 rewrite of a `…/YYYY-MM-DD` tag (or frontmatter tag) to `#YYYY-MM-DD`
  is gone: under M39 it only changed the tag's grouping key and broke the
  export → import round trip. `[[…/YYYY-MM-DD]]` links still become the
  daily note.

## Deviations from the plan
- **Tag results nest** (`groupRefs(…, true)`), where the plan said
  `nest = false`. With `nest = false` a result has no children, while the
  plan also asked that a tagged block's children show under it, as in
  References; nesting is how References does that.
- **The import changes too** (the plan said importsb stays as it is): see
  Import above.
- **No "New page: #…"**: a search title that starts with `#` is not offered
  as a new page, so search never nudges a tag back into a page.

## Known gaps
These predate M39 (they are on main too) and were left as they are:
- Enter in the middle of a closed `[[link]]` takes the suggestion rather
  than splitting.
- The "already typed" check that lets Enter split after a fully typed tag
  covers a plain `#tag` only: a bracketed `#[[…]]` typed in another case is
  rewritten to the existing casing.
- A lone `#` (an empty query) opens the list of every tag.
- Shortening `#errands` to `#errand` by typing and pressing Enter takes
  `#errands` back (ordinary autocomplete: the list is open and it is first).

## Tests
- `domain/links.test.ts`: `refKeys` holds links only, `tagKeys` tags only;
  `retitleLinks` leaves tags.
- `db/links.test.ts`: refs and tags on a local write and an edit, a pull,
  not in a pushed row; a version 1 and a version 2 database upgraded (refs
  shrink, tags fill); the heal fills missing tags and drops M32's tag refs;
  newer-database and schema-patch cases at version 3; `linkTitles` offers no
  tags.
- `db/pages.test.ts`: a rename leaves tags (and their blocks unwritten); a
  tag is no reference in All pages.
- `db/search.test.ts`: `tagCounts` order with `#inbox` at 0, names as last
  typed, tombstones and deleted pages left out; the AND filter by keys, with
  children and nested matches; tags plus words with marks; no pages while
  filtering; `#deep` names no page.
- `ui/search.test.tsx`: chips in order, picking two narrows the results and
  the URL, ✕ removes; tags plus words; the empty state and "Clear tags"; the
  URL round trip with `/` and `,` and a cold load; Back from a result keeps
  the tags; "More tags (N)"; a `#` query offers no page.
- `ui/links.test.tsx`: a tag's href is `/search?tag=`, a tap on it opens
  search with the chip on; tag autocomplete offers tags (a used `#inbox`
  first), never pages, then "New tag: …"; a zero-use `#inbox` is not
  offered; Enter on a new unclosed `#[[Deep Work` closes it; the M31
  keyboard cases on tags.
- Go `internal/strata/export`: tags export as typed.

## Next
None planned.
