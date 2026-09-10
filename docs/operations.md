# Operating gtdd

Everything `gtdd` needs is environment variables and one SQLite file. There is
no config file and no CLI flags.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | Listen address. Bind to the container network only — never publish a host port. |
| `GTD_DB` | `/data/gtd.db` | SQLite file. Put it on a named volume; it is the entire application state. |
| `GTD_INITIAL_USER` | *(none)* | Username for the single account, used only on first run. |
| `GTD_INITIAL_PASSWORD` | *(none)* | Password for that account, used only on first run. |
| `GTD_BACKUP_DIR` | `<dir(GTD_DB)>/backups` | Output directory for `gtdd backup`'s auto-named file and for the pre-migration snapshot. Created `0o750` only when a file is actually written. |
| `GTD_MIGRATION_SNAPSHOT` | `on` | Set to `off` to disable the pre-migration snapshot. |
| `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` | `1073741824` (1 GiB) | Skip the pre-migration snapshot when `GTD_DB` is larger than this. |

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
lost: take a backup, stop the container, `DELETE FROM account`, and restart with
`GTD_INITIAL_USER`/`GTD_INITIAL_PASSWORD` set. Your items survive — `account` is
standalone and no sync table references it.

**Then revoke every token.** `tokens` has no foreign key to `account` either, so
replacing the account row does **not** invalidate a single existing device
session: every device that was already signed in stays signed in with the old
password's tokens. If you are resetting because the password may have leaked,
`DELETE FROM tokens` in the same maintenance window, or call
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
```

`gtdd backup` runs SQLite `VACUUM INTO` against `GTD_DB` and writes **one
consistent, compacted, WAL-free file** — no `-wal`/`-shm` sidecars, journal mode
`delete`. It is safe while the server is running: `VACUUM INTO` takes a WAL read
transaction that neither blocks nor is blocked by the writer, so the output is
the state as of one instant, not a smear.

- It **never runs migrations** and **never writes the source** — in particular
  it does not create `meta.node_id` the way starting the server does. A binary
  newer than the on-disk schema therefore backs up the *old* schema, which makes
  "back up, then upgrade" safe.
- Run it **as the user that owns the DB file** — `docker exec gtdd gtdd backup`,
  not from the host. A WAL reader needs write access to `-shm`.
- **stdout is exactly one line: the absolute path of the created file**, so
  `BACKUP=$(docker exec gtdd gtdd backup)` works. Everything else (a single slog
  line with path, size and duration; any error) goes to stderr.
- Exit codes: `0` success · `1` runtime failure (missing DB, unwritable dir,
  SQLite error) · `2` usage error (unknown subcommand, bad flag).
- Default output: `<GTD_BACKUP_DIR>/gtd-<UTC RFC3339, colons stripped>.db`. Pass
  a path to override: `gtdd backup /tmp/x.db` (exact file) or
  `gtdd backup /some/dir/` (auto-name inside it). It never overwrites: an
  existing destination is exit 1; a same-second auto-name collision retries
  `-1`…`-9`.

`--keep N` prunes the auto-named directory to the newest `N` by mtime. It only
runs for the default directory with no path argument, never follows a symlink,
never touches a non-matching name, and **never touches `pre-migration-*.db`**.
Retention is otherwise the operator's job — restic/backrest holds the real
history.

### backrest / restic recipe

```sh
# host cron, or a backrest pre-backup hook
docker exec gtdd gtdd backup --keep 3
```

Then back up the Docker volume with **`/data/gtd.db*` excluded** and
`/data/backups/` included. Backing up `gtd.db` + `-wal` + `-shm` as three loose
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
3. Start the container.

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
| M-9 | Clean checkout builds with no node toolchain (`go build ./...` against the committed `web/dist`) | — |
| M-10 | Two devices complete the same recurring instance offline → two flagged instances, one tap resolves | two devices |
| M-11 | App left open across local midnight → a deferred item surfaces with no reload | any device |
| M-12 | `gtdd backup` on the live deployment while capturing from the phone; the output file opens and contains the item captured just before it | real deploy |
| M-13 | **Restore drill (acceptance test for restore recovery):** restore a backup, relaunch a device that had synced past it, confirm the `reset` re-pull happens **and** the device's post-snapshot rows reappear on the server. **PASSES** (2026-09-09, live deployment) — accepted by observation of the drill, not from a recorded per-assertion transcript. | real deploy |
| M-14 | **Delegate offline (M7):** physical Android in airplane mode — open a project, `⋯` → *Waiting for…* → type a name → Save. Confirm the `waiting · <name>` badge, the project moving into "Needs a next action", and the caret landing in the add-action field. Reconnect; the row appears on the desktop client within one sync interval. | phone |
| M-15 | **Delegate versus complete (M7):** two browser profiles against `make run`, both offline — A delegates project action X, B completes X. Both go online. Both settle on the **same** status and the **same** next action, with no duplicate row and an empty outbox on each. | desktop |
| M-16 | **The reported bug, on the real device (M8):** physical Android, installed PWA, airplane mode. Engage → Next. Tap the middle of a task's text **ten times** — the list is unchanged and the pending count does not move. Then tap the checkbox: the row leaves the list and the undo bar appears. Tap **Undo**: the row returns with its original status. Reconnect; the desktop client shows it open within one sync interval. | phone |
| M-17 | **Undo across two devices, offline (M8):** two browser profiles against `make run`, both offline. A completes recurring action X (minting X′) and then undoes. B completes X (minting X″). Both go online. Both settle on: X open, X′ tombstoned, X″ live — one open instance, no duplicate-series badge, and an **empty outbox on both**. | desktop |

M-7 and M-13 are the two that decide whether the release is good: the capture
budget is the reason the project exists, and M-13 proves `gtdd backup` is a
backup and not a data-loss button. **Both now pass** — M-7 on 2026-09-05, M-13
on 2026-09-09. `gtdd backup` is a proven restore path rather than an assumed
one, and M6's restore recovery has run against a real rewound server rather than
only against unit tests.

Re-run M-13 after any change to the sync loop's pull phase, to `applyRemote`, or
to `meta.reset_pending` — those three are what make a restore recoverable rather
than lossy, and no automated test exercises a real `VACUUM INTO` restore.
