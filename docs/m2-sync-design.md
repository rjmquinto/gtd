# M2 — Sync engine: design and test-case list

Status: awaiting user review. No implementation until approved.

Scope from the plan: HLC implementation, `server_seq` change feed, `GET`/`POST
/api/sync`, Dexie mirror schema, outbox, background sync loop,
`navigator.storage.persist()`, two simulated clients that diverge offline and
reconcile.

Out of scope for M2: recurrence and its dedup (M5), PWA manifest / service
worker / `share_target` / shortcuts (M3), the real clarify & engage UI (M4),
tombstone compaction (deferred — see Accepted limitations).

---

## 1. Decisions

### 1.1 HLC encoding

**`<12 hex physical ms>-<4 hex logical>-<16 hex node id>`, uppercase hex, always
34 characters.**

```
000000000000-0000-0000000000000000     zero
019B76DAA800-0000-7F3A9C21D4E5B608     2026-01-01T00:00:00Z, node 7F3A…
FFFFFFFFFFFF-FFFF-FFFFFFFFFFFFFFFF     max (physical exhausts in year 10889)
```

- **Physical** — Unix milliseconds, 48 bits, 12 hex digits.
- **Logical** — 16-bit counter, 4 hex digits, breaks ties inside one millisecond.
- **Node** — 64-bit random id, 16 hex digits.

Uppercase hex sorts correctly under plain byte comparison (`0`–`9` = 0x30–0x39,
`A`–`F` = 0x41–0x46). The fields are fixed-width and the separators sit at fixed
offsets, so **byte-wise string comparison of two HLC strings is exactly
field-wise comparison of (physical, logical, node)**. That is the whole point:
`incoming.updated_at > stored.updated_at` in Go, in TypeScript, and in SQL is one
identical rule with no parsing.

**The node id is part of the string.** Consequence: LWW is a single string
comparison and the "ties broken by node id" requirement falls out for free —
there are no ties except between byte-identical values, which means the identical
event. That identity is what makes a re-pushed batch a provable no-op.

This deletes the `internal/domain/DOX.md` and `internal/store/DOX.md` caveat that
`updated_at` is not lexically sortable. It does **not** change the cursor rule:
`server_seq` remains the only sync cursor. `updated_at` may now be compared for
LWW and for clock seeding, and for nothing else.

### 1.2 Clock state and where it lives

`domain.Now()` is **deleted**. A package-level clock has no state, cannot be
seeded, and cannot be faked — all three are required now.

**The clock is a `*domain.Clock` owned by the process, constructed by
`store.Open`, and reachable through the `*store.DB`.** Every stamping site
(`items.go`, `projects.go`, `contexts.go`, `item_contexts.go`, `sync.go`) calls
`s.db.clock.Now().String()`.

`store.Open` gains variadic options so every existing call site keeps compiling:

```go
db, err := store.Open(path)                              // production
db, err := store.Open(path, store.WithClock(fakeClock))  // tests
```

Default construction inside `Open`, in this order:

1. Read `meta['node_id']`; if absent, generate `domain.NewNodeID()` and insert it
   (`INSERT ... ON CONFLICT DO NOTHING`). No migration needed — the `meta` table
   already exists from `00001_init.sql` and a migration cannot generate
   randomness portably.
2. `MaxHLC(ctx)` — `SELECT MAX(updated_at)` across the four synced tables.
3. `domain.NewClock(nodeID, domain.WithSeed(maxHLC))`.

Step 2 is the restart guard: if the server's wall clock steps backwards (NTP,
container restart, VM restore), a fresh clock would re-issue HLCs below rows it
has already written and its own new edits would lose LWW against its own old
ones. Seeding from the stored maximum makes the server clock monotone across
restarts.

Send / receive rules:

```
Now()  (local event)
    pt = wall()
    if pt > last.Physical:  next = {pt, 0}
    else:                   next = {last.Physical, last.Logical + 1}
    if last.Logical == 0xFFFF: next = {last.Physical + 1, 0}   // carry, never wrap
    last = next; return next

Update(remote)  (receive event)
    pt = wall()
    if remote.Physical - pt > maxDrift:  return ErrClockDrift   // last is NOT advanced
    m = max(pt, last.Physical, remote.Physical)
    if m == last.Physical && m == remote.Physical: lg = max(last.Logical, remote.Logical) + 1
    elif m == last.Physical:                        lg = last.Logical + 1
    elif m == remote.Physical:                      lg = remote.Logical + 1
    else:                                           lg = 0
    last = {m, lg}; return last
```

`maxDrift` = **10 minutes**, one-sided (only a remote *ahead* of us is checked; a
remote in the past is simply ignored by the `max`). Ten minutes is deliberately
generous: a phone five minutes fast is normal and its edits must be accepted and
ordered correctly — that is what an HLC is for. The guard exists only for absurd
skew (a device with the wrong year) and for a malicious client pushing
`FFFFFFFFFFFF-FFFF-…` to win every future LWW forever.

`Update` returning `ErrClockDrift` **does not advance `last`**. Poisoning the
clock is the failure this guard exists to prevent, so it must be impossible for
a rejected value to leak in through a partially-applied update.

### 1.3 Node ids

- **Server** — 64 random bits, generated on first `Open`, persisted in
  `meta['node_id']`. Stable for the life of the database file.
- **Client** — 64 random bits from `crypto.getRandomValues`, generated on first
  load, persisted in the Dexie `meta` table under `node_id`.

**The client node id is deliberately unrelated to the auth token or device id.**
A token can be revoked and a new one issued on the same physical device while the
Dexie database — and therefore that device's causal history — survives. Deriving
the node id from the token would make one device change causal identity mid-
history and destabilise the tiebreak. The token's `device_name` is for humans;
the node id is for the clock.

### 1.4 Server change feed: no `change_log` table

**UNION-by-merge over the four live tables. No dedicated change log.**

Tradeoff: a `change_log` table gives one index and a single natural ordering, at
the cost of a second write on every mutation, a pruning policy, and a second
copy of the truth that can drift from the live row. LWW sync never needs history
— only the *current* state of each changed id — and the live tables already are
that log: `server_seq` is globally unique and monotone (M1's `counters` row), each
id appears exactly once at its current state, and `idx_{items,projects,contexts,
item_contexts}_server_seq` already exist. A separate log buys nothing and can be
wrong.

Implementation: **four separate `WHERE server_seq > ? ORDER BY server_seq LIMIT ?`
queries, k-way merged in Go by `server_seq`** — not a SQL `UNION ALL`. A UNION
needs a NULL-padded common column list with fragile positional scanning; four
typed queries reuse `scanItem` / `scanProject` / `scanContext` and each hits its
own index. Peak memory is 4 × limit rows, bounded and tiny.

The four selects run inside **one read transaction** so they see a single
snapshot. (With `SetMaxOpenConns(1)` this is already effectively true; being
explicit costs nothing and survives a future connection-pool change.)

**Tombstones are always included** — the feed has no `deleted_at IS NULL` filter.
That is the only reason a delete propagates at all.

### 1.5 `POST /api/sync` semantics

Per-entity LWW, whole rows, one transaction per batch.

```
stored = row for incoming.id, INCLUDING tombstoned rows
if stored is absent:                          INSERT verbatim, fresh server_seq  → applied
else if incoming.updated_at >  stored.updated_at:  UPDATE all cols, fresh seq    → applied
else if incoming.updated_at == stored.updated_at:  no write at all               → rejected "duplicate"
else:                                              no write at all               → rejected "stale"
```

Non-negotiable details:

- **The stored-row lookup must not filter `deleted_at IS NULL`.** `ItemStore.Get`
  and friends do filter, so `Apply` needs its own `getForSync(tx, kind, id)`.
  Using `Get` would treat a re-sent row for a tombstoned id as a fresh insert and
  blow the primary key — and, worse, would silently drop tombstones.
- **A tombstone is not special.** `deleted_at` is just another column of the row
  version. A newer edit resurrects a tombstoned row; a newer delete tombstones a
  live row. Both are correct and both are tested. Any `if stored.deleted_at != nil
  { skip }` shortcut breaks convergence.
- **`duplicate` and `stale` perform zero writes** — no `server_seq` bump, nothing
  broadcast. This is what makes a re-pushed batch idempotent.
- **Incoming `server_seq` is ignored.** The server always assigns.
- **`created_at` comes from the winning row**, including on insert. The client
  minted the row offline; its creation time is the truth.
- **`Apply` never cascades.** `ItemStore.SoftDelete` tombstones an item's links;
  `Apply` does not. The client that deleted the item already tombstoned its links
  locally and pushes them in the same batch. A server-side cascade here would
  generate rows nobody asked for and could tombstone a link another device just
  legitimately re-created with a newer HLC. Two paths, two behaviours, each
  correct for its caller.
- **`Apply` does not enforce status transitions.** It cannot see the client's
  prior state, and the client already validated locally. It validates only that
  the status *value* is recognised (`Status.Valid()`).

Rejection reasons and the client's obligation:

| reason | when | `row` in response | client action |
| --- | --- | --- | --- |
| `stale` | incoming HLC < stored | authoritative stored row | adopt the row, **clear** the outbox entry |
| `duplicate` | incoming HLC == stored | authoritative stored row | adopt the row, **clear** the outbox entry |
| `invalid` | unknown kind, unparseable HLC, failed `domain.Validate*`, unknown status | stored row if any, else null | log, `attempts++`, keep (client bug) |
| `missing_parent` | FK target absent from both the batch and the DB | null | **keep** the entry, retry next cycle |
| `clock_drift` | incoming physical > server wall + 10 min | stored row if any, else null | **block pushing**, surface a banner, keep the entry |

**A `stale` loser is never re-stamped with a fresh HLC to make it win.** That
converts LWW into last-syncer-wins and, with two devices retrying, into a
livelock. Losing means adopting the winner. This is the single most important
client rule in the protocol.

Transaction boundary: **the whole batch is one SQLite transaction**, run with
`PRAGMA defer_foreign_keys = ON` set inside the transaction. Rejections are not
errors and do not roll back; only an I/O or constraint failure does, in which
case the handler returns 500 and the client safely retries the entire batch.

Referential integrity, two layers:

1. **Dependency sort.** Before applying, the batch is stably sorted into
   `contexts` → `projects` → `items` → `item_contexts`. This handles the common
   case (a client pushing a new project and its items in arbitrary order).
2. **Pre-validation, per row, before any write.** For each incoming item with a
   non-null `project_id`, and each incoming `item_context`, check the referenced
   id exists **in the batch or already in the database, tombstoned or not** (a
   tombstoned parent satisfies the FK — we never hard-delete). If not, that
   single row is rejected `missing_parent` and **the rest of the batch still
   applies**.

Layer 2 is the important one. With deferred FKs alone, one dangling reference
fails the COMMIT and blocks that device forever. Per-row pre-validation confines
the damage to the offending row, and the client retries it — the parent may
simply be arriving from another device.

Uniqueness collisions (two offline devices independently minting rows that
collide on a partial unique index) are resolved **deterministically by id, lower
id wins**, because UUIDv7 is time-ordered so the earliest-created row survives and
every node computes the same answer:

- **`contexts` name collision** (`idx_contexts_name_ci`): the higher-id context is
  tombstoned with a fresh `server_seq`, and **its live links are re-pointed** —
  for each live `item_contexts` row referencing the loser, ensure a live link for
  `(item_id, winner_id)` (inserting one with a fresh UUIDv7 and fresh
  `server_seq` if absent), then tombstone the loser's link. Without the re-point,
  a duplicate context name silently un-tags items. This is the one place M2 does
  more than pure row LWW and it earns it.
- **`item_contexts` pair collision** (`idx_item_contexts_pair`): the higher-id link
  row is stored **tombstoned**; the lower-id row stays live. Both rows exist and
  both appear in the feed, so every device reaches the same state. Rejecting the
  second row instead would leave the two devices permanently disagreeing about
  which link id exists.

Cursor-ahead-of-server (`since` > current counter — the restore-from-backup case,
which M6's `gtdd backup` makes real): the GET responds `{"reset": true,
"cursor": 0, "changes": [], "has_more": true}` and the client resets its cursor
to 0 and re-pulls from the start. Nothing is lost: the full re-pull runs through
the same HLC-guarded apply path, so local-newer rows survive.

### 1.6 Client sync loop

**Push → pull → clear, in that order.** Pushing first means the server has
already merged this device's edits before the pull runs, so the pull returns the
*resolved* state and the device converges in one cycle instead of two.

**The outbox stores a reference, not a payload:** `{seq (auto), kind, id,
updated_at, attempts, last_error}`, upserted on the `[kind+id]` index. If the
user edits the same item three times offline, that is one outbox entry and one
push of the latest state — not three pushes of which the first two are
guaranteed-stale writes. The push reads the current mirror row at push time.

**Compare-and-clear.** An outbox entry is cleared only if the mirror row's
current `updated_at` still equals the `updated_at` recorded on the entry when it
was pushed. If the user edited the row again mid-flight, the entry survives (with
a refreshed `updated_at`) and the next cycle pushes the newer version.

**A pull never enqueues.** `applyRemote()` is a separate function from `mutate()`
and never touches `db.outbox` except to *delete* an entry it has superseded.
This is enforced by a test.

`applyRemote(row)` per row, inside the page transaction:

```
local = mirror.get(row.id)
if local exists and local.updated_at >  row.updated_at:  skip entirely
if local exists and local.updated_at == row.updated_at:  put(row); outbox.delete([kind,id])
else:                                                    put(row); outbox.delete([kind,id])
```

That is: a strictly-newer local row is untouched (its outbox entry will push it
and win). Otherwise the remote row is adopted **and its outbox entry is deleted** —
the local version no longer exists in the mirror, so there is nothing left to
push, and keeping the entry would push the server's own row back at it.

**The mirror stores tombstones.** Rows are never `.delete()`d from a mirror
table; the UI filters on an indexed `live` field. This makes "lost tombstone"
structurally impossible on the client.

Cursor advance: `meta.cursor` is written **in the same Dexie transaction as the
rows of that page**. If the tab dies mid-page, both roll back and the page is
re-fetched. Advancing the cursor outside that transaction is the classic way to
silently lose a page forever.

When the loop runs — all four triggers funnel through one single-flight guard:

- `window 'online'` event → immediate.
- After any `mutate()` → 2 s debounce.
- `visibilitychange` → visible → immediate.
- `setInterval` 60 s backstop.

Retry and failure:

- Network error / 5xx → exponential backoff 2 s, 4 s, 8 s … capped at 5 min,
  reset on success.
- **401 → stop the loop, set `meta.auth_state = 'signed_out'`, keep the outbox
  intact.** Never clear the outbox on an auth failure.
- 413 → halve the push batch size for the next attempt, floor 50.
- 400/422 → a client bug; `attempts++` on the offending entries, log, do not spin
  faster than the backoff.
- `clock_drift` → `meta.sync_state = 'clock_blocked'`; the **push phase stops, the
  pull phase keeps running**, and a banner tells the user their device clock is
  wrong. Data is never dropped and the loop never spins. For a personal task
  manager, stopping and telling the human beats both silent data loss and silent
  divergence.

Client clock drift is asymmetric on purpose: the server rejecting a *fast* client
blocks pushes (a fast client's rows would outrank everything forever). A client
finding the *server* more than 10 minutes ahead only raises a banner and keeps
pushing — a slow client merely loses LWW ties, it poisons nothing.

Initial sync for an empty client: `meta.cursor` absent → 0 → the feed returns
everything including tombstones. No special path.

`navigator.storage.persist()` is called once from `main.tsx` bootstrap, guarded by
`meta.persist_requested`. The result goes in `meta.persist_granted`. If denied,
the header shows a dismissible one-liner and **the app continues normally** — it
never blocks capture. A missing `navigator.storage` (old browser) is not an
error.

### 1.7 Minimal M2 frontend

**One screen, no router, no service worker, no manifest.**

- A capture input + Add button → writes an inbox item to Dexie and returns.
- A list of live items: title, status, and a per-row pending/synced badge.
- Per row: "done" and "delete".
- A header: online/offline, pending outbox count, last-sync time, "Sync now",
  and the storage-persistence warning if denied.
- A login screen, only because `/api/sync` requires a bearer token; the token
  lives in the Dexie `meta` table.

Nothing else. No projects UI, no contexts UI, no clarify flow, no styling beyond
a handful of Tailwind utilities. Those four operations exercise every path in the
protocol — insert, update, tombstone, resurrect. Projects, contexts and links are
covered by the Dexie schema and the Go convergence tests, which are far more
reliable proof than clicking.

**No `vite-plugin-pwa` in M2.** A service worker during sync development means
fighting stale-SW caching while debugging convergence, and the manifest /
`share_target` / shortcuts are M3's whole milestone. `navigator.storage.persist()`
does not need a service worker.

`web/dist/` stays **committed build output** so `go build ./...` and the Dockerfile
keep working with no node toolchain. The implementer runs `npm run build` and
commits `dist/` in the same commit as the source change. Risk accepted and
documented: `dist/` can go stale relative to `src/`; `make web` is the ritual.

### 1.8 Auth

`/api/sync` — both methods — is behind `requireAuth`, registered in the same
`mux.Handle(..., s.requireAuth(...))` block as every other `/api` route.
Confirmed, no exception.

One interaction to fix: `requireAuth` calls `TouchToken` on **every** request,
which is a write transaction. With a 60 s sync loop on two devices that is
constant write amplification against `SetMaxOpenConns(1)`, blocking readers.
`internal/api/DOX.md` already flags "a real throttle lands with the sync work in
M2". **`auth.Store.TouchToken` gains a 5-minute per-token throttle** held in an
in-process `map[string]time.Time` behind a mutex. `last_used_at` is a "when did I
last see this device" display value; 5-minute granularity is ample.

---

## 2. Wire format

Identical row shapes in both directions — one `syncRow` per kind, used by GET and
POST. Nullable fields are pointers **without `omitempty`**, so the client never
has to distinguish absent from null.

```jsonc
// item
{"id","title","note","status","project_id","completed_at",
 "created_at","updated_at","deleted_at","server_seq"}
// project
{"id","title","outcome","status","completed_at",
 "created_at","updated_at","deleted_at","server_seq"}
// context
{"id","name","created_at","updated_at","deleted_at","server_seq"}
// item_context
{"id","item_id","context_id","created_at","updated_at","deleted_at","server_seq"}
```

These are **new DTOs**, not the REST ones. The REST `itemDTO` omits `deleted_at`
and embeds a `contexts` array; the sync item row carries `deleted_at` and has no
`contexts` (links are their own entity in the feed). Reusing `itemDTO` would drop
every tombstone on the floor — there is a test for exactly this.

### `GET /api/sync?since=<int>&limit=<int>`

```jsonc
{
  "changes": [ {"kind": "item", "row": { … }}, … ],   // ascending server_seq, never null
  "cursor": 4711,        // max server_seq actually emitted; == `since` when empty
  "has_more": false,
  "reset": false,
  "server_hlc": "019B76DAA800-0000-7F3A9C21D4E5B608"
}
```

- `since` defaults to 0; non-numeric or negative → 400.
- `limit` defaults to 500, clamps to 1000, non-positive → default.
- `cursor` is **the highest `server_seq` actually emitted**, never the counter's
  current value. Returning the counter on a truncated page skips rows.
- `server_hlc` is fed to the client's `clock.update()` so devices converge on a
  shared logical time and a slow client is pulled forward.

### `POST /api/sync`

```jsonc
// request
{"changes": [ {"kind": "project", "row": { … }}, {"kind": "item", "row": { … }} ]}

// response, 200
{
  "applied":  [ {"kind": "item", "row": { … authoritative, fresh server_seq … }} ],
  "rejected": [ {"kind": "item", "id": "…", "reason": "stale",
                 "row": { … authoritative, or null … }} ],
  "server_hlc": "…"
}
```

- No `client_id` in the request — the node id is inside every HLC and the token
  identifies the device server-side.
- **No cursor in the response.** The client advances its cursor only from a GET.
  Advancing it from a push would skip rows another device wrote interleaved with
  the batch. The cost is re-downloading your own writes once, which at one user
  is nothing.
- `applied` / `rejected` are `[]`, never `null`.
- More than 1000 changes → **413** with the standard `{"error": …}` body, nothing
  applied. (This adds 413 to `internal/api/DOX.md`'s status list at closeout.)
- Unknown `kind` → 200 with that entry `rejected` as `invalid`. Forward
  compatibility for M5.

---

## 3. Go signatures

### `internal/domain/hlc.go` (new)

```go
const HLCLen = 34 // 12 + 1 + 4 + 1 + 16

type HLC struct {
    Physical int64  // Unix milliseconds
    Logical  uint16
    Node     string // exactly 16 uppercase hex chars
}

func (h HLC) String() string      // fixed-width, lexically sortable
func (h HLC) Time() time.Time     // UTC wall clock of Physical
func (h HLC) Compare(o HLC) int   // -1/0/1; identical to strings.Compare of String()
func (h HLC) IsZero() bool
func ParseHLC(s string) (HLC, error)
func NewNodeID() string           // 16 hex chars from crypto/rand

type Clock struct{ /* mu, node, wall func() time.Time, last HLC, maxDrift */ }

type ClockOption func(*Clock)
func WithWall(f func() time.Time) ClockOption
func WithSeed(h HLC) ClockOption
func WithMaxDrift(d time.Duration) ClockOption

func NewClock(node string, opts ...ClockOption) *Clock
func (c *Clock) Now() HLC                        // local/send event
func (c *Clock) Update(remote HLC) (HLC, error)  // receive event; ErrClockDrift
func (c *Clock) Last() HLC
```

`internal/domain/errors.go` gains `ErrMalformedHLC` (wraps `ErrValidation`, so a
leak maps to 422) and `ErrClockDrift` (**standalone** — a protocol condition, not
user input; it must never accidentally become a 422 for a whole request).

`internal/domain/clock.go` and `Now()` are **deleted**.

`internal/domain/item_context.go` (new) adds the missing entity struct:

```go
type ItemContext struct {
    Id, ItemID, ContextID string
    CreatedAt, UpdatedAt  string
    DeletedAt             *string
    ServerSeq             int64
}
```

`crypto/rand` and `time` are stdlib, so the no-DB/no-HTTP rule holds. `go list
-deps` must still show no `database/sql`, `net/http`, or `internal/store`.

### `internal/store/sync.go` (new)

```go
type Kind string
const (
    KindItem        Kind = "item"
    KindProject     Kind = "project"
    KindContext     Kind = "context"
    KindItemContext Kind = "item_context"
)

// Change is a tagged union: exactly one pointer is non-nil.
type Change struct {
    Kind        Kind
    Item        *domain.Item
    Project     *domain.Project
    Context     *domain.Context
    ItemContext *domain.ItemContext
}
func (c Change) ID() string
func (c Change) UpdatedAt() string

type ChangeSet struct {
    Changes []Change
    Cursor  int64
    HasMore bool
    MaxSeq  int64
}

type Rejection struct {
    Kind   Kind
    ID     string
    Reason string  // stale | duplicate | invalid | missing_parent | clock_drift
    Detail string
    Row    *Change // authoritative server row, nil when none exists
}

type ApplyResult struct {
    Applied  []Change
    Rejected []Rejection
}

func (db *DB) Changes(ctx context.Context, since int64, limit int) (ChangeSet, error)
func (db *DB) Apply(ctx context.Context, in []Change) (ApplyResult, error)
func (db *DB) MaxHLC(ctx context.Context) (domain.HLC, error)
func (db *DB) Clock() *domain.Clock
```

A four-pointer union rather than `Row any`: explicit, compiler-checked, no
reflection, keeps `store` typed.

`Apply` lives on `*DB`, not on a per-entity store, because it spans four tables
in one transaction.

### `internal/store/store.go` (changed)

```go
type Option func(*openOptions)
func WithClock(c *domain.Clock) Option
func Open(path string, opts ...Option) (*DB, error)
```

`DB` gains an unexported `clock *domain.Clock`.

### `internal/api/sync.go` (new)

```go
func (s *server) getSync(w http.ResponseWriter, r *http.Request)
func (s *server) postSync(w http.ResponseWriter, r *http.Request)
```

plus `syncItemDTO`, `syncProjectDTO`, `syncContextDTO`, `syncItemContextDTO`, the
`{kind,row}` envelope encode/decode, and their domain mapping. Registered in
`api.go`:

```go
mux.Handle("GET  /api/sync", s.requireAuth(http.HandlerFunc(s.getSync)))
mux.Handle("POST /api/sync", s.requireAuth(http.HandlerFunc(s.postSync)))
```

---

## 4. Files to create or change

### Backend

| File | Action |
| --- | --- |
| `internal/domain/hlc.go` | new — HLC type, encoding, `Clock` |
| `internal/domain/item_context.go` | new — `ItemContext` entity struct |
| `internal/domain/clock.go` | **delete** — `Now()` is gone |
| `internal/domain/errors.go` | add `ErrMalformedHLC`, `ErrClockDrift` |
| `internal/store/store.go` | `Open` options, clock construction, node-id bootstrap, `Clock()` |
| `internal/store/sync.go` | new — `Changes`, `Apply`, `MaxHLC`, dependency sort, collision resolvers, `getForSync` |
| `internal/store/items.go` | `domain.Now()` → `s.db.clock.Now().String()` |
| `internal/store/projects.go` | same |
| `internal/store/contexts.go` | same |
| `internal/store/item_contexts.go` | same |
| `internal/api/sync.go` | new — the two handlers and the sync DTOs |
| `internal/api/api.go` | register the two routes under `requireAuth` |
| `internal/auth/store.go` | 5-minute `TouchToken` throttle |
| `cmd/gtdd/main.go` | no change (the default clock is built inside `store.Open`) |
| `Makefile` | `make web`, `make test-go`; `make test` = Go tests + `npm --prefix web ci && npm --prefix web test` |
| `.gitignore` | keep `/web/node_modules/`; **`web/dist` must stay tracked** |

No new migration. `meta` already exists; `node_id` is written by `Open` in Go.

### Frontend (`web/`, new DOX sub-root with its own `package.json`)

```
web/package.json  vite.config.ts  tsconfig.json  tsconfig.node.json
web/tailwind.config.js  postcss.config.js  index.html  .gitignore  vitest.config.ts
web/src/main.tsx            bootstrap: clock seed, persist(), start loop, render
web/src/App.tsx             the one screen
web/src/index.css           tailwind entry
web/src/db/schema.ts        Dexie tables + types
web/src/db/mutate.ts        the ONLY local write path (row + outbox, one tx)
web/src/db/applyRemote.ts   the ONLY remote apply path (never enqueues)
web/src/db/meta.ts          typed meta get/set
web/src/sync/hlc.ts         TS port of the Go HLC, byte-identical encoding
web/src/sync/client.ts      fetch wrapper, bearer token, error classification
web/src/sync/loop.ts        syncOnce / startSync, triggers, backoff, single-flight
web/src/sync/types.ts       wire types mirroring the Go DTOs
web/src/storage/persist.ts  navigator.storage.persist() + estimate
web/src/ui/Capture.tsx  ItemList.tsx  SyncStatus.tsx  Login.tsx
web/src/test/setup.ts       fake-indexeddb, fetch stub helpers
web/dist/**                 committed build output (replaces the M1 dev console)
```

Test runner: **vitest** + `jsdom` + `fake-indexeddb`. `fetch` is stubbed with
`vi.fn()`; no msw — the surface is two endpoints and a hand-rolled stub keeps the
dependency list short and the assertions on request order explicit.

Dexie schema, version 1:

```ts
db.version(1).stores({
  items:         'id, live, status, [live+status], project_id',
  projects:      'id, live, status, [live+status]',
  contexts:      'id, live, name',
  item_contexts: 'id, live, item_id, context_id, [item_id+context_id]',
  outbox:        '++seq, kind, id, [kind+id]',
  meta:          'key',
})
```

`live` (1 = live, 0 = tombstoned) is a **client-only derived field**, maintained on
every mirror write and stripped before pushing. It exists because IndexedDB does
not index null well, and the capture screen must never table-scan.

`meta` keys: `node_id`, `hlc` (last issued, persisted inside the mutation
transaction so a reload cannot re-issue a lower HLC), `cursor`, `token`,
`last_sync`, `auth_state`, `sync_state`, `persist_requested`, `persist_granted`.

---

## 5. Named edge cases

**HLC**

1. Logical counter overflow at `0xFFFF` — carry into physical + 1, never wrap.
2. Wall clock steps backwards — `Now()` uses `max(wall, last.Physical)`.
3. Server restart with a stepped-back clock — seeded from `MaxHLC`.
4. Client reload — clock seeded from `meta.hlc`, persisted in the mutation tx.
5. Remote HLC far in the future — `ErrClockDrift`, `last` **not** advanced.
6. Remote HLC in the past — absorbed by `max`, no error, no regression.
7. Two nodes, identical physical and logical — ordered by node id, deterministically.
8. Malformed HLC on the wire (wrong length, lowercase, RFC3339 left over from M1
   data) — `ErrMalformedHLC`, row rejected `invalid`, never stored.
9. Max-HLC poisoning (`FFFFFFFFFFFF-FFFF-…`) — caught by the drift guard.

**Change feed**

10. Cursor must be the max seq *emitted*, not the counter value — otherwise a
    truncated page skips rows.
11. Empty result — cursor unchanged, `has_more` false.
12. A row updated between two pages reappears in a later page with a higher seq;
    applying it twice is safe (the second is HLC-newer or equal). `server_seq`
    only ever increases per row, so re-cursoring can never skip.
13. `since` > current counter (restore from backup) — `reset: true, cursor: 0`.
14. Tombstones are in the feed unconditionally; the item DTO must carry
    `deleted_at`.
15. A live writer can in principle keep a slow pager from reaching the end. At one
    user, accepted; noted.

**Apply**

16. Stored-row lookup must include tombstones, or a resurrect becomes a PK
    violation and a tombstone is silently dropped.
17. Tombstone vs edit is plain LWW in both directions — delete-beats-edit and
    edit-beats-delete are both correct outcomes.
18. Equal HLC → zero writes → a re-pushed batch is provably a no-op.
19. Incoming `server_seq` ignored.
20. FK ordering inside a batch — dependency sort + per-row pre-validation +
    `defer_foreign_keys`.
21. Dangling `project_id` — reject that row `missing_parent`, apply the rest,
    client retries.
22. Tombstoned parent satisfies an FK.
23. Two offline devices create the same context name — lower id wins, loser
    tombstoned, **live links re-pointed to the winner**.
24. Two offline devices create the same `(item, context)` link with different row
    ids — lower id wins, loser stored tombstoned; the partial unique index must
    never fire.
25. `Apply` must not cascade (unlike `SoftDelete`); the client cascades locally
    and pushes the links.
26. Batch is one transaction; rejections are not errors.
27. Empty batch is valid.
28. Over-length title / unknown status / unknown kind → `invalid` on that row
    only; the table CHECK constraints must never be the thing that catches it.
29. Every applied row gets **its own** fresh `server_seq`, including the extra rows
    generated by collision resolution.

**Client**

30. Row write and outbox enqueue in **one** Dexie transaction.
31. Repeated edits coalesce to one outbox entry (reference, not payload).
32. Compare-and-clear: only clear if the mirror's `updated_at` still matches.
33. A pull never enqueues; it only *deletes* superseded entries.
34. A pulled row must not clobber a strictly-newer local unsynced edit.
35. A local edit that loses LWW is dropped and the server row adopted — never
    re-stamped to win.
36. Cursor advances in the same Dexie transaction as the page's rows.
37. Delete of an item must tombstone its links in the same transaction and enqueue
    all of them.
38. Mirror keeps tombstones; only the UI filters them.
39. 401 → stop, keep the outbox.
40. `clock_drift` → block pushes, keep pulling, tell the user; never drop, never
    spin.
41. `missing_parent` is the one reason that does **not** clear the outbox entry.
42. Offline → `syncOnce` is a no-op with zero fetches.
43. Overlapping triggers collapse via single-flight.
44. `navigator.storage.persist()` denied, or `navigator.storage` absent — warn,
    continue, never block capture.

**Accepted limitations (document, do not fix in M2)**

- Per-entity LWW, not per-field: editing the note on the phone and the title on
  the laptop *within the same offline window* loses one of them. Per the plan.
- Tombstones accumulate forever on both sides. Safe compaction requires knowing
  every device's cursor; deferred past M2.
- `web/dist` is committed build output and can drift from `web/src`.

---

## 6. Test-case list

Layers: **domain unit** (table-driven Go, no DB) · **store integration** (real
temp-file SQLite) · **api** (`httptest` against the real handler) · **sync
convergence** (two in-memory clients, real handler, real store) · **frontend**
(vitest + jsdom + fake-indexeddb) · **manual** (browser / device).

The convergence group runs in **Go**, not TypeScript. The mandatory properties
(convergence, no lost tombstone, idempotent re-push) are properties of the
*protocol*; testing them in Go against the real handler is far more reliable than
driving a browser, and it is exactly the "two simulated clients" the plan asks
for. The TS client gets its own narrower unit tests.

### Golden HLC vectors (used by BOTH the Go and TS suites, verbatim)

| Physical | Logical | Node | String |
| --- | --- | --- | --- |
| 0 | 0 | `0000000000000000` | `000000000000-0000-0000000000000000` |
| 1 | 1 | `00000000000000FF` | `000000000001-0001-00000000000000FF` |
| 1767225600000 | 0 | `7F3A9C21D4E5B608` | `019B76DAA800-0000-7F3A9C21D4E5B608` |
| 1767225600000 | 65535 | `7F3A9C21D4E5B608` | `019B76DAA800-FFFF-7F3A9C21D4E5B608` |
| 281474976710655 | 65535 | `FFFFFFFFFFFFFFFF` | `FFFFFFFFFFFF-FFFF-FFFFFFFFFFFFFFFF` |

---

### A. domain — `internal/domain/hlc_test.go`

**A1 `TestHLCStringRoundTrip`** — the five golden vectors above. `h.String()`
equals the listed string exactly; `ParseHLC(s)` returns the listed struct;
`len(s) == HLCLen`.

**A2 `TestHLCStringIsFixedWidth`** — 1000 pseudo-random (physical, logical, node)
triples: every `String()` is 34 bytes and matches
`^[0-9A-F]{12}-[0-9A-F]{4}-[0-9A-F]{16}$`.

**A3 `TestParseHLCRejectsMalformed`** — table: `""`, `"abc"`, a 33-char and a
35-char string, lowercase hex, separators at the wrong offsets, a non-hex
character, and the M1 leftover `"2026-08-30T10:00:00Z"`. Each →
`errors.Is(err, ErrMalformedHLC)` **and** `errors.Is(err, ErrValidation)`.

**A4 `TestHLCLexicalOrderMatchesCausalOrder`** — three clocks with jittered fake
walls produce 500 HLCs through a mix of `Now()` and `Update()`. For every pair
produced in causal sequence on the same clock, `a.String() < b.String()`. Sorting
the string forms yields the same order as sorting by `Compare`.

**A5 `TestHLCCompareEqualsStringCompare`** — table of pairs differing in physical
only, logical only, node only, and all three. Assert
`sign(a.Compare(b)) == sign(strings.Compare(a.String(), b.String()))` for every
pair, both directions.

**A6 `TestClockNowMonotonicAtSamePhysicalMs`** — fake wall pinned at T; 1000
`Now()` calls. Strictly increasing strings; `Physical == T` throughout;
`Logical` runs 0..999.

**A7 `TestClockNowAdvancesWithWall`** — wall T → `{T,0}`; wall T+1 → `{T+1,0}`
(logical resets to 0, not 1).

**A8 `TestClockNowWallGoesBackwards`** — wall T+100 → `{T+100,0}`; wall stepped
back to T → `{T+100,1}`. The second string is strictly greater than the first.

**A9 `TestClockLogicalOverflow`** — seed `{T, 0xFFFF}`, wall pinned at T. `Now()`
→ `{T+1, 0}`; the string is 34 chars and strictly greater than the seed's.

**A10 `TestClockUpdateTakesMaxPhysical`** — last `{100,5}`, wall 100, remote
`{200,0}` → `{200,1}`. `Last()` is `{200,1}`. A following `Now()` with wall still
100 → `{200,2}`.

**A11 `TestClockUpdateSamePhysicalBumpsMaxLogical`** — (a) last `{100,7}`, wall
100, remote `{100,3}` → `{100,8}`. (b) last `{100,3}`, remote `{100,7}` →
`{100,8}`.

**A12 `TestClockUpdateWallAheadOfBoth`** — last `{100,5}`, remote `{100,9}`, wall
300 → `{300,0}`.

**A13 `TestClockUpdateRejectsFarFutureRemote`** — maxDrift 10 min, wall T, remote
physical T+1 h. → `errors.Is(err, ErrClockDrift)`; **`Last()` is byte-identical to
before the call**; a subsequent `Now()` is strictly less than the rejected remote
HLC (the clock was not poisoned).

**A14 `TestClockUpdateAcceptsModestSkew`** — maxDrift 10 min, wall T, remote
T+5 min → no error, result `Physical == T+5min`, `Logical == 1`.

**A15 `TestClockUpdateIgnoresRemoteInPast`** — wall T, last `{T,0}`, remote
`{T-60000, 9}` → `{T,1}`; physical unchanged; no error.

**A16 `TestTwoNodesSamePhysicalOrderByNodeID`** — clocks with nodes
`000000000000000A` and `000000000000000B`, both walls pinned at T, both call
`Now()`. Identical physical and logical; `A.String() < B.String()`;
`A.Compare(B) == -1`. Assert the same for `Update` producing equal (physical,
logical) on both.

**A17 `TestNewNodeIDShape`** — 1000 ids: each 16 chars, matches `^[0-9A-F]{16}$`,
all distinct.

**A18 `TestHLCTime`** — `HLC{Physical: 1767225600000}.Time()` equals
`2026-01-01T00:00:00Z` UTC; `.Time().UnixMilli()` round-trips.

**A19 `TestDomainImportsStayClean`** — extend the existing M1 check: the package's
transitive imports contain no `database/sql`, `net/http`, or
`.../internal/store`, with `crypto/rand` and `time` present and allowed.

---

### B. store integration — `internal/store/sync_test.go` (real temp-file SQLite)

Rig: `newSyncStore(t)` opens a temp DB with
`store.WithClock(domain.NewClock(node, domain.WithWall(fake)))` so HLCs are
deterministic.

**B1 `TestChangesEmptyStore`** — `Changes(ctx,0,100)` → 0 changes, `Cursor 0`,
`HasMore false`, `MaxSeq 0`.

**B2 `TestChangesReturnsAllFourKinds`** — create 1 project, 1 item in it, 1
context, 1 link. `Changes(0,100)` → exactly 4 changes, one per kind, in ascending
`server_seq` matching creation order; `Cursor == MaxSeq ==` the link's seq;
`HasMore false`.

**B3 `TestChangesIncludesTombstones`** — as B2, then `ItemStore.SoftDelete(item)`.
`Changes(0,100)` → the item row present with `DeletedAt != nil` and its **new**
seq; the cascaded link row present with `DeletedAt != nil`; still exactly 4
distinct ids (each id appears once, at its current state).

**B4 `TestChangesCursorAdvances`** — create A, `c1 = Changes(0,100).Cursor`; create
B; `Changes(c1,100)` returns exactly B with `Cursor == B.seq`; `Changes(that,100)`
returns 0 rows with `Cursor` equal to the passed-in `since`.

**B5 `TestChangesPaging`** — 25 items. `Changes(0,10)` → 10 rows, `HasMore true`,
`Cursor ==` the 10th row's seq. Follow twice more → 10 rows, then 5 rows with
`HasMore false`. Concatenated: 25 distinct ids in strictly increasing seq.

**B6 `TestChangesPagingInterleavedKinds`** — 20 rows created in a rotating
item/project/context/link order; page with `limit 3`. The concatenated sequence is
strictly increasing by `server_seq` **across kind boundaries** — the k-way merge
test.

**B7 `TestChangesLimitClamped`** — `limit 0` and `limit -5` use the 500 default;
`limit 100000` clamps to 1000.

**B8 `TestChangesUpdatedRowReappearsWithNewSeq`** — create item (cursor 1), update
it, `Changes(1,100)` returns the same id with a higher seq and the new
`updated_at`.

**B9 `TestApplyInsertsNewRow`** — `Apply` one item Change with an unknown id,
`server_seq 0`, and a client-clock `updated_at`. `Applied` has 1 entry; the stored
row matches field-for-field except `server_seq`, which is fresh and greater than
the pre-batch counter; `Rejected` empty.

**B10 `TestApplyAssignsFreshServerSeqPerRow`** — a 3-item batch produces 3
distinct, consecutive, increasing seq values, all above the pre-batch counter.

**B11 `TestApplyNewerHLCWins`** — seed via `ItemStore.Create` (server HLC S).
`Apply` the same id with `updated_at > S` and title `"from client"`. → applied;
stored title `"from client"`, `updated_at ==` incoming, seq bumped.

**B12 `TestApplyStaleIsRejectedAndStoreUnchanged`** — seed an item; snapshot
(title, updated_at, server_seq, counter). `Apply` the same id with a strictly
lower `updated_at`. → `Rejected` = 1 entry, `Reason "stale"`, `Row ==` the stored
authoritative row; **title, updated_at, server_seq and the counter are all
unchanged**; `Changes(prevCursor,100)` returns **zero** rows (nothing broadcast).

**B13 `TestApplyEqualHLCIsDuplicateNoOp`** — apply the same Change twice. Second →
`Reason "duplicate"`, store byte-identical, counter unchanged.

**B14 `TestApplyBatchIsIdempotent`** — mixed 8-row batch (2 of each kind). Apply →
8 applied. Snapshot every table plus the counter. Apply the identical batch again
→ 0 applied, 8 `duplicate`, snapshot identical **including the counter**.

**B15 `TestApplyTombstoneWithNewerHLC`** — stored live item; incoming same id with
`deleted_at` set and a greater `updated_at` → applied; `deleted_at` non-nil, seq
bumped, raw `SELECT COUNT(*) WHERE id = ?` still 1 (the row was not deleted).

**B16 `TestApplyResurrectsWithNewerHLC`** — stored **tombstoned** item; incoming
same id with `deleted_at: null` and a greater `updated_at` → applied; stored
`deleted_at` IS NULL; `ItemStore.Get` now succeeds. Guards the "if tombstoned,
skip" shortcut.

**B17 `TestApplyStaleAgainstTombstone`** — stored tombstoned item at HLC S;
incoming **live** version with `updated_at < S` → rejected `"stale"`, and the
returned authoritative `Row` **carries `deleted_at`** so the client learns the
tombstone. The lost-tombstone guard at the store layer.

**B18 `TestApplyLooksUpTombstonedRowsForLWW`** — stored tombstoned item X; incoming
insert-shaped row with the same id X and a greater HLC → applied as an UPDATE, no
PK violation, raw row count for X is 1.

**B19 `TestApplyOrdersBatchByDependency`** — one batch in the order
`[item_context, item, context, project]` where the item references the new
project and the link references the new item and context. All four applied, no FK
error, and the stored item's `project_id` is the new project's id.

**B20 `TestApplyRejectsMissingParent`** — batch of 3 where one item's `project_id`
exists nowhere. → that item rejected `"missing_parent"` with `Row nil`; **the
other two still applied**; no FK error returned; the offending item is absent from
the store.

**B21 `TestApplyAcceptsTombstonedParent`** — project P exists but is tombstoned;
incoming item with `project_id = P` → applied. (An FK is satisfied by a tombstoned
row; we never hard-delete.)

**B22 `TestApplyRejectsInvalidRows`** — one batch containing: an item with an empty
title, an item with status `"banana"`, a row with `updated_at = "not-an-hlc"`, and
an envelope with `kind = "widget"`. Each is rejected `"invalid"`; the remaining
valid rows in the batch are applied; `Apply` returns **no error** (a CHECK
constraint must never be the thing that catches these).

**B23 `TestApplyIgnoresIncomingServerSeq`** — incoming row with `server_seq
999999`; the stored seq is the counter's next value, not 999999.

**B24 `TestApplyNoCascade`** — stored item with one live link. Apply an item
tombstone with a newer HLC. → the item is tombstoned; the **link row is untouched**
— same `server_seq`, `deleted_at` still NULL. Asserts `Apply` is row-level only,
unlike `ItemStore.SoftDelete`.

**B25 `TestApplyDuplicateContextNameMerges`** — context `C_lo` (id `"aaa…"`, name
`"@errands"`) exists live with a live link to item I. Apply incoming context
`C_hi` (id `"bbb…"`, name `"@errands"`, newer HLC). Expect: `"aaa…"` stays live;
`"bbb…"` is stored **tombstoned** with a fresh seq; `ContextStore.List` returns
exactly one `"@errands"`. **Mirror case:** stored `"bbb…"` first with a live link
to I, incoming `"aaa…"`. Expect `"aaa…"` wins, `"bbb…"` is tombstoned, a **new live
`item_contexts` row (fresh id, fresh seq) for (I, "aaa…") exists**, the
(I, `"bbb…"`) link is tombstoned, and `ListForItem(I)` returns exactly one
context.

**B26 `TestApplyDuplicateLinkPairResolves`** — live link `"aaa"` for (I,C). Apply
incoming link `"bbb"` for the same pair with a newer HLC. → `"aaa"` live, `"bbb"`
stored tombstoned, the partial unique index never fires, `ListForItem(I)` returns
C exactly once, and **both** rows appear in `Changes`.

**B27 `TestApplyRejectsClockDrift`** — maxDrift 10 min, fake wall T. Incoming row
with `updated_at` physical T+24 h → rejected `"clock_drift"`; store unchanged; the
store clock's `Last()` unchanged; a subsequent `ItemStore.Create` produces an HLC
far below T+24 h.

**B28 `TestApplyAcceptsFiveMinuteSkew`** — incoming row at T+5 min → applied, and
the store clock advances so its own next write orders **after** the incoming row.

**B29 `TestApplyIsOneTransaction`** — force a failure partway through a 5-row batch
(an unexported `applyFailAfter` test hook is acceptable). `Apply` returns an
error; **none** of the 5 rows is present; the counter is unchanged.

**B30 `TestApplyEmptyBatch`** — `Apply(ctx, nil)` → empty result, no error, counter
unchanged.

**B31 `TestMaxHLCSeedsClockAcrossRestart`** — open a DB with a fake wall at T+1 h,
create 3 items, close. Reopen with a fake wall at **T**. Create a new item. Its
`updated_at` is **strictly greater** than every previously stored `updated_at`
(string compare). The stepped-back-server-clock case.

**B32 `TestNodeIDPersistsAcrossOpen`** — open, read `meta['node_id']`, close,
reopen: identical, 16 hex chars, and the two `Clock`s report the same node.

**B33 `TestStoreStampsHLCNotRFC3339`** — after any `Create`, `ParseHLC(UpdatedAt)`
succeeds, `CreatedAt == UpdatedAt`, and the value does **not** parse as
RFC3339Nano.

**B34 `TestCompletedAtIsHLC`** — mark an item done; `ParseHLC(*CompletedAt)`
succeeds and its `.Time()` is within a second of the fake wall.

**B35 (requirement, not a new test)** — every M1 store test must stay green under
the new clock: the global `server_seq` interleave across all four tables, the
three soft-delete cascades, and the raw-SQL tombstone-durability assertions.

---

### C. api — `internal/api/sync_test.go` (`httptest`, real handler + temp store)

**C1 `TestSyncRequiresAuth`** — `GET /api/sync?since=0` and `POST /api/sync`, each
with (a) no `Authorization` header, (b) `Bearer garbage`, (c) a revoked token → all
six return 401 with `{"error": …}`.

**C2 `TestGetSyncShape`** — seed one of each kind via REST; `GET /api/sync?since=0`
→ 200 with `changes` (array of `{kind,row}`), numeric `cursor`, boolean
`has_more`, boolean `reset`, and a 34-character `server_hlc`. Every row object
contains `deleted_at` **as an explicit key** (JSON `null` when live) and
`server_seq`.

**C3 `TestGetSyncItemRowIsNotTheRESTDTO`** — the sync item row has **no** `contexts`
key and **does** have `deleted_at`. Guards against reusing `itemDTO`, which would
silently drop every tombstone.

**C4 `TestGetSyncPaging`** — 12 items. `?since=0&limit=5` → 5 changes,
`has_more true`; follow the cursor twice → 5, then 2 with `has_more false`. Ids
across pages are distinct and cover all 12.

**C5 `TestGetSyncSinceDefaults`** — `GET /api/sync` with no `since` behaves exactly
as `since=0`.

**C6 `TestGetSyncBadParams`** — `?since=abc` → 400; `?since=-1` → 400;
`?limit=abc` → 400.

**C7 `TestGetSyncCursorAheadTriggersReset`** — pull to cursor N, then request
`?since=N+1000` → 200 with `reset: true`, `cursor: 0`, `changes: []`,
`has_more: true`.

**C8 `TestPostSyncAppliesMixedBatch`** — one POST containing a new project, a new
item in it, a new context and a new link, **in dependency-violating order**. → 200,
`applied` has 4 entries with fresh ascending `server_seq`, `rejected` empty; a
subsequent `GET /api/items` shows the item with the context attached.

**C9 `TestPostSyncReturnsAuthoritativeAndRejected`** — seed item X via REST (server
HLC S). POST a version of X with a lower HLC. → `applied: []`; `rejected` has
`{kind:"item", id:X, reason:"stale", row:{…}}` where `row.updated_at == S` and
`row.title` is the server's title.

**C10 `TestPostSyncIdempotent`** — POST a 4-row batch twice. First: 4 applied.
Second: 0 applied, 4 `duplicate`, and `GET /api/sync?since=<cursor after the first
POST>` returns **zero** changes — nothing was re-broadcast.

**C11 `TestPostSyncEmptyBatch`** — `{"changes":[]}` → 200 with both arrays as `[]`,
not `null`.

**C12 `TestPostSyncMalformedBody`** — non-JSON → 400; `{"changes":"x"}` → 400; a
change with `kind:"widget"` → **200** with that entry rejected `"invalid"` (an
unknown kind must not fail the whole request).

**C13 `TestPostSyncBatchTooLarge`** — 1001 changes → 413 with the standard error
body; nothing applied; the counter unchanged.

**C14 `TestPostSyncRejectsClockDrift`** — POST a row with `updated_at` 24 h in the
future → 200, rejected `"clock_drift"`, store unchanged, and the response's
`server_hlc` is near the server's real time (the clock was not poisoned).

**C15 `TestSyncRowShapeRoundTrips`** — take a row verbatim out of a `GET /api/sync`
response and POST it back unmodified → rejected `"duplicate"`, **not**
`"invalid"`. Proves the GET and POST row shapes are identical.

**C16 `TestTouchTokenThrottled`** — issue 5 authenticated sync requests in
succession; assert `tokens.last_used_at` is unchanged between request 2 and
request 5 (at most one write in the window).

---

### D. sync convergence — `internal/api/sync_convergence_test.go` (two in-memory clients)

Rig: `fakeClient{name, clock *domain.Clock, wall *fakeWall, mirror map[key]row,
outbox map[key]string, cursor int64, h http.Handler, token string, online bool}`
with `Create / Edit / Delete / Push / Pull / Sync / GoOffline / GoOnline`. All
clients share one `httptest` handler over one temp-file store. `Push` and `Pull`
are no-ops while offline. The rig implements the same client rules as `web/`
(compare-and-clear, adopt-on-loss, never re-stamp).

**D1 `TestConvergeConcurrentEditsSameItem`** *(mandatory)* — A and B synced, both
hold item X. Both offline. A sets title `"A-title"` at HLC `a`; B sets
`"B-title"` at HLC `b` with `b > a`. Both reconnect, **A syncs first, then B, then
A again**. Assert the server, A and B all hold `"B-title"` with `updated_at == b`;
both outboxes empty; A's mirror row equals B's equals the server's field-for-field.
**Then repeat the entire scenario with B syncing first** and assert the identical
final state — reconnection order must not change the outcome.

**D2 `TestConvergeTieBrokenByNodeID`** — as D1 but A and B stamp at the same pinned
physical ms with the same logical counter. Assert the winner is the client with
the lexically greater node id, on all three parties, and that it is the same
winner regardless of push order.

**D3 `TestConvergeDeleteBeatsEdit`** *(mandatory)* — A and B synced on item X, both
offline. B edits X's title at HLC `b`; A deletes X at HLC `a` with `a > b`. Both
reconnect (test **both orders**). Assert: the server row for X has `deleted_at`
non-null; A's mirror has X with `live = 0`; **B's mirror has X tombstoned** (B's
edit lost and B adopted the tombstone); `GET /api/items` does not list X; **B's
outbox is empty** (B did not keep retrying its lost edit).

**D4 `TestConvergeEditBeatsDelete`** — the converse: A deletes at `a`, B edits at
`b` with `b > a`. Assert X is **live** on the server and on both clients with B's
title and `deleted_at` null everywhere. Guards the "tombstones are sticky"
mis-implementation.

**D5 `TestNoLostTombstone`** *(mandatory)* — two variants.
(a) A creates X and syncs; B syncs and holds X; A deletes X and syncs; B — offline
throughout, having made **no** edits — comes online and syncs. Assert B's mirror
holds X with `deleted_at` set.
(b) B made a **stale** edit to X while offline. B pushes, receives `stale` with the
authoritative tombstoned row, and adopts it. Assert B ends tombstoned with an
empty outbox.
In both variants, assert X is **never resurrected** by a subsequent A sync.

**D6 `TestFreshClientFullPull`** *(mandatory)* — A creates 3 projects, 10 items
(some in projects), 4 contexts, 6 links, then deletes 2 items and 1 context, and
syncs. A brand-new client C (empty mirror, `cursor 0`, its own node id) pulls.
Assert C's mirror contains **every** row A's does, **including the 3 tombstones**,
with identical `id`, `updated_at`, `deleted_at` and `server_seq`; C's live view
matches A's live view; C's cursor equals the server's max seq; **C's outbox is
empty** (a pull never enqueues).

**D7 `TestPushCrashBeforeClearingOutboxRePushes`** *(mandatory)* — A creates 5 items
offline and pushes. The server applies the batch; the rig then **discards the
response** and leaves the outbox untouched (simulated crash). A "restarts"
(client state rebuilt from its mirror + outbox) and pushes the identical batch
again. Assert: the server holds exactly 5 items (no duplicates, no new ids); each
row's `server_seq` is **identical to after the first push** (nothing
re-broadcast); the second response is 5 × `duplicate`; A's outbox is empty
afterwards; a third client pulling from cursor 0 sees exactly 5 items.

**D8 `TestPushCrashBeforeServerCommit`** — the crash happens *before* the server
commits (transport error injected before the request is sent). Assert the server
holds zero rows, A's outbox still has all 5 entries, and the next push applies all
5 exactly once.

**D9 `TestConvergeClockSkewFiveMinutes`** *(mandatory)* — B's fake wall is +5
minutes vs A's. Sequence: A creates X and syncs → B pulls (B's clock absorbs A's
HLC) → B edits X and syncs → A pulls (A's clock jumps +5 min) → A edits X and
syncs → B pulls. Assert the final title is A's; the final `updated_at` is strictly
greater than B's edit HLC **despite A's wall clock being 5 minutes behind**; A, B
and the server agree. Additionally assert the causal chain
`hlc(A-create) < hlc(B-edit) < hlc(A-edit)`.

**D10 `TestSkewedClientDoesNotStarveTheOther`** — B is +5 min; A and B alternate 10
edits each, syncing between every edit. Assert every edit's HLC is strictly
greater than the previous one, both converge after each round, and **A's
later-in-real-time edits do win over B's earlier ones** — a fast clock must not
permanently outrank the other device.

**D11 `TestConvergeInterleavedCreatesAndDeletes`** — both offline: A creates a1, a2
and deletes a pre-existing shared item S; B creates b1 and edits S. Reconnect in
**both orders**. Assert both clients end with a1, a2, b1 live plus S resolved
identically by HLC, and neither outbox is non-empty.

**D12 `TestConvergeDuplicateContextNameOffline`** — both offline, both create a
context named `"@errands"` with different ids and each links it to one of their
own items. Both sync. Assert exactly one live `"@errands"` on the server (the
lower id), the other id present as a tombstone, **both items resolve to the
surviving context**, and after both clients pull they agree on all of it.

**D13 `TestConvergeSameLinkPairOffline`** — both offline, both link the same
`(item, context)` pair with different row ids. Both sync. Assert exactly one live
link row, the other tombstoned, and the context appears exactly once on the item
for both clients.

**D14 `TestConvergeThreeWay`** — a third client C joins mid-history, pulls, edits,
and syncs. Assert all three converge. Cheap insurance that nothing assumes exactly
two nodes.

**D15 `TestConvergeCursorNeverSkips`** — A pushes a batch while B is mid-pull (B has
fetched page 1 of 3 with `limit 2`). B finishes paging, then pulls once more.
Assert B ends holding every row the server has and B's cursor only ever increased.

**D16 `TestSyncNeverResurrectsViaCascade`** — A tombstones an item (and, locally,
its links) and syncs. B, offline, holds a live link on that item and edits
nothing. B pulls. Assert B's link row is tombstoned and B pushes **no** live
version back; A pulls again and its item is still tombstoned. Guards the
`Apply`-must-not-cascade rule from the client side.

---

### E. frontend — `web/`, vitest + jsdom + fake-indexeddb

**E1 `hlc.test.ts / matches the Go encoding`** — the five golden vectors, verbatim.
`toString()` is byte-identical to the Go output; `parseHLC` round-trips; length is
34.

**E2 `hlc.test.ts / clock rules`** — the TS equivalents of A6, A7, A8, A11, A13 and
A16.

**E3 `hlc.test.ts / reseeds from meta`** — advance the clock, persist, then reload
with a wall clock set **earlier**. Assert the next `now()` is strictly greater than
the last persisted value.

**E4 `mutate.test.ts / enqueues in the same transaction`** *(mandatory)* —
`mutate('item', row)` produces the mirror row **and** exactly one outbox entry
whose `updated_at` equals the mirror row's. Then force the transaction to abort
(throw inside a hooked `outbox.put`) and assert **neither** the mirror row nor the
outbox entry exists — proving one transaction, not two.

**E5 `mutate.test.ts / coalesces repeated edits`** — edit the same item 3 times;
exactly one outbox entry for `[item,id]`, its `updated_at` equal to the latest
mirror `updated_at`.

**E6 `mutate.test.ts / delete tombstones links in the same transaction`** — an item
with 2 live links; `deleteItem(id)`. Assert the item and both link rows have
`deleted_at` set and `live = 0`, and there are exactly 3 outbox entries, all
committed together.

**E7 `mutate.test.ts / stamps a strictly increasing HLC`** — 50 rapid mutations
produce 50 distinct, strictly increasing `updated_at` values.

**E8 `loop.test.ts / push then pull then clear`** *(mandatory)* — stub `fetch`;
seed 2 outbox entries; run `syncOnce()`. Assert the call order is exactly
`POST /api/sync` then `GET /api/sync?since=0`; the POST body carries both rows in
the full sync shape; after an all-applied response the outbox is empty and the
mirror rows carry the server's `server_seq`.

**E9 `loop.test.ts / pull does not clobber a newer local edit`** *(mandatory)* —
three cases against a mirror row at HLC `h2` with an outbox entry:
(a) pull returns `h1 < h2` → mirror unchanged, **outbox entry retained**;
(b) pull returns `h3 > h2` → mirror adopts `h3` and the **outbox entry is
deleted** (the local edit lost and must not be re-pushed);
(c) pull returns `h2` → mirror unchanged, outbox entry deleted.

**E10 `loop.test.ts / pull never enqueues`** — empty outbox, pull 10 rows, assert
`outbox.count() === 0`.

**E11 `loop.test.ts / cursor and rows advance in one transaction`** — make the page
apply throw on the 5th of 10 rows. Assert the mirror gained **zero** rows and
`meta.cursor` is unchanged.

**E12 `loop.test.ts / follows has_more`** — two stubbed pages; both requested with
the correct `since`; all rows land; `meta.cursor` ends at page 2's cursor.

**E13 `loop.test.ts / handles reset`** — GET returns `{reset:true, cursor:0}`;
assert `meta.cursor` becomes 0 and a full re-pull is issued.

**E14 `loop.test.ts / stale rejection adopts and clears`** — POST responds
`rejected:[{reason:"stale", row:<server version>}]`. Assert the mirror holds the
server version and the outbox entry is gone. Assert the local row is **not**
re-stamped with a fresh HLC.

**E15 `loop.test.ts / missing_parent keeps the entry`** — POST responds
`rejected:[{reason:"missing_parent"}]`. Assert the entry survives with
`attempts === 1` and is retried on the next cycle.

**E16 `loop.test.ts / clock_drift blocks pushes only`** — POST responds
`rejected:[{reason:"clock_drift"}]`. Assert `meta.sync_state === 'clock_blocked'`,
the outbox entry survives, and a subsequent `syncOnce()` issues the **GET but not
the POST**.

**E17 `loop.test.ts / 401 stops the loop and preserves the outbox`** — assert
`meta.auth_state === 'signed_out'`, the outbox is byte-identical, and no further
requests are issued until a new token is set.

**E18 `loop.test.ts / offline is a no-op`** — `navigator.onLine = false`;
`syncOnce()` returns `skipped`, issues **zero** fetches, leaves the outbox
untouched.

**E19 `loop.test.ts / single-flight`** — fire `syncOnce()` three times
concurrently; assert exactly one POST and one GET are issued.

**E20 `loop.test.ts / backoff on 5xx`** — with fake timers, two consecutive 500s
retry at ~2 s and ~4 s; a success resets the delay to the base.

**E21 `persist.test.ts / requested once on first load`** *(mandatory)* — stub
`navigator.storage.persist` → `true`; run bootstrap. Assert `persist()` was called
exactly once and `meta.persist_granted === true`. Run bootstrap again and assert
`persist()` is **not** called a second time.

**E22 `persist.test.ts / denial does not block`** — `persist()` → `false`.
`meta.persist_granted === false`, the app still initialises, and a following
`mutate()` succeeds.

**E23 `persist.test.ts / missing Storage API`** — `navigator.storage` undefined →
no throw, `meta.persist_granted === null`.

**E24 `app.test.tsx / capture never awaits the network`** — render `<App>` with
`fetch` stubbed to a never-resolving promise; type a title and submit. Assert the
Dexie item exists and the input is cleared **before** any fetch settles.

---

### F. manual — recorded in DOX Verification, not automated

**F1** Two browser profiles against `make run`: capture in profile 1 with DevTools
offline, go online, confirm the item appears in profile 2 within one sync interval.

**F2** `npm run build`, commit `web/dist`, then confirm `go build ./...` succeeds
in a clean checkout with **no node toolchain present**.

**F3** Kill the server mid-sync; confirm the client keeps accepting captures, the
outbox grows, and everything lands after a restart with no duplicates.

Lighthouse, `share_target`, and the on-device 500 ms capture budget are **M3**
verification, not M2.
