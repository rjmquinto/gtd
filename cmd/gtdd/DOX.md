# cmd/gtdd

## Purpose
The `gtdd` executable: the single binary that serves the JSON API and the
embedded PWA from one SQLite file. This package is process wiring only —
config, dependency construction, HTTP server lifecycle, signal handling.

## Ownership
Owns `main.go` (entrypoint, `run`, config loading, dependency construction,
graceful shutdown, build-revision reporting). Delegates the HTTP surface to
`internal/api`, persistence to `internal/store`, credentials to `internal/auth`,
and the embedded frontend to `web`. No business logic lives here.

## Local Contracts
- Configuration is environment variables only, read once in `loadConfig`:
  - `GTD_ADDR` — listen address (default `:8080`).
  - `GTD_DB` — SQLite file path (default `/data/gtd.db`).
  - `GTD_INITIAL_USER` / `GTD_INITIAL_PASSWORD` — the first-run account. No
    default, and no fallback: on a database with no account row, if either is
    empty `auth.EnsureAccount` returns `ErrNeedInitialCredentials`, `run`
    propagates it, and the process **exits 1**. Shipping a default password
    would put a known credential on the public internet, so refusing to start is
    the correct behaviour — do not add a fallback.
  - Both are ignored once an account exists, so it is safe to leave them set in
    a compose file; they are not a password-change mechanism.
- Startup order is fixed: open the store (which runs migrations, creating the
  `account` table) → `auth.EnsureAccount` → build `auth.NewStore` and
  `auth.NewLimiter` → `api.Handler`. The account check must come after
  migrations and before the listener binds.
- The `auth.Limiter` is constructed here and is per-process in-memory state; a
  restart clears every login lockout.
- Logs are JSON on stdout via `log/slog`. Never log a password or a token.
- `run` returns an error rather than calling `os.Exit`; only `main` exits.
- SIGINT/SIGTERM trigger a 10s graceful shutdown.

## Verification
- `go build ./cmd/gtdd` and `go vet ./...`.
- Manual: `GTD_INITIAL_USER=... GTD_INITIAL_PASSWORD=... make run`, then
  `curl localhost:8080/healthz` returns `{"status":"ok",...}`.
- Manual: `make run` against a fresh DB with no `GTD_INITIAL_*` set must exit 1
  with the "no account exists" message and bind no port.

## Feature Map
- **Server bootstrap** — load config, open the store (runs migrations), ensure
  the single account exists or refuse to start, build the auth store and login
  limiter, start the HTTP server, shut down cleanly on signal. Start: `main.go`.

## Child DOX Index
- (none)
