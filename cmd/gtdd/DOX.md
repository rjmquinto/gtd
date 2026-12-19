# cmd/gtdd

## Purpose
The `gtdd` executable: the single binary that serves the JSON API and the
embedded PWA from one SQLite file. This package is process wiring only —
config, dependency construction, HTTP server lifecycle, signal handling — plus a
small set of non-server subcommands (`backup`, `version`, `help`).

## Ownership
Owns `main.go` (entrypoint, the `dispatch` command router, `run`, config
loading, dependency construction, graceful shutdown, build-revision reporting)
and `backup.go` (the `gtdd backup` subcommand: since M29 a thin
`backupcli.Spec` with the `gtd` and `auth` sources; the flag parsing, naming,
`--keep` pruning and copy are `internal/platform/backupcli`). Delegates the HTTP
surface to `internal/gtd/api`, persistence to `internal/gtd/store`, credentials to
`internal/platform/auth`, and the embedded frontend to `web/gtd`. No business logic lives
here.

## Local Contracts

### Command dispatch
- `main` calls `dispatch(os.Args[1:], stdout, stderr) (code int, runServer bool)`
  before doing anything else. `runServer` is true **only** for a bare `gtdd`
  with no arguments; every subcommand returns `runServer=false` and `main` exits
  with `code`.
- Subcommands: `backup` (see below), `version` / `--version` / `-v` (prints
  `gtdd <commit> <goversion>` to stdout, exit 0), `help` / `-h` / `--help`
  (usage to stdout, exit 0).
- **An unknown first argument is a usage error: usage to stderr, exit 2.** It
  must never fall through to starting the server — a typo'd subcommand starting
  a second process that fights the real one for the same SQLite file is the
  failure this guards against.
- Exit codes across the binary: `0` ok · `1` runtime failure · `2` usage error
  (unknown subcommand, bad flag, too many args).

### `gtdd backup [path] [--keep N]`
- Never calls `store.Open` — that runs migrations and writes `meta.node_id`. It
  uses `sqlitex.VacuumInto`, which opens the source **read-only**. See
  `internal/platform/sqlitex` and `internal/gtd/store/DOX.md`.
- **Two files (M28):** the gtd copy, then the shared `auth.db` (`GTD_AUTH_DB`)
  as `auth-<same stamp>.db` (auto-named; a stamp is only taken when *both*
  names are free) or `<name>.auth.db` beside an explicit `<name>.db`. A missing
  `auth.db` is a warning and still exit 0; a failed auth copy is exit 1 and the
  gtd file is kept (stderr says so).
- **stdout is exactly one line: the absolute path of the gtd file** (so
  `B=$(gtdd backup)` works). Everything else — one slog JSON line with both
  paths, both sizes and the duration, plus any error — goes to stderr.
- Output path: an explicit file arg is used verbatim; an existing-directory arg
  or no arg auto-names `<dir>/gtd-<UTC stamp>.db` where the stamp is
  `sqlitex.BackupTimeFormat` (`20060102T150405Z`). `GTD_BACKUP_DIR` is the default
  directory. A same-second name collision retries `-1`…`-9`, then fails (exit 1,
  never an overwrite).
- `--keep N` prunes auto-named backups — `backupcli.Pattern("gtd")` =
  `^gtd-\d{8}T\d{6}Z(-\d)?\.db$` and, separately, `Pattern("auth")` —
  keeping the newest N of each by mtime. It runs **only** for the configured
  backup dir with no path arg, never follows a symlink or non-regular file, and
  never matches `pre-migration-*.db`. The `\d{8}T\d{6}Z` body must track
  `sqlitex.BackupTimeFormat` — `backupcli.Pattern`'s comment says so.
- The flag must precede the path (`gtdd backup --keep 3`, not
  `gtdd backup /dir --keep 3`) — Go's `flag` stops at the first positional. A
  flag after the path is a loud usage error, not a silent ignore. Every doc
  example uses the flag-first form.

### Configuration
- Environment variables only, read once in `loadConfig`:
  - `GTD_ADDR` — listen address (default `:8080`).
  - `GTD_DB` — SQLite file path (default `/data/gtd.db`).
  - `GTD_AUTH_DB` (M28) — the shared credentials database, the account and
    every device token (Go default `<dir(GTD_DB)>/auth.db`; the Dockerfile sets
    `/auth/auth.db` on its own volume, which Strata mounts too).
  - `GTD_INITIAL_USER` / `GTD_INITIAL_PASSWORD` — the first-run account. No
    default, and no fallback: on an `auth.db` with no account row (after the
    legacy import), if either is empty `auth.EnsureAccount` returns
    `ErrNeedInitialCredentials` and the process **exits 1**. That platform error
    names no app; `withGtdNames` rewords it to name these two variables while
    keeping `errors.Is` true. Shipping a default password
    would put a known credential on the public internet, so refusing to start is
    the correct behaviour — do not add a fallback.
  - Both are ignored once an account exists, so it is safe to leave them set in
    a compose file; they are not a password-change mechanism.
  - `GTD_BACKUP_DIR` — auto-named backup directory and pre-migration snapshot
    directory (default `<dir(GTD_DB)>/backups`).
  - `GTD_MIGRATION_SNAPSHOT` — anything but `off` (the default is `on`) passes
    `store.WithMigrationSnapshot` into `store.Open`. `=off` omits the option.
  - `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` — size guard for that snapshot, via the
    new `envInt64` helper (default `1<<30`, 1 GiB).
  - `GTD_NOTES_INBOX` (M26) — the hand-off folder: since M37 Strata's drop
    folder on the shared `handoff` volume (the name is kept from M26, when it
    was SilverBullet's inbox). **Required, with no Go default**: the
    Dockerfile sets `/handoff/inbox`, `make run` `dist-local/handoff/inbox`
    (the folder `make run-strata` reads). `run` checks it (`notes.PrepareInbox`) **first,
    before `store.Open`**, and exits 1 when it is unset, relative, under a
    missing parent, or not writable. Only the last path element may be
    created. Do not add a fallback: a folder stratad cannot see would
    swallow references once they are tombstoned.
  - `HANDOFF_MOUNT` (M37) — when set (the image sets `/handoff`), `run`
    refuses to start, before the inbox check, unless that path is a mount
    point (`internal/platform/mountpoint`: its device differs from its
    parent's). The image declares no `VOLUME` for `/handoff`, so a
    container started without the shared volume fails instead of
    handing references off into a folder stratad cannot see.
  - `TZ` — the zone a handed-off page's `captured` date is written in. The
    binary embeds `time/tzdata`, so it works in the alpine image.
- `store` still reads **no** environment variable: `loadConfig` reads these and
  passes them to `store.Open` as functional options.
- Startup order is fixed: the `HANDOFF_MOUNT` check → check the notes
  inbox → open the store (runs gtd's
  migrations) → `openAuth`: `auth.Open(GTD_AUTH_DB)` → `auth.ImportLegacy`
  (copies a pre-1.22 `gtd.db`'s account and devices, at most once in
  `auth.db`'s life) → `auth.EnsureAccount` → build `auth.NewStore` and
  `auth.NewLimiter` → start the notes exporter goroutine → `api.Handler`
  (given the exporter's poke channel). The account check must come after the
  import and before the listener binds. On shutdown the exporter is stopped
  and waited for, then `auth.db` and the store close.
- The `auth.Limiter` is constructed here and is per-process in-memory state; a
  restart clears every login lockout.
- Logs are JSON on stdout via `log/slog`. Never log a password or a token.
- `run` returns an error rather than calling `os.Exit`; only `main` exits.
- SIGINT/SIGTERM trigger a 10s graceful shutdown.

## Verification
- `go build ./cmd/gtdd` and `go vet ./...`.
- `go test ./cmd/gtdd/` — `dispatch` routing and exit codes (bare / `backup` /
  `version` / `help` / unknown), `gtdd version` output shape, the auto-name
  format, and `--keep` pruning (newest-N by mtime, `pre-migration-*` untouched,
  no-path-arg guard), and (M26) the notes-inbox refusals — unset, missing
  parent, read-only, each before the database is opened — plus the
  Dockerfile's `/handoff` default and volume.
- Manual: `GTD_INITIAL_USER=... GTD_INITIAL_PASSWORD=... make run`, then
  `curl localhost:8080/healthz` returns `{"status":"ok",...}`.
- Manual: `make run` against a fresh DB with no `GTD_INITIAL_*` set must exit 1
  with the "no account exists" message and bind no port.
- Manual: `docker exec gtdd gtdd backup` prints one path; the file opens clean
  with no `-wal`/`-shm` sidecar.

## Feature Map
- **Server bootstrap** — load config, open the store (runs migrations, and by
  default snapshots first), open the shared `auth.db` and import a pre-1.22
  account once, ensure the single account exists or refuse to start,
  build the auth store and login limiter, start the HTTP server, shut down
  cleanly on signal. Start: `main.go`.
- **`gtdd backup` subcommand** — flag parsing, output-path resolution
  (explicit / existing-dir / auto-named with same-second collision retry),
  the `auth.db` copy beside it, `--keep N` pruning of both kinds, and the
  one-line-path stdout contract — all `internal/platform/backupcli`, driven by
  `backup.go`. Start: `backup.go`. Files: `auth_test.go`, `backup_test.go`.
- **Reference hand-off wiring (M26, M37)** — `GTD_NOTES_INBOX`, the startup check, the
  exporter goroutine and its poke channel. Start: `main.go`. Files:
  `notes_test.go`. The hand-off itself is `../../internal/gtd/notes`.

## Child DOX Index
- (none)
