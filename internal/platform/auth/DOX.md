# internal/platform/auth

## Purpose
The server's entire security perimeter. The app is published to the internet
through a Cloudflare tunnel with no Access layer in front, so this package —
not the network — is the only thing between the world and every commitment the
user has. It owns argon2id password hashing, per-device opaque tokens, login
rate limiting, and first-run account bootstrap.

## Ownership
- `password.go` — `Hash(password) (string, error)`, `Verify(encoded, password)
  (bool, error)`, `ErrBadHash`.
- `token.go` — `NewToken() (plaintext, hash string)`, `HashToken(plaintext)
  string`.
- `limiter.go` — `Limiter` with `Allowed(key) (bool, time.Duration)`,
  `RecordFailure(key)`, `RecordSuccess(key)`, `Cleanup()`.
- `store.go` — `Store` over the `account` and `tokens` tables: `AccountExists`,
  `CreateAccount`, `GetAccount`, `CreateToken`, `LookupToken`, `TouchToken`
  (5-minute per-token write throttle), `RevokeToken`, `RevokeAllTokens`,
  `ListTokens`, `Ping`; `ErrNoAccount`, `ErrTokenNotFound`.
- `db.go` (M28) — `Open(path)`: the shared credentials database through
  `../sqlitex` plus auth's own `migrations/` (applied with a goose Provider);
  `ImportLegacy(ctx, dst, src)`: the one-time copy of a pre-1.22 app
  database's account and every token.
- `migrations/00001_auth.sql` — `account` and `tokens` (DDL and index verbatim
  from gtd's `00002`, so the import is row for row) and `meta`.
- `bootstrap.go` — `EnsureAccount(ctx, *sql.DB, username, password) error` and
  `ErrNeedInitialCredentials`.
- Not owned: the HTTP side — handlers, bearer middleware, client-IP
  extraction — which is `../authhttp`; and which file an app opens (each
  app's binary reads its own setting, e.g. gtd's `GTD_AUTH_DB`).

## Local Contracts
- **Never log, echo, or persist a token plaintext.** `NewToken` returns it once;
  only its sha256 hex digest is stored. A login response is the only place a
  plaintext ever leaves this process.
- Password comparison goes through `crypto/subtle.ConstantTimeCompare`. Never
  compare hashes with `==`.
- argon2id parameters are constants in `password.go` (64 MiB, t=2, p=2, 32-byte
  key, 16-byte salt) and the encoded string carries its own parameters, so
  raising them stays backward-compatible with existing hashes.
- **One `auth.db`, shared by every app.** It is the only place the account and
  the tokens live; an app opens it with `Open` and never keeps its own copy.
  Two processes may write it at once (SQLite's `busy_timeout` covers it); each
  process keeps its own `Limiter`, so a guesser gets one budget per app — an
  accepted cost, documented in `docs/operations.md`.
- **`ImportLegacy` runs at most once in `auth.db`'s life**: only while `dst`
  has no account, has no `meta.legacy_import`, and `src` has an account — all
  re-checked inside the write transaction. Deleting the account later (the
  password-reset procedure) therefore never brings the frozen legacy one back.
  It copies revoked tokens too, keeping ids, hashes and timestamps, so every
  signed-in device stays signed in.
- **No pre-migration snapshot of `auth.db` yet.** Its only migration creates
  it. The first migration that changes an existing `auth.db` must add one.
- **No default account, ever.** `EnsureAccount` creates the single account row
  (`id = 1`) only when none exists *and* both username and password are
  non-empty; otherwise it returns `ErrNeedInitialCredentials` and the process
  refuses to start. Its message names no app; each binary rewords it with the
  variables it reads. When an account already exists it is a no-op and ignores its
  arguments — changing the password is not a startup-env operation.
- **This package is byte-exact about passwords, and that fact is load-bearing
  when diagnosing a login failure.** Whatever bytes reach `EnsureAccount` are
  the bytes hashed, and `Verify` accepts only those bytes back — no trimming, no
  normalisation, no case folding. So a "correct password rejected" report is
  **always** upstream of here. In practice it is interpolation: docker compose
  expands `$VAR` inside `.env` values, and a double-quoted shell string does the
  same, either of which creates the account with a secret the operator never
  saw. `TestPasswordsWithShellMetacharactersRoundTripExactly` pins the guarantee
  and asserts the interpolated form does *not* verify.
- **Nothing about a password is ever logged — not the value, not its length, not
  a prefix or a digest.** Logging the length at account creation was proposed as
  a diagnostic for exactly the failure above and **rejected**: a length is
  derived from the secret, it lands in container logs that outlive the incident,
  and the same failure is prevented for free by keeping `$` out of the password.
  Accepted consequence: when interpolation does mangle a password, the server
  offers **no** evidence at all and the diagnosis is entirely client-side. That
  is the intended trade — do not re-add the log line.
- **Tokens never expire on a schedule.** A session that times out puts a login
  screen between the user and a thought they are capturing, which kills the
  habit the product exists to serve. Revocation — per-device or all-devices — is
  the only way a token dies. Do not add a TTL.
- `LookupToken` treats a revoked token as absent (`ErrTokenNotFound`), so
  callers cannot accidentally accept one.
- `TouchToken` self-throttles: it writes `last_used_at` at most once per 5 min
  per token, tracked in an in-process `map[string]time.Time` behind a mutex
  (initialised in `NewStore`). `requireAuth` calls it on every request and the
  sync loop hits an authenticated endpoint on a timer; without the throttle that
  is a write transaction per poll against the single-writer connection.
  `last_used_at` is advisory ("roughly when did this device last sync"), so
  coarse resolution is fine; the throttle map is not persisted.
- The `Limiter` is in-memory and keyed by an opaque string; the caller supplies
  `"user:<name>"` and `"ip:<addr>"`. Lock after 5 consecutive failures, then
  exponential backoff from 1s, capped at 5 minutes. `RecordSuccess` clears a
  key. State is deliberately not persisted — a restart is a rare, manual event
  and losing the counters is acceptable.
- These are **server-local tables**. `account` and `tokens` carry no `id`/HLC/
  tombstone/`server_seq` columns and must never be added to the sync payload.

## Verification
- `go test ./internal/platform/auth/` — password round-trip, wrong-password and
  malformed-hash rejection, token uniqueness and hash determinism, the limiter
  lockout/clear/key-independence, and the three `EnsureAccount` outcomes.
- The round-trip must keep covering **shell- and compose-hostile passwords**:
  `$`-runs, `$$`, `${BRACED}`, backslashes and quotes, a trailing space, and
  non-ASCII — each verifying exactly and each rejecting its interpolated form.
- `db_test.go`: `Open` creates the three tables; `ImportLegacy` copies every
  row verbatim, keeps revoked tokens revoked, leaves imported tokens
  authenticating, is a no-op with an account or with nothing to import, is one
  transaction, and never runs twice (`TestImportLegacyNeverRunsTwice`).
- The lockout-survives-a-correct-password behaviour is asserted end-to-end in
  `../authhttp` and `../../gtd/api` (`TestLoginRateLimitPerUser`,
  `TestLoginRateLimitPerIP`).

## Feature Map
- **Password hashing** — argon2id hash and constant-time verify. Start:
  `password.go`.
- **Per-device tokens** — issue an opaque token, store only its hash, look it
  up, revoke one or all. Start: `token.go`. Files: `store.go`.
- **Login rate limiting** — per-account and per-IP lockout with exponential
  backoff. Start: `limiter.go`.
- **First-run account bootstrap** — create the single account or refuse to
  start. Start: `bootstrap.go`. Files: `store.go`.
- **Shared credentials database (M28)** — open `auth.db` with auth's own
  schema, and the one-time import from a pre-1.22 app database. Start:
  `db.go`. Files: `migrations/`.

## Child DOX Index
- (none)
