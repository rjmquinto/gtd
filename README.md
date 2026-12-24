# gtd

Two self-hosted, offline-first apps that share one login, in one Go module:

- **gtd** — a [Getting Things Done](https://gettingthingsdone.com/) task
  manager (`gtdd`).
- **Strata** — a minimal outliner for daily notes and linked pages, in the
  spirit of Roam (`stratad`).

Each is one Go binary that serves a JSON API and an embedded PWA from its own
SQLite file; the PWAs work fully offline and sync in the background.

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
  context. One next action can be pinned to the top of Next (synced; it unpins
  itself when the task leaves Next). Stalled projects (active, no next action)
  are pinned to the top of the project list.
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
- **Reference hand-off.** gtd keeps no reference library: an item clarified as
  reference is handed to Strata (see below) as its own page tagged `#inbox`,
  then removed from GTD.

The weekly review workflow is v2. There are deliberately no time-available or
energy fields.

## Strata (v1)

- **Daily notes.** Today's page opens first; every day is a page named by its
  ISO date (`2026-12-19`).
- **Outliner.** Every line is a block: Enter splits, Tab / Shift-Tab indent and
  outdent, a bullet zooms into a block, an arrow collapses it, and undo / redo
  work across edits. A toolbar covers the same moves on a phone.
- **Links and tags.** `[[Page]]` links to a page; `#tag` and `#[[a tag]]` are
  tags, not pages: they group blocks, and a tap on one filters Search by it.
  Both autocomplete, and both match case- and spacing-insensitively.
- **Backlinks.** Every page lists its linked references and unlinked mentions;
  one tap links a mention.
- **Pages.** Rename a page (every link to it is rewritten), delete it, or browse
  them all on All pages with filtering and sorting.
- **Search.** Full-text search across every block, offline, with tag chips
  (`#inbox` first, then the most used) that narrow it to blocks carrying
  every picked tag. Type `#` and part of a tag's name to find any tag and add
  it as a chip; plain words also list the tags they match.
- **Export.** "Export" on All pages downloads every page as Markdown files in a
  zip (`/` in a title becomes a folder), readable by SilverBullet and similar
  tools. Also `stratad export`.
- **Import.** `stratad import` brings a SilverBullet space (a folder or zip of
  `.md` files) into Strata: headings and lists become nested blocks, dated
  journal pages become daily notes, and pages Strata already has are skipped.
  It's a dry run unless given `--apply`.
- **GTD hand-off.** References filed in gtd arrive as pages named
  `YYYY-MM-DD <title>`, tagged `#inbox`, normally within a minute, each
  linked from the end of its capture day's journal; the `#inbox`
  chip in Search lists everything waiting to be filed. The two apps share only a drop
  folder on the `handoff` volume, with no network link between them.
- **Same login.** Strata signs in with the gtd account; each sign-in shows up
  (and can be revoked) in gtd's device list.

## Develop

```sh
make test        # the gate: Go suite, then the web (vitest) suite — needs node
make test-go     # Go only, the fast inner loop
make build-web   # npm ci + Vite build of each app into web/<app>/dist (committed)
make build       # both binaries into dist-local/
make run         # local gtdd on 127.0.0.1:8080 (gitignored dev DB)
make run-strata  # local stratad on 127.0.0.1:8081, sharing gtdd's auth.db
make verify HOST=http://127.0.0.1:8080   # manual end-to-end curl checks
make docker      # build the container image
```

`web/gtd/dist` and `web/strata/dist` are committed so `go build` and Docker stay
node-free — run `make build-web` and commit the `dist` folders after any change
under `web/*/src` (or to `VERSION`, which both bundles embed). Run `make run`
once before `make run-strata`, so the account exists.

Config is environment only. gtdd:

| Var | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | listen address |
| `GTD_DB` | `/data/gtd.db` | SQLite file path |
| `GTD_INITIAL_USER` | — | first-run only: username to seed the single account |
| `GTD_INITIAL_PASSWORD` | — | first-run only: its password |
| `GTD_BACKUP_DIR` | `<dir(GTD_DB)>/backups` | `gtdd backup` output and pre-migration snapshots |
| `GTD_MIGRATION_SNAPSHOT` | `on` | `off` disables the `VACUUM INTO` snapshot taken before each migration |
| `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` | `1073741824` | skip the snapshot above this size |
| `GTD_NOTES_INBOX` | image: `/handoff/inbox` | required: the hand-off drop folder Strata reads |
| `GTD_AUTH_DB` | `<dir(GTD_DB)>/auth.db` (image: `/auth/auth.db`) | the login database shared with Strata |
| `HANDOFF_MOUNT` | image: `/handoff` | when set, refuse to start unless it is a mounted volume |
| `TZ` | UTC | local day for dates in handed-off references |

Strata:

| Var | Default | Notes |
| --- | --- | --- |
| `STRATA_ADDR` | `:8080` | listen address |
| `STRATA_DB` | `strata.db` (compose: `/data/strata.db`) | SQLite file path |
| `STRATA_AUTH_DB` | — | required: the `auth.db` gtdd creates (compose: `/auth/auth.db`) |
| `STRATA_BACKUP_DIR` | `<dir(STRATA_DB)>/backups` | `stratad backup` output |
| `STRATA_HANDOFF` | image: `/handoff/inbox` | required: the hand-off drop folder; `off` disables it |
| `HANDOFF_MOUNT` | image: `/handoff` | as for gtdd |
| `TZ` | UTC | export zip date and file times; hand-off date when a file has none |

On a fresh database gtdd **refuses to start** unless `GTD_INITIAL_USER`
and `GTD_INITIAL_PASSWORD` are both set; they are ignored once the account
exists. stratad refuses to start until gtdd has created the account. See
[`docs/operations.md`](docs/operations.md) for the operator runbook.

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

```sh
stratad                          # run the Strata server
stratad backup [path] [--keep N] # consistent compacted copy of strata.db
stratad export <out.zip | ->     # every page as Markdown in a zip (never overwrites)
stratad import [--apply] <dir|zip>   # import a SilverBullet space (dry run without --apply)
stratad version                  # print "stratad <commit> <goversion>"
stratad help                     # usage
```

Take a `stratad backup` before `stratad import --apply`; the runbook in
[`docs/operations.md`](docs/operations.md) shows how to mount the notes volume
for it.

## Release

`./VERSION` (semver) is the single source of truth for image tags and release
names, and **every PR must increment it** — CI enforces that. Pushing to `main`
runs the full gate, then builds and pushes
`gitea.internal.joshquinto.com/josh/gtd:<VERSION>` (and `:latest`) to the Gitea
container registry and cuts a `v<VERSION>` release.

CI never deploys. To roll a release out, bump `TAG` and
`docker compose up -d` on the host.

## Deploy

`docker compose up`. One image serves both apps: the `gtdd` service and the
`strata` service (the `stratad` entrypoint). They share the `auth` volume (the
login) and the `handoff` volume (the reference hand-off); each has its own data
volume. Both refuse to start without the `handoff` mount. Neither binds host
ports — put them on the same Docker network as your `cloudflared` and add
tunnel ingress rules pointing `gtd.<your-domain>` at `http://gtdd:8080` and
`strata.<your-domain>` at `http://strata:8080`. TLS terminates at the Cloudflare edge,
which satisfies the service worker's HTTPS requirement for free. There is no
Cloudflare Access in front, so the app's own auth (argon2id, per-device
revocable tokens, per-user and per-IP login rate limiting) is the whole
perimeter — see [`docs/operations.md`](docs/operations.md), including the
required Cloudflare cache rule and Rocket Loader setting.

## Layout

This repo uses the [DOX](https://github.com/jpbaking/dox) framework — start at
[`DOX.md`](DOX.md) and read down the tree before editing.
