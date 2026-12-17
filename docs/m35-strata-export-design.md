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
    segments dropped, `Untitled` when nothing is left, plus `.md`. A daily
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
    syntax); `\r\n` → `\n`; `collapsed` dropped; no frontmatter, no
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
M36: SilverBullet import (the reverse of this mapping). M37: the GTD
hand-off.
