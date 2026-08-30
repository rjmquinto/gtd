# cmd/gtdd

## Purpose
The `gtdd` executable: the single binary that serves the JSON API and the
embedded PWA from one SQLite file. This package is process wiring only —
config, dependency construction, HTTP server lifecycle, signal handling.

## Ownership
Owns `main.go` (entrypoint, `run`, config loading, graceful shutdown, build-
revision reporting). Delegates the HTTP surface to `internal/api`, persistence
to `internal/store`, and the embedded frontend to `web`. No business logic
lives here.

## Local Contracts
- Configuration is environment variables only, read once in `loadConfig`:
  - `GTD_ADDR` — listen address (default `:8080`).
  - `GTD_DB` — SQLite file path (default `/data/gtd.db`).
- Logs are JSON on stdout via `log/slog`.
- `run` returns an error rather than calling `os.Exit`; only `main` exits.
- SIGINT/SIGTERM trigger a 10s graceful shutdown.

## Verification
- `go build ./cmd/gtdd` and `go vet ./...`.
- Manual: `make run`, then `curl localhost:8080/healthz` returns
  `{"status":"ok",...}`.

## Feature Map
- **Server bootstrap** — load config, open the store (runs migrations), start
  the HTTP server, shut down cleanly on signal. Start: `main.go`. Files: `main.go`.

## Child DOX Index
- (none)
