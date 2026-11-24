# M27: the repo becomes a monorepo of sibling apps (v1.21.0)

## Why
The user is adding Strata, a self-hosted Roam-style outliner, to this repo.
They asked for the conventional Go monorepo shape — apps side by side, not
one nested inside the other — and for login shared through a library and a
shared credentials database rather than one app depending on the other at
runtime. Moving gtd's code into that shape is pure churn, so it is its own
milestone, with no behaviour change, before any Strata code exists.

## Layout
```
cmd/gtdd/                 the gtd binary (unchanged)
internal/gtd/{api,store,domain,notes}
internal/platform/{hlc,ids,auth}   shared; imports no app package
web/gtd/                  gtd's npm project (Go embed package `gtdweb`)
```
Rule (root `DOX.md`, Architecture): an app's code is `cmd/<app>`,
`internal/<app>/` and `web/<app>/`; code two or more apps share lives only in
`internal/platform/`, and platform code never imports an app.

## What moved
- `internal/{api,store,domain,notes}` → `internal/gtd/…`, by `git mv`.
- `internal/auth` → `internal/platform/auth`. Its HTTP handlers stay in
  `internal/gtd/api` until M28.
- `domain/hlc.go` → `platform/hlc`, `domain/ids.go` → `platform/ids`.
  `domain.HLC`, `Clock`, `ParseHLC`, `NewID`… become `hlc.*` / `ids.*`; no
  alias shims.
- `web/` → `web/gtd/`; the embed package `web` → `gtdweb`.

## The one judgement call
`ErrMalformedHLC` wrapped gtd's `domain.ErrValidation`, so a malformed HLC
would have mapped to 422 had it ever reached the API's error mapper. Platform
code cannot know an app's error kinds, so it is now standalone. No caller
surfaces it: the sync paths turn a bad HLC into a per-row `invalid`
rejection. Nothing observable changed.

## What the guard found
`TestPlatformNeverImportsAnApp` failed on its first run: auth's tests opened
gtd's store just to get the `account`/`tokens` tables. The tests now build the
two tables from a DDL copy; M28 moves that schema into auth for real.

## Evidence of no behaviour change
- The full Go and web suites pass at their new paths.
- `web/gtd/dist`, rebuilt from the new location before the VERSION bump, is
  byte-identical to the old `web/dist` (all 30 files).
- `gtdd help` output is identical.

## Next
M28 shared auth (`auth.db`), M29 the Strata walking skeleton.
