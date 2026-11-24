# M28: shared auth — `auth.db` and the auth HTTP layer in platform (v1.22.0)

## Why
Strata must share GTD's login without depending on `gtdd` at runtime. The
user chose a shared auth library plus a shared credentials database, on its
own `auth` volume, and asked that `gtdd backup` keep its one-line stdout while
also copying `auth.db`.

## What changed
- **`internal/platform/sqlitex`** — one `Open` (DSN, one connection, the
  pragmas), `Migrate` through a goose Provider (gtd's store still uses goose's
  globals; two global users would race), and `VacuumInto`/`VacuumIntoDB` +
  `BackupTimeFormat`, moved unchanged from gtd's store.
- **`internal/platform/auth`** owns its schema: `00001_auth.sql` (account and
  tokens verbatim from gtd's `00002`, plus `meta`), `Open`, and
  `ImportLegacy`, which copies a pre-1.22 database's account and every token
  in one transaction.
- **`internal/platform/authhttp`** — the five `/api/auth/*` routes,
  `RequireAuth`, `TokenID`, `ClientIP`, moved from gtd's api with the same
  routes, codes, JSON and messages. gtd mounts them.
- **`gtdd`** — `GTD_AUTH_DB` (image: `/auth/auth.db`), the import on start,
  `/healthz` pings both databases, and `gtdd backup` writes
  `auth-<stamp>.db` beside `gtd-<stamp>.db`.
- `gtd.db`'s `account`/`tokens` stay, frozen, for one release so a rollback
  still starts.

## Found while writing the docs
The password-reset procedure deletes the account. With the import guarded
only by "destination has no account", the frozen legacy account in `gtd.db`
would have been imported again on the next start — old password, old devices
and all. The import now also requires that `auth.db` has never imported
(`meta.legacy_import`), re-checked inside the transaction
(`TestImportLegacyNeverRunsTwice`).

## Accepted
- Each process keeps its own login limiter, so a guesser gets one budget per
  app.
- No pre-migration snapshot of `auth.db` until its first migration that
  changes an existing file.
- The two backup files are two consistent copies, not one snapshot.

## Rehearsal
A 1.21.0 binary created the account and two devices; the 1.22 build against
the same `gtd.db` and a fresh `auth.db` imported both (logged once, not on the
restart), both old tokens kept syncing, and `gtdd backup` printed one line and
wrote two files that pass `PRAGMA integrity_check`.
