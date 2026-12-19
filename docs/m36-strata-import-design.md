# M36: SilverBullet import into Strata (v1.30.0)

## Why
M35 gave Strata a Markdown export. Two v1 items were left: importing the
SilverBullet notes, and the GTD hand-off (M37). Once both ship, SilverBullet
can be shut down. M36 is a one-off migration: it reads the SilverBullet space
(a folder of `.md` files on the `notes` volume, SilverBullet 2.12.1) and
writes pages and blocks into `strata.db`. Every device then receives them
through normal sync. No client change.

## User decisions (2026-12-19)
- **Server CLI.** `stratad import <folder|zip>` is a dry run by default and
  prints a report; `--apply` writes. It runs once with docker compose, with
  the `notes` volume mounted read-only.
- **Nest under headings.** A heading becomes a block; what follows it
  becomes its children, and deeper headings nest further.
- **Same title as an existing Strata page: skip and report**, daily notes
  too. A re-run therefore skips everything already imported.
- **Dates become daily notes.** A page named `YYYY-MM-DD`, or ending in
  `/YYYY-MM-DD` (`Journal/2026-12-16`), becomes that day's daily note.

## Design
The full contract is in `internal/strata/DOX.md` ("The SilverBullet
import"); this is the shape of it.

- **Package `internal/strata/importsb`.** It imports `store`, `export` (the
  shared helpers), `platform/ids` (block ids) and the stdlib.
- **Shared helpers, exported rather than moved.** `export` now exports
  `ParseLinks`, `NormalizeTitle`, `TitleKey`, `PageIDFor`, `IsISODate`,
  `ValidTitle`, `UnescapeLine` and `UnescapeFirstLine`, plus a new
  `BareTag` (its `#tag` rule). Moving them to an `outline` package would
  have split each escape from its inverse and moved the links fixture the
  client reads, for no gain in how `export` reads. No behaviour change.
- **Reading.** A folder, or a zip (a single top folder, `__MACOSX/` aside,
  is the space). Every `*.md` file, in path order; the title is the path
  without `.md`. Skipped and reported: `system` (top-level `Library/`,
  `_plug/`, `CONFIG.md`, `SETTINGS.md`, `PLUGS.md`; dot files and folders,
  each folder once), `attachment` (every other file), `invalid title`,
  `duplicate day` (first path wins), `collision`.
- **Markdown → blocks** (`markdown.go`, line-based, no library):
  frontmatter as the first block with `tags` as `#tags`; ATX headings
  nesting what follows them; list items nested by indent, markers dropped,
  text dedented and unescaped as the export escaped it; fenced code as one
  block; any other run of non-blank lines as one block, as typed. Over
  20 000 runes, a block is split into siblings.
- **Links** (`links.go`): aliases, headers, positions and anchors folded
  into `[[Page]]` (an alias whose key differs stays as `alias ([[Page]])`),
  a `…/YYYY-MM-DD` target to `[[YYYY-MM-DD]]`; code spans and fenced code
  untouched.
- **Writing.** Page ids as the client makes them, UUIDv7 block ids,
  `SortKeys(n)` per sibling set (one width, digits `1`–`z`, spread evenly;
  one key is `V`, as the client's first). A new `store.Update` gives a
  write transaction whose `Tx` reads `Pages` and `MaxHLC` before it
  `Apply`s: each batch of about 500 changes (whole pages only) checks
  collisions and moves the clock past every stored HLC inside its own
  transaction. A rejected row rolls back its batch and stops the import.
- **Running beside the server** is safe and recommended: WAL, the busy
  timeout and `_txlock=immediate` serialize the two writers, and the feed
  reads `server_seq` from the database.
- **Known losses:** an ordered list's numbers; non-Markdown files; and
  the round-trip losses `internal/strata/DOX.md` lists (a block's trailing
  blank lines, links to missing pages whose titles hold `#` `@` `$` `|`,
  `…/YYYY-MM-DD` pages becoming daily notes, the export's renamed links).

## Tests
- Go `importsb/markdown_test.go`: headings nest (h1 → h3 included, `#tag`
  and `#` alone are not headings, closing hashes); lists under headings,
  task items as typed, four-space and tab indents; continuation, lazy and
  after-blank lines, loose lists, empty items, a heading ending a list;
  frontmatter (inline, YAML-list and single tags, empty, unclosed); fenced
  code as one block with its links left alone, an unclosed fence;
  paragraphs, tables, quotes, HTML and setext lines as blocks; an
  oversized block split with its child under the last piece; link
  rewrites (alias, anchor, position, `$`, date under a folder, an invalid
  date, a local header, tags, code spans); dedent with tabs.
- Go `importsb/importsb_test.go`: the sample space
  (`testdata/space`, shaped like SilverBullet 2.12.1) as a dry run that
  writes nothing, with every skip reason; `Apply` rows returned by
  `Changes`, read back through the export; a re-run that skips everything
  and writes nothing; collisions with a page and a daily note; a
  tombstoned page revived with its `created_at`; zip input (with
  `__MACOSX/`) equal to the folder; invalid titles, same-key and
  same-day duplicates in path order, `CONFIG.md` below the top imported;
  batches of whole pages and a rejected batch rolled back; the M35
  `Build` → import round trip (escapes, entities, empty blocks, nested
  children, a daily note); 20 000 random texts round-tripped; the
  sort-key fixture and key validity up to 10 000 siblings.
- Go `store/tx_test.go`: `Update` commits or rolls back whole; `Tx.Pages`
  sees its own writes; `Pages` includes tombstones; `Tx.MaxHLC`.
- Go `cmd/stratad`: a dry run reports and writes nothing, `--apply`
  writes, a re-run skips everything; usage errors; a missing database is
  exit 1 and never created; a missing source; help lists import.
- TS `domain/domain.test.ts`: `sortKeyOrdersTheImportsKeys` (the shared
  fixture, `compareKeys` and `between`).
- End to end: a sample space with `Library/`, `PLUGS.md`, `Journal/`
  (one day colliding with an existing daily note, one duplicate day),
  `inbox/` pages with gtd frontmatter, nested `Areas/Research/Patents/`
  folders and links, imported into a copy of the LAN test database while a
  `stratad` served it; dry run, `--apply`, re-run; then pulled over
  `/api/sync`: every page and daily note present, every link to an
  imported page resolving.

## Review round 1
- The runbook mounted `-v notes:/notes`, which `docker compose run` reads
  literally: a new empty volume. It now finds the prefixed name by its
  compose label, and an import of a source with no `.md` files warns and
  exits 1.
- A fence inside a list item now holds its item-like lines when it closes
  at its own column; `~~~` fences are protected from the link rewrite.
- Only a non-empty item numbered 1 (or the next sibling of a list with the
  same delimiter) interrupts open text: `1984. Then` stays.
- A zip's single top folder is stripped only when it wraps a space, and
  the report says so.
- Tags naming a dated page map to the daily note; a split drops blank
  pieces; a failed apply reports `STOPPED` with what was written.
- A compiled binary that slipped into a commit was removed from the
  branch's history; `/cmd/*/<binary>` is ignored.

## Review round 2
- The list reader is a stack of open items: a line is the own text of the
  deepest item whose column it reaches, so a parent's fence or text after
  its children (with or without a blank line) stays in the parent, and
  only a line left of every item that is not lazy text closes the list.
  A generated-page property test checks that headings outside fences are
  headings, fence lines stay in their fence's block, and no code block
  holds a line from outside a fence.
- Backtick fences are found line by line for the link rewrite; indented
  code outside a list is a code block; a thematic break, `>` or `|` left
  of an item ends it; quoted tags keep their commas; reviving a deleted
  page tombstones the blocks still live on it; the runbook's volume
  filter is scoped to the compose project.

## Review round 3
- The round-trip losses are listed (and pinned by a test): trailing blank
  lines; links to missing pages whose titles hold `#`, `@`, `$` or `|`,
  read as SilverBullet reads them (kept by decision); `…/YYYY-MM-DD`
  pages becoming daily notes; the export's renamed links.
- A whitespace-only block over the bound keeps its children; an empty
  item takes no lazy lines and drops its empty first line before text;
  indented code inside an item keeps its links; symlinks are followed,
  with broken links and loops skipped as `symlink`.

## Review round 4
- Embeds (`![[…]]`) stay as written; live blocks at an imported page's id
  with no page row (orphans) are retired like a deleted page's; titles the
  client's `bracketSafe` refuses are invalid; a fence line indented four
  or more from its block's column is text; "too deep" and a zip's
  symlink entries have their own skip details.

## Final touches
- A symlink that resolves outside the space's folder is skipped
  ("points outside the space"), so `up -> ..` never walks the file system.
- Two more documented round-trip losses, pinned by a test: a renamed link
  inside code (including a first line starting with a tab or four spaces)
  comes back as `[[Name|old]]`.
- `SortKeys` no longer promises room between every two keys near the
  width's capacity.

## Next
Manual: a dry run against the real `notes` volume, the report read, then
`--apply`. M37 (`docs/m37-strata-handoff-design.md`) moved the GTD
hand-off into Strata, the last v1 item.
