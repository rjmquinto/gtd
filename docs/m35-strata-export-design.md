# M35: Strata Markdown export (v1.29.0)

## Why
After M34 there were three v1 items left: Markdown export, the SilverBullet
import and the GTD hand-off. Export comes first:
- it fixes how an outline maps to Markdown files, and M36's import reverses
  that mapping;
- it only reads;
- it is a backup outside the database before any bulk import writes to it.

M35 also ships the five nits M34's last review left open.

## User decisions (2026-12-17)
- **The server builds the export.** An "Export" button on All pages
  downloads a `.zip` that `stratad` builds from `strata.db`; the same code
  backs `stratad export`.
- **Daily notes at the top level:** `2026-12-16.md`, not `Journal/`.
- **A `/` in a title makes folders:** `Projects/Strata` is
  `Projects/Strata.md`, as in SilverBullet, so the import can map it back.

## Design
- **Mapping** (`internal/strata/export`, imports only `store` and the
  stdlib):
  - every live page, empty ones too (an empty file). Tombstoned pages and
    blocks are left out, and so are live blocks whose page is missing or
    tombstoned (M33's known gap);
  - path: the title split on `/`, each segment cleaned (control and format
    characters and `\ : * ? " < > | #` dropped, whitespace collapsed,
    leading and trailing dots and spaces trimmed, at most 80 runes), empty
    segments dropped, a Windows device name suffixed with `_`, the path cut
    to 150 UTF-16 units, `Untitled` when nothing is left, plus `.md`
    (review round 1). A daily
    page (`daily-` id) is `YYYY-MM-DD.md`. The cleaning is a copy of gtd's
    `notes.SafeTitle` (Strata never imports gtd);
  - `#` is dropped: SilverBullet's reference grammar (`plug-api/lib/ref.ts`)
    reads `Page#Header` as a header link, so a page name cannot hold it.
    Single `[` and `]` stay (SilverBullet allows them; `[[`/`]]` are refused,
    and a Strata title never has them);
  - collisions: pages in `(created_at, id)` order; a later page whose path is
    taken, compared case-insensitively, gets ` (2)`, ` (3)`, … before `.md`;
  - body: the outline as a nested list, two spaces a level: `- ` plus the
    first line, continuation lines two spaces deeper, an empty block `-`.
    Text verbatim (`[[links]]`, `#tags`, `#[[tags]]` are SilverBullet
    syntax) but for one backslash on a line starting with a list marker
    (review round 1); `\r\n` → `\n`; `collapsed` dropped; no frontmatter, no
    heading;
  - tree: a Go copy of `web/strata/src/domain/tree.ts` (missing, tombstoned,
    other-page or cyclic parents go to the top level; siblings by
    `(sort_key, id)` compared as JavaScript compares strings, UTF-16 code
    units). `internal/strata/export/testdata/tree_fixture.json` is asserted
    by both sides.
- **Consistency:** `store.(*DB).Snapshot` reads live pages and blocks in one
  read transaction. `store.OpenReadOnly` opens an existing file with
  `mode=ro`, no migration and no clock, as `VacuumInto` opens a backup
  source.
- **Zip:** `WriteZip` writes `strata-export-YYYY-MM-DD/<path>` entries in
  path order, deflated, each stamped with its page's `updated_at`: the same
  snapshot gives the same bytes.
- **`GET /api/export`** behind `RequireAuth`: `application/zip`,
  `Content-Disposition: attachment; filename="strata-export-YYYY-MM-DD.zip"`,
  `Cache-Control: no-store`. Built into a buffer first, so a failure is a
  JSON 500.
- **`stratad export <out.zip>`:** opens `STRATA_DB` read-only; `-` writes to
  stdout. It refuses an existing file, writes a temp file beside the target
  and hard-links it into place (a link fails if the name was taken
  meanwhile; a filesystem without links falls back to a rename after one
  more check), then removes the temp file.
- **Client:** an "Export" button on All pages (44 px). It fetches
  `/api/export` with the bearer token (`ui/exportDownload.ts`; not through
  `sync/client.ts`, a verbatim copy of gtd's) and saves it through an object
  URL and `<a download>`, revoked 100 ms later. A 401 sets `auth_state` to
  `signed_out`, as the sync loop does; other failures show as
  `role="alert"`. While it runs the button is disabled and reads
  "Exporting…". With outbox entries it says "N edits on this device haven't
  synced yet and won't be in the export." and still allows it. Offline it
  is disabled with "Export needs a connection." `useOnline` moved out of
  `Header` into `ui/useOnline.ts`.

## M34 leftovers
1. **A lone surrogate** in the search query made `searchPath`'s
   `encodeURIComponent` throw; `wellFormed` (`nav.ts`) turns it into
   U+FFFD first.
2. **Modified clicks on References rows** (Ctrl, Cmd, Shift, Alt, or not the
   main button) on the bullet and the page heading are left to the browser;
   on the row's text they do nothing. `plainClick` (`nav.ts`) is now the one
   test, also used by the header's search icon and search's rows.
3. **A query typed within the 150 ms debounce** was lost on leaving search.
   `SearchView` flushes the box into `?q=` before any `navigate` push
   (`onBeforeNavigate` in `nav.ts`), on a click in the results and on
   `pagehide`.
4. **Past 10 words** search shows "Only the first 10 words are searched."
   (`queryTerms`, the uncapped `parseQuery`).
5. **Blocks of a deleted or never-written page** no longer show under
   "Untitled page" in search, linked references or unlinked mentions:
   `db/queries.ts` drops them before counting and grouping (`onLivePages`),
   and `groupRefs` skips such a page.

## Review round 1
- **All pages counted references from dead pages.** `allPages` now skips a
  block whose page row is not live (daily pages included in the live set),
  as Linked references does.
- **List markers in block text.** A line (first or continuation) starting,
  after spaces and tabs, with `-`/`*`/`+` or `1.`/`1)` and then a space, a
  tab or the end read back as a nested item. It now gets one backslash
  before the bullet or the `.`/`)`; a line already holding backslashes
  there gets one more, so removing one (`unescapeLine`) restores the text
  exactly. The import parses by lines: after the indent, `-` or `- …` is a
  block, anything else continues the block above. Other leading whitespace
  is kept (SilverBullet may draw a deep indent after an empty line as code).
- **Windows names and lengths.** A device name segment (`CON PRN AUX NUL
  COM1-9 LPT1-9`, any case, also with an extension, also a folder) gets a
  `_` (`CON_`, `aux_.txt`); the joined path is cut from the end to 150
  UTF-16 units. Collisions are decided after both.
- **Skipped blocks are counted:** `SkippedBlocks`; `stratad export` says so
  on stderr, `/api/export` sends `X-Strata-Skipped-Blocks`, and All pages
  shows "N blocks on deleted pages were not exported."
- **Modified clicks** on the remaining in-app links (header, All pages
  rows, daily headings, links in a block) go to the browser (`plainClick`).
- **Smaller:** the export's date is the server's (`Config.Now` pins it in
  the API test); the CLI's file is `0644`; a body cut off mid-download or a
  failing save shows a friendly alert, never a raw error.
- Tests: `export_test.go` (escaping and its inverse, device names, long and
  astral paths, collisions after the cap, `SkippedBlocks`), `api_test.go`
  (the header, a pinned date), `main_test.go` (stderr count, mode),
  `ui/pages.test.tsx` "M35 review" (references from dead pages, modified
  clicks), `ui/export.test.tsx` (the skipped note, the two error paths).

## Review round 2
- **A folder could have a file's path:** `Notes` and `Notes.md/Ideas` gave
  `Notes.md` and a folder `Notes.md`. A folder whose name ends in `.md` (any
  case) now gets a `_` (`Notes.md_/Ideas.md`). Since every file path ends in
  `.md` and no folder does, the two can never meet, whichever page comes
  first.
- **The page's name was dropped** when its folders used up the 150-unit
  budget (`<80 A>/<80 B>/Meeting 1` became `<A>/<B cut>.md`). `fitPath` now
  always keeps the last segment, at least 40 units of it, and shortens the
  folders first, each to an equal share of what is left; units are held
  back for the `_`s added after the cap (two per kept segment since round
  5, as a segment can get two: `con.md` folder → `con_.md_`, `con.js` page
  → `con_.js_`).
- **Zip times:** the newest `updated_at` of the page and its live blocks
  (All pages' "edited"), in the server's local zone, as the date in the
  name.
- **Smaller:** `stratad export -` reports skipped blocks only when the
  export succeeded; the UI says "deleted or missing pages".
- Tests: `export_test.go` (both orders of a file and a `.md` folder, the
  leaf kept under long folders, collisions after the cap, the newest edit
  in `time.Local`), `main_test.go` (a failing `export -`), the UI wording.

## Review round 3
- **Thematic breaks and setext underlines.** A block `---`, `***`, `- - -`
  or `--` became a rule (`- ---`), and `Title\n---` a heading. `escapeLine`
  now also escapes a thematic break (three or more of one of `-` `*` `_`)
  and a setext underline (only `=` or only `-`), on every line, by the same
  counted-backslash rule; an exhaustive test over all lines of up to five
  characters from the marker alphabet checks it is a bijection.
- **Links to renamed files.** A page whose file name is not its title
  (cleaned characters, the cap, ` (2)`, `CON_`, `.md_`) left its links
  opening empty pages in SilverBullet (`[[Meeting: Q1]]` vs `Meeting
  Q1.md`). Links are now rewritten before escaping: `[[old]]` →
  `[[Name|old]]`, `#[[old]]`/`#old` → `#[[Name]]`, when the resolved live
  page's name differs from what the link says; links to a page of that
  exact name, or to no live page, stay. Resolution is the client's
  (`pageIdFor`, then the oldest page with the key). `export/links.go` is a Go
  copy of `parseLinks`, `titleKey` (with JavaScript's `İ` and final-`Σ`
  lowercasing) and `pageIdFor`; `testdata/links_fixture.json` (generated
  from Go, asserted in `domain/links.test.ts`) pins both. M36 takes the
  export's names as titles and does not undo the rewrite.
- **Smaller:** the object URL is revoked after 40 s (FileSaver.js's wait);
  two units per folder are held back for its `_`s (`con.md` →
  `con_.md_`); `sqlitex` escapes `%`, `?`, `#` in every DSN path
  (`ReadOnlyDSN`, used by `OpenReadOnly` and `VacuumInto`; `Open` too, as it
  wrote to a different file for such a path); `stratad export --help` is a
  usage error.
- Tests: `export_test.go` (rules and breaks, the bijection, two suffixes
  under the cap), `links_test.go` (the fixture, the rewrite with renamed,
  cleaned, device-name, case-differing, missing and key-matched pages, the
  rewrite before escaping), `domain/links.test.ts` (the fixture),
  `snapshot_test.go` and `sqlitex_test.go` (paths with `#?%`),
  `main_test.go` (`--help`, `-h`), `ui/export.test.tsx` (the 40 s revoke).

## Review round 4
- **A first line starting with whitespace** (`" foo"`) moved the item's
  content column, so its children read as siblings (five spaces made
  code). The leading space or tab is now `&#32;` / `&#9;`.
- **Two or more leading newlines** (`"\n\nfoo"`) emptied the item and cut
  the list. An empty first line, when more follow, is now `&#10;`.
- Both go through `escapeFirstLine`: a first line that starts (after k
  backslashes) with one of the three entities gets k+1, otherwise
  `escapeLine` applies; `unescapeFirstLine` undoes it, tested exhaustively
  over token strings that include the entities. A markdown-it (CommonMark)
  parse of a sample with every case confirmed each child nests under its
  block. Continuation lines sit at the content column and can only indent
  further, so they cannot push a child out; an unclosed fence or HTML block
  can still swallow children when SilverBullet renders the file
  (documented).
- **Smaller:** `sqlitex.Open` is back to its unescaped DSN (escaping it
  would change which file an existing `%XX` path opens, for gtd too);
  `ReadOnlyDSN` stays for the read-only `VacuumInto` (backups only) and
  `OpenReadOnly`. The CLI's file is `0640`, like a backup; `export -`
  buffers the zip so a failure writes nothing. `isISODate` rejects years
  0000–0099 as the client does (JavaScript's `Date.UTC` maps them to the
  1900s), in the daily-page path too. `jsLower`'s final sigma follows V8:
  case-ignorable characters skipped, then a cased letter required (`日Σ` →
  `日σ`, `ʰΣ` → `ʰσ`). Fixture cases added for both.

## Review round 5
Names now follow SilverBullet 2.12.1's page-name grammar (plug-api/lib/
ref.ts, fetched for the version compose.yml runs):
- `@` and `$` are dropped like `#` (a position, an anchor); a leading `^`
  (a meta page) is trimmed per segment; a `[[` or `]]` left by dropping
  collapses to one bracket.
- The page's own name gets a `_` when it ends in `.` plus ASCII letters or
  digits (`Node.js`, `v2.0`, `Notes.md`; SilverBullet's `endsInExtension`
  would read another file type) or in `]` (`#[[a]]]` would end early). The
  link rewrite then aliases such links. A test parses every rewritten link
  and tag with SilverBullet's wiki link regex and checks that it reads back
  to its target; an alias may hold `|` (the page part stops at the first
  `|`, the alias runs to `]]`), and it cannot hold `]]`.
- `fitPath` reserves two units only for the segments it keeps and drops the
  deepest folders when there are too many, so an 80-level title keeps 36
  folders, not none.
- Device names include `COM¹²³`/`LPT¹²³`; `CONIN$`/`CONOUT$` cannot occur.
- `OpenReadOnly` sets `busy_timeout` in the DSN.
- Not done: NFC normalization of paths (needs golang.org/x/text); documented.

## Review round 6
- **Folders that differ only in case** ("Projects/Alpha", then
  "projects/Beta") were two folders in the zip and one on a
  case-insensitive file system, so `[[projects/Beta]]` named a folder that
  no longer existed. `Build` now spells every folder prefix as the first
  page (in `(created_at, id)` order) spelled it, before the collision check,
  so the file and the link rewrite agree (`[[Projects/Beta|projects/Beta]]`).
- Collisions and folder prefixes compare as Windows does: upper-cased,
  then lower-cased (`λόγος` and `λόγοσ` collide).
- Device names include `COM0` and `LPT0`.
- `stratad` embeds `time/tzdata`, like `gtdd`, so `TZ` works in the alpine
  image; `TZ` is documented for the strata service.

## Tests
- Go `internal/strata/export`: nested and multi-line blocks, an empty block,
  an empty page; paths (daily at the top, `A/B` folders, unsafe characters
  and `#`, dots, control and format characters, `Untitled`, the 80-rune
  cap); case-insensitive collisions in creation order; tombstoned pages and
  blocks and orphan blocks left out, a tombstoned parent's child at the top;
  the shared tree fixture; a deterministic zip with its root, order, times
  and bodies; `Zip` over a real store.
- Go `store`: `Snapshot` returns live rows only; `OpenReadOnly` reads,
  refuses a write, leaves the file unchanged, and refuses a missing file.
- Go `api`: `/api/export` is 401 without a token; with one, the headers and
  a zip with the pushed page; a database failure is a JSON 500.
- Go `cmd/stratad`: export writes a valid zip and no temp file, refuses an
  existing file without changing it, writes to stdout, usage errors, a
  missing database; help lists export.
- TS `ui/export.test.tsx`: the download (token, file name, object URL
  revoked), the busy state, a 500 and a network failure as alerts, a 401
  signing out, the offline state, the unsynced warning; `filenameOf`.
- TS `domain/domain.test.ts`: the shared tree fixture.
- Leftovers, each checked to fail without its fix: `ui/search.test.tsx`
  "M35 leftovers" (lone surrogate, leaving within the debounce, the
  10-word note, results on deleted or missing pages) and
  `ui/references.test.tsx` "M35 leftovers" (modified and middle clicks,
  references and mentions on deleted or missing pages).

## Next
M36: SilverBullet import (the reverse of this mapping), done in v1.30.0
(`docs/m36-strata-import-design.md`). M37: the GTD hand-off.
