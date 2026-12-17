# cmd/stratad

## Purpose
The `stratad` executable: the Strata server. It serves Strata's sync API and
embedded PWA from `strata.db`, and checks logins against the shared `auth.db`
that `gtdd` creates. Process wiring only — config, construction, the HTTP
lifecycle and the `backup` / `export` / `version` / `help` subcommands.

## Ownership
Owns `main.go` and `main_test.go`. Delegates the HTTP surface to
`internal/strata/api`, persistence to `internal/strata/store`, the login to
`internal/platform/auth` + `authhttp`, backups to `internal/platform/backupcli`,
the export mapping to `internal/strata/export` and the frontend to `web/strata` (package `stratweb`).

## Local Contracts
- **Configuration**, environment only:
  - `STRATA_ADDR` (default `:8080`);
  - `STRATA_DB` (default `strata.db`; compose sets `/data/strata.db`);
  - `STRATA_AUTH_DB` — **required, no default**: the `auth.db` gtdd shares
    (compose mounts the `auth` volume at `/auth`);
  - `STRATA_BACKUP_DIR` (default `<dir(STRATA_DB)>/backups`).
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
- Exit codes: `0` ok · `1` runtime failure · `2` usage error. An unknown first
  argument is a usage error and never starts the server.
- Each process keeps its own login limiter (`auth.NewLimiter`), as documented in
  `internal/platform/auth`.

## Verification
- `go test ./cmd/stratad/`.
- Manual: with a `gtdd` that has run once, `make run-strata`, then
  `curl localhost:8081/healthz`.

## Feature Map
- **Server bootstrap** — config, open both databases, require the account,
  serve, shut down on signal. Start: `main.go`.
- **`stratad backup`** — `backupcli.Run` with the `strata` source. Start:
  `main.go` (`dispatch`).
- **`stratad export`** — the Markdown zip of `strata.db`. Start: `main.go`
  (`exportZip`). Detail in `../../internal/strata` (`export/`).

## Child DOX Index
- (none)
