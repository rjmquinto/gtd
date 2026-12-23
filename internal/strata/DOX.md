# internal/strata

## Purpose
Strata's backend: the self-hosted outliner (daily notes, blocks, later links
and backlinks) that sits beside gtd as a sibling app. It shares gtd's login
through `../platform/auth` and the shared `auth.db`, and nothing else.

## Ownership
- `store/` — Strata's SQLite database (`strata.db`): `migrations/` (pages,
  blocks, counters, meta), `model.go` (`Page`, `Block`, `Change`),
  `validate.go` (the per-row bounds, mirrored in
  `../../web/strata/src/domain/validate.ts` against
  `store/testdata/validate_fixture.json`), `store.go` (`Open`, the clock),
  `sync.go` (`Changes`, `Apply`), `tx.go` (`Update`, one write transaction
  whose `Tx` can read `Pages`, `MaxHLC` and `LiveBlocks` before it
  `Apply`s, for the import's collision check, and read and write the
  server-only `meta` rows (`GetMeta`, `SetMeta`) for the hand-off; `DB.Pages`, `DB.LiveBlocks`), `snapshot.go` (`Snapshot`, one read
  transaction over every live page and block; `OpenReadOnly`, `mode=ro`
  with `busy_timeout(5000)` in the DSN (every pooled connection has it), no
  migration and no clock, for `stratad export`).
- `export/` (M35) — the Markdown export: `Build` (pages → files), `Render`
  (one page's outline), `WriteZip`, `Zip` (snapshot → zip). It imports only
  `store`, `../platform/hlc` (zip times) and the stdlib, and only reads. It
  exports the client's title and link helpers (`ParseLinks`,
  `NormalizeTitle`, `TitleKey`, `PageIDFor`, `IsISODate`, `ValidTitle`,
  `BareTag`) and the escape inverses (`UnescapeLine`, `UnescapeFirstLine`)
  for the import.
- `importsb/` (M36) — the SilverBullet import: `Read`/`ReadFS` (a folder or
  zip → a `Plan`), `Parse` (`markdown.go`, a page → blocks),
  `rewriteLinks` (`links.go`), `SortKeys` and `KeyAfter` (`sortkey.go`), `DryRun`,
  `Apply`, `Report`; and, for the hand-off, `PageFromMarkdown` (one
  Markdown body → a page, as a file is read), `Taken` (the collision
  check), `WritePage` (one page written as `Apply` writes it) and
  `BracketSafe`. It imports only `store`, `export` (the shared helpers),
  `../platform/ids` (block ids) and the stdlib.
- `handoff/` (M37) — the GTD hand-off: `PrepareInbox` (the startup check),
  `Importer` with `Run` (the goroutine) and `RunOnce` (one pass). It
  imports `store`, `export`, `importsb`, `../platform/ids` and the stdlib; its test also
  imports `../gtd/notes` (below).
- `api/` — the HTTP surface: `/healthz` (pings both databases), the shared
  `/api/auth/*` (mounted from `../platform/authhttp`), `GET`/`POST /api/sync`,
  the `/api/` JSON 404 and the PWA (`../platform/webstatic`, with
  `WithRoutes("/p/", "/b/")` so a dotted page title is never a 404).
- Not owned: the binary (`../../cmd/stratad`), the client
  (`../../web/strata`), the login itself (`../platform/auth`).

## Local Contracts
- **Strata imports platform code, never gtd's** — with two test-only
  exceptions, each proving a cross-app contract: `api/api_test.go` builds a
  gtd handler over the same `auth.db` (a gtd token works in Strata; a device
  revoked in gtd is signed out of Strata at once), and
  `handoff/handoff_test.go` renders pages with gtd's `notes.Render`, so the
  file gtdd writes is the file the hand-off reads.
- **The data model.** Two synced kinds, whole-row last-writer-wins by HLC:
  - `pages (id, title, …)`. A daily note is a page whose id is
    `daily-YYYY-MM-DD` and whose title is that ISO date. The deterministic id
    makes two offline devices opening the same day write one row.
  - `blocks (id, page_id, parent_id, sort_key, text, collapsed, …)`.
    `parent_id` NULL is top level; siblings order by `(sort_key, id)`, where
    `sort_key` is a base-62 fractional index (`web/strata/src/domain/sortKey.ts`).
  - **No CHECK, no foreign key.** Validation is per row in Go; a block whose
    page or parent is missing is kept and drawn at the top level by the client
    (`tree.ts`), never cascaded away or rejected.
- **Sync keeps gtd's wire shape** (envelopes, `cursor`, `has_more`, `reset`,
  `server_hlc`; `applied`/`rejected` with `stale`, `duplicate`, `invalid`,
  `clock_drift`) so the client loop is gtd's design. A row is written only when
  its HLC is strictly greater than the stored one; equal is `duplicate`,
  smaller is `stale`, each carrying the stored row. A tombstone is an ordinary
  LWW write. An unknown kind or an invalid row is rejected on its own and never
  fails the batch. A cursor ahead of the server answers `reset`.
- **Bounds** (both sides, one fixture): id 1–64 bytes; title 1–500 runes;
  text ≤ 20 000 runes; `sort_key` 1–64 base-62 characters; `collapsed` 0/1; a
  block is not its own parent; HLCs parse; a `daily-` id is a real ISO date and
  its title equals it.

- **The export mapping (M35)** is the contract the SilverBullet import
  (M36, below) reverses; change it only with the import:
  - every live page is one file, empty ones too; tombstoned pages and blocks,
    and live blocks whose page is missing or tombstoned, are left out;
  - path: the title split on `/` into folders, each segment cleaned (control
    and format characters and `\ : * ? " < > | # @ $` dropped — the last
    three because SilverBullet 2.12.1's page-name grammar (plug-api/lib/
    ref.ts, path class `[^@#|<>$]`) reads them as a header, a position or an
    anchor; `[` `]` stay but a `[[` or `]]` (made by dropping) collapses to
    one bracket — whitespace collapsed, leading dots, `^`s (a meta page)
    and spaces and trailing dots and spaces trimmed, at most 80 runes),
    empty segments dropped; the joined path kept within 150 UTF-16 units
    (Windows' MAX_PATH) by `fitPath`, which always keeps the page's own name
    (at least 40 units of it) and shortens the folders first, each to an
    equal share (cut segments re-trimmed, an emptied folder dropped, the
    deepest folders dropped when there are too many to keep one unit each;
    two units per kept segment are held back for the `_`s below); a folder
    whose name ends in `.md` (any case) gets a `_`, so no folder has a page
    file's path (`Notes.md/Ideas` → `Notes.md_/Ideas.md`); the page's own
    name gets a `_` when it ends in `.` plus ASCII letters or digits, which
    SilverBullet would read as another file type (`Node.js` → `Node.js_`,
    `Notes.md` → `Notes.md_`), or in `]`, which would end `#[[…]]` early; a
    Windows device name (`CON PRN AUX NUL COM0-9 LPT0-9`, COM and LPT also
    with `¹²³`, any case, with or without an extension; `CONIN$`/`CONOUT$`
    cannot occur once `$` is dropped) suffixed with `_` (`CON_`,
    `aux_.txt_`; the import keeps that `_`); `Untitled` when nothing is
    left; plus `.md`. A daily page is `YYYY-MM-DD.md` at the top. Every name
    is valid by that grammar and a rewritten link reads back as its target
    (tested against the grammar);
  - collisions, decided after all of the above: pages in `(created_at, id)`
    order; every folder prefix is first spelled as the first page whose
    path had it (compared folded) spelled it, so a case-insensitive file
    system sees one folder and links are aliased to that spelling; then a
    taken path, compared folded as Windows does (upper-cased, then
    lower-cased: `λόγος` = `λόγοσ`), gets ` (2)`, ` (3)`, … before `.md`. Paths are not Unicode-normalized (that needs
    golang.org/x/text, not a dependency): two titles that differ only in
    composed vs decomposed form (`café`) are two Strata pages and two
    entries in the zip, which macOS would extract as one file;
  - body: a nested list, two spaces a level, `- ` and the first line,
    continuation lines two spaces deeper (an empty one is an empty line), an
    empty block `-`; text verbatim, `\r\n` and a lone `\r` → `\n` (a line
    break), `collapsed` dropped, no frontmatter or heading — except two rewrites, in this order:
    - **links** (`linkRewriter`): a `[[link]]` is resolved as the client's
      `pageForTitle` does (the live page at `pageIdFor(title)`, else the
      oldest live page with the title's key). When that page's exported
      name (its path without `.md`) is not what the link says, `[[old]]`
      becomes `[[Name|old]]` (the shown text stays). A link to a page with
      that exact name, or to no live page, is left as typed. A tag (`#tag`,
      `#[[Multi word]]`) is no link to a page (M39) and is exported exactly
      as typed, which SilverBullet reads as its own tag. Links are read by
      `export/links.go`, a Go copy of `web/strata/src/domain/links.ts`
      (`parseLinks`, `titleKey`, `pageIdFor`; `export/testdata/links_fixture.json`
      is asserted by both, so a change to one goes into both). The names are
      the export's, so the import takes them as titles and must not undo
      this;
    - **escaping** (`escapeLine`, after the rewrite): a line of block text
      (first or continuation) that, after spaces and tabs, is a bullet (`-`,
      `*`, `+` then a space, a tab or the end), a thematic break (three or
      more of one of `-` `*` `_`, spaces and tabs between), a setext
      underline (only `=` or only `-`, then spaces), or an ordered marker
      (1–9 digits, `.`/`)`, then a space, a tab or the end) gets one
      backslash: before its first character (`\- x`, `\---`, `\===`) or
      before the `.`/`)` (`1\. x`). Backslashes already at that spot count:
      a line that is dangerous once they are skipped gets one more (`\- x`
      → `\\- x`), and the import removes one from any such line
      (`unescapeLine`; a bijection, tested over every short line);
    - **the first line** (`escapeFirstLine`) may not start with whitespace,
      which after `- ` would move the item's content column (a child would
      read as a sibling; five spaces make code): a leading space or tab
      becomes `&#32;` or `&#9;`, the rest of the line as typed. An empty
      first line with more lines after it is `&#10;` (an item may not open
      with two blank lines). A first line that, after k backslashes, starts
      with one of those three entities gets k+1, so typed entities are told
      apart; any other first line is `escapeLine`'s. `unescapeFirstLine`
      undoes it (a bijection, tested exhaustively);
    - continuation lines are written at the item's content column (indent +
      2) and their own leading whitespace is kept as typed: it can only move
      a line right, so the line stays in the item (a lazy paragraph line, or
      indented code after an empty line), and children are written at
      exactly the content column with `- `, so they always nest. A
      CommonMark parse of the output (markdown-it) confirmed it. The one
      remaining limit is SilverBullet's rendering of a block that opens a
      construct running past the block — an unclosed code fence or an HTML
      block — which can draw the children inside it; the file's lines, and
      so the import, are unaffected;
  - the import reads the structure back by lines: after its indent, `-` or
    `- …` is a block (depth = indent ÷ 2); any other line continues the block
    above, minus that block's indent and two spaces;
  - tree: `export.buildTree` is a copy of the client's
    `web/strata/src/domain/tree.ts` (sibling order compared as UTF-16, as
    JavaScript does); `export/testdata/tree_fixture.json` is asserted by both;
  - zip: `strata-export-YYYY-MM-DD/<path>` in path order, each entry stamped
    with the newest `updated_at` of the page and its live blocks (All pages'
    "edited"), in the server's local zone (a zip's MS-DOS time is read as
    local time); the same snapshot on the same server gives the same bytes.
- **The SilverBullet import (M36)** reads a space (SilverBullet 2.12.1: a
  folder of `.md` files, or a zip of one). A zip whose only top entry
  (`__MACOSX/` aside) is a wrapper folder — `strata-export-…`, or one
  holding `index.md`, `CONFIG.md`, `SETTINGS.md`, `PLUGS.md`, `Library/` or
  `_plug/` — has that folder as the space (`Plan.Root`, reported); any
  other top folder stays in the titles, as for a folder. A space with no
  `.md` files at all is warned about (`no pages found`; the CLI exits 1):
  - **pages:** every `*.md` file, in path order. The title is the path
    without `.md`, `/`-separated, normalized as the client does; a title
    that is, or ends in, `/YYYY-MM-DD` (a real date) is that day's daily
    note (`daily-YYYY-MM-DD`, titled with the date); any other page's id
    is `PageIDFor(title)`. An empty file is an empty page;
  - **skipped and reported:** `system` (top-level `Library/`, `_plug/`,
    `CONFIG.md`, `SETTINGS.md`, `PLUGS.md`, and every dot file or folder),
    `attachment` (any other file; an embed stays in the text as written),
    `invalid title` (not 1–500 runes, not a storable page, or not the
    client's `bracketSafe`: no `[[`/`]]`, no leading `[` or trailing `]`),
    `duplicate day` (a second file for one day: the first path wins),
    `symlink` (broken; resolving outside the space's folder, "points outside
    the space"; a folder link back into its own path; folders over
    64 deep, "too deep"; a zip's symlink entry, "not followed in a zip";
    other symlinks are followed, a linked file read as that file),
    `collision` (a second file with one title key, or a title key or id a
    live Strata page already has, daily notes included). So a re-run
    skips everything it imported. A tombstoned page at the id is revived
    and keeps its `created_at`. In the same transaction any block still
    live at an imported page's id (on a deleted page, M33's offline gap,
    or with no page row at all) is tombstoned and counted
    (`Report.Retired`, "retired blocks", in the dry run too): it was never
    the imported page's;
  - **body** (`Parse`, line-based, no Markdown library): a leading
    `---`…`---` frontmatter is the first block, each line as typed except
    `tags` (`[a, b]`, `a, b`, `a` or a YAML block list, split at commas
    outside quotes), written as `#a`
    or `#[[a b]]` by the export's `BareTag` rule, the block left out when
    empty; an ATX heading (`#`–`######` then a space or tab, so `#tag` is
    not one) is a block holding its text and nesting everything up to the
    next heading of its level or higher (skipped levels nest too); a list
    item (`-` `*` `+` `1.` `1)`, then a space, a tab or the end) is a
    block under the current heading, nested under the deepest open item
    whose content column its marker reaches, its marker dropped (an
    ordered list's numbers are lost; `[ ]`/`[x]` stay as typed). While
    text is open (a paragraph, or an item's text with no blank line
    between) an ordered line starts an item only when it is non-empty and
    numbered 1, or is the next sibling of an item with the same delimiter
    (CommonMark), so `1984. Then` stays text; bullets always start one (a
    bare `-` is the export's empty block); a fenced
    block (```` ``` ````/`~~~`) outside a list is one block, fences
    included, its links untouched; any other run of non-blank lines
    (paragraphs, tables, quotes, HTML, setext headings, thematic breaks)
    is one block as typed. Blank lines are never blocks;
  - **list item text** is its first line plus every following line up to
    the next item, heading or fence left of its content column: lines at
    or right of the column (and lazy lines left of it, straight after the
    item's text) are dedented to the column (tabs at 4) and joined; after
    blank lines, text reaching the column continues the item if it has no
    children yet, else becomes a new paragraph block under it. The list is
    a stack of open items: each line belongs to the deepest open item whose
    content column it reaches (the deeper ones close) and is that item's
    own text (a paragraph under it once it has children: a run of lines
    up to a blank line or a child item). Straight after text, with no
    blank line, a line left of the deepest item's column that does not
    start a block (heading, fence, thematic break, `>`, `|`) is that
    item's lazy continuation; anything else left of every item closes the
    list. A fence
    (```` ``` ```` or `~~~`) in an item's text whose closing fence is at
    the same column, before any line left of the item, holds its lines as
    the item's text, item-like ones included; any other fence line is
    text and the lines after it are read as usual (so an export's
    unclosed fence never swallows its children: the export writes a
    block's own lines at its content column, children's deeper, and
    escapes every item-like line); the fence is measured against the item
    whose own text it is. Outside a list, a run of lines indented four or
    more (not continuing a paragraph) is indented code, one code block.
    `UnescapeFirstLine` undoes the
    first line, `UnescapeLine` the rest. Trailing blank lines are dropped
    (see the round-trip losses below). An empty item (`-` alone) takes no
    lazy lines, and its empty first line gives way to the first text at
    its column (the export writes an empty first line with more after it
    as `&#10;`, so this never meets an export);
  - **links** (`rewriteLinks`, every block but fenced code, skipping
    fences on their own lines, ```` ``` ```` or `~~~` at most three columns
    in from the block's own column (an item's text is dedented to it), found
    line by line, and backtick code spans and indented code outside them;
    indented code is a line four or more columns in that opens the text
    or follows a blank line, which inside an item is code four past its
    column): `[[Page#Header]]`, `[[Page@pos]]`,
    `[[Page$anchor]]` → `[[Page]]`; `[[Page|alias]]` → `[[Page]]` when
    the two have one title key, else `alias ([[Page]])`; a target ending in
    `/YYYY-MM-DD` → `[[YYYY-MM-DD]]`; `[[#Header]]` → its text; `#tag` and
    `#[[tag]]` stay exactly as typed, and a frontmatter tag keeps its name,
    a `…/YYYY-MM-DD` one too (M39: a tag is no page, so it names no daily
    note, and an export → import round trip keeps it); an embed
    (`![[…]]`) stays as written. A link to a skipped (colliding) page still names its
    title, which is the Strata page with it. An export's `[[Name|old]]`
    comes back as `old ([[Name]])`;
  - **round-trip losses:** an export imports back to the same outline
    (`TestExportImportRoundTrip`, `TestRoundTripOfRandomTexts`) except:
    - a block whose text ends in a blank line loses it: a list's blank
      lines cannot be told from a loose list's separators;
    - a link to a page that does not exist, whose title holds `#`, `@`,
      `$` or `|`, is exported as typed and read back by SilverBullet's
      link grammar, as SilverBullet reads it (`[[C# tips]]` → `[[C]]`,
      `[[a|b]]` → `b ([[a]])`);
    - a page titled `…/YYYY-MM-DD` becomes that day's daily note (or is
      skipped as a duplicate day), by the daily-note rule;
    - a link the export renamed, `[[Name|old]]`, comes back as
      `old ([[Name]])`; inside code (a code span or fence, or indented
      code, which includes a block whose first line starts with a tab or
      four or more spaces) it is not rewritten and comes back as
      `[[Name|old]]`, a link to a page that does not exist (the export
      rewrites links without knowing about code).
    `TestKnownRoundTripLosses` pins all but the first;
  - **bound:** a block over 20 000 runes is split at blank lines, then
    line ends, then anywhere, into siblings (children under the last
    piece; a blank piece is dropped, and a block of only whitespace
    becomes one empty block that keeps its children); each split is
    reported;
  - **writing** (`Apply`): pages in batches of about 500 changes, one
    `store.Update` each, a page and its blocks never split across two. In
    each, the live pages are read and colliding pages skipped, the clock
    is moved past `Tx.MaxHLC`, and rows are stamped from the store's
    clock: new UUIDv7 block ids and `SortKeys(n)` per sibling set (n keys
    of one width, digits `1`–`z`, spread evenly; near the width's capacity
    neighbours can be adjacent, and an insert between them adds a digit;
    `importsb/testdata/sortkeys_fixture.json` is asserted by Go and the
    client's `compareKeys`/`between`). A rejected row rolls back its batch
    and stops the import with `ErrRejected`; earlier batches stay, the
    report says `STOPPED` with the batches and pages written, and a re-run
    skips them;
  - **dry run** (`DryRun`): the same report from `DB.Pages` on an
    `OpenReadOnly` handle; nothing is written.
- **The GTD hand-off (M37)** reads the drop folder gtdd writes references
  into (`../gtd/notes`; `STRATA_HANDOFF` = gtdd's `GTD_NOTES_INBOX`, the
  shared `handoff` volume). No network link and no credential between the
  apps:
  - **startup:** `PrepareInbox` — absolute, parent exists, only the last
    element created, writable (a probe), `done/`, `failed/` and `.claimed/`
    created; any failure refuses the start (`../../cmd/stratad`);
  - **passes:** at start, then every 30 s (`Interval`), never overlapping;
    each first makes `done/`, `failed/` and `.claimed/` again if missing.
    First every file left in `.claimed/` (a pass stopped between claim and
    move, or a file that failed before), then every regular `*.md` file directly in the folder, each
    oldest mtime first (then name); dot files (gtdd's `.gtdd-*.tmp`),
    symlinks and folders are ignored;
  - **claim-by-rename:** before it is read, a file is renamed into the
    private `.claimed/` (same file system, so atomic; skipped while a claim
    of that name is still waiting). stratad then reads, imports and moves
    only the claimed file, which gtdd can never touch: gtdd only ever
    writes its own ledger name and ignores dot names. A version gtdd
    writes afterwards lands at the freed name and the next pass takes it;
    gtdd's `choosePath` rewrites a missing pending file under the same
    name (`../gtd/notes`);
  - **a file:** read (at most `MaxBytes`, 1 MiB) and keyed by the SHA-256
    of its original name, a NUL and its bytes (the name can give the
    title). The
    frontmatter's `title`, `captured` (`YYYY-MM-DD`) and `project` are
    read (double-quoted scalars `strconv.Unquote`d, as gtdd writes them;
    single-quoted and plain ones too); everything after it is the note,
    and a file without one is all note. No title: the file name minus its
    `YYYY-MM-DD ` prefix; no valid date: the file name's, then today in
    `TZ`. Other keys (`gtd_id`, `tags`) are dropped;
  - **title:** `YYYY-MM-DD <title>`, the title made plain (control and format
    characters dropped, whitespace collapsed, runs of `[`/`]` cut to one so
    no `[[`/`]]` is left, trailing `]` trimmed, at most 200 runes,
    `Untitled` when empty); the first of `T`, `T (2)`, … `T (999)` that no
    live page has by id or title key (`importsb.Taken`), checked with
    `ValidTitle` and `BracketSafe`;
  - **blocks:** `#inbox · captured YYYY-MM-DD`, plus ` · project: <name>`
    (made plain the same way, and a `#` that would start a tag given a
    space after it: `Q3 #urgent` → `Q3 # urgent`) when there is a project;
    then the note
    through `importsb.PageFromMarkdown`, exactly as the import reads a
    page (Parse, the link rewrite, the bound);
  - **one `store.Update`:** a meta row `handoff:<key>` holds the id of the
    page the name and bytes became. While that page is live, this is a
    retry (a stop between commit and move, or the same file sent again):
    nothing is written. When the page has been deleted since, the file is
    imported again, its title chosen as usual. Otherwise `importsb.WritePage` (the clock past every stored
    HLC, a tombstoned page at the id revived, live blocks left at the id
    retired), the daily link (below) and the meta row, together, so a
    failure leaves none of them and a retry never links twice;
  - **the daily link (M40, `linkFromDaily`):** one top-level block whose
    text is only `[[<final title>]]` (with its ` (n)`) is appended to the
    journal of the **capture date** (the date in the title, so a late
    hand-off lands on a past day), page `daily-YYYY-MM-DD`. A missing daily
    page is written (titled with the date); a tombstoned one is revived
    (its `created_at` kept, and the blocks still live at its id kept: they
    are the day's journal); a live one's row is not touched, nor are its
    blocks. The key is `importsb.KeyAfter` (the client's `between(a,
    null)`) of the largest top-level key, at least `"V"`: the client mints
    an empty day's placeholder at `"V"`, so a block typed there during a
    pass still sorts first. Nested keys don't count. A top-level block
    already exactly `[[<title>]]` (a file re-imported after its page was
    deleted) gets no second one. A key past 64 characters skips the link
    with a warning (the import still succeeds). Only new hand-offs are
    linked: no backfill of earlier ones;
  - **after the commit** the claimed file moves into `done/` under its
    original name: a hard link (never over an existing name: a taken one
    becomes `stem (2).md`, …, the stem cut on a rune boundary so the name
    stays within 255 bytes; a name already linked to this very file, from a
    stop between link and remove, counts as done), then the claim removed (a rename after one
    more check where links are unsupported), then both folders fsynced.
    Logged with the file name, page title and block count;
  - **a file that cannot be imported** (over 1 MiB, not UTF-8, no valid or
    free title, a row the store rejects) moves into `failed/` the same
    way, with a log line, and the pass goes on. **A file-level error** (a
    read error such as EIO or EACCES, a failed claim, I/O while moving) is
    counted against that file in memory, the file stays claimed, and the
    pass goes on to the next file; after `MaxAttempts` (10, about five
    minutes) failed passes in a row it is moved into `failed/` with an
    error log line ("imported, but could not move into done/" with the
    page title when its page was already committed). **A whole-pass
    error** (the folder cannot be listed, or the store fails a write:
    closed, full, read-only, busy, an I/O error) stops the pass and counts
    nothing, so a store outage never sends waiting files to `failed/`.
    Errors are returned joined and logged by `Run`;
  - **stratad never deletes a hand-off file** and never overwrites one in
    `done/` or `failed/`; neither folder is ever emptied by the app;
  - **accepted, by design:** gtdd rewrites a pending file when the item
    changed mid-export; if stratad imported the first version, the rewrite
    has other bytes and becomes a new `(2)` page. Nothing is lost; a
    near-duplicate page can rarely appear. The same name and bytes again
    (gtdd's crash retry, an undo and re-file or a backup restore with
    nothing changed) write nothing while the page is live and only land in
    `done/` as `stem (2).md`;
  - **the mount:** in the image (`HANDOFF_MOUNT=/handoff`) `stratad` refuses
    to start unless `/handoff` is a mount point
    (`../platform/mountpoint`), as gtdd does; the image declares no
    `VOLUME` for it, so a forgotten mount is a refusal, not a private
    anonymous volume.
- **`GET /api/export`** (authenticated) builds the zip in memory first, so a
  failure is a JSON 500; `application/zip`, an attachment named
  `strata-export-YYYY-MM-DD.zip` (the server's local date, UTC in the
  container; `Config.Now` pins it in tests), `Cache-Control: no-store`, and
  `X-Strata-Skipped-Blocks`: how many live blocks on deleted or missing pages
  were left out (`export.SkippedBlocks`).

## Verification
- `go test ./internal/strata/...` — the store (migration, LWW, feed paging,
  per-row rejection, drift, daily convergence, the fixture table, the
  snapshot and the read-only open), the export (paths, collisions, bodies,
  orphans, the tree fixture, the zip), the import (`Parse` cases, link
  rewrites, splits, the sample space in `importsb/testdata/space`,
  collisions, re-runs, the dry run, zip input, batches and rollback, the
  export round trip, random round trips, the sort-key and `KeyAfter`
  fixtures), the
  hand-off (a `notes.Render` page, the project line, title collisions,
  the crash retry, changed bytes, a rewrite during the import, a crash
  after the claim, a read error, a stuck file not blocking others and then
  failed, a database that does not answer, a long CJK name, a stop between
  link and remove, folders made again, a deleted page re-imported, one
  bytes under two names, the daily link (an empty day, an existing day's
  last top-level block above or below `"V"`, the capture day, a ` (2)`
  title, no second link on a retry, a tombstoned day revived, a failed link
  rolling back the page and the meta row), ignored
  files, no overwrite in `done/`, `failed/` and the queue, a database
  error, fallbacks, a revived page,
  `PrepareInbox`) and the API
  (shared login both ways, revocation, reset, healthz, static, export).

## Feature Map
- **Strata sync (M29)** — the change feed and the LWW merge over pages and
  blocks. Start: `store/sync.go`. Files: `store/validate.go`, `api/api.go`.
- **Strata storage (M29)** — schema, clock, validation. Start:
  `store/store.go`. Files: `store/migrations/`, `store/model.go`.

- **Markdown export (M35)** — every live page as a Markdown file in a zip,
  from the API and `stratad export`. Start: `export/export.go`. Files:
  `export/links.go` (the link rewrite), `store/snapshot.go`, `api/api.go`
  (`getExport`), `export/testdata/tree_fixture.json`,
  `export/testdata/links_fixture.json`; the CLI in `../../cmd/stratad`, the
  button in `../../web/strata`.

- **SilverBullet import (M36)** — a SilverBullet space into pages and
  blocks, from `stratad import`. Start: `importsb/importsb.go`. Files:
  `importsb/markdown.go` (`Parse`), `importsb/links.go`,
  `importsb/sortkey.go`, `store/tx.go`, `importsb/testdata/`; the shared
  helpers in `export/links.go` and `export/export.go`; the CLI in
  `../../cmd/stratad`.

- **GTD hand-off (M37, M40)** — each reference gtdd drops into the shared
  folder imported as a `YYYY-MM-DD <title>` page tagged `#inbox`, linked
  from its capture day's journal by a `[[title]]` block (M40), then moved
  into `done/`. Start: `handoff/handoff.go`. Files: `handoff/handoff_test.go`,
  `importsb/importsb.go` (`PageFromMarkdown`, `Taken`, `WritePage`),
  `importsb/sortkey.go` (`KeyAfter`, with `importsb/testdata/keyafter_fixture.json`),
  `store/tx.go` (`GetMeta`, `SetMeta`); the wiring in `../../cmd/stratad`,
  the writer in `../gtd/notes`.

## Child DOX Index
- (none)
