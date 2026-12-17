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
  `sync.go` (`Changes`, `Apply`), `snapshot.go` (`Snapshot`, one read
  transaction over every live page and block; `OpenReadOnly`, `mode=ro`
  with no migration and no clock, for `stratad export`).
- `export/` (M35) — the Markdown export: `Build` (pages → files), `Render`
  (one page's outline), `WriteZip`, `Zip` (snapshot → zip). It imports only
  `store` and the stdlib, and only reads.
- `api/` — the HTTP surface: `/healthz` (pings both databases), the shared
  `/api/auth/*` (mounted from `../platform/authhttp`), `GET`/`POST /api/sync`,
  the `/api/` JSON 404 and the PWA (`../platform/webstatic`, with
  `WithRoutes("/p/", "/b/")` so a dotted page title is never a 404).
- Not owned: the binary (`../../cmd/stratad`), the client
  (`../../web/strata`), the login itself (`../platform/auth`).

## Local Contracts
- **Strata imports platform code, never gtd's** — with one test-only
  exception: `api/api_test.go` builds a gtd handler over the same `auth.db` to
  prove the cross-app login contract (a gtd token works in Strata; a device
  revoked in gtd is signed out of Strata at once).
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

- **The export mapping (M35)** is the contract M36's SilverBullet import
  reverses; change it only with the import:
  - every live page is one file, empty ones too; tombstoned pages and blocks,
    and live blocks whose page is missing or tombstoned, are left out;
  - path: the title split on `/` into folders, each segment cleaned (control
    and format characters and `\ : * ? " < > | #` dropped — `#` because
    SilverBullet reads `Page#Header` as a header link; `[` `]` stay —
    whitespace collapsed, leading and trailing dots and spaces trimmed, at
    most 80 runes), empty segments dropped; the joined path kept within 150
    UTF-16 units (Windows' MAX_PATH) by `fitPath`, which always keeps the
    page's own name (at least 40 units of it) and shortens the folders
    first, each to an equal share (cut segments re-trimmed, an emptied folder
    dropped); a folder whose name ends in `.md` (any case) gets a `_`, so no
    folder has a page file's path (`Notes.md/Ideas` → `Notes.md_/Ideas.md`
    beside `Notes.md`); a
    Windows device name (`CON PRN AUX NUL COM1-9 LPT1-9`, any case, with or
    without an extension) suffixed with `_` (`CON_`, `aux_.txt`; the import
    keeps that `_`); `Untitled` when nothing is left; plus `.md`. A daily page
    is `YYYY-MM-DD.md` at the top;
  - collisions, decided after all of the above: pages in `(created_at, id)`
    order; a taken path, compared case-insensitively, gets ` (2)`, ` (3)`, …
    before `.md`;
  - body: a nested list, two spaces a level, `- ` and the first line,
    continuation lines two spaces deeper (an empty one is an empty line), an
    empty block `-`; text verbatim, `\r\n` → `\n`, `collapsed` dropped, no
    frontmatter or heading — except list markers: a line of block text
    (first or continuation) that starts, after spaces and tabs, with `-`,
    `*`, `+` or 1–9 digits and `.`/`)`, followed by a space, a tab or the
    line's end, gets one backslash before the bullet (`\- x`) or before the
    `.`/`)` (`1\. x`) — also when backslashes are already there (`\- x` →
    `\\- x`), so the import undoes it by removing one (`unescapeLine`). A
    line's other leading whitespace is kept as typed (SilverBullet may show a
    deeply indented line after an empty one as code);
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
  orphans, the tree fixture, the zip) and the API (shared login both ways,
  revocation, reset, healthz, static, export).

## Feature Map
- **Strata sync (M29)** — the change feed and the LWW merge over pages and
  blocks. Start: `store/sync.go`. Files: `store/validate.go`, `api/api.go`.
- **Strata storage (M29)** — schema, clock, validation. Start:
  `store/store.go`. Files: `store/migrations/`, `store/model.go`.

- **Markdown export (M35)** — every live page as a Markdown file in a zip,
  from the API and `stratad export`. Start: `export/export.go`. Files:
  `store/snapshot.go`, `api/api.go` (`getExport`),
  `export/testdata/tree_fixture.json`; the CLI in `../../cmd/stratad`, the
  button in `../../web/strata`.

## Child DOX Index
- (none)
