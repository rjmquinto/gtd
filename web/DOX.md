# web

## Purpose
The frontends: one self-contained npm project per app, each with its own
`package.json`, exact-pinned lockfile, Vite build and committed `dist/` that
its app's binary embeds.

## Ownership
Grouping folder only. Each app's frontend is a sub-root with its own rules;
this doc adds none of its own beyond the layout rule below.

## Local Contracts
- **One folder per app, named after it** (`web/<app>/`), matching
  `cmd/<app>` and `internal/<app>/` (root `DOX.md`, Architecture).
- **Projects do not import each other's sources.** Each builds and tests
  alone with `npm --prefix web/<app> ci`. Code two frontends share is copied
  with a drift test, never imported across projects.

## Child DOX Index
- gtd/ — sub-root: gtd's React + Dexie PWA (mirror, outbox, the six
  `internal/gtd/domain` ports and the platform HLC port, sync loop, routing,
  the screens, the install/capture path) plus its Go embed bridge (`gtdweb`)
  and committed `dist/`.
- strata/ — sub-root (M29): Strata's React + Dexie PWA — daily notes and
  blocks, its sync loop (copied from gtd's), sort keys and the display tree,
  plus its Go embed bridge (`stratweb`) and committed `dist/`.
