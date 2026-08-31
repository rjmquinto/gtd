# web

Sub-root: the frontend is its own project with its own build toolchain. Treat
this DOX.md as the local root for everything under `web/`. It inherits every
root DOX rule and does not weaken any.

## Purpose
The gtd PWA — the only client, serving as both the web app and (from M3) the
installed Android app. Offline-first: all reads and writes go to a local
IndexedDB store (Dexie); a background loop reconciles with the server through
`GET`/`POST /api/sync`. **The UI never awaits the network.**

## Ownership
Owns everything under `web/`. Three parts:
- **The app** (`src/`, `index.html`, and the Vite/TS/Tailwind/ESLint config) —
  React + TypeScript, built by Vite. This is the frontend proper.
- **`dist/`** — committed build output (see Local Contracts).
- **`web.go`** — a thin Go bridge: `//go:embed all:dist` plus `FS()`, so `gtdd`
  can serve the built assets. The only Go file under `web/`; it belongs to the
  backend build, not the frontend, and is covered by the root DOX's Go rules.

Not owned: the wire contract itself (`../internal/api/sync.go` defines it; this
package mirrors it), the merge semantics of `POST /api/sync`
(`../internal/store`), and the HLC's normative definition
(`../internal/domain/hlc.go` — see the port obligation below).

## Local Contracts

### Toolchain and layout
- React 18 + TypeScript (strict) + Vite 5 + Tailwind 3. No component library, no
  router, no state-management library — `dexie-react-hooks` `useLiveQuery` **is**
  the state layer.
- Dependency versions in `package.json` are **pinned exactly** (no `^`/`~`);
  `package-lock.json` is committed. `npm ci`, never `npm install`, in any
  scripted path.
- Source layout, and what each folder owns:
  - `src/db/` — the Dexie mirror and the only two paths that write it.
  - `src/sync/` — the HLC port, the wire types, the fetch client, the loop.
  - `src/ui/` — presentational components. No sync or Dexie-write logic.
  - `src/storage/` — `navigator.storage` interaction.
  - `src/test/` — vitest setup and shared fixtures.
- `tsconfig.json` is `composite` with `emitDeclarationOnly` into
  `node_modules/.tmp/`. That is deliberate: `tsc -b` needs an output target, and
  emitting real JS beside the sources would confuse Vite. Do not "simplify" it
  into a non-composite config — `tsc -b` then fails with TS6310.

### Build output
- Build output goes to `web/dist/` and is **committed to git**, so
  `go build ./...` and the Docker image work with no node toolchain present.
  `web/.gitignore` deliberately does not ignore it.
- After any change under `web/src/` or `index.html`, run **`make build-web`** and
  commit the regenerated `dist/` in the same commit. Vite fingerprints the asset
  filenames, so a rebuild produces **new files under `dist/assets/` and deletes
  the old ones** — `git add web/dist` (not `git add -u`), or the committed
  `index.html` will reference assets that are not in the repository and the
  served app will 404 its own JavaScript while still compiling and deploying
  cleanly.
- No service worker, no `manifest.webmanifest`, no `vite-plugin-pwa` yet — those
  are M3. When they arrive, `sw.js` and the manifest must be served with
  `Cache-Control: no-cache` and excluded from Cloudflare edge caching; the
  fingerprinted assets are safe to cache forever.

### The HLC port
- `src/sync/hlc.ts` is a **byte-identical port** of `../internal/domain/hlc.go`:
  the same `<12 hex physical ms>-<4 hex logical>-<16 hex node id>` encoding, the
  same 34-character fixed width, the same `now()` / `update()` rules, the same
  10-minute drift tolerance.
- Both suites assert the **same five golden vectors**. Changing the encoding on
  one side without the other silently breaks every LWW comparison in the system,
  so the vectors are the contract: change them in `hlc_test.go` and
  `hlc.test.ts` together or not at all.
- `src/sync/hlc.ts` must stay **free of Dexie imports**. The clock singleton and
  its persistence live in `src/db/meta.ts`; this keeps the port comparable to the
  Go original and avoids a `db` ↔ `sync` import cycle.

### Local writes: one path only
- **`src/db/mutate.ts` is the only path that writes a local mutation.** Every
  mutation, in a **single Dexie transaction**: stamps a fresh HLC, persists it to
  `meta.hlc`, writes the mirror row (maintaining `live`), and upserts one outbox
  entry on `[kind+id]`. The row and its outbox entry are two halves of one write;
  if either fails, both roll back.
- The outbox stores a **reference** (`kind`, `id`, `updated_at`, `attempts`,
  `last_error`), never a payload. Repeated edits to one row coalesce into one
  entry; the push reads the current mirror row at push time.
- Deleting an item tombstones the item **and every live link on it** in that same
  transaction, enqueuing all of them. The server never cascades on sync — the
  client does, here.
- Ids are UUIDv7 (`uuidv7()` in `mutate.ts`), matching `domain.NewID()`. The
  server's "lower id wins" collision rule depends on v7's time ordering.

### Remote applies: one path only
- **`src/db/applyRemote.ts` is the only path that writes a pulled row, and it
  never enqueues.** It only ever *deletes* an outbox entry it has superseded.
- Per row: a strictly-newer local `updated_at` wins and the remote row is skipped
  (its outbox entry will push it); otherwise the remote row is adopted and any
  outbox entry for that id is deleted.
- **A losing local row is adopted as-is, never re-stamped with a fresh HLC.**
  Re-stamping turns last-writer-wins into last-syncer-wins and, with two devices
  retrying, into a livelock. This is the single most important client rule.
- **The mirror keeps tombstones.** Nothing is ever `.delete()`d from a mirror
  table; the UI filters the indexed `live` flag (1 = live, 0 = tombstoned), which
  is client-only and stripped before a row goes on the wire.
- A page's rows and `meta.cursor` are written in **one transaction**. Advancing
  the cursor outside it silently loses a page forever.

### The sync loop
- Order is **push, then pull**. Pushing first means the server has merged this
  device's edits before the pull, so the pull returns the resolved state and the
  device converges in one cycle.
- **Compare-and-clear runs on the push response, not after the pull.** An outbox
  entry clears only if the mirror row's `updated_at` still equals what was
  pushed; a row edited again mid-flight keeps its entry, refreshes it, and is
  **not** clobbered by the server's now-stale row. Deferring the clear past the
  pull would compare against a mirror the pull may already have replaced.
- Triggers, all funnelled through one single-flight guard: `online` event,
  post-`mutate()` 2 s debounce, `visibilitychange` → visible, and a 60 s
  `setInterval` backstop.
- Failure handling, by case:
  - **offline** (`navigator.onLine === false`) — return `skipped`, issue **zero**
    fetches, leave the outbox untouched.
  - **401** — stop the loop, set `meta.auth_state = 'signed_out'`, and **keep the
    outbox intact**. Never clear the outbox on an auth failure.
  - **network error / 5xx** — exponential backoff 2 s → 4 s → … capped at 5 min,
    reset on success.
  - **413** — halve the push batch size (floor 50) and retry.
  - **`stale` / `duplicate`** — adopt the authoritative row, clear the entry.
  - **`missing_parent`** — the one reason that does **not** clear the entry; bump
    `attempts` and retry next cycle (the parent may be arriving from another
    device).
  - **`clock_drift`** — set `meta.sync_state = 'clock_blocked'`: the **push phase
    stops, the pull phase keeps running**, and the header shows a banner. Data is
    never dropped and the loop never spins. The block clears when a pull's
    `server_hlc` comes back within the 10-minute drift tolerance of the local
    clock's last physical component — that is exactly the server's own admission
    test, so an unblock is immediately followed by a push that succeeds, and if
    it does not the next rejection simply re-blocks.
- Drift is **asymmetric on purpose**: the server rejecting a *fast* client blocks
  pushes, because that client's rows would outrank everything forever. A client
  finding the *server* more than 10 minutes ahead only warns and keeps pushing —
  a slow client merely loses LWW ties, it poisons nothing.
- `meta.cursor` absent means 0, which pulls the full state including tombstones.
  There is no separate initial-sync path.

### Dexie schema (version 1)
```
items:         'id, live, status, [live+status], project_id'
projects:      'id, live, status, [live+status]'
contexts:      'id, live, name'
item_contexts: 'id, live, item_id, context_id, [item_id+context_id]'
outbox:        '++seq, kind, id, [kind+id]'
meta:          'key'
```
Mirror rows are the wire row plus `live`. Any schema change needs a new
`db.version(n)` with an upgrade function — never edit version 1 in place, or
existing installs fail to open.

`meta` keys: `node_id` (this device's causal identity — 16 hex, minted once,
deliberately **unrelated to the auth token** so a re-login does not change the
device's causal identity), `hlc` (last issued, persisted inside the mutation
transaction so a reload can never re-issue a lower HLC), `cursor`, `token`,
`last_sync`, `auth_state`, `sync_state`, `persist_requested`, `persist_granted`.

### Storage and latency
- `navigator.storage.persist()` is requested **exactly once**, guarded by
  `meta.persist_requested`; the outcome goes in `meta.persist_granted`
  (`true` | `false` | `null` when the API is absent or throws). Denial shows a
  dismissible warning and the app **continues normally** — it never blocks
  capture. Android evicts IndexedDB under pressure without this, which is data
  loss, not a cache miss.
- `main.tsx` renders **before** awaiting `requestPersistence()` or calling
  `startSync()`. Capture must never wait on storage or network.
- The capture screen writes to Dexie and returns immediately. Budget for M3:
  icon tap to cursor-in-field under 500 ms.

### M2 scope
The UI is deliberately minimal — one screen, no router: login, a capture field,
a live item list with complete/delete, and a header with online state, pending
count, last-sync time, "Sync now", and the two warning banners. Its job is to
prove the protocol converges. The manifest, `share_target`, shortcuts and the
service worker are M3; the real clarify/engage UI is M4.

## Work Guidance
- Frontend framework is settled (React); styling is Tailwind, no component
  library.
- `src/db/` and `src/sync/` each carry a real contract but are **not** separate
  DOX boundaries yet: they are not separately built, run or tested, and their
  contracts are stated above where a reader lands first — splitting the sync
  story across three docs would fragment something that must be read as one
  piece. Revisit when the UI grows in M4: the natural first split is
  `src/ui/` (a genuinely different audience), then `src/sync/` if the loop
  outgrows one file.

## Verification
- **`npm --prefix web run test`** — vitest + jsdom + `fake-indexeddb`, with
  `fetch` hand-stubbed (no msw). Part of the root `make test` gate, so the
  milestone gate now requires node.
- `npm --prefix web run build` (runs `tsc -b` then Vite), `npm --prefix web run
  lint`.
- Backend bridge: `go build ./web` — the embed must resolve, which means
  `dist/index.html` and everything it references must be committed.
- The suite must keep asserting, because each maps to a way sync silently breaks:
  the five golden HLC vectors; mirror row **and** outbox entry rolling back
  together on an aborted mutation; push-then-pull call order; the three
  pull-versus-local-edit cases (older / newer / equal) plus the mid-flight edit;
  a page failure leaving zero rows **and** an unchanged cursor; a `stale`
  rejection adopted without re-stamping; `clock_drift` blocking the push but not
  the pull; 401 preserving the outbox; offline issuing zero fetches;
  `persist()` asked exactly once; and capture landing in Dexie with **zero**
  fetch calls.
- Not automated (run by hand): two browser profiles against `make run` — capture
  in one with DevTools offline, go online, confirm it appears in the other within
  one sync interval; and a clean checkout building with no node toolchain.
- Lighthouse PWA audit and the on-device capture-latency check arrive with M3.

## Feature Map
- **Frontend embed bridge** — exposes the built `dist/` tree to the Go server.
  Start: `web.go`. Files: `dist/`.
- **Local mirror and the single write path** — the Dexie schema, the `live` flag,
  and the one transaction that writes a row plus its outbox reference. Start:
  `src/db/mutate.ts`. Files: `src/db/schema.ts`, `src/db/meta.ts`.
- **Client hybrid logical clock** — the byte-identical TS port of the Go HLC,
  seeded from `meta.hlc` so a reload cannot re-issue a lower timestamp. Start:
  `src/sync/hlc.ts`. Files: `src/db/meta.ts`.
- **Background sync loop** — push/pull cycle, compare-and-clear, rejection
  handling, backoff, single-flight, and the four triggers. Start:
  `src/sync/loop.ts`. Files: `src/sync/client.ts`, `src/sync/types.ts`,
  `src/db/applyRemote.ts`.
- **Storage persistence** — asks for durable IndexedDB once and degrades to a
  warning. Start: `src/storage/persist.ts`.
- **Minimal capture UI** — login, capture field, live item list, sync status and
  warning banners. Start: `src/App.tsx`. Files: `src/ui/`, `src/main.tsx`.

## Child DOX Index
- (none)
