# internal/api

## Purpose
The HTTP surface for `gtdd`: JSON endpoints under `/api` and the embedded PWA
served at `/`. Handlers are thin adapters — parse, authorise, call into
domain/store, serialise. Every GTD rule they enforce comes from `../domain`;
every row they touch comes from `../store`.

## Ownership
- `api.go` — `Handler(Config) http.Handler`: builds the router, owns `/healthz`
  and the static file server, and holds the JSON/error writers
  (`writeJSON`, `writeError`, `writeDomainError`, `decodeJSON`).
- `Config` — the dependency struct (`*store.DB`, `*auth.Store`,
  `*auth.Limiter`, `fs.FS` for the PWA, build commit).
- `auth.go` — `requireAuth` middleware, `clientIP`, and the login / logout /
  token-listing / revoke handlers.
- `items.go`, `projects.go`, `contexts.go` — the entity handlers.
- `render.go` — the wire DTOs (`itemDTO`, `projectDTO`, `contextDTO`,
  `contextRef`) and the domain-to-DTO mapping.
- Not owned: business rules (`../domain`), persistence (`../store`), the
  credential primitives (`../auth`), process lifecycle (`../../cmd/gtdd`).

## Local Contracts

### Routing and shape
- Router is stdlib `http.ServeMux` with method+pattern routes (Go 1.22+). No
  third-party router.
- JSON responses go through `writeJSON`; always set `Content-Type` before
  `WriteHeader`.
- **Every error body is `{"error": "<message>"}`** — one shape, no exceptions,
  so the client has a single parse path.
- Status codes:
  - 400 — malformed JSON, a field of the wrong JSON type, or a required field
    absent from the body (`title`, `name`).
  - 401 — missing, malformed, unknown, or revoked bearer token; bad login
    credentials.
  - 404 — unknown or tombstoned entity (`domain.ErrNotFound`).
  - 422 — semantically invalid input: `domain.ErrValidation` (blank or
    over-length text, duplicate context name), an unrecognised status value, or
    a rejected status transition.
  - 429 — login rate-limited, always with a `Retry-After` header in seconds.
  - 500 — anything else; the message is always the opaque `"internal error"`.
  - Successful deletes, unlinks, logout, and revokes return 204 with no body.
- `writeDomainError` is the single mapper from a `domain` sentinel to a status
  code. New sentinels get a case there, not an ad-hoc `writeError` at a call
  site.
- List endpoints return `[]`, never `null`, for an empty result.
- DTOs deliberately **omit `deleted_at`**: a tombstoned row is a 404 over REST.
  Tombstones become part of the wire format only in the M2 `/api/sync` payload.
- `server_seq` **is** exposed on every entity DTO — the client needs it for the
  M2 cursor.

### Auth
- Everything under `/api` except `POST /api/auth/login` is wrapped in
  `requireAuth`. `/healthz` and the static file server are unauthenticated.
- `requireAuth` reads `Authorization: Bearer <token>`, looks up
  `auth.HashToken(plaintext)`, refreshes `last_used_at`, and stashes the token
  id in the request context (`tokenID(ctx)`). A revoked token is
  indistinguishable from an unknown one — both 401.
- **Client IP comes from `CF-Connecting-IP` first**, falling back to
  `RemoteAddr`. Behind a tunnel every request otherwise appears to come from one
  address and per-IP rate limiting silently does nothing. Do not "simplify" this
  to `RemoteAddr`.
- Login records a failure against **both** the `user:` and `ip:` limiter keys and
  clears both on success. A locked key returns 429 **before** the password is
  checked, so a lockout survives a subsequent correct password — that is the
  point, not a bug.
- The login response is the only place a token plaintext is ever emitted.

### Entity handling
- `PATCH` decodes into `map[string]json.RawMessage` so "absent" is
  distinguishable from "explicit null". `"project_id": null` clears the link;
  omitting the key leaves it untouched.
- A status change is validated with `domain.CanTransitionTo` **before** reaching
  the store; the store enforces no transition rules.
- Text fields are `strings.TrimSpace`d before validation and before storage.
- A `project_id` that does not resolve to a live project returns
  **422 `{"error":"unknown project_id"}`** rather than letting an FK violation
  surface as a 500 — the request is the caller's mistake, and the status should
  say so. The check is a separate `projects.Get` outside the write transaction,
  so a project deleted between check and write could still produce an FK error;
  with the store's single writer connection that is currently unreachable, and
  it is not worth a fix until it is.

### Follow-ups
- The M0 `api_test.go` builds `Handler` with nil `Auth` and `Limiter`. That is
  fine while it only exercises `/healthz` and `/`, but any new test there that
  touches an authenticated route will nil-deref. Use the `newAPI(t)` rig in
  `api_domain_test.go` instead.
- `/api/sync` (M2) and the SPA fallback for unknown non-`/api` paths (M3) attach
  in `api.go`.

## Verification
- `go test ./internal/api/` — spins the real handler with a temp-file store and
  a seeded account via `httptest`; the rig logs in and holds a real token.
- Auth coverage must keep asserting: missing/garbage token 401, revoked token
  401, revoke-all invalidates every device, and per-user and per-IP lockout each
  returning 429 to a request carrying the **correct** password.

## Feature Map
- **Health endpoint** — liveness/readiness with DB ping and build revision.
  Start: `api.go`.
- **Auth perimeter (HTTP)** — login, bearer-token middleware, logout, device
  token listing, per-device and revoke-all revocation, `CF-Connecting-IP`
  extraction. Start: `auth.go`. Files: `../auth/`. Detail in ../auth.
- **Item REST API** — capture, list/filter, status transitions, soft delete, and
  context linking. Start: `items.go`. Files: `render.go`.
- **Project REST API** — project CRUD plus the child-items listing. Start:
  `projects.go`. Files: `render.go`.
- **Context REST API** — context CRUD. Start: `contexts.go`. Files: `render.go`.
- **Static PWA serving** — serves the embedded `web/dist` tree at `/`. Start:
  `api.go`. Files: `../../web/web.go`.

## Child DOX Index
- (none)
