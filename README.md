# gtd

Self-hosted, offline-first [Getting Things Done](https://gettingthingsdone.com/)
task manager. One Go binary serves a JSON API and an embedded PWA from a single
SQLite file; the PWA works fully offline and syncs in the background.

## Status

M0 — skeleton. Server, database, migrations, health check, and container build
are in place. No GTD features yet.

## Develop

```sh
make test        # full test suite
make run         # local server on 127.0.0.1:8080 (dev DB in ./dist-local)
make docker      # build the container image
```

Config is environment only: `GTD_ADDR` (default `:8080`), `GTD_DB` (default
`/data/gtd.db`).

## Deploy

`docker compose up`. `gtdd` binds no host ports — put it on the same Docker
network as your `cloudflared` and add a tunnel ingress rule pointing
`gtd.<your-domain>` at `http://gtdd:8080`.

## Layout

This repo uses the [DOX](https://github.com/jpbaking/dox) framework — start at
[`DOX.md`](DOX.md) and read down the tree before editing.
