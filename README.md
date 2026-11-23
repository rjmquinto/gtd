# gtd

Self-hosted, offline-first [Getting Things Done](https://gettingthingsdone.com/)
task manager. One Go binary serves a JSON API and an embedded PWA from a single
SQLite file; the PWA works fully offline and syncs in the background.

Built to replace a Notion setup: capture on a phone with no signal has to be
near-instant — icon tap to a caret in the field in under half a second, no
network, no login prompt, no cold start — and the data stays on hardware you
own.

## What it does (v1)

- **Instant capture.** Install the PWA on Android; the launcher icon and the
  Android share sheet both drop straight into the inbox. The capture field is
  focused before any JavaScript module loads.
- **Clarify.** Process the inbox one item at a time — single-key verbs on a
  desktop, full-width thumb targets on a phone. An item can be decomposed into
  several projects and actions in one pass, with the half-typed split surviving
  a tab eviction.
- **Organize.** Projects with a **single next action** that is *derived*, never
  a stored flag, so two devices that promote different actions offline converge
  with no repair write. Contexts (`@home`, `@errands`, …) as tags.
- **Engage.** Next-action / waiting / someday / scheduled lists, filtered by
  context. Stalled projects (active, no next action) are pinned to the top of
  the project list.
- **Dates & recurrence.** Defer and due dates are pure query-time filters — no
  scheduler, no cron, no reminders. Two recurrence modes: calendar-anchored
  ("2nd Tuesday of every month", rolls forward past missed occurrences) and
  completion-anchored ("14 days after I finish it"). The next instance is minted
  on the completion tap, client-side, in the same transaction.
- **Sync.** Hand-rolled: UUIDv7 ids, hybrid logical clocks, tombstones, a single
  `server_seq` cursor, per-entity last-writer-wins. No CRDT, no sync service.
  A `gtdd backup` restore is recovered cleanly — a client whose cursor is ahead
  re-pulls from scratch and pushes back anything written after the backup.
- **Keyboard.** `g` then `c`/`i`/`e`/`p`/`m` jumps between tabs; `/` focuses the
  screen's main input; `?` shows the full shortcut list.

The weekly review workflow is v2. There are deliberately no time-available or
energy fields.

## Develop

```sh
make test        # the gate: Go suite, then the web (vitest) suite — needs node
make test-go     # Go only, the fast inner loop
make build-web   # npm ci + Vite build into web/gtd/dist (committed build output)
make run         # local server on 127.0.0.1:8080 (gitignored dev DB)
make verify HOST=http://127.0.0.1:8080   # manual end-to-end curl checks
make docker      # build the container image
```

`web/gtd/dist` is committed so `go build` and Docker stay node-free — run
`make build-web` and `git add web/gtd/dist` after any change under `web/gtd/src`.

Config is environment only:

| Var | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | listen address |
| `GTD_DB` | `/data/gtd.db` | SQLite file path |
| `GTD_INITIAL_USER` | — | first-run only: username to seed the single account |
| `GTD_INITIAL_PASSWORD` | — | first-run only: its password |
| `GTD_BACKUP_DIR` | `<dir(GTD_DB)>/backups` | `gtdd backup` output and pre-migration snapshots |
| `GTD_MIGRATION_SNAPSHOT` | `on` | `off` disables the `VACUUM INTO` snapshot taken before each migration |
| `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` | `1073741824` | skip the snapshot above this size |

On a fresh database the server **refuses to start** unless `GTD_INITIAL_USER`
and `GTD_INITIAL_PASSWORD` are both set; they are ignored once the account
exists. See [`docs/operations.md`](docs/operations.md) for the operator runbook.

## Subcommands

```sh
gtdd                       # run the server (configured entirely by environment)
gtdd backup [path] [--keep N]   # consistent compacted SQLite copy (VACUUM INTO)
gtdd version                # print "gtdd <commit> <goversion>"
gtdd help                   # usage
```

`gtdd backup` never runs migrations and never writes the source database; it
prints the absolute path of the file it wrote on stdout. Run it as the user that
owns the DB file — `docker exec gtdd gtdd backup`.

## Release

`./VERSION` (semver) is the single source of truth for image tags and release
names, and **every PR must increment it** — CI enforces that. Pushing to `main`
runs the full gate, then builds and pushes
`gitea.internal.joshquinto.com/josh/gtd:<VERSION>` (and `:latest`) to the Gitea
container registry and cuts a `v<VERSION>` release.

CI never deploys. To roll a release out, bump `TAG` and
`docker compose up -d` on the host.

## Deploy

`docker compose up`. `gtdd` binds no host ports — put it on the same Docker
network as your `cloudflared` and add a tunnel ingress rule pointing
`gtd.<your-domain>` at `http://gtdd:8080`. TLS terminates at the Cloudflare edge,
which satisfies the service worker's HTTPS requirement for free. There is no
Cloudflare Access in front, so the app's own auth (argon2id, per-device
revocable tokens, per-user and per-IP login rate limiting) is the whole
perimeter — see [`docs/operations.md`](docs/operations.md), including the
required Cloudflare cache rule and Rocket Loader setting.

## Layout

This repo uses the [DOX](https://github.com/jpbaking/dox) framework — start at
[`DOX.md`](DOX.md) and read down the tree before editing.
