# internal/auth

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
  `ListTokens`; `ErrNoAccount`, `ErrTokenNotFound`.
- `bootstrap.go` — `EnsureAccount(ctx, *sql.DB, username, password) error` and
  `ErrNeedInitialCredentials`.
- Not owned: the `account` / `tokens` **schema**, which lives with every other
  migration in `../store/migrations/`; HTTP wiring, bearer-token parsing, and
  client-IP extraction, which live in `../api/auth.go`.

## Local Contracts
- **Never log, echo, or persist a token plaintext.** `NewToken` returns it once;
  only its sha256 hex digest is stored. A login response is the only place a
  plaintext ever leaves this process.
- Password comparison goes through `crypto/subtle.ConstantTimeCompare`. Never
  compare hashes with `==`.
- argon2id parameters are constants in `password.go` (64 MiB, t=2, p=2, 32-byte
  key, 16-byte salt) and the encoded string carries its own parameters, so
  raising them stays backward-compatible with existing hashes.
- **No default account, ever.** `EnsureAccount` creates the single account row
  (`id = 1`) only when none exists *and* both username and password are
  non-empty; otherwise it returns `ErrNeedInitialCredentials` and the process
  refuses to start. When an account already exists it is a no-op and ignores its
  arguments — changing the password is not a startup-env operation.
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
- `go test ./internal/auth/` — password round-trip, wrong-password and
  malformed-hash rejection, token uniqueness and hash determinism, the limiter
  lockout/clear/key-independence, and the three `EnsureAccount` outcomes.
- The lockout-survives-a-correct-password behaviour is asserted end-to-end in
  `../api` (`TestLoginRateLimitPerUser`, `TestLoginRateLimitPerIP`).

## Feature Map
- **Password hashing** — argon2id hash and constant-time verify. Start:
  `password.go`.
- **Per-device tokens** — issue an opaque token, store only its hash, look it
  up, revoke one or all. Start: `token.go`. Files: `store.go`.
- **Login rate limiting** — per-account and per-IP lockout with exponential
  backoff. Start: `limiter.go`.
- **First-run account bootstrap** — create the single account or refuse to
  start. Start: `bootstrap.go`. Files: `store.go`.

## Child DOX Index
- (none)
