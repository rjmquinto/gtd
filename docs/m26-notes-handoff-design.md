# M26: reference hands off to SilverBullet (v1.20.0)

## Why
Until M26 a reference was an `items` row with `status = 'reference'` that
Clarify's `r` wrote and nothing ever read again: filed, synced, invisible. The
user does research (patents, papers), has no reference system yet, and works
from an Android phone plus a company laptop that can only run a browser.

Decisions, in order:
- **The Zettelkasten is a separate, complete notes app**, not a part of GTD.
  GTD hands reference material to its inbox; notes never point back to tasks.
  Building a Zettelkasten here was weighed and rejected: an editor, links,
  backlinks and search would be 8–12 milestones of a weaker copy of existing
  tools, and notes must outlive this app.
- **SilverBullet**, self-hosted on the same Docker host. It is the one
  candidate that works fully in the laptop's browser *and* offline on the
  phone, over plain Markdown files. Obsidian needs a desktop app; Trilium has
  no offline phone mode and keeps notes in its database.
- **Links only**: no PDFs stored by either app.
- Fleeting ideas go straight into SilverBullet. Only what Clarify files as
  reference crosses over.

## What it does
The server writes every live reference as a page into SilverBullet's
`inbox/` (a shared volume) and then tombstones it, so every device pulls the
deletion through the existing feed. That includes the backlog filed before
1.20.0. The client is unchanged apart from copy and a count: Clarify's
Reference button reads "Send to notes", and More shows how many references a
device still holds.

No wire change, no Dexie bump, no new synced kind, no new port pair. One
migration (`00009`, a server-only ledger table).

## The no-loss design
The hard part is that a reference leaves GTD. Four invariants
(`internal/notes/DOX.md`):
1. Nothing is tombstoned before its file is durably on disk.
2. The client never tombstones a reference.
3. gtdd never deletes a file.
4. gtdd never overwrites a file it did not write, or one changed since.

How each race resolves:

| Case | Result |
|---|---|
| Write fails | Nothing tombstoned; retried next pass. |
| Crash between write and tombstone | The ledger row is `pending`; the next pass reuses that path (replacing it only while its SHA-256 matches) and tombstones. |
| Item edited or undone before the tombstone | `FinishNoteExport` tombstones only at the exported HLC, so nothing is deleted. Still a reference: rewritten. Not one: `abandoned`, page left in place. |
| Undo reaching the server after the tombstone | Clarify stops offering Undo before the hand-off (`internal/gtd/notes/DOX.md`); an Undo pushed late anyway resurrects it in GTD with a later HLC, and the page stays. Seen in both places, nothing lost. |
| Offline conflict on another device | Last-writer-wins, as everywhere. |
| Backup restore | Already-sent references are re-sent as numbered duplicates. |
| The notes app reads a half-written page | Impossible: temp file + link/rename. |

A **settle delay** keeps the common undo (right after pressing `r`) from
ever reaching the export; its length and rules live in
`internal/gtd/notes/DOX.md`.

## Configuration
`GTD_NOTES_INBOX` is required by the binary, with no Go default, and checked
before the database opens: absolute, parent exists (only `inbox` may be
created), writable. The Dockerfile sets `/notes/inbox`.

**Changed from the approved plan:** the image *does* create `/notes` (owned
by `gtd`) and declares `VOLUME /notes`. Docker gives a fresh named volume the
image directory's ownership, and without it the shared volume would be
root-owned and unwritable by uid 10001. `VOLUME` still prevents the failure
the plan guarded against: an unmounted run writes to an anonymous volume,
which survives container recreation, not to the throwaway container layer.

`compose.yml` runs `silverbullet:2.12.1` with the shared `notes` volume
(at `/data`, its current mount point), `depends_on: gtdd` so `gtdd` mounts the
volume first, and a required `SB_USER`: an empty login would publish the notes
with no authentication, so compose refuses to start without it.

## Tests
`internal/notes` (rendering, names, every row of the race table),
`internal/store/notes_test.go` (the ledger is not in the feed, the one-
transaction conditional tombstone, a stale HLC refused, `00009` schema-only),
`internal/api/notes_handoff_test.go` (non-blocking poke; the tombstone on pull),
`cmd/gtdd/notes_test.go` (refusals before the DB opens, the Dockerfile), and
the web tests `liveReferenceCountCountsLiveReferencesOnly`,
`projectOpenCountIgnoresReferences`, `moreShowsWaitingReferencesOnlyWhenAny`
and `clarifyReferenceHintSaysSendToNotes`.

## Later
M27: the task editor lists the links in a task's note (for example a
SilverBullet page URL) as Open controls, which is how a task points to a note.
