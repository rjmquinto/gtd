# internal/gtd/notes

## Purpose
The reference hand-off (M26, M37): GTD's reference items leave GTD. Each
live `reference` item becomes one Markdown page in the inbox folder
(`GTD_NOTES_INBOX`): **Strata's drop folder** on the shared `handoff`
volume (`/handoff/inbox`), which stratad imports from
(`../../strata/handoff`). Only once that page is durably on disk is the
item tombstoned in GTD. This is the only package in the server that writes
files outside the database.

## Ownership
- `render.go` — `Page`, `Render` (YAML frontmatter + the note verbatim) and
  `SafeTitle` (the title part of a file name). Pure.
- `exporter.go` — `PrepareInbox` (the startup check), `Exporter` with `Run`
  (the goroutine) and `RunOnce` (one pass), path choice and the atomic write.
- The ledger it drives (`note_exports`, server-only and unsynced) is owned by
  `../store` (`notes.go`, `migrations/00009_note_exports.sql`). Wiring and the
  `GTD_NOTES_INBOX` variable are `../../../cmd/gtdd`. The poke after a sync push
  is `../api/sync.go` (`pokeNotes`).

## Local Contracts

### Invariants — every change here must keep all four
- **Nothing is tombstoned before its file is durably on disk** (temp file,
  `fsync`, link/rename, `fsync` of the folder, then `store.FinishNoteExport`).
- **The client never tombstones a reference.** The hand-off is a server-stamped
  soft delete that devices pull like any other change. No wire change.
- **gtdd never deletes a file** in the inbox folder. An abandoned export
  leaves its page in place.
- **gtdd never overwrites a file it did not write, or one changed since.** A
  fresh name is placed with a hard link, which fails on an existing name; only
  a `pending` ledger path whose bytes still match the ledger's SHA-256 is
  replaced (by rename).

### The pass
1. `AbandonStaleNoteExports`: a `pending` row whose item is no longer a live
   reference (undone, re-clarified, deleted elsewhere) becomes `abandoned`.
2. For each live reference, oldest first, whose current version
   (`id@updated_at`) a pass first saw at least `SettleDelay` (15 s) ago on
   gtdd's own clock, read at each sighting and each due check (not once per
   pass, so a version first seen after slow exports waits a full delay; the
   HLC is not trusted for this: a device's clock may run slow or fast; an
   edit is a new version and starts again; sightings are in memory, kept
   across a failed pass minus older versions of ids it saw anew and
   sightings it did not repeat that are over an hour old, and a restart
   waits once more): choose the path → `BeginNoteExport` (path,
   version HLC, digest) → write → `FinishNoteExport`, which tombstones the item
   and its links **only if** it is still a live reference at that same HLC.
   If not, the row stays pending and the next pass rewrites the same path.
3. An I/O or DB error stops the pass and is logged by `Run`; the item stays
   live, and the next pass retries.

Clarify's Undo for a reference expires `HANDOFF_UNDO_WINDOW_MS` (10 s)
after the device's first attempt to push the filing, `SettleDelay` minus a
5 s margin for the Undo's own push (`web/gtd/src/db/handoff.ts`; change the
two together). Accepted, by design: an Undo pressed in time but pushed after
the delay (the device drops offline) meets a handed-off item. Its Strata
page stays; in GTD the item comes back, or, when the Undo is stamped before
the tombstone it races (last-writer-wins), stays gone.

`Run` passes at start, on a poke (buffered chan of one, sent without blocking
by the API after a push that applied an item), every `Interval` (1 min), and
when the earliest unsettled reference settles. Passes never overlap
(`Exporter.mu`).

### Names and pages
- File name: `<YYYY-MM-DD of created_at> <SafeTitle>.md`, then ` (2)`, ` (3)`…
  up to 999 on a clash. The date is in `time.Local`, so it follows `TZ` (the
  binary embeds `time/tzdata`). A previously `done` or `abandoned` item gets a
  fresh name, never its old one.
- `SafeTitle` drops control and format characters and ``/ \ : * ? " < > | # ^ [ ] { }``,
  collapses whitespace, trims leading/trailing dots and spaces, caps at 80
  runes, and falls back to `Untitled`.
- Frontmatter keys: `gtd_id`, `title` (the original, unsanitised title),
  `captured`, `project` (only with a live project), `tags: [inbox]`. Free text
  is a double-quoted YAML scalar (`strconv.Quote`), so no title can break it.
- Files are `0664` in a `0775` folder so the reader (stratad, the same uid
  in the shared image, or another uid in the group) can move them.
- The reader owns the files once written: stratad claims each by renaming
  it into `.claimed/`, then moves it into `done/` or `failed/` (it never
  deletes one either). gtdd never looks inside those folders. A pending
  row whose file was claimed away is rewritten under the same name
  (`choosePath`: a missing file is reused), which stratad imports once if
  the name and bytes match an earlier import, or as a new page if they
  changed.
- `note_exports.path` is relative to the folder, so moving the folder
  carries pending rows over unchanged.

### Accepted, by design
- An undo that reaches the server after the tombstone (the rare late push
  above) resurrects the item in GTD (a later HLC wins); the page also stays
  in Strata.
- A backup restore rewinds the ledger, so already-sent references are sent
  again under numbered names. Pages are never lost, only duplicated.

## Verification
- `go test ./internal/gtd/notes/` — rendering, names, every invariant above
  (crash between write and finish, a user edit of a pending page, an edit or
  undo mid-export, resurrection, settle delay, no deletes, mode, poke and
  non-overlap, a pending row carried over to a new folder, and a pending
  file claimed away by stratad).
- `go test ./internal/gtd/api/ -run 'Poke|HandedOff'` — the non-blocking poke and
  the tombstone arriving on pull.

## Feature Map
- **Reference hand-off (M26, M37)** — every live reference written as a
  Markdown page into Strata's drop folder, then tombstoned in GTD. Start: `exporter.go`. Files:
  `render.go`, `../store/notes.go`, `../store/migrations/00009_note_exports.sql`,
  `../api/sync.go` (`pokeNotes`), `../../../cmd/gtdd/main.go`.

## Child DOX Index
- (none)
