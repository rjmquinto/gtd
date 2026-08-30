# web

Sub-root: the frontend is its own project with its own build toolchain. Treat
this DOX.md as the local root for everything under `web/`. It inherits every
root DOX rule and does not weaken any.

## Purpose
The gtd PWA — the only client, serving as both the web app and the installed
Android app. Offline-first: all reads and writes go to a local IndexedDB store
(Dexie); a background loop reconciles with the server. The UI never awaits the
network.

## Ownership
Owns everything under `web/`. Two parts:
- The frontend app itself (React + TypeScript + Vite) — arrives in M2. Its own
  `package.json`, `node_modules/` (gitignored), and Vite config will live here.
- `web.go` — a thin Go bridge: `//go:embed all:dist` plus `FS()`, so `gtdd` can
  serve the built assets. This is the only Go file under `web/` and belongs to
  the backend build, not the frontend.

## Local Contracts
- Build output goes to `web/dist/`. `dist/index.html` currently holds the **M1
  dev console** — a single hand-written page of vanilla JS with no framework and
  no build step, which logs in and exercises the REST API so the data model can
  be driven by hand before the real client exists. It is throwaway: the M2 Vite
  build overwrites it, and nothing in it should be carried forward. Do not add
  a build step, dependencies, or state management to it.
- The service worker (`sw.js`) and `manifest.webmanifest` must be served with
  `Cache-Control: no-cache` — never edge-cached. Other assets are Workbox-
  fingerprinted and cache-forever.
- Local store is Dexie/IndexedDB; `dexie-react-hooks` `liveQuery` is the state
  layer (no Redux/Zustand). Call `navigator.storage.persist()` on first load.
- Sync (M2): per-entity last-writer-wins by HLC; client keeps an `outbox` table
  and a `server_seq` cursor; on reconnect push then pull.
- Capture screen writes to Dexie and returns immediately. Budget: icon tap to
  cursor-in-field under 500ms.

## Work Guidance
Not started. Frontend framework is settled (React); styling is Tailwind, no
component library.

## Verification
- Backend bridge: `go build ./web` and `go test ./...` (embed must resolve).
- Frontend (M2+): `npm run build`, `npm test`, Lighthouse PWA audit against the
  real tunnel hostname, and the offline capture check on a physical Android
  device.

## Feature Map
- **Frontend embed bridge** — exposes the built `dist/` tree to the Go server.
  Start: `web.go`. Files: `web.go`, `dist/`.
- **M1 dev console** — throwaway vanilla-JS page for driving the REST API by
  hand: login, inbox capture, status changes, projects, contexts. Start:
  `dist/index.html`. Deleted by the M2 Vite build.

_Real app features (Capture, Clarify & Engage, sync) are added from M2 on._

## Child DOX Index
- (none)
