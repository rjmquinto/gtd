# web/strata

Sub-root: Strata's frontend is its own npm project with its own build. It
inherits every root DOX rule and does not weaken any.

## Purpose
The Strata PWA: an offline-first outliner that is both the web app (the
user's browser-only work laptop) and the installed Android app. All reads and
writes go to IndexedDB (Dexie); a background loop reconciles with `stratad`
through `GET`/`POST /api/sync`. The UI never awaits the network.

## Ownership
Owns everything under `web/strata/`: `src/`, `index.html`, the Vite / TS /
Tailwind / ESLint config, `public/` (hand-written manifest, `icon.svg`,
committed `icons/*.png` from `npm run icons`), `scripts/gen-icons.mjs`, the
committed `dist/`, and `web.go` (package `stratweb`, `//go:embed all:dist`,
used by `cmd/stratad`).

Not owned: the wire contract and the merge (`../../internal/strata`), the
HLC's normative definition (`../../internal/platform/hlc`).

## Local Contracts
- **Toolchain:** the same exactly-pinned dependencies as `../gtd`
  (`npm ci` only). The two projects never import each other.
- **Copied from `../gtd`, keep in step** (the sibling-app rule in
  `../DOX.md`):
  - `src/sync/hlc.ts` is **byte-identical** to gtd's (`hlcCopyIsIdenticalToGtds`);
  - `src/sync/client.ts`, `src/pwa/register.ts`, `src/storage/persist.ts`
    and `src/version.ts` are verbatim;
  - `src/sync/loop.ts`, `src/db/applyRemote.ts`, `src/db/meta.ts` and
    `src/ui/Login.tsx` are adapted copies.
  
  A sync-guarantee fix in one belongs in both.
- **Sync guarantees (gtd's):**
  - one Dexie transaction per pulled page, cursor included;
  - push then pull;
  - compare-and-clear;
  - a losing local row is adopted, never re-stamped;
  - a `reset` pull re-enqueues locally newer rows at their existing HLC;
  - the service worker caches **no** API response (`runtimeCaching: []`, the
    `/api/` and `/healthz` deny list).
- **One write path:** `src/db/mutate.ts`. Every write stamps an HLC, validates
  the row exactly as the server will (`domain/validate.ts`, the shared fixture
  `../../internal/strata/store/testdata/validate_fixture.json`), and upserts
  one outbox entry, all in one transaction. Screens read through
  `src/db/queries.ts` inside `useLiveQuery`.
- **Daily notes:** a daily page's id is `daily-YYYY-MM-DD`, its title the ISO
  date; the heading shows `friendlyDay` ("Tuesday, 24 November 2026",
  hand-formatted, no locale data).
  - An empty day shows one placeholder block and writes nothing.
  - The placeholder's id is minted up front, so the placeholder and the block
    it becomes are one editor (same key, same list): the caret and the typed
    text survive the rows being created on the first keystroke.
- **Sort keys** (`domain/sortKey.ts`) are base-62 fractions; plain string
  order is numeric order. `between(a, null)` (an append) steps one digit
  rather than halving, so the key grows one character per ~61 appends; inserts
  between two blocks halve the gap. 64 characters is the server's bound.
- **The tree is repaired for display only** (`domain/tree.ts`): a block whose
  parent is missing, tombstoned, on another page or in a cycle is drawn at the
  top level.
- **The editor saves in order** (`BlockEditor`'s promise chain): 300 ms after
  typing stops, on blur, and before Enter's insert or Backspace's delete runs.
- **`manifest.webmanifest`'s `id: "/"` is permanent** — changing it makes an
  installed Strata a different app.

## Verification
- `npm --prefix web/strata ci`, then `run typecheck`, `run lint`, `run test`
  (also `taskset -c 0`; no test over the 1.5 s `slowTestThreshold`), and
  `make build-web` leaving `dist/` clean.

## Feature Map
- **Daily notes (M29)** — today first, then other days with notes; flat
  blocks with Enter / Backspace. Start: `src/ui/DailyNotes.tsx`. Files:
  `src/ui/BlockEditor.tsx`, `src/db/mutate.ts`, `src/db/queries.ts`,
  `src/domain/dates.ts`.
- **Outline data** — sort keys and the display tree. Start:
  `src/domain/sortKey.ts`. Files: `src/domain/tree.ts`.
- **Offline sync** — mirror, outbox, loop, remote apply. Start:
  `src/sync/loop.ts`. Files: `src/db/schema.ts`, `src/db/applyRemote.ts`,
  `src/sync/client.ts`, `src/sync/hlc.ts`.
- **Sign-in and header** — the GTD account, the sync dot. Start:
  `src/ui/App.tsx`. Files: `src/ui/Login.tsx`, `src/ui/Header.tsx`.
- **Install** — manifest, icons, service worker. Start:
  `public/manifest.webmanifest`. Files: `vite.config.ts`,
  `scripts/gen-icons.mjs`, `src/pwa/register.ts`.

## Child DOX Index
- (none)
