# M37: GTD hand-off into Strata (v1.31.0)

## Why
Since M26, gtdd hands each settled GTD reference off as a Markdown file in
SilverBullet's `inbox/` and then tombstones it. M37 points that hand-off at
Strata, so new references land as Strata pages. It is the last v1 item:
once the user has run M36's import, SilverBullet can retire.

## User decisions (2026-12-19)
- **Shared drop folder.** gtdd keeps its M26 file writer and its four
  invariants unchanged, but writes into a new `handoff` volume shared with
  Strata. stratad picks up each new file, imports it and moves it into
  `done/`. No network link and no credential between the apps.
- **Each reference is its own page, tagged `#inbox`.** The `#inbox` page's
  linked references list everything waiting to be filed.
- **Titles carry the captured date:** `YYYY-MM-DD <title>`; a taken title
  becomes `… (2)`, `… (3)`, …. (Shipped in 1.31.0 as `YYYYMMDD`; changed in
  1.31.1 for legibility, with gtd's settle delay cut from 2 min to 15 s.)
- **SilverBullet keeps running for now.** gtdd stops writing to it; a later
  small change removes the service.

## Design
The full contract is in `internal/strata/DOX.md` ("The GTD hand-off") and
`internal/gtd/notes/DOX.md`; this is the shape of it.

### gtd side
- The image creates `/handoff` (owned by `gtd`, a `VOLUME`) and sets
  `GTD_NOTES_INBOX=/handoff/inbox`; the variable keeps its name, so there is
  no config churn. `compose.yml` mounts `handoff:/handoff` on gtdd and
  strata; gtdd no longer mounts `notes`.
- The exporter, settle delay, rendering, frontmatter, file names and the
  temp-file-plus-hard-link write are unchanged; only messages and docs
  move from "the notes app" to "Strata's drop folder".
- `note_exports.path` is relative to the inbox, so a row left pending in the
  old folder (`/notes/inbox`, SilverBullet's `inbox/` on the `notes`
  volume) is rewritten into the new one under the same name and
  finished (`TestPendingRowFromTheOldFolderIsRewrittenIntoTheNewOne`).

### Strata side: `internal/strata/handoff`
- **Config:** `STRATA_HANDOFF`, required, set by the image to
  `/handoff/inbox`; `off` disables the hand-off (test rigs). `PrepareInbox`
  runs before `strata.db` is opened: absolute, parent exists, only the last
  element created, writable (probe), `done/`, `failed/` and `.claimed/`
  created. Any
  failure refuses the start.
- **The goroutine:** a pass at start, then every 30 s; passes never overlap.
  Each pass first finishes any file left in `.claimed/`, then takes every
  regular `*.md` file directly in the folder, oldest mtime first; dot files
  (gtdd's `.gtdd-*.tmp`), symlinks and folders are ignored.
- **Claim-by-rename:** before reading, a file is renamed into the private
  `.claimed/` folder. stratad reads, imports and moves only the claimed
  file, which gtdd never touches (it writes only its ledger name and
  ignores dot names). A version gtdd writes afterwards lands at the freed
  name, which `choosePath` treats as a missing pending file and rewrites,
  and the next pass picks it up.
- **Per file:** read (at most 1 MiB) and key it by the SHA-256 of its
  original name, a NUL and its bytes (the name can give the title); parse the
  frontmatter's `title`, `captured` and `project` (gtdd's double-quoted
  scalars are `strconv.Unquote`d; single-quoted and plain ones are read
  too), the rest is the note. No title: the file name minus its
  `YYYY-MM-DD ` prefix; no valid captured date: the file name's, then
  today in `TZ`.
- **Title:** `YYYY-MM-DD <title>` (`YYYYMMDD` in 1.31.0), the title made plain (control and format
  characters dropped, whitespace collapsed, `[[`/`]]` runs cut to one
  bracket, trailing `]` trimmed, at most 200 runes, `Untitled` when empty),
  checked with `ValidTitle` and `BracketSafe`.
- **Blocks:** `#inbox · captured YYYY-MM-DD` (plus ` · project: <name>`,
  plain text, a tag-starting `#` given a space after it), then the note through `importsb.PageFromMarkdown` (Parse,
  link rewrite, bound), exactly as the import reads a page.
- **One `store.Update`:** a `handoff:<key>` meta row means this name and
  these bytes were already imported (a crash between commit and move, or
  the same file sent again), so nothing is written. Otherwise the first of
  `T`, `T (2)`, … that no live page has
  by id or title key (`importsb.Taken`), written by `importsb.WritePage`
  (the clock past every stored HLC, a tombstoned page revived, leftover
  live blocks at the id retired), plus the meta row.
- **After the commit:** the file moves into `done/` by hard link plus
  remove (a rename where links are unsupported), never overwriting: a
  taken name becomes `… (2).md`. A file that cannot be imported (not
  UTF-8, over 1 MiB, a title that cannot be made valid, a row the store
  rejects) moves into `failed/` with a log line, and the pass goes on. Any
  other error (a read error such as EIO or EACCES, database busy, I/O
  while moving) stops the pass, the file stays claimed, and the next pass
  retries it first. stratad never deletes a hand-off file.
- **importsb** gained `PageFromMarkdown`, `Taken`, `WritePage` and an
  exported `BracketSafe`; `applyBatch` shares the same helpers.
- **store** gained `Tx.GetMeta` and `Tx.SetMeta`.

### Accepted, by design
- gtdd rewrites a pending file name when the item changed mid-export. If
  stratad imported the first version, the rewrite has other bytes and is
  imported again as a `(2)` page: nothing is lost, and a near-duplicate
  page can rarely appear. The same name and bytes again (gtdd's own crash
  retry, an undo and re-file, a backup restore, with nothing changed)
  write nothing; the file only lands in `done/` as `… (2).md`.
- `done/` and `failed/` are never emptied by either app.

## Review fixes (round 2)
- **No anonymous volume.** The image keeps `mkdir`+`chown /handoff` (a fresh
  named volume copies that ownership) but declares no `VOLUME` for it, and
  sets `HANDOFF_MOUNT=/handoff`: gtdd and stratad refuse to start unless it
  is a mount point (`internal/platform/mountpoint`, `st_dev` differs from
  the parent's). Unset for local runs and tests.
- **One file never blocks the rest.** A per-file error is counted in
  memory and the pass goes on; after 10 failed passes in a row
  (`MaxAttempts`) the file moves into `failed/`. A failure with a
  database that does not answer a ping stops the pass and counts nothing
  (widened to every store write failure in "Final touches").
- **Names within 255 bytes** in `done/` and `failed/`: the stem is cut on a
  rune boundary before ` (n)`.
- **A stop between the link and the remove** leaves one file in `done/`:
  a name already linked to the claimed file counts as done.
- `done/`, `failed/` and `.claimed/` are made again at the start of every
  pass.
- **The meta row holds the page id.** A matching file whose page has been
  deleted since is imported again; while the page is live, nothing is
  written.
- **Upgrade:** a reference mid-send at the upgrade can come over twice
  (re-sent, and from SilverBullet's `inbox/` by the import); the runbook
  says how to spot it.

## Final touches
- A store write failure (closed, full, read-only, busy, I/O) stops the pass
  and counts nothing; only read, claim and move errors count towards
  `MaxAttempts`. A rejected row still goes to `failed/` at once.
- A file whose page is committed but that never moves into `done/` goes to
  `failed/` with "imported, but could not move into done/" and its title.
- The mount check reads `/proc/self/mountinfo` first (Docker's vfs driver
  can give a volume its parent's `st_dev`), then falls back to `st_dev`.

## Tests
- Go `internal/strata/handoff`: a `notes.Render` page imports as
  `YYYY-MM-DD Title` with the `#inbox` block and its note as blocks, links
  rewritten; the project line only with a project; collisions `(2)`,
  `(3)`; a retry after a crash between commit and move writes nothing and
  moves; changed bytes under one name give a new page, the same bytes
  again do not; a rewrite during the import lands at the freed name for
  the next pass; a crash after the claim is finished next pass; a read
  error stops the pass and keeps the file claimed; one set of bytes under
  two names gives two pages; dot, temp, symlink and other files ignored; `done/` never
  overwritten; a bad file to `failed/` and the queue goes on; a database
  error keeps the file; fallbacks for a file with no frontmatter; a
  deleted page at the id revived with its leftover blocks retired;
  `PrepareInbox`.
- Go `internal/strata/store`: `Tx.GetMeta`/`SetMeta`, rolled back with the
  transaction.
- Go `cmd/stratad`: the folder checked before `strata.db` is opened (unset,
  relative, missing parent), `off`, `done/`/`failed/` prepared, help, the
  Dockerfile and compose share the volume. `cmd/gtdd`: the Dockerfile's
  `/handoff` default.
- Go `internal/gtd/notes`: a pending ledger row from the old folder; a
  pending file claimed away is rewritten under the same name.
- End to end: gtdd and stratad on scratch databases sharing a handoff
  folder and `auth.db`; a reference clarified through gtd's sync API shows
  up in Strata's `/api/sync` and its file in `done/`.

## Next
v1 is complete. A small later change removes the `silverbullet` service and
the `notes` volume once the import has been run.
