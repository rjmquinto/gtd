# Operating gtdd

Everything `gtdd` needs is environment variables and one SQLite file. There is
no config file and no CLI flags.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `GTD_ADDR` | `:8080` | Listen address. Bind to the container network only — never publish a host port. |
| `GTD_DB` | `/data/gtd.db` | SQLite file. Put it on a named volume; it is the entire application state. |
| `GTD_INITIAL_USER` | *(none)* | Username for the single account, used only on first run. |
| `GTD_INITIAL_PASSWORD` | *(none)* | Password for that account, used only on first run. |

## First run

There is no default account. On a database with no account row, `gtdd` exits 1
with `no account exists: set GTD_INITIAL_USER and GTD_INITIAL_PASSWORD to create
one on first run` and binds no port. This is deliberate: the tunnel publishes
this app to the internet with no Access layer in front, so a shipped default
password would be a known credential on the public internet.

```sh
GTD_INITIAL_USER=me GTD_INITIAL_PASSWORD='<long random passphrase>' \
  docker compose up -d
```

Once the account exists, both variables are ignored on every later start, so it
is safe to leave them in a compose file — though removing them after first run
is tidier. They are **not** a password-change mechanism.

Locally the same applies:

```sh
GTD_INITIAL_USER=me GTD_INITIAL_PASSWORD=dev make run
```

## Devices and tokens

Logging in issues a long-lived opaque token for that device. Tokens never expire
on a schedule — an expiring session would put a login screen between you and a
thought you are trying to capture, which is the one thing this app exists to
prevent. Revocation is the only way a token dies:

- `GET /api/auth/tokens` — list active devices.
- `DELETE /api/auth/tokens/{id}` — revoke one device (a lost phone).
- `POST /api/auth/tokens/revoke-all` — revoke every device, including the one
  making the call. Use this if you suspect the password leaked; then change the
  password.

Login is rate limited per account and per IP: five consecutive failures locks
the key with exponential backoff from 1s up to 5 minutes. The lockout is checked
before the password is, so a correct password during a lockout still returns
429 — that is intended. The limiter is in-memory, so restarting the container
clears every lockout.

The client IP is read from `CF-Connecting-IP`. Behind the tunnel every request
otherwise appears to come from a single address, which would make per-IP
limiting do nothing.

## Backup

Copy the SQLite file while the server is stopped, or use `VACUUM INTO` for a hot
copy. A `gtdd backup` subcommand that does this lands in M6. Deleted rows are
tombstones, not removals, so the file grows slowly and never loses history that
another device might still need to see.

## Cloudflare

- No inbound ports. `cloudflared` reaches `gtdd` over the Docker network at
  `http://gtdd:8080`; TLS terminates at the edge.
- Do not let the edge cache `sw.js` or `manifest.webmanifest` — a stale service
  worker pins itself on every client and is painful to dislodge. Add a cache
  rule bypassing them. Fingerprinted assets are safe to cache aggressively.
- Optional: a WAF rate-limiting rule on `/api/auth/login` absorbs credential
  stuffing before it reaches home. Costs nothing.
