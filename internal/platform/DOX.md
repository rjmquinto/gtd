# internal/platform

## Purpose
Code shared by every app in this repo (gtd today; Strata next). Each app
lives in its own `cmd/<app>`, `internal/<app>/` and `web/<app>/`; anything two
or more apps need lives here, once.

## Ownership
- `hlc/` — the hybrid logical clock: the `HLC` type and its fixed-width codec,
  `ParseHLC`, `NewNodeID`, the process `Clock` (`Now`, `Update`, `CheckAhead`, `Last`, and
  the `WithWall`/`WithSeed`/`WithMaxDrift` options), and the sentinels
  `ErrMalformedHLC` and `ErrClockDrift`. Moved from gtd's `domain` in M27.
- `ids/` — `NewID()`, the UUIDv7 row id. Moved from gtd's `domain` in M27.
- `auth/` — the auth library and the shared credentials database: argon2id
  hashing, per-device tokens, the login limiter, first-run account bootstrap,
  and (M28) `Open` over auth's own schema plus the one-time `ImportLegacy`.
  Has its own child doc.
- `authhttp/` (M28) — the HTTP side of auth: `Handlers.Mount` for the five
  `/api/auth/*` routes, `RequireAuth`, `TokenID` and `ClientIP`, with the same
  `{"error": msg}` shape every app uses. Moved from gtd's api with no
  behaviour change.
- `webstatic/` (M29) — `New(fs, opts...)`: an app's embedded PWA with the two
  cache rules, per-build ETags, the SPA fallback and no listing or traversal.
  Moved from gtd's api unchanged. `WithRoutes("/p/", …)` (M31) names route
  prefixes whose misses always get the shell, even with a dot in the path
  (`/p/Node.js`); without it a missing path with an extension is a 404.
- `backupcli/` (M29) — the `<app> backup [path] [--keep N]` subcommand,
  driven by a `Spec` of sources (the first is the one stdout line). Moved from
  `cmd/gtdd` unchanged.
- `sqlitex/` (M28) — SQLite plumbing: `Open` (DSN, one connection, the
  pragmas), `Migrate` (embedded goose migrations through a Provider, never
  goose's globals), `VacuumInto`/`VacuumIntoDB` (the read-only backup copy),
  `ReadOnlyDSN` and `BackupTimeFormat`. `ReadOnlyDSN` (used by
  `VacuumInto` and Strata's `store.OpenReadOnly`, both read-only) escapes
  `%`, `?` and `#` in the path, which an SQLite URI would read as an escape,
  the query or a fragment. `Open` keeps its unescaped DSN on purpose:
  escaping it would change which file an existing path with a `%XX` in it
  opens, for gtd and Strata alike.
- `mountpoint/` (M37) — `Require(path, envName)`: refuses a path that is not
  a mount point, for `HANDOFF_MOUNT` in gtdd and stratad. A path listed as a
  mount point in `/proc/self/mountinfo` (symlinks resolved, `\NNN` escapes
  undone) passes; otherwise, or where the table cannot be read, a path on
  another device (`st_dev`) than its parent passes. The table comes first
  because Docker's vfs driver can give a volume its parent's `st_dev`.
  `devOf` and `readMountinfo` are variables so tests fake a mount; on a
  platform without `st_dev` or the table it passes.
- `layout_test.go` — the guard for this whole subtree.
- Not owned: anything app-specific. An app's own constructs (a store, a
  schema, an endpoint) stay in that app; only the library they share is here.

## Local Contracts
- **Platform code never imports an app package** (`internal/gtd/...`,
  `internal/strata/...`, `web/...`). It may import other platform packages,
  the standard library and modules. `TestPlatformNeverImportsAnApp` parses
  every Go file here, tests included, and fails on a violation.
- **The HLC string is the wire format of every synced row's `updated_at`, in
  every app.** Its form is `<12 hex physical ms>-<4 hex logical>-<16 hex node
  id>`, uppercase, always `HLCLen` (34) bytes. The fields are fixed-width and
  uppercase hex sorts under byte comparison, so **a byte-wise comparison of two
  HLC strings is exactly a field-wise comparison of (Physical, Logical, Node)**
  — the same rule in Go, TypeScript and SQL, with no parsing. The node id is
  inside the string, so last-writer-wins is one string compare and ties break
  by node id for free; two byte-identical HLCs are the same event, which is
  what makes a re-pushed sync batch a provable no-op.
  `TestHLCStringFormatIsUnchanged` pins one encoding.
- **`Clock` is stateful and process-owned.** Each app's store constructs it,
  seeds it from the max HLC already on disk, and threads it to every stamping
  site. `Now()` issues a local (send) event; `Update(remote)` folds in a
  received HLC (Lamport-style: take the max physical, bump logical). A remote
  more than `maxDrift` (default 10 min) ahead of the wall clock is rejected
  with `ErrClockDrift` and `last` is **not** advanced — poisoning the clock
  with a far-future value is exactly the attack the guard prevents. Modest skew
  (a device a few minutes fast) is accepted and ordered correctly.
  `CheckAhead(h)` is the same guard without folding `h` in, for an HLC
  carried as data rather than as a receive event (gtd's M38 `pin_at`).
- **`ErrMalformedHLC` is standalone.** Before M27 it wrapped gtd's
  `ErrValidation`; platform code cannot know an app's error kinds, and no
  caller ever surfaced a parse error to a client (the sync paths turn it into
  a per-row `invalid` rejection), so nothing observable changed.
- **`updated_at` may be string-compared for LWW and clock seeding — and
  nothing else.** Each app's `server_seq` remains its only sync cursor.
- **`NewID` returns a UUIDv7 string:** time-ordered, so ids minted in sequence
  sort lexically in creation order and an offline client can mint its own.
  Deterministic collision resolution in sync ("lower id wins") relies on this.
- **`sqlitex.Migrate` never touches goose's package-global state.** gtd's
  store still drives goose globally; a second user of the globals in the same
  process would race it (`TestMigrateUsesNoGlobalGooseState`).
- **The auth HTTP contract is shared, not per-app.** Routes, status codes and
  error messages in `authhttp` are what every client relies on; an app mounts
  them and wraps its own routes in `RequireAuth`, and never reimplements them.
- **The TypeScript HLC port must not drift.** `hlc/hlc.go` is normative;
  `web/gtd/src/sync/hlc.ts` is behaviour-identical and asserts the same golden
  vector table.

## Verification
- `go test ./internal/platform/...`.
- `hlc`: the shared golden-vector table, lexical order == causal order across
  mixed `Now()`/`Update()` runs, the drift-reject-does-not-advance guarantee,
  the node-id tiebreak, and the format pin.
- `ids`: `TestIDsAreUUIDv7` (version 7, unique, lexically non-decreasing).
- The layout guard above.
- `mountpoint`: a faked mount accepted, a path on its parent's device and a
  missing path refused, a mount-table entry trusted over `st_dev` (escaped
  paths too), the `st_dev` fallback, and on Linux a plain folder refused and
  `/proc` accepted.

## Feature Map
- **Hybrid logical clock** — the fixed-width, lexically sortable `updated_at`
  token, its codec, and the send/receive/drift-guard rules. Start:
  `hlc/hlc.go`. Ported to `../../web/gtd/src/sync/hlc.ts`.
- **ID generation** — client-mintable, time-ordered UUIDv7. Start: `ids/ids.go`.
- **Layout guard** — platform imports no app. Start: `layout_test.go`.
- **SQLite plumbing (M28)** — one way to open, migrate and back up a database.
  Start: `sqlitex/sqlitex.go`.
- **Auth HTTP layer (M28)** — login, logout, devices and the bearer
  middleware, shared by every app. Start: `authhttp/authhttp.go`.
- **PWA file serving (M29)** — Start: `webstatic/webstatic.go`.
- **Backup subcommand (M29)** — Start: `backupcli/backupcli.go`.
- **Mount-point check (M37)** — `HANDOFF_MOUNT`'s refusal of an unmounted
  shared volume. Start: `mountpoint/mountpoint.go`. Files:
  `mountpoint/dev_unix.go`, `mountpoint/dev_other.go`.

## Child DOX Index
- auth/ — the auth library: argon2id, per-device tokens, login rate limiting,
  first-run account bootstrap.
