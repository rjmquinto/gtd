# Operating gtdd

Everything `gtdd` needs is environment variables and one SQLite file. There is
no config file and no CLI flags.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | Listen address. Bind to the container network only — never publish a host port. |
| `GTD_DB` | `/data/gtd.db` | SQLite file. Put it on a named volume; it is the entire application state. |
| `GTD_AUTH_DB` | `<dir(GTD_DB)>/auth.db` (the image sets `/auth/auth.db`) | The shared credentials database: the account and every device token. On its own `auth` volume so Strata can share the login without seeing `gtd.db`. |
| `GTD_INITIAL_USER` | *(none)* | Username for the single account, used only on first run. |
| `GTD_INITIAL_PASSWORD` | *(none)* | Password for that account, used only on first run. |
| `GTD_BACKUP_DIR` | `<dir(GTD_DB)>/backups` | Output directory for `gtdd backup`'s auto-named file and for the pre-migration snapshot. Created `0o750` only when a file is actually written. |
| `GTD_MIGRATION_SNAPSHOT` | `on` | Set to `off` to disable the pre-migration snapshot. |
| `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` | `1073741824` (1 GiB) | Skip the pre-migration snapshot when `GTD_DB` is larger than this. |
| `GTD_NOTES_INBOX` | *(none; the image sets `/handoff/inbox`)* | **Required.** Strata's hand-off drop folder on the shared `handoff` volume, where each reference is written as a page (see "Reference hand-off into Strata"). Must be absolute, its parent must exist, and it must be writable, or `gtdd` exits 1. The name is kept from M26, when this was SilverBullet's inbox. |
| `HANDOFF_MOUNT` | *(none; the image sets `/handoff`)* | When set, `gtdd` (and `stratad`) refuse to start unless that path is a mount point (listed in `/proc/self/mountinfo`, or else on another device than its parent), so a container started without the shared `handoff` volume fails instead of handing references off where the other app cannot see them. Unset for local runs. |
| `TZ` | *(UTC)* | Zone for a handed-off page's `captured` date and file-name date, e.g. `Asia/Manila`. |

## First run

There is no default account. On a database with no account row, `gtdd` exits 1
with `no account exists: set GTD_INITIAL_USER and GTD_INITIAL_PASSWORD to create
one on first run` and binds no port. This is deliberate: the tunnel publishes
this app to the internet with no Access layer in front, so a shipped default
password would be a known credential on the public internet.

```sh
GTD_INITIAL_USER=me GTD_INITIAL_PASSWORD='<long random passphrase>' \
  docker compose up -d
```

Once the account exists, both variables are ignored on every later start, so it
is safe to leave them in a compose file — though removing them after first run
is tidier. They are **not** a password-change mechanism.

> **A `$` or a `!` in the password will be eaten before it reaches gtdd, and
> nothing will tell you.** Two separate layers interpolate:
>
> - **A compose `.env` file.** Docker Compose expands `$VAR` in `.env` **values**.
>   `iV$Yu!9F…` becomes `iV!9F…` and Compose says only
>   `The "Yu" variable is not set. Defaulting to a blank string.` — a warning on
>   `up`, not an error. Escape `$` as `$$`, or keep the password out of `.env`.
> - **Double quotes in a shell.** `"iV$Yu!9F…"` loses `$Yu` the same way (and in
>   an interactive shell `!9F` is history expansion). **Single-quote it.**
>
> Compose does *not* re-interpolate a value it read from the environment, so
> single quotes in the shell are safe — that is why the documented form uses
> them. The failure is silent and permanent: the account is created with a
> password you have never seen, the hash is one-way so nothing can recover it,
> and the login screen reports it as a wrong password.
>
> **The safe move is to keep `$` out of the password entirely.** Excluding it
> costs almost no entropy and removes the whole class of failure; `gtdd`
> deliberately logs nothing about the password, not even its length, so there is
> no diagnostic on the server side if this happens.

> **"First run" means "empty database", not "first deploy".** Destroying the
> volume — `docker compose down -v`, `docker volume rm`, moving to a new host —
> makes the next start a first run again. Bringing the stack back up *without*
> the two variables then fails `EnsureAccount`, and the container exits 1 in a
> restart loop. Keep them available to the shell for any `up` that follows a
> volume wipe.

This failure is deceptive on a device that has the PWA installed, and it is
worth knowing before it happens: the app is offline-first, so the whole shell
loads from the service worker cache with the backend completely dead. You get a
normal-looking login screen served entirely from the phone, and the sign-in
fails. **A crash-looping server presents as a rejected password.** Since v1.0.1
the login screen names the HTTP status, so a 502 no longer reads as a typo — but
the first thing to check is always whether the container is up.

Locally the same applies:

```sh
GTD_INITIAL_USER=me GTD_INITIAL_PASSWORD=dev make run
```

## Cannot log in

Work down this list; it is ordered by how often each is the answer.

```sh
docker compose ps                 # is it Up, or restarting?
docker compose logs --tail=50 gtdd
```

| What the log says | What happened |
| --- | --- |
| `no account exists: set GTD_INITIAL_USER…` | The database is empty and the credentials were not supplied. This is a **volume wipe**, not a password problem — see "First run". |
| Nothing; container `Restarting` | Same thing, mid-crash-loop. `restart: unless-stopped` hides the exit. |
| `database ready` then serving | The server is fine; the credentials really are wrong. |

If the server is up and the password contains a `$`, suspect interpolation
before you suspect yourself — see the warning under "First run", and try the
password with each `$NAME`-looking run deleted. Nothing on the server can
confirm this for you: the password is hashed on arrival and `gtdd` logs nothing
about it, by design.

The login screen distinguishes the cases from the client side too: *"Incorrect
username or password"* is a genuine 401; *"not answering (HTTP 5xx)"* or
*"Cannot reach the gtd server"* means the backend, the tunnel, or the network —
not the password.

If the server is up and you are certain of the password, check for a **lockout**
rather than retrying: five consecutive failures lock the account *and* the
client IP with exponential backoff to five minutes, every further attempt
extends it, and the login screen reports it as *"Too many attempts"*. Restarting
the container clears every lockout, because the limiter is in-memory.

There is no password-reset path and no recovery mode — deliberately, since the
app is on the public internet with no Access layer. If the password is genuinely
lost: take a backup, stop the container, `DELETE FROM account` **in
`/auth/auth.db`** (since 1.22 the account lives there, not in `gtd.db`), and
restart with `GTD_INITIAL_USER`/`GTD_INITIAL_PASSWORD` set. Your items survive —
the account is in its own database and nothing references it. The pre-1.22
copy frozen in `gtd.db` is never imported a second time, so it cannot bring the
old password back.

**Then revoke every token.** `tokens` has no foreign key to `account` either, so
replacing the account row does **not** invalidate a single existing device
session: every device that was already signed in stays signed in with the old
password's tokens. If you are resetting because the password may have leaked,
`DELETE FROM tokens` (also in `auth.db`) in the same maintenance window, or call
`POST /api/auth/tokens/revoke-all` once you are back in.

## Devices and tokens

Logging in issues a long-lived opaque token for that device. Tokens never expire
on a schedule — an expiring session would put a login screen between you and a
thought you are trying to capture, which is the one thing this app exists to
prevent. Revocation is the only way a token dies:

- `GET /api/auth/tokens` — list active devices.
- `DELETE /api/auth/tokens/{id}` — revoke one device (a lost phone).
- `POST /api/auth/tokens/revoke-all` — revoke every device, including the one
  making the call. Use this if you suspect the password leaked; then change the
  password.

Login is rate limited per account and per IP: five consecutive failures locks
the key with exponential backoff from 1s up to 5 minutes. The lockout is checked
before the password is, so a correct password during a lockout still returns
429 — that is intended. The limiter is in-memory, so restarting the container
clears every lockout.

The client IP is read from `CF-Connecting-IP`. Behind the tunnel every request
otherwise appears to come from a single address, which would make per-IP
limiting do nothing.

## Backup

### `gtdd backup`

```sh
docker exec gtdd gtdd backup
# -> /data/backups/gtd-20260902T041530Z.db   (one line, stdout)
#    and, beside it, /data/backups/auth-20260902T041530Z.db
```

`gtdd backup` runs SQLite `VACUUM INTO` against `GTD_DB` and writes **one
consistent, compacted, WAL-free file**. Since 1.22 it then does the same for the
shared credentials database, `GTD_AUTH_DB`, into `auth-<same stamp>.db` (or
`<name>.auth.db` beside an explicit `<name>.db`). Each file is consistent on its
own; the two are copies of two databases, not one snapshot. — no `-wal`/`-shm` sidecars, journal mode
`delete`. It is safe while the server is running: `VACUUM INTO` takes a WAL read
transaction that neither blocks nor is blocked by the writer, so the output is
the state as of one instant, not a smear.

- It **never runs migrations** and **never writes the source** — in particular
  it does not create `meta.node_id` the way starting the server does. A binary
  newer than the on-disk schema therefore backs up the *old* schema, which makes
  "back up, then upgrade" safe.
- Run it **as the user that owns the DB file** — `docker exec gtdd gtdd backup`,
  not from the host. A WAL reader needs write access to `-shm`.
- **stdout is exactly one line: the absolute path of the gtd file**, so
  `BACKUP=$(docker exec gtdd gtdd backup)` works. Everything else (a single slog
  line with both paths, sizes and the duration; any error) goes to stderr.
- A missing `auth.db` (a 1.22 image that has not started yet) is a warning and
  the run still succeeds. A failed auth copy exits 1 and keeps the gtd file,
  and stderr says so.
- Exit codes: `0` success · `1` runtime failure (missing DB, unwritable dir,
  SQLite error) · `2` usage error (unknown subcommand, bad flag).
- Default output: `<GTD_BACKUP_DIR>/gtd-<UTC RFC3339, colons stripped>.db`. Pass
  a path to override: `gtdd backup /tmp/x.db` (exact file) or
  `gtdd backup /some/dir/` (auto-name inside it). It never overwrites: an
  existing destination is exit 1; a same-second auto-name collision retries
  `-1`…`-9`.

`--keep N` prunes the auto-named directory to the newest `N` by mtime — the
`gtd-…` and `auth-…` files separately, `N` of each. It only
runs for the default directory with no path argument, never follows a symlink,
never touches a non-matching name, and **never touches `pre-migration-*.db`**.
Retention is otherwise the operator's job — restic/backrest holds the real
history.

### backrest / restic recipe

```sh
# host cron, or a backrest pre-backup hook
docker exec gtdd gtdd backup --keep 3
```

Then back up the Docker volumes with **`/data/gtd.db*` and `/auth/auth.db*`
excluded** and `/data/backups/` (which holds both copies) included. Backing up `gtd.db` + `-wal` + `-shm` as three loose
files through a non-atomic volume snapshot is exactly the torn-copy risk
`gtdd backup` removes; leaving them in the source set gives restic a
choose-wrong option at restore time.

### Snapshot before every migration

Before applying any pending migration, `gtdd` writes a `VACUUM INTO` snapshot to
`<GTD_BACKUP_DIR>/pre-migration-<fromVersion>-<UTC ts>.db`. It fires only when
the database already has a schema behind the binary's embedded set and is no
larger than `GTD_MIGRATION_SNAPSHOT_MAX_BYTES`. **A snapshot failure aborts
startup — the migration does not run.** Set `GTD_MIGRATION_SNAPSHOT=off` to
disable. These snapshots are the safety net for a bad migration and are **never**
pruned by `--keep`.

### Restore drill

1. Stop the container.
2. Replace `/data/gtd.db` with the backup file; delete any stray
   `/data/gtd.db-wal` and `/data/gtd.db-shm`.
3. Only if the login itself is lost or damaged: replace `/auth/auth.db` with
   the matching `auth-*.db` the same way. Otherwise leave it alone — restoring
   `gtd.db` alone keeps every device signed in, while an older `auth.db` signs
   out every device created after it (they sign in again).
4. Start the container.

A restored snapshot rewinds `counters.server_seq` and every row's `server_seq`.
On its next pull, any client whose sync cursor is now ahead of the restored
server gets `reset: true`, drops its cursor to 0 and re-pulls the whole mirror
from scratch.

**Post-snapshot changes are recovered, not lost.** A row a client wrote and
synced *after* the backup was taken had its outbox entry cleared, and the reset
re-pull delivers the older restored version. During a reset pull the client
runs in re-enqueue mode: when the incoming restored row loses the
last-writer-wins compare to a strictly-newer local row, that local row is
re-enqueued into the outbox **at its existing `updated_at` HLC** — not
re-stamped, so it stays last-writer-wins, not last-syncer-wins. A local
tombstone that is strictly newer than the restored live row is re-enqueued the
same way, so a deletion made after the snapshot is pushed back rather than
resurrected. The re-enqueue mode is durable (`meta.reset_pending`), so a tab
killed mid-reset resumes it on the next launch. On the next sync cycle the
client pushes those rows, the server applies them (newer HLC wins) or replies
`duplicate`/`stale`, and the outbox clears — the restored server and every
device converge in **one** cycle, with no manual repair.

Checklist item **M-13** is the acceptance test: restore a backup, relaunch a
device that had synced past it, and confirm both the `reset` re-pull *and* the
reappearance of that device's post-snapshot rows on the server. **It has been
run against the live deployment (2026-09-09) and passes** — the behaviour
described above is observed, not merely intended.

Deleted rows are tombstones, not removals, so the live file grows slowly and
never loses history another device might still need.

**Restoring a pre-1.4.0 backup onto a 1.4.0+ binary** re-runs migration `00005`
against it at startup (taking its own pre-migration snapshot first). That is
safe: the migration is a pure function of each row, so the re-migrated
`occurrence_date` values are byte-identical to the ones the clients already
hold, and the `reset` re-pull converges exactly as above.

## Strata (M29)

Strata is the outliner that runs beside gtd: daily notes and blocks, offline
on the phone, synced through its own server. It is the same image with the
`stratad` entrypoint (the `strata` service in `compose.yml`) and its own
database, `/data/strata.db` on the `strata-data` volume. **It signs in with
the GTD account**: it mounts the shared `auth` volume and checks logins
against `/auth/auth.db`, so there is no second password.

| Variable | Default | Notes |
| --- | --- | --- |
| `STRATA_ADDR` | `:8080` | Listen address. |
| `STRATA_DB` | `strata.db` (compose: `/data/strata.db`) | Strata's database. |
| `STRATA_AUTH_DB` | *(none — required)* | The shared `auth.db` (compose: `/auth/auth.db`). |
| `STRATA_BACKUP_DIR` | `<dir(STRATA_DB)>/backups` | Where `stratad backup` writes. |
| `STRATA_HANDOFF` | *(none — required; the image sets `/handoff/inbox`)* | The GTD hand-off drop folder (M37), the same folder as gtdd's `GTD_NOTES_INBOX`. Must be absolute, its parent must exist, and it must be writable, or `stratad` exits 1 before opening `strata.db`; `done/`, `failed/` and `.claimed/` are created in it. `off` disables the hand-off (test rigs only: references gtdd writes then pile up unread). |
| `TZ` | *(UTC)* | Zone for the export's zip name date and file times, and for the hand-off's "today" when a dropped file carries no date, e.g. `Asia/Manila` (zone data is built in). |

- **First start:** `stratad` refuses to start until `gtdd` has created the
  account (`no account in auth.db yet: start gtdd first`). Compose starts it
  after `gtdd`; if it exits once on a brand-new install, `restart:
  unless-stopped` brings it back once `gtdd` is up.
- **Tunnel:** add `strata.<domain> -> http://strata:8080` and uncomment the
  `tunnel` network on the `strata` service.
- **Devices:** each Strata sign-in is a device named `Strata · web` in GTD's
  device list; revoking it there signs Strata out on its next request.
- **Backup:** `docker exec <strata container> stratad backup --keep 3` writes
  `/data/backups/strata-<stamp>.db` (one stdout line, the same rules as
  `gtdd backup`). `auth.db` is covered by `gtdd backup`. Back up the
  `strata-data` volume with `/data/strata.db*` excluded, as for gtd.
- **Markdown export (M35):** "Export" on All pages downloads every page as
  Markdown in a zip. From the host:
  `docker exec <strata container> stratad export - > strata-export.zip`
  (or `stratad export /data/<name>.zip` inside the volume; it never
  overwrites). It opens `strata.db` read-only; edits still waiting on a
  device are not in it.
- **SilverBullet import (M36):** `stratad import <dir|zip>` reads a
  SilverBullet space into Strata: every page becomes a Strata page (a
  `Journal/2026-12-16`-style page becomes that day's daily note), headings
  and lists become nested blocks, and `[[Page|alias]]`, `[[Page#Header]]`
  links become Strata links. It is a **dry run** unless `--apply` is given:
  it prints what it would import and every file it skips (SilverBullet's
  `Library/`, `_plug/`, config pages and dot files; attachments; a title
  Strata already has, daily notes included), and writes nothing. A re-run
  skips every page already imported, so it is safe to repeat. The running
  `strata` container may stay up. In the compose folder:

  ```sh
  docker exec <strata container> stratad backup          # first, always
  # The project name: `docker compose ls` lists it (NAME column); by default
  # it is the compose folder's name, lower-cased (e.g. gtd), unless
  # COMPOSE_PROJECT_NAME or a top-level `name:` sets another.
  PROJECT=gtd
  # The notes volume's real name: compose prefixes it with the project name
  # (gtd_notes) and labels it with both.
  NOTES=$(docker volume ls -q --filter label=com.docker.compose.project="$PROJECT" \
            --filter label=com.docker.compose.volume=notes)
  echo "$NOTES"                                          # exactly one name
  # dry run: read the report
  docker compose run --rm --no-deps -v "$NOTES":/notes:ro strata import /notes
  # then write
  docker compose run --rm --no-deps -v "$NOTES":/notes:ro strata import --apply /notes
  ```

  **Do not write `-v notes:/notes`:** `docker compose run -v` takes the
  name literally, so a bare `notes` mounts a new, empty volume called
  `notes` (and leaves it behind) instead of the project's `<project>_notes`.
  Both filters are needed: another compose stack on the host with a
  `notes` volume would otherwise match too. If it prints nothing, the
  project name is wrong (`docker compose ls`, or `docker volume ls` to see
  every volume). The import catches
  the mistake anyway: a source with no `.md` files prints `no pages found`
  and exits 1. Remove a stray empty volume with `docker volume rm notes`.
  A zip of the space works too (`import /data/notes.zip`); a zip's single
  top folder is read as the space only when it wraps one (an export's
  `strata-export-…/`, or a folder holding `index.md`, `CONFIG.md`,
  `SETTINGS.md`, `PLUGS.md`, `Library/` or `_plug/`), and the report says
  so. The report goes
  to stdout; exit 0 is success, 1 a failure (on `--apply` the report then
  says `STOPPED` and how many pages the finished batches wrote; a re-run
  finishes the rest), 2 a usage error. Devices receive the pages on their
  next sync. Known losses: an ordered list's numbers, a block's trailing
  blank lines, and anything outside `.md` files.

## Reference hand-off into Strata (M26, M37)

GTD keeps no reference library. A reference filed in Clarify (`r`) is
written by `gtdd` as a Markdown file into a drop folder and then deleted
from GTD; `stratad` imports that file as a Strata page tagged `#inbox`, so
it shows up in Strata, not in any GTD list. (Until 1.31.0 the file went to
SilverBullet's `inbox/` instead.)

**How it fits together.** `gtdd` and `strata` share the named volume
`handoff`, mounted at `/handoff` in both. `gtdd` writes each reference into
`/handoff/inbox` (`GTD_NOTES_INBOX`); `stratad` (`STRATA_HANDOFF`, the same
folder) looks every 30 seconds, claims each new `*.md` file (renames it into
`/handoff/inbox/.claimed/`, so gtdd can never change it mid-import), imports
it and moves it into `/handoff/inbox/done/`. A file it cannot import (not UTF-8, or over
1 MiB) goes to `/handoff/inbox/failed/` with a log line, and the rest carry
on. Neither app talks to the other: there is no network link and no
credential between them. Both refuse to start when the folder is missing
or not writable, and (in the image, `HANDOFF_MOUNT=/handoff`) when
`/handoff` is not a mounted volume, so a forgotten `handoff` mount fails
loudly; the image declares no anonymous volume for it.

**The page.** Each reference is its own page, titled with its captured date
and title, `YYYY-MM-DD <title>` (for example `2026-12-19 This is a note to
myself`); a title already taken becomes `… (2)`, `… (3)`. Its first block is
`#inbox · captured 2026-12-19` (plus ` · project: <name>` when it had a
project), then the note, read as Markdown exactly as `stratad import` reads
a page. Search's `#inbox` chip (M39; before 1.36.0, the `#inbox` page's
linked references) lists everything waiting to be filed: move or retag a
block there to file it.

**Timing.** A reference is sent 15 seconds after the server received its
last change (timed on the server's clock, whatever the device's clock
says), and Strata picks it up within 30 seconds: under a minute after the
filing reaches the server. It reaches devices on their next sync. More (in
GTD) shows "N references waiting to send" while a device holds references
it has not synced yet.

**Undo after filing.** Clarify offers Undo for a filed reference for about
10 seconds from the device's first attempt to push the filing (or from the
server's acknowledgement, if the app saw that first), and for as long as the
device has not tried to push it (offline). An attempt counts even if it
fails or its answer is lost, since the server may have received it, so on a
weak signal Undo can expire before the filing has visibly synced. An attempt
the server refused (signed out, any other 4xx, or the item rejected) does
not count, and neither does an earlier attempt to push the item before it
was filed. After that, or as soon as the hand-off reaches the device, Undo
disappears and Clarify shows "Undo expired — it may already be in Strata."
until the next decision. (If the push that started the window turns out to
have been refused, Undo comes back.)
An Undo of a reference is pushed at once (right after the push of a sync
already under way, which cuts that sync's download short), so it reaches
the server inside its 15 seconds and cancels the hand-off cleanly: the item
is back in the inbox and nothing appears in Strata. File the page in Strata
instead once it has been sent.

Rarely, an Undo pressed in time is pushed late (the device drops offline
right then) and reaches the server after the hand-off. Then the Strata page
stays, and in GTD the item either comes back or stays gone, depending on
which write is newer. Delete or keep the Strata page as you like.

**What neither app ever does:** delete a hand-off file. `gtdd` never
overwrites a file it did not write or one changed since; `stratad` never
overwrites a file in `done/` or `failed/` (a taken name becomes
`… (2).md`). `gtdd` deletes a reference from GTD only after its file is
safely on disk; `stratad` moves a file only after its page is committed.
`done/` and `failed/` grow forever; empty them by hand when you like (a
file in `failed/` can be fixed and moved back into `inbox/` to retry).

**Ownership.** Both containers run as uid 10001. A fresh `handoff` volume
takes `/handoff`'s ownership from the image on its first mount. If either
app exits with "not writable", fix the volume once:

```sh
docker run --rm -v gtd_handoff:/h alpine chown -R 10001:10001 /h
```

(`gtd_handoff` is `<compose project>_handoff`; check with `docker volume ls`.)

**Sent twice.** A reference can be sent again: you pressed Undo after the
deletion had already synced and filed it again, or you restored a GTD
backup taken before some references were sent. If nothing about it changed
(same file name, same bytes) and its Strata page still exists, Strata
recognises it and writes nothing; the file just lands in `done/` as
`… (2).md`. If you had deleted that page, it is imported again as a new
page. If the reference did change, it becomes a second page `… (2)`, and
the earlier page is untouched; delete whichever you don't want. Rarely the
same happens when a reference changed while `gtdd` was sending it.

**A file that keeps failing** (unreadable, say) never holds up the others:
it is retried on each pass (every 30 seconds) and, after 10 failed passes
in a row, moved into `failed/` with an error in `docker compose logs
strata`. A file waiting between passes sits in `/handoff/inbox/.claimed/`;
`done/`, `failed/` and `.claimed/` are made again if removed by hand.

**The ledgers.** `note_exports` in the GTD database records each hand-off
(file name, state), and `strata.db`'s `meta` table records each imported
file (a SHA-256 of its name and bytes, and the page it became). Both are
server-only and never synced.

**SilverBullet** keeps running until a later release removes it, but
nothing writes to it any more. Compose still needs its login while it runs
(`SB_USER='me:a-long-password' docker compose up -d`), served at
`notes.<domain> -> http://silverbullet:3000` as before. References handed off before 1.31.0 are in
its `inbox/` folder; `stratad import` (above) brings them over with the
rest of the space, as `inbox/…` pages.

## Cloudflare

- No inbound ports. `cloudflared` reaches `gtdd` over the Docker network at
  `http://gtdd:8080`; TLS terminates at the edge.
- **Cache Rule — one negative rule so it cannot go stale:** *Bypass cache when
  `URI Path` does not start with `/assets/`.* This covers `/`, `/index.html`,
  `/sw.js`, `/manifest.webmanifest`, `/icons/*` and every SPA-fallback path. The
  server already sends `Cache-Control: no-cache` with a per-build ETag on all of
  those, and `public, max-age=31536000, immutable` on `/assets/*` (Vite
  fingerprints those filenames, so they are safe to cache forever). A stale
  `sw.js` at the edge pins itself on every client and is painful to dislodge —
  this rule plus `updateViaCache: 'none'` at registration is what prevents it.
- **Rocket Loader: OFF** for this hostname. It defers and rewrites inline
  scripts; it would break the boot shell's focus and blow the capture-latency
  budget. Verify by viewing source on the tunnel host: the inline boot script
  must be unmodified (no `type="text/rocketscript"`, no injected loader).
- **Auto Minify / Mirage: OFF. Brotli: on. "Always Use HTTPS": on** — the
  service worker requires a secure context; the tunnel provides it.
- Optional: a WAF rate-limiting rule on `/api/auth/login` absorbs credential
  stuffing before it reaches home. Costs nothing.

## Installing the PWA

Open the tunnel hostname in Chrome on Android → ⋮ → *Install app*. `share_target`
and `shortcuts` only exist for an installed PWA. After deploying a new build,
launch the installed app **twice**: the first launch fetches the new service
worker, the second runs it. `/healthz` `commit` changes on the second launch.

## Upgrading to 1.4.0 (M10): retiring `due_date`

1.4.0 removes the due date. Migration `00005` runs automatically on the first
start: it copies every due date into the item's occurrence date
(`<due>T00:00`), then **drops the `due_date` column**. Its Down restores the
column's *shape* only — **the values cannot be recovered from the database
afterwards**, only from a file restore. The steps below are required, not
advisory.

### 1. Pre-flight count — against the OLD build, before anything else

The count reads the running server's own sync feed, so it needs no volume
access and works against the tunnel hostname. It needs `curl` and `jq` on the
machine you run it from.

```sh
HOST=https://gtd.example.com
TOKEN=$(curl -sS -X POST "$HOST/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"username":"<you>","password":"<pw>","device_name":"preflight"}' \
  | jq -r .token)

cursor=0; migrate=0; dropped=0
while :; do
  page=$(curl -sS -H "Authorization: Bearer $TOKEN" "$HOST/api/sync?since=$cursor&limit=1000")
  migrate=$(( migrate + $(jq '[.changes[]|select(.kind=="item")|.row
              |select(.due_date != null and .occurrence_date == null)]|length' <<<"$page") ))
  dropped=$(( dropped + $(jq '[.changes[]|select(.kind=="item")|.row
              |select(.due_date != null and .occurrence_date != null)]|length' <<<"$page") ))
  [ "$(jq -r .has_more <<<"$page")" = true ] || break
  cursor=$(jq -r .cursor <<<"$page")
done
echo "will migrate: $migrate   will lose a due offset: $dropped"

curl -sS -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" "$HOST/api/auth/logout"
```

- **It must run before the deploy.** After it the wire has no `due_date` key and
  both counts read `0` *vacuously* — a check that cannot fail.
- Starting at `since=0` deliberately includes tombstones and `done` rows; that is
  exactly the population the migration touches.
- The final `logout` revokes the throwaway `preflight` token.

Expected: `will migrate: 0   will lose a due offset: 0`. **The result chooses
the deploy path; it is not a gate that must read zero:**

| Result | Meaning | Do this |
| --- | --- | --- |
| `0 0` | Nothing to migrate; no row is rewritten and no device re-pulls anything | Short path: steps 2–4 |
| `migrate > 0` | Those rows gain `occurrence_date = <due>T00:00` and a fresh `server_seq`, so every device re-pulls them | **First** let every device sync until its pending count is zero, then steps 2–4. A row with an unsynced offline edit at deploy time keeps the edit and ends with **no** date |
| `dropped > 0` | Those rows have both dates; the migration keeps the occurrence and the due date is lost | List them (`SELECT id, title, due_date, occurrence_date` — see step 2) and decide before deploying |

### 2. Backup — required even though a snapshot is automatic

```sh
BACKUP=$(docker compose exec -T gtdd gtdd backup)      # -> /data/backups/gtd-….db
```

(`docker compose exec -T gtdd` is the service-name form of `docker exec gtdd`
used elsewhere in this file; `-T` keeps the one-line stdout capturable.) The
automatic pre-migration snapshot will also fire — but it can be disabled by
`GTD_MIGRATION_SNAPSHOT=off`, is skipped above the size guard, and lives in the
same volume as the database it protects. Copy `$BACKUP` off the host.

Optional confirmation of step 1 from inside that backup (a WAL-free file, so a
read-only `sqlite3` opens it without the `-shm` problem):

```sh
docker run --rm --volumes-from "$(docker compose ps -q gtdd)" alpine:3 sh -c \
  "apk add --no-cache sqlite >/dev/null 2>&1 && sqlite3 '$BACKUP' \
   'SELECT COUNT(*) FILTER (WHERE occurrence_date IS NULL),
           COUNT(*) FILTER (WHERE occurrence_date IS NOT NULL)
    FROM items WHERE due_date IS NOT NULL;'"
```

Expected `0|0`, matching step 1.

### 3. Deploy

```sh
docker compose pull && docker compose up -d
docker compose logs --tail=50 gtdd     # expect: "pre-migration snapshot written" path=…/pre-migration-4-….db
```

### 4. Relaunch every installed client

Launch each installed PWA **twice** (see *Installing the PWA*: the first launch
fetches the new service worker, the second runs it). Until a device is running
the new build it may show a gray **`Due undefined`** chip on rows it pulls —
cosmetic, and gone once it is on 1.4.0. A stale client that pushes a `due_date`
meanwhile is not rejected; the server simply drops the key.

Checklist items **M-18**, **M-19** and **M-20** below are the acceptance tests.

## Upgrading to 1.10.0 (M17): an occurrence's length

1.10.0 adds `occurrence_minutes` — a dated task's optional end, stored as a
duration in whole minutes (1..1439), never an end datetime. Migration `00006`
runs automatically on the first start: **one** `ALTER TABLE items ADD COLUMN
occurrence_minutes INTEGER`, nullable, no default, no CHECK, no index, no data
change. It is purely additive and self-neutralising — there is nothing to
count beforehand and no pre-flight step, unlike `00005`. The pre-migration
snapshot still fires (schema version 5 → 6) and is logged the same way:

```sh
docker compose pull && docker compose up -d
docker compose logs --tail=50 gtdd     # expect: "pre-migration snapshot written" path=…/pre-migration-5-….db
```

**Relaunch every installed client** (see *Installing the PWA*) after the
deploy. This is the one step that is not optional: a pre-1.10.0 client's
`WireItem` has no `occurrence_minutes` key at all, so any row it pushes after
the deploy silently drops that row's end time (whole-row last-writer-wins —
the same class of cost as M10's `due_date` relaunch step, and there is no way
around it). A pre-1.10.0 client's own reads are unaffected either way: the old
`formatOccurrence` never looked at the key, so a row it pulls renders exactly
as it did before — there is no `Due undefined`-style cosmetic defect here.

Checklist items **M-41** through **M-44** below are the acceptance tests.

## Upgrading to 1.13.0 (M20): a description on projects

1.13.0 adds `projects.note`, the project description, which is kept apart from
the short outcome. Migration `00007` runs automatically on the first start. It
is **one** `ALTER TABLE projects ADD COLUMN note TEXT NOT NULL DEFAULT ''`,
with no CHECK, no index and no data change. Every existing project gets `''`.
There is nothing to count beforehand. The pre-migration snapshot fires
(schema version 6 → 7):

```sh
docker compose pull && docker compose up -d
docker compose logs --tail=50 gtdd     # expect: "pre-migration snapshot written" path=…/pre-migration-6-….db
```

**Relaunch every installed client** after the deploy. A pre-1.13.0 client's
`WireProject` has no `note` key, so any project row it pushes **wipes that
project's description** (whole-row last-writer-wins, the same class as 1.10.0's
end time). Its reads are unaffected.

Checklist item **M-48** below is the acceptance test.

## Upgrading to 1.17.0 (M23): project templates

1.17.0 adds project templates as a fifth synced kind. Migration `00008`
creates one new table, `project_templates`, plus its `server_seq` index. No
existing row is touched and there is nothing to count beforehand. The
pre-migration snapshot fires (schema version 7 → 8):

```sh
docker compose pull && docker compose up -d
docker compose logs --tail=50 gtdd     # expect: "pre-migration snapshot written" path=…/pre-migration-7-….db
```

**Relaunch every installed client** after the deploy, **before saving the
first template**. A pre-1.17.0 client does not know the `project_template`
kind. Its pull throws on the first template row, rolls back that page and
retries forever, so it stops receiving every change after it. From 1.17.0 on,
the client skips a kind it does not know, so the next new kind will not have
this step.

Checklist item **M-49** below is the acceptance test.

## Upgrading to 1.20.0 (M26): the notes hand-off

1.20.0 requires the notes volume and a SilverBullet login. Before deploying:

1. Pull the new `compose.yml` (it adds the `silverbullet` service and the
   `notes` volume) and set `SB_USER` (see "Reference hand-off into
   Strata").
2. Deploy. Migration `00009` adds one server-only table, `note_exports`; no
   synced row is touched, so no device re-pulls. The pre-migration snapshot
   fires (schema version 8 → 9).

```sh
SB_USER='me:...' docker compose pull && SB_USER='me:...' docker compose up -d
docker compose logs --tail=50 gtdd   # expect: "notes hand-off ready" inbox=/notes/inbox
```

Every reference filed **before** 1.20.0 is sent on the first pass, oldest
first, into `inbox/`, under the date it was captured. No client relaunch is
needed: there is no wire change.

## Upgrading to 1.22.0 (M28): the shared credentials database

1.22.0 moves the account and the device tokens out of `gtd.db` into their own
database, `/auth/auth.db`, on a new `auth` volume, so Strata can share the
login later without depending on `gtdd`.

1. Pull the new `compose.yml`: it adds the `auth` volume to `gtdd`.
2. Deploy as usual. On the first start `gtdd` copies the account and every
   device into `auth.db` and logs `imported the account and devices from
   gtd.db` with the device count. **No device signs out and no client relaunch
   is needed**; the endpoints and responses are unchanged.

```sh
SB_USER='me:...' docker compose pull && SB_USER='me:...' docker compose up -d
docker compose logs --tail=50 gtdd   # expect: "imported the account and devices from gtd.db"
```

The copy happens once in `auth.db`'s life. `gtd.db` keeps its old `account` and
`tokens` tables, unused and frozen, so a rollback to 1.21 still starts and
signs in — but devices signed in **after** the upgrade must sign in again on
1.21. A later release drops those tables.

## Upgrading to 1.23.0 (M29): Strata

1.23.0 adds the `strata` service; gtd itself is unchanged (its static file
server and backup command moved into shared code with no change in
behaviour). Pull the new `compose.yml`, add the tunnel rule above, and:

```sh
SB_USER='me:...' docker compose pull && SB_USER='me:...' docker compose up -d
docker compose logs --tail=20 strata   # expect: "auth database ready", then "listening"
```

Open `https://strata.<domain>`, sign in with the GTD account, and install it
from the browser menu like gtd. SilverBullet keeps running until Strata's v1.

## Upgrading to 1.31.0 (M37): references go to Strata

1.31.0 sends GTD's references to Strata instead of SilverBullet, through a
new `handoff` volume both services mount. `gtdd` no longer mounts `notes`.

1. Pull the new `compose.yml`: it adds the `handoff` volume to `gtdd` and
   `strata`. Both must mount it, or they refuse to start.
2. Deploy as usual. No migration and no client relaunch: there is no wire
   change. References `gtdd` had begun sending into SilverBullet but not
   finished are re-sent into the new folder under the same name.
3. **Check for a reference sent twice.** A reference that was mid-send at the
   upgrade has a copy in SilverBullet's `inbox/` too, which `stratad import`
   brings over as an `inbox/<YYYY-MM-DD> <title>` page, next to the hand-off's
   `YYYY-MM-DD <title>` page (`YYYYMMDD <title>` for pages sent by 1.31.0). Before importing, list what `gtdd` re-sent after
   the upgrade (`docker compose logs strata | grep 'hand-off: imported'`,
   in the first minutes) and compare with the dry run's `inbox/` pages; after
   importing, delete the `inbox/…` duplicate (or skip the file in
   SilverBullet before the import). Usually there is none.

```sh
SB_USER='me:...' docker compose pull && SB_USER='me:...' docker compose up -d
docker compose logs --tail=20 gtdd     # expect: "notes hand-off ready" inbox=/handoff/inbox
docker compose logs --tail=20 strata   # expect: "gtd hand-off ready" dir=/handoff/inbox
```

File a reference in GTD; normally within a minute it appears in Strata under
`#inbox` (`docker compose logs strata` shows `hand-off: imported` with the
file name, page title and block count). References already in
SilverBullet's `inbox/` come over with `stratad import` (see "Strata").

## Upgrading to 1.32.0: references sent after 15 seconds

1.32.0 sends a reference to Strata 15 seconds after the server first sees
it (it was 2 minutes), and the GTD app's Undo for a filed reference expires
before that (see "Undo after filing"). The expiry is in the new app build,
so a device still running an older build offers Undo after the server has
already sent the reference.

1. Deploy as usual. No migration, no wire change.
2. **Relaunch the GTD app on each device, twice** (see *Installing the PWA*).
   The service worker installs a new build without reloading an open page:
   the first launch (or, in an app left open, the hourly update check when
   it comes to the foreground) fetches the new worker, and the next launch
   or reload runs the new build. Until then, don't undo a reference filed
   more than a few seconds ago.

## Release verification

`make test` is Go + node only — no Chrome, no network. The checks below need a
real origin or a real device and are run by hand on a deploy. `make verify
HOST=<origin>` (→ `scripts/verify.sh`) automates the curl-testable ones (V1–V12)
against `make run` locally or the tunnel host.

| # | Check | Needs |
| --- | --- | --- |
| M-1 | Lighthouse PWA audit on the tunnel host: installable, offline `start_url` 200, no `Cache-Control` warning on `sw.js` | Chrome |
| M-2 | Deploy twice; the installed client picks up the new SW on the **second** launch; `/healthz` `commit` changes | real deploy |
| M-3 | `sw.js` → `no-cache` + Cloudflare `BYPASS`/`DYNAMIC`; `/assets/*` → `HIT` on the second request | `make verify HOST=…` |
| M-4 | View source on the tunnel host: Rocket Loader has not rewritten the inline boot script | browser |
| M-5 | Physical Android: install, airplane mode, kill from recents, relaunch → capture field appears offline; share a link from Chrome; type two items; reconnect; all three on the desktop app with the shared URL in its note | phone |
| M-6 | Share into an already-running instance → it is reused, not cold-started | phone |
| M-7 | **Capture latency (the binding constraint):** cold from the icon and from the Quick-capture shortcut, tap → caret visible. Budget **< 500 ms**. **PASSES** (2026-09-05, Android + Chrome, installed) — by observation, not a 60 fps recording, so no millisecond figure is on record. Re-run properly if the boot path changes. | phone |
| M-8 | Two browser profiles against `make run`: DevTools-offline capture in one, go online, it appears in the other within one sync interval | desktop |
| M-9 | Clean checkout builds with no node toolchain (`go build ./...` against the committed `web/gtd/dist`) | — |
| M-10 | Two devices complete the same recurring instance offline → two flagged instances, one tap resolves | two devices |
| M-11 | App left open across local midnight → a deferred item surfaces with no reload | any device |
| M-12 | `gtdd backup` on the live deployment while capturing from the phone; the output file opens and contains the item captured just before it | real deploy |
| M-13 | **Restore drill (acceptance test for restore recovery):** restore a backup, relaunch a device that had synced past it, confirm the `reset` re-pull happens **and** the device's post-snapshot rows reappear on the server. **PASSES** (2026-09-09, live deployment) — accepted by observation of the drill, not from a recorded per-assertion transcript. | real deploy |
| M-14 | **Delegate offline (M7):** physical Android in airplane mode — open a project, `⋯` → *Waiting for…* → type a name → Save. Confirm the `waiting · <name>` badge, the project moving into "Needs a next action", and the caret landing in the add-action field. Reconnect; the row appears on the desktop client within one sync interval. | phone |
| M-15 | **Delegate versus complete (M7):** two browser profiles against `make run`, both offline — A delegates project action X, B completes X. Both go online. Both settle on the **same** status and the **same** next action, with no duplicate row and an empty outbox on each. | desktop |
| M-16 | **The reported bug, on the real device (M8):** physical Android, installed PWA, airplane mode. Engage → Next. Tap the middle of a task's text **ten times** — the list is unchanged and the pending count does not move. Then tap the checkbox: the row leaves the list and the undo bar appears. Tap **Undo**: the row returns with its original status. Reconnect; the desktop client shows it open within one sync interval. | phone |
| M-17 | **Undo across two devices, offline (M8):** two browser profiles against `make run`, both offline. A completes recurring action X (minting X′) and then undoes. B completes X (minting X″). Both go online. Both settle on: X open, X′ tombstoned, X″ live — one open instance, no duplicate-series badge, and an **empty outbox on both**. | desktop |
| M-18 | **The `00005` migration on the live deployment (M10 acceptance test):** follow *Upgrading to 1.4.0* in order. Record the step-1 counts (taken against the **old** build) and the backup path. After deploy: the startup log names a `pre-migration-4-*.db` snapshot and `/healthz` reports the new commit. On `0 0`: no device shows a changed row, no device re-pulls, and every pending count is zero — there is nothing else to observe, by design. On `migrate > 0`: those exact rows carry `occurrence_date = <due>T00:00` on the desktop client within one sync interval, **with no cursor reset**, and every pending count returns to zero. | real deploy |
| M-19 | **A one-off end to end, offline (M10):** physical Android, installed PWA, airplane mode. Capture "dentist"; clarify → next action → When → *On a date* → tomorrow, *add a time* → 14:00. Confirm the `On <date>, 2pm` badge, the row in Engage → Scheduled, and in Engage → Next in date order. Reconnect; it appears on the desktop client within one sync interval. Complete it: **no** second instance appears, and **Undo** restores it unchanged. | phone |
| M-20 | **A migrated row edited on two devices (M10):** against `make run` with a pre-1.4.0 dev database, two browser profiles, both offline after the upgrade. A edits a migrated row's title; B changes its occurrence date. Both go online. Both settle on the **same** row (whole-row last-writer-wins) with an empty outbox on each. | desktop |
| M-21 | **No dead capture box on a reopened tab (1.4.4):** physical Android, installed PWA. Open **Projects**, then reload the app the way it happened in the report (or leave it until the OS discards it and reopen from recents). Projects appears with **no** capture field or Add button above it. Then cold-start from the icon: the capture field still appears immediately — this is M-7's path, which gained one `<head>` script, so it is a re-check of M-7 by observation. | phone |
| M-22 | **Edit offline on the phone (M11):** physical Android, installed PWA, airplane mode. Engage → Next, a task tagged `@home`. Tap `edit`: confirm the **soft keyboard does not open**. Change the title, add a two-line note, untick `@home`, tick `@errands`, and create `@phone` inline. Save. Confirm the row shows the new title (truncated if long) and the chips `@errands @phone`, and reads `pending`. Reconnect. Confirm all of it on the desktop client within one sync interval, with the badge back to `synced`. | phone |
| M-23 | **Filtered edit on the phone (M11):** Engage filtered to `@home`, three or more rows. Open the middle row's `edit`, untick `@home`, tick `@errands`, retitle it. Confirm **nothing in the list moves** while you edit, and that the row's checkbox is disabled. Save. The row leaves, the rows below close the gap, and no other row changes state. Clear the filter: the row is there with its new title and `@errands`. | phone |
| M-24 | **Project view on the phone (M11):** open a project and confirm context chips on its rows (at most two plus `+N`). On a *waiting for* row: `⋯` → *Edit: title, note, contexts…* → retitle and retag → Save. Confirm the menu returns, the row stays in *Waiting for*, and the Next action slot and stalled state are unchanged. On a completed row, `⋯` offers no Edit. | phone |
| M-25 | **Row height and width are fixed (M11, R4):** run it twice — in headless Chromium, and on the phone (by eye). **Viewports:** 360, 390 and 412px. **Rows:** on Engage (Next and Waiting, closed and with an Edit panel open) and in one project — 4 contexts with no dates; 4 contexts with the one-off `On Tue 15 Sep, 2pm`; a weekly row with 4 contexts; a completion-mode repeating row with 4 contexts; a repeating row with a time (`Tue 15 Sep, 2pm`) and 4 contexts; a `waiting_for` row with a 200-character who, a project and 5 contexts; a next action in a project with 4 contexts (the empty status wrapper beside its project chip); a completed repeating row in a project; the one-off and weekly rows in a **pending** state — go offline, edit a context, measure; go online, let the row sync, measure again. The duplicate-count row still needs two devices completing offline, so it stays a hand check. **The definition of "in full" is normative (R4.7):** a badge is in full when its rendered width is at least its natural (unconstrained) width minus 0.01px — no ellipsis painted. An integer `scrollWidth`/`clientWidth` comparison misses a sub-pixel truncation and must not be used. **FAILS** on any of: sideways overflow (`document.documentElement.scrollWidth > window.innerWidth`, or `innerWidth` not equal to the device width); a `+N` not fully inside the meta line; a row with ≥1 context where a visible chip is narrower than 44px (the readable floor); a closed row that isn't 60px (61 with the divider); a Save that moves any row; any Engage row showing `synced`; a synced Engage row showing any status word; a pending row not showing `pending`; a **sliver** — any meta-line item, `+N` excluded, with 0 < visible width < 16px (the marker passes this rule at exactly 16px; it is not an exception to it); a repeating row (`rrule` set) without the marker, synced or pending, on Engage or a project, at any of the three widths; a marker whose visible width is not exactly 16px (±0.5), or that is not `ROW_HEAD`'s first child; a marker on a non-repeating row; **a date badge truncated while any chip in the same head is still above its 44px floor** (the direct check for the R4.4 proportional-shrink defect); the pending → synced transition moving any row's top or height, or any `edit`/`dates` button's x, by more than 0.5px; the project next-action row's status wrapper taking any width (proof `empty:hidden` did not make it into the build); an expected fit missing on a synced row, using the definition above, each with at least 15px of margin — `On Tue 15 Sep, 2pm` in full at 390 and 412px; `Sat 12 Sep` in full on the weekly row at every width, with the chip giving way to 58px at 360. **WARNS**, without blocking: a repeating date with a time truncated at 360px, and possibly at 390px in a font wider than Roboto (it clears by under 1px there); the weekly chip at 58px at 360; the completion-mode row's chip at 52px at 360; a deferred repeating row's `Deferred until …` truncated at every phone width; pending repeating rows: the date about 28px at 360 (`Sa…`) and about 58px at 390; the one-off's date truncated at 360px synced (about 15px short — `On Tue 15 Sep, 2…`); the chip at its floor on the one-off row at 360px, short of full at 390px; any date truncated on a pending row (at 360px pending the date box is about 48px — `On Tu…`, `Sat 1…`); the duplicate-count badge absent from Engage rows at all three widths, and absent from project rows wherever it doesn't fit (the marker's colour and name are its replacement signal on a phone); the status truncated (still at least 48px), or the project chip absent, on narrow waiting rows. See *M-25 arithmetic (R4)* below for the widths behind the FAIL/WARN split; *M-25 arithmetic (R3)* is superseded but kept for the record of the defect R4.4 fixed. Record the measurements here, as 1.4.1's were. | headless Chromium + phone |
| M-26 | **Two devices, offline (M11):** two browser profiles against `make run`. (1) *Contexts merge* — A retags X `@home`→`@errands`; B retags X `@home`→`@phone`. Online: both show X with `@errands` and `@phone`, and both outboxes are empty. (2) *Title versus completion* — A retitles Y and B completes Y, with A's edit last. Online: both show Y **open** with A's title — the documented whole-row rule. (3) *Repeating task* — A retags recurring Z while B completes Z. Online: Z's next instance lacks A's tag on both. **Accepted by the user.** | two devices |
| M-27 | **The task name stays on top (M12), phone and desktop.** With a task whose title is about 120 characters, open in turn: Clarify → Actionable → Next action (organize); Clarify → Actionable → Delegate → Continue; Engage → `dates`; a project row → `⋯` → Dates. Each panel opens with the task's name at its top, in at most two lines. Scroll down to Commit or Save: the name stays pinned to the top of the screen, nothing paints over it, and it scrolls away with the panel once the panel leaves the screen. Engage → `edit` shows no separate heading — its Title field is on top. Closed rows are still 60px; open and close a panel and nothing else moves. **Browser-verified on `0fd5eed`** (headless Chromium, phone emulation): the name on top of all eight organize panels, the Who? step and the Engage dates panel. The scroll-pinning and the phone half are by eye. | phone + desktop |
| M-28 | **Defer picks start tomorrow (M12), phone.** Open the defer field on a weekday: the chips are `Tomorrow`, `Next Monday` and `Clear`, and the native picker greys out today and every earlier day. Tap `Next Monday`: the field shows the coming Monday. Save. On a Sunday, or with the device date set to one, only `Tomorrow` and `Clear` show. On desktop, type today's date and Save: an inline alert reads "Defer to tomorrow or later.", and nothing changes on the row. Inbox → open "Deferred (N)": each row reads `From <Day> <D> <Mon>`, never an ISO date, and the header still reads `Deferred (N)`. **Browser-verified on `0fd5eed`:** the input's `min` is tomorrow, with the Tomorrow and Next Monday picks. The Inbox's Deferred group was not in the browser setup; C38 covers it in jsdom. | phone + desktop |
| M-29 | **One tab per task, across a day, offline (M12), phone.** Airplane mode. Engage's tabs read Scheduled · Next · Waiting · Someday, with Next selected. Create a one-off for tomorrow at 09:00: it is in Scheduled and not in Next. Complete a weekly repeating task in Next: its next instance is in Scheduled only. Leave the app open across local midnight, or background it and reopen it after midnight: the one-off is now at the top of Next and gone from Scheduled, with no reload and no pending count. From Engage → Waiting → `dates`, give a waiting-for task a defer of Tomorrow: it leaves Waiting and is in Scheduled, showing `From <date>` and its who; after midnight it is back in Waiting, with no reload. A waiting-for task with a date or a repeat, and no future defer, stays in Waiting with its date badge (and ↻). **Browser-verified on `0fd5eed`:** the tab order at 360/390/412px, no task in two tabs, and every seeded row in its expected tab — a waiting-for task deferred four days out in Scheduled. Crossing midnight offline stays a phone check (C25 and C30 cover it in jsdom). | phone |
| M-30 | **The who and the defer date stay readable (M12): headless Chromium, then the phone by eye.** M-25's harness, font and definitions. Viewports 360, 390 and 412px, every row measured synced **and** pending, on Engage → Waiting, Engage → Scheduled, and in one project: (1) waiting-for, who `Alex`, 1 context, deferred to a Wednesday 30th (`From Wed 30 Sep`, the widest label), a 200-character title, in Scheduled; (2) the same with 5 contexts and a weekly repeat; (3) waiting-for, a 200-character who, 5 contexts, a project and a one-off with a time, in Waiting; (4) waiting-for with a blank who, in Waiting; (5) waiting-for, who `Alex`, the short title `Call Bob`, no dates, in Waiting; (6) a next action deferred to that Wednesday, once with 1 context and no `+N`, and once with 5 contexts, plus a deferred weekly repeat with 5 contexts. **FAIL** on any of: a waiting-for row whose who chip is missing, is not the title line's last element child, is narrower than 56px (±0.5), or ends past `ROW_MAIN`'s right edge; a who chip whose text box is narrower than 30px; an Engage waiting-for row whose title box is narrower than 56px; any `waiting ·` text in any row; a title line that is not 24px tall, or a closed row that is not 60px (61 with the divider); a date label, on a row or in the Inbox's Deferred group, that reads `Deferred until` or shows an ISO date; `From Wed 30 Sep` not in full on a synced non-repeating deferred row at 390/412px (29px margin), at 360px with one context and no `+N` (25px margin), or on a synced deferred repeat at 412px (31px margin); every M-25 FAIL line, on every row above. **WARN** (record, don't block): the who at its 56px floor (about five characters) beside a long title; an Engage waiting row's title at about 58px, pending at 360; `From …` short by up to 1px on a non-repeating deferred row with a chip and `+N` at 360; `From …` truncated on a deferred repeat at 360px (about 80px), and possibly at 390px (9px margin). The arithmetic is in the M12 design doc §3.5. **Result: PASS on `0fd5eed`** with M-25 (headless Chromium, phone emulation, fresh database): the who chip last on the title line, ≥56px and inside the row, on the Waiting, Scheduled and project rows; `Sam` whole at 23.73px of text; a 200-character who cut to a 34px text box at 360; no `waiting ·`, `Deferred until` or ISO date on any row; every M-25 line held. WARNs as in M11. The clone that decides "in full" must carry the element's computed font. The record is the M12 design doc §12. | headless Chromium + phone |
| M-31 | **The None chip and its count (M13), phone, offline.** Airplane mode, installed PWA, at least five contexts and a mix of tagged and untagged tasks. Engage → each tab in turn: the chip row's first chip reads `None (N)`, and N equals the number of untagged rows you can count in that tab. Tap it: only untagged rows remain, and the URL gains `untagged=1`. Tap a context chip as well: both sets show (OR), and the None count does not change. At 360px the bar wraps without sideways overflow (`document.documentElement.scrollWidth` equals the viewport). Tag the last untagged row in a tab: the chip disappears; untag it again and it comes back. `Clear all filters` from an empty list returns to Scheduled with no `ctx` and no `untagged`. | phone |
| M-32 | **The Engage row menu (M13), phone.** Each Engage row has exactly one trailing control, `⋯` (plus `pending` while a change waits) — no `edit`, no `dates`. Open it on a next action, a waiting row and a someday row: the entries are §3.2's of the M13 design doc, every one a full-width row a thumb hits, and no Delete. Run each verb and confirm the landing tab from the design's §3.4 matrix, including the two that keep the row in Scheduled and the delegate-from-Scheduled case that sends a future-dated row to Waiting. Each verb raises the undo bar; Undo puts the row back in its old tab, and the bar survives switching tabs. `⋯` → `Waiting for…`: the keyboard opens on the who field, Save moves the row, and a 201-character name shows an inline error and changes nothing. | phone |
| M-33 | **Row width after the `⋯` swap (M13): headless Chromium, then the phone by eye.** M-25's and M-30's harness, font, viewports (360/390/412px) and definitions ("in full" to the sub-pixel; the sliver rule), on the same row set, synced **and** pending. **Record** the Engage meta-line width at each viewport — expected 236/266/288px synced and 184/214/236px pending, 62px more than M12's. **FAIL** on any M-25 or M-30 FAIL line, on any row — no element loses width in this change. **Record** which M-25/M-30 WARNs now clear — expected at least the deferred repeat's `From …` at 360px and the one-off's date at 360px. **FAIL** if the open menu changes the row line's height or the closed row's 60px, or if the `⋯` button's x moves between pending and synced by more than 0.5px. The project row is unchanged; re-measure it only as a control. **Result: PASS** (headless Chromium, real `gtdd` binary, fresh database). Measured Engage meta line: **236/266/288px synced** and **187/217/239px pending** at 360/390/412px — **+61px at every viewport** against the +62px predicted, and now **equal to the project row's** (224/236, 254/266, 276/288), which never carried the `edit`/`dates` buttons, so the convergence is independent evidence the gain came from the `⋯` swap alone. No M-25 or M-30 FAIL line on any row: every closed row 60/61px, every `+N` inside the meta line, no sliver, no `synced` word, no sideways overflow. Opening the menu changed no geometry (row line 44px, `⋯` x unmoved at 312/342/364), and pending → synced moved no row or button. **WARNs 11 → 1** — only `@computer` truncated on a *pending* row at 360px; both predicted clearances happened (`From Thu 24 Sep` and `On Wed 23 Sep, 2pm` now in full at 360px). Two harness defects were fixed on the way, the product being correct in both: `/engage` has defaulted to Scheduled since 1.6.1 (the harness measured Scheduled twice), and the defer quick picks legitimately dedupe to one chip on a Sunday. The record is the M13 design doc §12. | headless Chromium + phone |
| M-34 | **Nothing is lost across a park (M13), phone, offline.** Take a repeating task with a defer date and two contexts. `⋯` → `Someday`: in the Someday tab it still shows `From <date>` and ↻, and its chips. `⋯` → `Make it a next action`: it returns to Scheduled (or Next, if its day has come) with the same date, rule and chips. Delegate a task to a name, then `Make it a next action`: the who chip disappears; delegate it again and the name is prefilled. Reconnect: everything above appears identically on the desktop client within one sync interval, with the pending count back to zero. | phone |
| M-35 | **The calendar model on the phone (M14), offline.** Airplane mode, installed PWA. Engage opens on Scheduled. Create a one-off for today at a time an hour from now: it is in Scheduled and not in Next — the case that could not be expressed before. A task dated yesterday sits at the top of Scheduled, above today's, with no red, amber or "late" anywhere. Defer a task to next week: it stays in Next, at the bottom, with a grey title and a `From <date>` badge, and is not in Scheduled. Delegate a task and defer it: it is in Waiting, not Scheduled, with its who chip and its `From <date>`. A schedule repeat ("the 1st of every month") is in Scheduled before, on and after its day; completing it mints the next instance into Scheduled. A chore ("14 days after I finish it") is in Next, never in Scheduled — complete it and the next instance appears in Next straight away, greyed, showing its new due date, and un-greys on that day. Take a chore and switch it, in the dates panel, to `On a schedule`: it moves to Scheduled; switch it back and it returns to Next. Park a dated task: Someday, with its badges; un-park it: back to Scheduled. | phone |
| M-36 | **The grey, and that nothing moved (M14): headless Chromium, then the phone by eye.** M-25's/M-30's/M-33's harness, font, viewports (360/390/412px) and definitions, on the same row set, synced and pending. Record the computed colour of a greyed title and its contrast against the row background — **FAIL** below 4.5:1, and **FAIL** if the class is anything but `text-gray-500`. **FAIL** if the grey reaches any context chip, the `+N`, any date badge, the `pending` word, the `⋯` button or the checkbox. **FAIL** on any M-25, M-30 or M-33 FAIL line, on any row, greyed or not — no element changes size in this milestone, so no margin may move; record the Engage meta-line widths and confirm they still read 236/266/288px synced and ~187/217/239px pending. Record the both-dates row (`defer` + `occurrence`): its head badge is now the occurrence and the `From …` badge drops to the tail — confirm the occurrence renders in full at 390 and 412px. Harness note: M-25's row set includes a completion-mode repeating row, which now renders from Next, not Scheduled — update the harness's navigation for that one row and record its meta-line width beside the others; the row itself is unchanged, so its FAIL lines are unchanged. The project row is unchanged except for the same badge reorder; measure it as a control. | headless Chromium + phone |
| M-37 | **Across midnight, offline (M14), phone.** Airplane mode, a task deferred to tomorrow (greyed, last in Next) and a task dated tomorrow (in Scheduled). Leave the app open across local midnight, or background it and reopen it after midnight. The deferred task's title turns black and it moves up Next; the dated task is still in Scheduled, now at the top of the day. Nothing else changes: the pending count does not move, no row appears or disappears from any tab, and reconnecting pushes nothing. | phone |
| M-38 | **Adding a task on each Engage tab (M15), phone, offline.** Airplane mode, installed PWA, at least three contexts and a few tasks. Engage → each tab: the add field is the first thing under the chips, one line, and the keyboard does **not** open by itself. Type a title and add on each tab in turn. Each time: the row appears **in the tab you are on**, `Added "…"` shows, and the field clears. With `@home` selected, add a task: it carries `@home` and stays visible. With `@home` **and** `@errands` selected, it carries both and the hint line says so. With only `None` selected, it carries none and is still listed. Waiting → `More…` → a name → add: the row shows the who chip. Reconnect: every task appears on the desktop client within one sync interval, with the pending count back to zero. | phone |
| M-39 | **Adding to Scheduled (M15), phone, offline.** Scheduled: the date field shows **today** before you touch anything. Add a task: it is in Scheduled, reading `On <today>`, among today's work. Change the date to yesterday and add: it lands at the **top** of Scheduled as missed work, with no error and no colour. Clear the date and add: an inline error, nothing created, the title still in the field. `More…`: the When control offers **only** `On a date` and `On a schedule`. Set a weekly repeat and add; the row shows ↻ and is in Scheduled. Complete it and confirm the next instance appears in Scheduled. Leave the app open past local midnight with a task dated tomorrow: it is **still in Scheduled** afterwards, and the pending count does not move. **(M16)** On Scheduled the title field is a full-width row of its own, with the date and the Add button on the line below. | phone |
| M-40 | **The add form's geometry (M16): headless Chromium, then the phone by eye.** M-25's/M-30's/M-33's/M-36's harness and font, run against the real `gtdd` binary on a fresh database (M-33's method), at **360/390/412px**, with **320px and 768px recorded, not blocking**. Each of the four Engage tabs, collapsed and with `More…` open. **Record** per tab and width: the number of rendered lines in the collapsed form; the title input's width and its share of the form's inner content width; the date input's width (Scheduled); the submit button's width; every control's height; the form's height collapsed and expanded; and how many rows remain visible at 360×640. **FAIL** on any of: (1) sideways overflow (`documentElement.scrollWidth > innerWidth`, or `innerWidth` ≠ the device width); (2) the title input narrower than **50% of the form's inner content width, or narrower than 150px**, on any tab at 360/390/412; (3) more than **one** rendered line in the collapsed form on Next, Waiting or Someday, or more or fewer than **two** on Scheduled, at any width from 360 to 768px; (4) the title input, the date input or the submit button measuring under **44px** tall; (5) the title input's computed `font-size` under **16px**; (6) the Scheduled date input narrower than **137px** at 360px or wider (below that its year clips — measured); (7) the date input or the submit button sharing a rendered line with the title input on Scheduled; (8) the form rendering below the undo bar or below the list, or outside the group's border; (9) **any M-25, M-30, M-33 or M-36 FAIL line on any row** — `ActionList.tsx` is byte-unchanged, so no row element may move by more than 0.5px. **WARN** (record, do not block): at 320px the Scheduled date input measures about 115px and clips its year — below this project's 360px floor; the `More…` disclosure is a 16px text link, the app-wide micro-link pattern, deliberately out of M16's scope. **Expected** (DejaVu Sans in the harness; Roboto is narrower, so the phone has **more** margin, never less): one line on Next/Waiting/Someday with the title at 195.3/175.4/162.5px at 360, 225.3/205.4/192.5 at 390, 247.3/227.4/214.5 at 412; two lines on Scheduled with the title at the full 310/340/362px and the date at 154.7/184.7/206.7px; every control 44px tall; form height 89px on the single-row tabs and 141px on Scheduled at every width. | headless Chromium + phone |
| M-41 | **(M17) The badge and the expanded form, measured.** M-25's/M-30's/M-33's/M-40's harness and font, against the real `gtdd` binary on a fresh database, at **360/390/412px** (320 and 768 recorded, not blocking). Seed one row of each shape: undated, defer-only, one-off with no time, one-off with a time, one-off with a time **and an end**, weekly repeat with an end, overnight window, chore. **Record** the head badge's natural and rendered width per shape and width, and the expanded add-form height on Next and Scheduled. **FAIL** on any of: sideways overflow; a chip below its 44px floor; `+N` clipped or wrapped; a visible meta-line item between 0 and 16px; any closed row not 60px (61 with the divider); the ↻ marker not exactly 16px and first in the head; a `synced` word on Engage; **any element moving by more than 0.5px versus the same seed without an end** (the badge's text may truncate; nothing else may move); any M-25/M-30/M-33/M-36/M-40 collapsed-form FAIL line. **WARN and record, do not block:** the widths at which a range badge truncates — expected 360px for every range and possibly 390px for an overnight one, since a bare `2pm` date already truncates at 360px. | headless Chromium + phone |
| M-42 | **(M17) An end time end to end, on the phone, offline.** Airplane mode, installed PWA. Engage → Scheduled → `More…` → `On a date`, a time, `add an end`; confirm the duration line; add. Confirm the row's `9–10:30am` badge. Then open an existing row (since M18: tap its title to open the task editor; before M18 it was `⋯` → `Dates`): change only the defer and Save, confirm **the end survives**; reopen, change only the end, Save, confirm it is written. Make one overnight window (11:30pm → 12:15am) and confirm the badge's `+1` and the editor's `the next day`. Reconnect and confirm the desktop client shows the same window within one sync interval. | phone |
| M-43 | **(M17) Two devices, both offline.** A sets a recurring "every Monday 2–3pm"; B completes the current instance. Both go online. Confirm both settle on **one** open successor at 2–3pm on the next Monday, with an **empty outbox on each**. Then repeat with both devices completing the same instance and confirm two instances, both 2–3pm, and that deleting one is a one-action fix. | two devices |
| M-44 | **(M17) The migration on the live deployment.** `gtdd backup` first, then the new image; confirm the pre-migration snapshot is logged, `/healthz` reports the new revision, and an installed client shows existing dated rows **unchanged** before it is relaunched. Then relaunch every installed client — a pre-M17 build that pushes a row will silently drop that row's end time (E12), so this step is not optional. | live deployment |
| M-45 | **(M18) The task editor and Android back, on the phone.** Installed PWA. Engage → tap a task's title: the editor opens with every field filled, the keyboard does **not** open by itself, and the check (top right) is greyed. Change the title: the check turns green. Type the title back to what it was: it greys again. Change it once more, then use the **Android back gesture**: "Discard your changes?" appears and the editor is still behind it. Tap **Keep editing** — the text is still there. Back gesture again → **Discard**: you are on the same Engage tab you left, and the task is unchanged. Open it again, change the list to Someday and a context, tap the check: you are back on the list, the task has moved, and no `Undo` bar appears. Open a task, change nothing, use the back gesture: it leaves at once, no prompt. With an unsaved change, tap another tab in the tab bar: the same prompt. | phone |
| M-46 | **(M18) The editor's geometry: headless Chromium, then the phone by eye.** The M-40 harness against the real `gtdd` binary, at **360/390/412px**, on a task with a note, two contexts, a project, a defer date and a weekly repeat with an end. **FAIL** on any of: sideways overflow; the Back arrow or the check under **44px** in either dimension; the header not visible at the top of the viewport after scrolling to the bottom of the When section (it is `sticky`); any text field's computed `font-size` under **16px**; the List radios under 44px tall; the discard dialog's buttons under 44px tall or the dialog wider than the viewport. **Record** the editor's full scroll height at each width. | headless Chromium + phone |
| M-47 | **(M19) Clarify's fields and Back: headless Chromium, then the phone.** The M-40 harness against the real `gtdd` binary, at **360/390/412px**, on an inbox item with a note, at each of L1, L2, Who? and Organize. **FAIL** on any of: sideways overflow; the Title or Note `font-size` under **16px**; a Back button under **44px** tall; on Organize, the Title not at the top of the viewport after scrolling to the panel's end (it is `sticky`); at L1 or L2 at 360×640, a verb below the bottom of the viewport's scrollable content, or the last verb's bottom edge above 50% of the viewport. **On the phone:** process an item, correct the title on the second screen, tap Next action, correct it again on Organize, pick a context and tap Commit: the row on Engage shows the last title and the context. On another item, reach Organize through Delegate, tap Back: Who? still holds the name; Back again, then Next action. Blank the title on Organize and tap Skip: the error shows and the item stays. | headless Chromium + phone |
| M-48 | **(M20) Creating a project, on the phone and the desktop.** Installed PWA, after the relaunch. Clarify an inbox item that has a note: `Actionable` → `Project`. Confirm **Title and Outcome** hold the item's title, **Description** holds the note, the **Next action** field is empty and focused, and the keyboard opens there. Type a next action, tap a context, open *Description and dates*, set `On a date` next week, then **Create project**. On Engage → Scheduled, under that date, the action shows with the project chip. On the project page, the Description is there; edit it, leave the field, reload: the edit stayed. On the desktop, within one sync interval, the same description shows. Then on the Projects tab type a title and tap `+ New project`: the full-screen form opens with that title, and the Outcome follows the title as you edit it until you type in the Outcome. Use the Android back gesture: "Discard your changes?" appears; Keep editing. Leave the next action blank and Create: you land on the project page, and Back from there goes to the list, not the form. The project sits under "Needs a next action". At **360/390/412px** (the M-40 harness) the form has no sideways overflow, every field's `font-size` is at least **16px**, and `Create project`, `Back` and the Next/Waiting radios are at least **44px** tall. | phone + desktop + headless Chromium |
| M-49 | **(M23) Templates, on the desktop and then the phone.** After the relaunch. On the desktop, More → Templates → New template: name *Work reimbursement*; paste the four actions as four lines; make the second Waiting for *Finance*; give the third `@computer`; move it with ↑/↓ and back; Save. On the phone, within one sync interval, More shows *1 saved* and the template opens with the same four actions, kinds and contexts. Capture "Reimburse mouse" with a note, Clarify → `Actionable` → `Project`, tap *Work reimbursement*: the title stays, the note is above the template's description, the next action is *Scan receipts*, and the other rows show `waiting · Finance` and `@computer`. Create. Engage → Next shows *Scan receipts*; the project page lists all four, in order. Then delete the template: the project is unchanged. At **360/390/412px** (the M-40 harness) the editor and the form's template row have no sideways overflow, every field's `font-size` is at least **16px**, and every button is at least **44px** tall. | desktop + phone + headless Chromium |

### M-25 arithmetic (R3)

Roboto natural widths (`text-xs`, `px-1`), used to derive the FAIL/WARN split
above. Gaps inside `ROW_META` and `ROW_HEAD` are 4px.

| Label | Width |
| --- | --- |
| `On Tue 15 Sep, 2pm` | 115px |
| `Sat 12 Sep` | 66px |
| `Repeats every week on Sat` | 150px |
| `Repeating: 2 open — keep one` | 168px |
| `@computer` | 71px |
| `+3` | 22px |
| `Kitchen` | 49px |
| `synced` (bare) | 38px |
| `pending` (bare) | 44px |

The Engage meta line's available width: synced 128/158/180px (`6ea3585`) + 46
(the word 38 + gap 8) = **174/204/226px**; pending: 174/204/226 − 52 (the word
44 + gap 8) = **122/152/174px**.

- **One-off, one chip, `+3`.** The head needs 115 + 4 + 44 + 4 + 22 = 189px
  with the chip at its floor, and 115 + 4 + 71 + 4 + 22 = 216px with the chip
  in full. At 360px (174 available) the date truncates to 100px (WARN); at
  390px (204 available) the date is in full and the chip gets 59px (WARN); at
  412px (226 available) both are in full.
- **Weekly.** The head is 66 + 4 + 71 + 4 + 22 = 167px ≤ 174, so `Sat 12 Sep`
  and `@computer` are in full at all three widths. The repeat badge would need
  321px, so it drops at all three (WARN).
- **Waiting** (5 contexts, a 200-character who, `Kitchen`). The head is
  71 + 4 + 22 = 97px; the tail needs the status's 48 + 4 + 49 = 101px. At
  360px the status shows alone, truncated; at 390px it gets 50px plus
  `Kitchen`'s 49px in full; at 412px it gets 72px plus `Kitchen`.

The harness measures every figure above to within 1px. The coordinator's font
measured 2px wider than the Roboto replica on `6ea3585`, which is why every
FAIL-level fit above carries at least 15px of margin.

**Superseded by R4.4's chip factor** (`shrink-[100]` → `shrink-[100000]`):
measured on R3 as built (`f3260de`), the one-off's date at 390px drew
114.797 of its 115px natural width — "On Tue 15 Sep, 2p…", an ellipsis an
integer `scrollWidth`/`clientWidth` check cannot see — because proportional
flex-shrink handed the date a fraction of a pixel whenever the chip absorbed
a deficit, and `text-overflow: ellipsis` fires on any overflow at all. This
is the defect R4.4's arithmetic (below) fixes; the table above is kept only
as the record of it.

### M-25 arithmetic (R4)

Roboto, measured with R4's classes (the marker, and the chip at
`shrink-[100000]`). The meta line is 174/204/226px synced and 122/152/174px
pending, as R3. The marker plus its gap is 20px. The chip has 27px of slack
(71 → 44).

| Row (date width) | Head at full width | 360px | 390px | 412px |
| --- | --- | --- | --- | --- |
| Weekly `Sat 12 Sep` (66) | 16+4+66+4+71+4+22 = **187** | deficit 13 ≤ 27: chip 58, **date full** | full | full |
| Weekly, pending | — | chip 44, date 28 (`Sa…`) | chip 44, date 58 | chip 58, date full |
| Repeat with a time `Tue 15 Sep, 2pm` (97) | 218 (191 at the floor) | chip 44, date 80 | **date full**, chip 57 | all full |
| Completion mode `Mon 14 Sep` (72) | 193 | chip 52, date full | full | full |
| Long repeat `Fri 25 Dec, 11:30pm` (116) | 237 | date 80 | date 110 | date full, chip 60 |
| Deferred repeat `Deferred until 2026-10-01` (145) | 266 | date 80 | date 110 | date 132 |
| One-off `On Tue 15 Sep, 2pm` (115), no marker | 216 | date 100 | **date full** (R3 as built: 114.797) | full |

**So:**
- **"Sat 12 Sep" still fits in full at every width, synced, with the chip
  giving way to 58px at 360.** That leaves 14px of margin above the chip
  floor — R3's 34px, less the marker's 20.
- **The one-off is in full at 390 and 412px only with the R4.4 fix** — the
  chip at `shrink-[100]` measured 114.797 of 115px at 390px; at
  `shrink-[100000]` the date's share of any deficit is at most (its own
  width ÷ 100000), under a layout unit (1/64px in Chromium/WebKit, 1/60px in
  Gecko) for any date up to 150px, so it resolves to zero.
- The marker itself never shrinks (`shrink-0`, a declared 16px box) and
  cannot be clipped: the head's minimum is 16+4+0+4+44+4+22 = 94px, below
  the narrowest line (122px, a pending row at 360px).

M-7 and M-13 are the two that decide whether the release is good: the capture
budget is the reason the project exists, and M-13 proves `gtdd backup` is a
backup and not a data-loss button. **Both now pass** — M-7 on 2026-09-05, M-13
on 2026-09-09. `gtdd backup` is a proven restore path rather than an assumed
one, and M6's restore recovery has run against a real rewound server rather than
only against unit tests.

Re-run M-13 after any change to the sync loop's pull phase, to `applyRemote`, or
to `meta.reset_pending` — those three are what make a restore recoverable rather
than lossy, and no automated test exercises a real `VACUUM INTO` restore.

M-7 is **not** re-run for 1.4.0: the capture path (`App.tsx`, `Capture.tsx`,
`main.tsx`, `TabBar`, `GlobalKeys`) is untouched and every changed module is in
an already-lazy chunk. M-18 is the one that decides 1.4.0 — it is the only
irreversible step this app has shipped.
