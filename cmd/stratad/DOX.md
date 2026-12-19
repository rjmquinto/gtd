# cmd/stratad

## Purpose
The `stratad` executable: the Strata server. It serves Strata's sync API and
embedded PWA from `strata.db`, and checks logins against the shared `auth.db`
that `gtdd` creates. Process wiring only — config, construction, the HTTP
lifecycle, the GTD hand-off goroutine (M37) and the `backup` / `export` /
`import` / `version` / `help` subcommands.

## Ownership
Owns `main.go` and `main_test.go`. Delegates the HTTP surface to
`internal/strata/api`, persistence to `internal/strata/store`, the login to
`internal/platform/auth` + `authhttp`, backups to `internal/platform/backupcli`,
the export mapping to `internal/strata/export`, the SilverBullet import to
`internal/strata/importsb`, the GTD hand-off to `internal/strata/handoff`
and the frontend to `web/strata` (package `stratweb`).

## Local Contracts
- **Configuration**, environment only:
  - `STRATA_ADDR` (default `:8080`);
  - `STRATA_DB` (default `strata.db`; compose sets `/data/strata.db`);
  - `STRATA_AUTH_DB` — **required, no default**: the `auth.db` gtdd shares
    (compose mounts the `auth` volume at `/auth`);
  - `STRATA_BACKUP_DIR` (default `<dir(STRATA_DB)>/backups`);
  - `STRATA_HANDOFF` (M37) — **required, no Go default**: the GTD hand-off
    drop folder, the same folder as gtdd's `GTD_NOTES_INBOX` (the image sets
    `/handoff/inbox` on the shared `handoff` volume; `make run-strata` uses
    `make run`'s). `off` disables the hand-off, for test rigs only;
  - `HANDOFF_MOUNT` (M37) — when set (the image sets `/handoff`), the start
    is refused unless that path is a mount point
    (`internal/platform/mountpoint`). Checked only when the hand-off is on.
- **Startup order:** `STRATA_AUTH_DB` set → the `HANDOFF_MOUNT` check and
  `handoff.PrepareInbox` (unless `off`; it refuses a missing, relative, unmounted or read-only folder
  **before `strata.db` is opened**, and creates `done/`, `failed/` and
  `.claimed/`) →
  `store.Open` → `auth.Open` → the account check → the hand-off goroutine
  (`Importer.Run`) → the listener. On shutdown the goroutine is cancelled
  and waited for before `strata.db` closes. Do not add a fallback folder: a
  folder gtdd does not write into would silently import nothing.
- **Strata never creates or imports an account.** Startup opens `strata.db`,
  then `auth.db`, and exits 1 with "no account in auth.db yet: start gtdd
  first" when there is none — even with `GTD_INITIAL_*` set
  (`TestStratadNeverCreatesAnAccount`). The login is GTD's.
- **`stratad backup`** copies `strata.db` only (`strata-<stamp>.db`, one stdout
  line, `--keep`); `auth.db` is backed up by `gtdd backup`.
- **`stratad export <out.zip>`** (M35) writes the Markdown export
  (`internal/strata/export`) of `STRATA_DB`, opened with
  `store.OpenReadOnly` (never `store.Open`: no migration, no write). `-`
  writes to stdout; any other argument starting with `-` (`--help`) is a
  usage error, never a file name. It refuses an existing file, writes a temp file in the
  target's folder and hard-links it into place (a rename after one more
  check where links are unsupported), so it never overwrites and never
  leaves a partial zip; the file is `0640`, like a backup. With `-` the zip
  is built in memory first, so a failure writes nothing to stdout. On
  success stdout is empty (unless it is `-`); stderr says how many blocks on deleted or missing
  pages were left out, when any were.
- **`stratad import [--apply] <dir|zip>`** (M36) imports a SilverBullet
  space (`internal/strata/importsb`) into `STRATA_DB` and prints the report
  on stdout (counts, then every skipped path and split block). Without
  `--apply` it is a dry run: `store.OpenReadOnly`, nothing written. With
  it, `store.Open`, but only on an existing file (a wrong `STRATA_DB` is
  exit 1, never a new empty database). `--apply` may come before or after
  the source; any other flag, a second source or none is a usage error. A
  failed apply prints the report of the batches written (`STOPPED`), then
  the error (exit 1). A source with no `.md` files prints the report, then
  "no pages found … is the right folder or volume mounted?" (exit 1).
- **Importing while the server runs is safe**, and is the recommended way:
  WAL, `busy_timeout` and `_txlock=immediate` make each import batch wait
  for the server's writes (and the server for the batch's, briefly);
  `store.Open` seeds the import's clock from the greatest stored HLC and
  each batch moves it past `Tx.MaxHLC` again, so imported rows order after
  everything stored; the collision check is inside each batch's
  transaction; the server reads `server_seq` from the database, so devices
  pull the new rows on their next sync. Take `stratad backup` first.
- Exit codes: `0` ok · `1` runtime failure · `2` usage error. An unknown first
  argument is a usage error and never starts the server.
- Each process keeps its own login limiter (`auth.NewLimiter`), as documented in
  `internal/platform/auth`.

## Verification
- `go test ./cmd/stratad/` — including (M37) the hand-off folder checked
  before `strata.db` is opened, `off`, and the Dockerfile and compose
  sharing the `handoff` volume.
- Manual: with a `gtdd` that has run once, `make run-strata`, then
  `curl localhost:8081/healthz`.

## Feature Map
- **Server bootstrap** — config, open both databases, require the account,
  serve, shut down on signal. Start: `main.go`.
- **GTD hand-off wiring (M37)** — `STRATA_HANDOFF`, the startup check, the
  importer goroutine. Start: `main.go` (`run`). Detail in
  `../../internal/strata` (`handoff/`).
- **`stratad backup`** — `backupcli.Run` with the `strata` source. Start:
  `main.go` (`dispatch`).
- **`stratad export`** — the Markdown zip of `strata.db`. Start: `main.go`
  (`exportZip`). Detail in `../../internal/strata` (`export/`).
- **`stratad import`** — a SilverBullet space into `strata.db`. Start:
  `main.go` (`importArgs`, `importSpace`). Detail in
  `../../internal/strata` (`importsb/`).

## Child DOX Index
- (none)
