# internal/api

## Purpose
The HTTP surface for `gtdd`: JSON endpoints under `/api` and the embedded PWA
served at `/`. Handlers are thin adapters — parse, call into domain/store,
serialise.

## Ownership
- `api.go` — `Handler(Config) http.Handler`: builds the router, owns `/healthz`
  and the static file server.
- `Config` — the dependency struct (`*store.DB`, `fs.FS` for the PWA, build
  commit).
- Not owned: business rules (`internal/domain`), persistence (`internal/store`),
  process lifecycle (`cmd/gtdd`).

## Local Contracts
- Router is stdlib `http.ServeMux` with method+pattern routes (Go 1.22+). No
  third-party router.
- JSON responses go through `writeJSON`; always set `Content-Type` before
  `WriteHeader`.
- `/healthz` returns 200 `{"status":"ok"}` or 503 `{"status":"db unavailable"}`;
  it pings the DB.
- Auth middleware (M1), `/api/sync` (M2), and the SPA fallback for unknown
  non-`/api` paths (M3) attach here.

## Verification
- `go test ./internal/api/` — spins the real handler with a temp-file store via
  `httptest`.

## Feature Map
- **Health endpoint** — liveness/readiness with DB ping and build revision.
  Start: `api.go`. Files: `api.go`.
- **Static PWA serving** — serves the embedded `web/dist` tree at `/`. Start:
  `api.go`. Files: `../../web/web.go`.

## Child DOX Index
- (none)
