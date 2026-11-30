# internal/strata

## Purpose
Strata's backend: the self-hosted outliner (daily notes, blocks, later links
and backlinks) that sits beside gtd as a sibling app. It shares gtd's login
through `../platform/auth` and the shared `auth.db`, and nothing else.

## Ownership
- `store/` — Strata's SQLite database (`strata.db`): `migrations/` (pages,
  blocks, counters, meta), `model.go` (`Page`, `Block`, `Change`),
  `validate.go` (the per-row bounds, mirrored in
  `../../web/strata/src/domain/validate.ts` against
  `store/testdata/validate_fixture.json`), `store.go` (`Open`, the clock),
  `sync.go` (`Changes`, `Apply`).
- `api/` — the HTTP surface: `/healthz` (pings both databases), the shared
  `/api/auth/*` (mounted from `../platform/authhttp`), `GET`/`POST /api/sync`,
  the `/api/` JSON 404 and the PWA (`../platform/webstatic`, with
  `WithRoutes("/p/", "/b/")` so a dotted page title is never a 404).
- Not owned: the binary (`../../cmd/stratad`), the client
  (`../../web/strata`), the login itself (`../platform/auth`).

## Local Contracts
- **Strata imports platform code, never gtd's** — with one test-only
  exception: `api/api_test.go` builds a gtd handler over the same `auth.db` to
  prove the cross-app login contract (a gtd token works in Strata; a device
  revoked in gtd is signed out of Strata at once).
- **The data model.** Two synced kinds, whole-row last-writer-wins by HLC:
  - `pages (id, title, …)`. A daily note is a page whose id is
    `daily-YYYY-MM-DD` and whose title is that ISO date. The deterministic id
    makes two offline devices opening the same day write one row.
  - `blocks (id, page_id, parent_id, sort_key, text, collapsed, …)`.
    `parent_id` NULL is top level; siblings order by `(sort_key, id)`, where
    `sort_key` is a base-62 fractional index (`web/strata/src/domain/sortKey.ts`).
  - **No CHECK, no foreign key.** Validation is per row in Go; a block whose
    page or parent is missing is kept and drawn at the top level by the client
    (`tree.ts`), never cascaded away or rejected.
- **Sync keeps gtd's wire shape** (envelopes, `cursor`, `has_more`, `reset`,
  `server_hlc`; `applied`/`rejected` with `stale`, `duplicate`, `invalid`,
  `clock_drift`) so the client loop is gtd's design. A row is written only when
  its HLC is strictly greater than the stored one; equal is `duplicate`,
  smaller is `stale`, each carrying the stored row. A tombstone is an ordinary
  LWW write. An unknown kind or an invalid row is rejected on its own and never
  fails the batch. A cursor ahead of the server answers `reset`.
- **Bounds** (both sides, one fixture): id 1–64 bytes; title 1–500 runes;
  text ≤ 20 000 runes; `sort_key` 1–64 base-62 characters; `collapsed` 0/1; a
  block is not its own parent; HLCs parse; a `daily-` id is a real ISO date and
  its title equals it.

## Verification
- `go test ./internal/strata/...` — the store (migration, LWW, feed paging,
  per-row rejection, drift, daily convergence, the fixture table) and the API
  (shared login both ways, revocation, reset, healthz, static).

## Feature Map
- **Strata sync (M29)** — the change feed and the LWW merge over pages and
  blocks. Start: `store/sync.go`. Files: `store/validate.go`, `api/api.go`.
- **Strata storage (M29)** — schema, clock, validation. Start:
  `store/store.go`. Files: `store/migrations/`, `store/model.go`.

## Child DOX Index
- (none)
