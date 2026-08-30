# gtd

Self-hosted, offline-first [Getting Things Done](https://gettingthingsdone.com/)
task manager. One Go binary serves a JSON API and an embedded PWA from a single
SQLite file; the PWA works fully offline and syncs in the background.

## Status

M1 — domain + CRUD. The GTD data model (items, projects, contexts), the item
state machine, a REST API, and password auth with per-device tokens are in
place. Offline-first sync is M2. The web UI at `/` is a throwaway dev console
until the PWA lands in M2.

## Develop

```sh
make test        # full test suite
make run         # local server on 127.0.0.1:8080 (dev DB in ./dist-local)
make docker      # build the container image
```

Config is environment only:

| Var | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | listen address |
| `GTD_DB` | `/data/gtd.db` | SQLite file path |
| `GTD_INITIAL_USER` | — | first-run only: username to seed the single account |
| `GTD_INITIAL_PASSWORD` | — | first-run only: its password |

On a fresh database the server **refuses to start** unless `GTD_INITIAL_USER`
and `GTD_INITIAL_PASSWORD` are both set; they are ignored once the account
exists. See [`docs/operations.md`](docs/operations.md) for the operator runbook.

## Deploy

`docker compose up`. `gtdd` binds no host ports — put it on the same Docker
network as your `cloudflared` and add a tunnel ingress rule pointing
`gtd.<your-domain>` at `http://gtdd:8080`.

## Layout

This repo uses the [DOX](https://github.com/jpbaking/dox) framework — start at
[`DOX.md`](DOX.md) and read down the tree before editing.
