# internal/gtd/api

## Purpose
The HTTP surface for `gtdd`: JSON endpoints under `/api` and the embedded PWA
served at `/`. Handlers are thin adapters — parse, authorise, call into
domain/store, serialise. Every GTD rule they enforce comes from `../domain`;
every row they touch comes from `../store`.

## Ownership
- `api.go` — `Handler(Config) http.Handler`: builds the router, owns `/healthz`
  and the `/api/` catch-all, and holds the JSON/error writers
  (`writeJSON`, `writeError`, `writeDomainError`, `decodeJSON`).
- The PWA at `/` is served by `webstatic.New(cfg.WebFS)` from
  `../../platform/webstatic` (moved there unchanged in M29, so Strata serves
  its PWA the same way); this package mounts it and keeps the end-to-end tests
  in `static_test.go`.
- `Config` — the dependency struct (`*store.DB`, `*auth.Store`,
  `*auth.Limiter`, `fs.FS` for the PWA, build commit).
- Auth is **mounted, not implemented, here** (M28): `Handler` builds
  `authhttp.New(cfg.Auth, cfg.Limiter)`, calls `Mount(mux)` for the five
  `/api/auth/*` routes, and wraps every gtd route in `authH.RequireAuth`. The
  handlers, the middleware and `ClientIP` live in `../../platform/authhttp`.
- `items.go`, `projects.go`, `contexts.go` — the entity handlers.
- `render.go` — the REST wire DTOs (`itemDTO`, `projectDTO`, `contextDTO`,
  `contextRef`) and the domain-to-DTO mapping.
- `sync.go` — `GET`/`POST /api/sync`, the five sync-row DTOs (distinct from the
  REST ones — see below), the `{kind,row}` envelope, and the `maxSyncBatch`
  cap. The fifth, `syncProjectTemplateRow` (M23), has **no REST twin**:
  templates are written only through sync.
- Not owned: business rules (`../domain`), persistence (`../store`), the
  credential primitives (`../../platform/auth`), process lifecycle (`../../../cmd/gtdd`).

## Local Contracts

### Routing and shape
- Router is stdlib `http.ServeMux` with method+pattern routes (Go 1.22+). No
  third-party router.
- JSON responses go through `writeJSON`; always set `Content-Type` before
  `WriteHeader`.
- **Every error body is `{"error": "<message>"}`** — one shape, no exceptions,
  so the client has a single parse path.
- Status codes:
  - 400 — malformed JSON, a field of the wrong JSON type, or a required field
    absent from the body (`title`, `name`).
  - 401 — missing, malformed, unknown, or revoked bearer token; bad login
    credentials.
  - 404 — unknown or tombstoned entity (`domain.ErrNotFound`).
  - 422 — semantically invalid input: `domain.ErrValidation` (blank or
    over-length text, duplicate context name), an unrecognised status value, or
    a rejected status transition.
  - 413 — a `POST /api/sync` batch over `maxSyncBatch` (1000) changes; nothing
    is applied.
  - 429 — login rate-limited, always with a `Retry-After` header in seconds.
  - 500 — anything else; the message is always the opaque `"internal error"`.
  - Successful deletes, unlinks, logout, and revokes return 204 with no body.
- **Unknown `/api` paths never fall through to the SPA shell.** A `GET`/`POST`/
  `PUT`/`PATCH`/`DELETE` catch-all on `/api/` returns
  `404 {"error":"not found"}`. It is registered **per method**: a bare `/api/`
  pattern panics at registration against `GET /` under the Go 1.22 ServeMux
  precedence rules ("GET / matches fewer methods than /api/, but has a more
  general path pattern"). The real routes still win by specificity, so
  `GET /api/items` reaches its handler.
  - Consequence: an **unregistered method on a known `/api` path** (e.g.
    `PUT /api/items`) now returns that 404 JSON rather than ServeMux's bare 405.
    Deliberate — one error shape for every `/api` response.
  - Residual: a method outside those five (in practice only `OPTIONS`) still
    gets ServeMux's plain-text 405 with an `Allow` header. Nothing in this
    system sends one — the client is same-origin with no CORS preflight — so it
    is left alone rather than papered over.
- `writeDomainError` is the single mapper from a `domain` sentinel to a status
  code. New sentinels get a case there, not an ad-hoc `writeError` at a call
  site.
- List endpoints return `[]`, never `null`, for an empty result.
- The **REST** DTOs deliberately **omit `deleted_at`**: a tombstoned row is a
  404 over REST. `server_seq` **is** exposed on every REST entity DTO.
- The **sync** DTOs (`sync.go`) are a separate set and carry `deleted_at` as an
  explicit key (`null` when live) — a tombstone *is* the payload there. The sync
  item row has **no** `contexts` field (links are their own feed entity).
  Reusing `itemDTO` for the sync feed would silently drop every tombstone;
  there is a test (`TestGetSyncItemRowIsNotTheRESTDTO`) guarding exactly that.
  GET and POST use the identical row shape, so a row from a GET response POSTs
  back cleanly as `duplicate`.
- Both DTO sets carry the M4 fields: item rows add `delegated_to` (string),
  `sort_key` (number) and `source_item_id`; project rows add `source_item_id`.
  **`source_item_id` is always an explicit key, `null` when unset** — never
  omitted — so the client never has to distinguish absent from null. There is
  no `energy` or `time_minutes` field on either set and none is wanted.
- Both DTO sets also carry **five** scheduling fields on **item rows only**:
  `defer_date`, `rrule`, `series_id`, `occurrence_date` (each a `*string`) and
  `occurrence_minutes` (a `*int` — the occurrence's **length** in whole minutes,
  `0 < n < 1440`, never an end datetime), every one
  **always an explicit key, `null` when unset**. Project rows carry none of
  them. There is **no `due_date` key at all** — absent, not `null`
  (`TestSyncItemRowHasNoDueDateKey`, `TestRestItemDTOHasNoDueDateKey`) —
  **no `occurrence_end` key** (the storage shape M17 rejected; a stale or foreign
  client sending one is accepted and dropped like any unknown key,
  `TestSyncIgnoresAnUnknownKeyStill`) — and
  **no `recurrence_mode` field**: the mode is the `rrule` string's first token
  (`FREQ=` / `AFTER=`), and a separate field would duplicate it with no rule for
  resolving a disagreement.
- Item rows on both DTO sets also carry M38's pin marker: **`pin_at`** (a
  `*string`, the HLC of the item's last pin or unpin, **always an explicit
  key, `null` when unset**) and **`pinned`** (a bool, which it was).
  **REST takes only `pinned`**: `POST /api/items` and `PATCH` accept
  `pinned` (a bool; anything else is **400**) and the store stamps
  `pin_at` from the server clock (the row's `updated_at` HLC). A client
  `pin_at` is **rejected with 422** on create and patch, because a fast
  client clock would win the register merge (greater `pin_at` wins, see
  ../store) for minutes; an explicit `null` is ignored, since it is what an
  unpinned DTO renders. A server stamp is newer than every stored marker,
  so a REST pin or unpin always takes effect, and a later device marker
  beats it. Sync keeps the client HLC: a pair that is not (null, false) or
  (canonical HLC, either) is a per-row `invalid` (`store.ValidatePin`), and
  so is a `pin_at` more than the HLC max drift ahead of the server clock
  while `updated_at` is in range (a row ahead as a whole is `clock_drift`).
  The server enforces no "one pin" or Next-membership rule; the client
  does, at read time. `pin_test.go` covers the sync round trip (pin, then
  a later unpin), the register merge (a winning row with an older or
  missing marker keeps the stored one; a stale row's newer marker lands),
  the malformed-pair and ahead-of-clock rejections, the REST server stamp,
  and a REST pin beating an earlier device marker and losing to a later
  device unpin.
- **`occurrence_minutes` is the only numeric scheduling field, and it has
  `sort_key`'s failure mode.** An *out-of-range* integer decodes fine and is a
  **422** on REST / a per-row `invalid` on sync. A **non-integer** (`"90"`,
  `90.5`, `1e400`) fails the decode: **400** on REST — one request, harmless —
  and, on sync, **400 for the whole batch**, which the client's loop does not
  handle, so the entire outbox wedges. Same mechanism as `sort_key`, same
  mitigation: the client is the only producer and guards before pushing. See
  `../store/DOX.md`. `bindIntField` is the REST-side decoder, mirroring
  `bindStringField`'s 400-on-type-mismatch contract.
- **No milestone through M17 has added a route, a status code or an error
  shape.** There are exactly **two** wire-format changes since M5, and both are
  one field: M10 **removed** `due_date` from both DTO sets, and M17 **added**
  `occurrence_minutes` to both. The clarify, engage, project, date/recurrence, one-off,
  action-kind, safe-completion/undo and row-edit screens are entirely
  client-side Dexie reads over the mirror; the offline client reaches this data
  through `/api/sync` only. M11, M12 and M13 changed no production Go at all —
  only the test blocks described under Verification.
  `GET /api/items` gained no query parameter — an unknown one (`?energy=`,
  `?due_before=`, `?overdue=`, `?mode=`, `?minutes=`, `?ends_before=`) is
  ignored, as ever, not an error.
- **Un-delete needed no server change, and is now depended upon.** An undo is an
  ordinary forward write at a **fresh, strictly greater** HLC — the client never
  rewinds one — so it arrives here as one changed row per affected id with one
  new `server_seq` each. `store.Apply` copies `deleted_at` verbatim on both the
  insert and the update path and `upsert` is a pure lexical LWW compare, so a
  row arriving live at a higher HLC resurrects; an id the server has never seen
  arriving already-tombstoned is a plain insert; and `checkParents` accepts a
  **tombstoned** parent, so a restored `item_context` for a tombstoned item
  applies rather than being rejected `missing_parent`. No new kind, no new
  column, no new page shape — `server_seq` cursoring and restore recovery are
  untouched. This behaviour was incidental before M8 and is load-bearing after
  it; the M8 block in `sync_convergence_test.go` pins it.
- **`status='waiting_for'` or `'someday'` together with a `project_id` needed no
  server change and never did.** `store.Apply` copies a client item row verbatim
  and shape-validates only (`ValidateItem`, `ValidateItemDetail`,
  `ValidateItemDates`, `Status.Valid()`); there is no cross-field check and no
  `CHECK` constraint tying `status` to `project_id`. A delegated row is one
  changed row with one new `server_seq` — no new kind, no new column, no new page
  shape, so `server_seq` cursoring and restore recovery are untouched.
  `TestSyncAcceptsWaitingForWithAProjectId` and `TestSyncAcceptsSomedayWithAProjectId`
  pin it so nobody "adds support" for something that already works.
- **This layer is mode-agnostic and mints nothing.** It validates the shape of
  four strings and hands them to `../store`. No recurrence is expanded server
  side, ever, and a one-off is just an `occurrence_date` with a `null` `rrule` —
  `TestSyncAcceptsAOneOffOccurrenceWithNoRule` pins that it round-trips and
  POSTs back as `duplicate`.

### Auth
- Everything under `/api` except `POST /api/auth/login` is wrapped in
  `authhttp.RequireAuth` — `GET`/`POST /api/sync` included, no exception
  (`TestGtdRoutesStillRequireAuth` reads `api.go` and checks every wrapped
  route answers 401 without a token). `/healthz` and
  the static file server are unauthenticated.
- `RequireAuth` reads `Authorization: Bearer <token>`, looks up
  `auth.HashToken(plaintext)`, refreshes `last_used_at` (throttled to once per
  5 min per token, in `../../platform/auth`), and stashes the token id in the request
  context (`authhttp.TokenID(ctx)`). A revoked token is indistinguishable from an unknown
  one — both 401. The throttle matters because the sync loop calls an
  authenticated endpoint on a timer.
- **Client IP comes from `CF-Connecting-IP` first**, falling back to
  `RemoteAddr`. Behind a tunnel every request otherwise appears to come from one
  address and per-IP rate limiting silently does nothing. Do not "simplify" this
  to `RemoteAddr`.
- Login records a failure against **both** the `user:` and `ip:` limiter keys and
  clears both on success. A locked key returns 429 **before** the password is
  checked, so a lockout survives a subsequent correct password — that is the
  point, not a bug.
- The login response is the only place a token plaintext is ever emitted.

### Entity handling
- `PATCH` decodes into `map[string]json.RawMessage` so "absent" is
  distinguishable from "explicit null". `"project_id": null` clears the link;
  omitting the key leaves it untouched. The same convention covers
  `defer_date` / `rrule` / `occurrence_date` / `occurrence_minutes` — the third
  since M10 (`ItemPatch.ClearOccurrenceDate`) and the fourth since M17
  (`ClearOccurrenceMinutes`), because the client can set both and REST must be
  able to un-set what the client can set. `series_id` alone
  has no clear path, so an explicit null on it is ignored.
- **The date fields are validated against the POST-PATCH combination, not the
  incoming keys alone.** `patchItem` resolves each field's effective value
  (clear wins, then an explicit set, then the current row) and calls
  `domain.ValidateItemDates` on the result, so `PATCH {"rrule": "…"}` against an
  item with no anchor is a 422 rather than a stored row that can never mint —
  and so is `PATCH {"occurrence_date": null}` on a row that still has a rule.
  `datePatchTouched`'s key list is exactly those **five** names; a retired key in
  it is a dead branch.
  A malformed date, a bare-date `occurrence_date`, a non-canonical or **mixed**
  rule, a rule without an anchor, and an out-of-range `occurrence_minutes` are
  all **422**, never 400 and never 500.
  - **`occurrence_date` and `occurrence_minutes` are independent here, on
    purpose.** Clearing the date does **not** clear the length, and a length on a
    dateless row is a plain **200**, not a 422 — the orphan is inert, per the rule
    in `../domain/DOX.md`. The *client* always clears both together; REST is
    deliberately the looser of the two, which is the safe direction.
- A status change is validated with `domain.CanTransitionTo` **before** reaching
  the store; the store enforces no transition rules.
- Text fields are `strings.TrimSpace`d before validation and before storage.
  - **One case is deliberately left open: a title or name whose only content is
    `U+0000` is a 500 here.** `TrimSpace` does not remove a NUL, so the value
    survives validation as one rune, and SQLite's `length()` — which truncates
    TEXT at the first NUL — sees 0 and the
    `length(col) BETWEEN 1 AND 500` CHECK fires. The sync path closes this with
    `storableText` (`../store/DOX.md`); REST does not, and does not need to: one
    hand-crafted request fails, **nothing is wedged**, and no client can reach
    it — the PWA writes only through `/api/sync` and strips NUL before it
    stores. Fix it only if a REST client ever exists.
- A `project_id` that does not resolve to a live project returns
  **422 `{"error":"unknown project_id"}`** rather than letting an FK violation
  surface as a 500 — the request is the caller's mistake, and the status should
  say so. The check is a separate `projects.Get` outside the write transaction,
  so a project deleted between check and write could still produce an FK error;
  with the store's single writer connection that is currently unreachable, and
  it is not worth a fix until it is.

### Sync endpoints (`sync.go`)
- **`GET /api/sync?since=<int>&limit=<int>`** → `{changes:[{kind,row}], cursor,
  has_more, reset, server_hlc}`. `since` defaults 0; non-numeric or negative →
  400. `limit` defaults 500, clamps 1000. `changes` is ascending `server_seq`,
  `[]` never `null`. `cursor` is the highest seq emitted (not the counter).
  `reset` is `since > 0 && since > store MaxSeq` — the client's cursor is ahead
  of the server (restored-from-backup), so it should drop to 0 and re-pull.
  `server_hlc` feeds the client's `clock.Update`.
- **`POST /api/sync`** `{changes:[{kind,row}]}` → `{applied:[…], rejected:[{kind,
  id,reason,row}], server_hlc}`. Both arrays `[]` never `null`. `reason` is one
  of `stale` / `duplicate` (adopt the returned authoritative row, clear the
  outbox entry), `invalid` (client bug — log, keep), `missing_parent` (keep,
  retry next cycle), `clock_drift` (stop pushing, warn the user). No cursor in
  the response — advancing from a push would skip rows another device wrote
  interleaved with the batch; re-downloading your own writes once is cheap.
- Unknown `kind` → 200 with that entry `invalid` (forward-compat for M5), not a
  400 for the whole request.
- **`project_template.actions` is a real JSON array on the wire, carried as
  `json.RawMessage` (M23).** It is never decoded into a struct here: the store
  parses it per row in `validateChange`, so a malformed list (an object, a
  number title, a bad context id) is that row's `invalid` and the batch still
  returns 200. Decoding it here would make one bad element a 400 for the
  whole batch, which is the wedge described next. An absent or `null` key is
  stored as `[]`. On the way out, a stored value that is somehow not valid
  JSON is emitted as `[]` rather than failing the whole response.
  `templates_test.go` pins all three.
- **A row whose JSON cannot be decoded is a 400 for the WHOLE batch**, not a
  per-row `invalid` — including a non-finite `sort_key`. JSON has no `NaN` or
  `Infinity` literal, and Go's decoder rejects an out-of-range float literal
  (`1e400`) outright, so `json.Unmarshal` fails before any per-row path runs.
  This matters because 400 is **not** one of the statuses the client's sync loop
  handles: it falls into the catch-all retry branch, so the outbox is never
  cleared and **the entire outbox wedges behind that one row**, not just the bad
  row. That is tolerable only because the web client is the sole producer and
  guards finiteness before pushing — `finiteKey()` and `renumberProject()` in
  `../../../web/gtd/src/db/mutate.ts`. **That guard is load-bearing; do not simplify it
  away.** (A JS client cannot normally reach this: `JSON.stringify` emits `null`
  for `NaN`/`Infinity`, which decodes to `0.0`. Reaching the 400 takes a
  hand-crafted body.) Per-row rejection of a non-finite `sort_key` that *does*
  decode is covered in `../store` by `validateChange`.
- **A 500 out of `store.Apply` has the same blast radius as that 400** — `Apply`
  runs the whole batch in one transaction, so a real constraint failure rolls
  every row back and the client's 5xx backoff retries the same doomed batch
  forever. That is why `validateChange` must stay a genuine **superset** of
  every table CHECK; the invariant and its executable test live in
  `../store/DOX.md`. Never let this layer "handle" a constraint failure — the
  fix belongs in the gate, not in the error mapping.
- **Unknown keys on a row are accepted and dropped, never rejected** — on both
  decoders (sync and REST), because neither sets `DisallowUnknownFields`. A
  stale client sending `energy`/`time_minutes`, or since M10 `due_date`
  (including on a row its old `mintOps` just minted), is applied normally and
  nothing is stored (`TestSyncIgnoresADueDateFromAStaleClient`,
  `TestRestIgnoresADueDateOnCreateAndPatch`). **Do not add
  `DisallowUnknownFields` to "tighten" this.** A rejection is `invalid`, which
  never clears that row's outbox entry, and because `validateChange` runs before
  `deleted_at` is read, the row also becomes **undeletable**; a 400 is worse
  still, since the loop has no 400 branch and the whole outbox wedges.
  - The other direction is accept-and-drop too, with one visible defect,
    accepted: a pre-M10 client pulling a post-M10 row gets no `due_date` key,
    its `toMirrorRow` spreads `undefined` into the mirror, and its badge guard
    (`!== null`) renders a gray **`Due undefined`** chip until that device is
    running the new build. Cosmetic, confined to the user's own devices, gone
    after the relaunch the runbook asks for. `due_date` was deliberately **not**
    kept on the wire as an always-null key "for one release": one binary ships
    one `dist/`, so a genuine two-phase deploy is not available, and a
    deprecated key with no removal date outlives its milestone.
- Handlers stay thin: parse the envelope, hand `[]store.Change` to
  `store.Changes` / `store.Apply`, map the result back. All conflict logic is in
  `../store`.

### Static PWA serving (`../../platform/webstatic`)
Everything that is not `/healthz` and not `/api` is served by `webstatic.New`
from the embedded `web/gtd/dist` tree. `mime.AddExtensionType(".webmanifest",
"application/manifest+json")` runs in `init()` — it is not in Go's built-in
table, and without it Lighthouse flags the manifest.

- **Two cache rules only**, so there is no allowlist to go stale:
  - `assets/*` (Vite fingerprints those filenames) →
    `public, max-age=31536000, immutable`.
  - **everything else** → `no-cache`. That is *revalidate*, not *do not store*,
    and it covers `index.html`, `sw.js`, `manifest.webmanifest`,
    `workbox-<hash>.js` and the icons in one rule. A stale `sw.js` pins itself
    on every client and is painful to dislodge; this is the origin layer of the
    three that prevent it (see `docs/operations.md` and `../../../web/gtd/DOX.md`).
- **Per-build ETags.** `webstatic.New` walks the FS once at construction,
  hashing every file (sha256, first 16 bytes, base64url, RFC-quoted), and caches
  `index.html` plus its ETag. `http.ServeContent` then answers `If-None-Match`
  with a 304, so a `no-cache` revalidation costs one conditional request.
- **SPA fallback:** an unknown path with **no file extension** (`/capture`,
  `/share`, any deep link) serves `index.html` with **200** and `no-cache`.
- **A missing file *with* an extension is a hard 404.** Serving the shell for a
  missing `.js` produces `Unexpected token '<'` and can get the shell precached
  under an asset URL. This distinction is the whole point of the branch.
- **No directory listings** — a directory is treated as not found (which then
  falls to the shell). `http.FileServerFS`, which this replaced, listed
  `/assets/`.
- Path traversal: `path.Clean` then `fs.ValidPath`; anything else is a 404.
- A **nil `WebFS`** yields a handler that 404s everything rather than panicking,
  which keeps `Handler(Config) http.Handler` signature-stable and the M0 test
  rig alive.
- The service worker's own `navigateFallback` covers the same routes offline.
  Both layers are required: the SW handles an installed offline client, this
  handles a first visit, a desktop browser, and a client mid-SW-update.

### Test rigs
- `newAPI(t)` (`api_domain_test.go`) is the real rig: a temp-file store, a
  seeded account, a live token. `api_test.go`'s `TestHealthz` /
  `TestServesEmbeddedIndex` now run on it (the old nil-`Auth`/`Limiter` build is
  gone), and `TestM0RigServesAnAuthenticatedRoute` pins that an authenticated
  route there reaches the store instead of nil-dereferencing.
- `newTestServer(t)` still exists, **only** for `static_test.go` and
  `embed_test.go` — it builds `Handler` with a real store but nil `Auth`, so it
  may hit only unauthenticated routes (`/`, `/healthz`, `/sw.js`, and the `/api`
  401 that `RequireAuth` returns before touching the store). A comment on it
  says so.

## Verification
- `go test ./internal/gtd/api/` — spins the real handler with a temp-file store and
  a seeded account via `httptest`; the rig logs in and holds a real token.
- Auth coverage must keep asserting: missing/garbage token 401, revoked token
  401, revoke-all invalidates every device, and per-user and per-IP lockout each
  returning 429 to a request carrying the **correct** password.
- `clarify_test.go` guards the M4 wire surface: the sync item row carries the
  three new fields and **no** `energy`/`time_minutes`; `source_item_id` is a
  present `null` on both the sync row and the REST DTO; a GET row POSTs back as
  `duplicate`; an over-long `delegated_to` is 422 on both create and patch;
  `PATCH {"source_item_id": null}` clears while omitting the key does not;
  `GET /api/items` ignores unknown query parameters; and a row carrying stray
  `energy`/`time_minutes` keys applies cleanly with nothing stored.
- `clarify_convergence_test.go` runs the M4 multi-client cases on the same
  `fakeClient` rig as `sync_convergence_test.go`. The three that must never be
  weakened: two devices promoting **different** next actions offline converge
  with all parties computing the same leader **and no repair write** (asserted
  by snapshotting every `server_seq` across a quiescent round); a concurrent
  context delete and re-tag losing **no** link tombstone; and two devices
  decomposing the same inbox item keeping **all** spawned entities (client-minted
  UUIDv7s cannot collide — there is deliberately no server-side dedupe). Its
  `leaderOf(mirror, projectID)` helper is a **test-code twin** of
  `domain.LeadingNextAction` — same rule, but over raw `map[string]any` wire rows
  rather than `[]domain.Item` — and is shared by `sync_convergence_test.go`.
- `sync_convergence_test.go` carries the M7 action-kind cases on the same rig,
  using the test-only helpers `(*fakeClient).SetItemFields` (patch the mirror,
  stamp a fresh HLC, enqueue), `delegateFields`, `mirrorIsStalled` and
  `itemsLive`. The cases that must never be weakened: delegate versus complete on
  the same action converging to **one** row that is whole-row LWW (asserted in
  **both** HLC orders) with both devices computing the **same** leader and
  **no repair write** to the peer; two devices delegating the same row to
  different people converging to one `delegated_to` and one row; delegate-leader
  versus promote-another leaving **both** writes standing; a lost tombstone in
  both directions — `TestNoLostTombstoneWhenTheOtherDeviceDelegates` (higher HLC
  wins, no resurrection) and its mirror `…DelegateBeatsAnEarlierTombstone`, which
  proves a tombstone is ordered, not privileged; both
  devices agreeing on `IsStalled` after a delegate; and
  `TestConvergeRecurringProjectActionDelegatedWhileCompleted` — one device
  delegates the recurring leader while the other completes and mints — landing
  **exactly two** rows in the series, identical on both, with the same leader.
  `TestSyncAcceptsAnIllegalTransitionBecauseApplyDoesNotCheck` documents that the
  **client** is the only transition gate, which is why `mutate.ts` must throw.
  The same file carries the M8 un-delete block, added because the client's undo
  now leans on behaviour that used to be incidental. Its test-only helper
  `(*fakeClient).RestoreItem` is the inverse of `DeleteItem` and restores **only
  the item row** — a test restores each link explicitly, mirroring `undoDelete`
  restoring exactly the refs `deleteItem` returned. The cases that must never be
  weakened: `TestSyncResurrectsATombstonedItem` (live row at a higher HLC clears
  `deleted_at` and the feed says so), `TestSyncAcceptsAnInsertAsTombstone` (an
  unseen id pushed already-tombstoned is `applied`, not `invalid` — the coalesced
  mint-then-undo case), `TestSyncAcceptsARestoredLinkForATombstonedItem`
  (`checkParents` accepts a tombstoned parent), the lost-tombstone pair
  `TestConvergeUndoDeleteVersusReDelete` /
  `TestConvergeReDeleteBeatsAnEarlierUndoDelete` (asserted in **both** HLC
  orders, so a tombstone is ordered and not privileged), the completion pair
  `TestConvergeUndoCompleteVersusCompleteSameAction` /
  `…LosesToALaterCompletion` (both devices compute the same leader with **no
  repair write** to the peer), `TestConvergeUndoDeleteRestoresTheLinkSet` (a link
  the user tombstoned *before* the delete stays tombstoned), and
  `TestConvergeTwoDevicesCompleteARecurringTaskAndOneUndoes` — the mandatory
  case: exactly **three** rows in the series (source live, the undoer's mint
  tombstoned, the other device's mint live), identical on both mirrors.
- The M9 block in the same file pins the **validation contract as seen through
  the wire**, which is the only view the client has of it. The cases that must
  never be weakened: `TestSyncAcceptsATitleAtTheBoundary` and
  `TestSyncAcceptsFiveHundredAstralScalars` (the count is scalars, not bytes or
  UTF-16 units); `TestSyncRejectsANextLinePaddedTitleAtFiveHundredAsInvalid`
  versus `TestSyncAcceptsANextLinePaddedTitleBelowTheBoundary` — the second also
  asserts the feed returns the title **byte-identical to what was pushed**, so
  the server is pinned as *not* silently trimming on store;
  `TestSyncRejectsANextLineOnlyTitleAsInvalid` and
  `TestSyncAcceptsABomOnlyTitle` (the two-code-point trim divergence, from the
  server's side); `TestSyncRejectsAPlainTrailingSpaceTitleAtFiveHundred`,
  `TestSyncRejectsANulOnlyTitleAsInvalid` and
  `TestSyncRejectsATitleWhoseNulHidesItsLength` (the as-stored gate — all three
  were a **500** before it existed);
  `TestAnUnstorableRowDoesNotWedgeTheWholeBatch` (a bad row alongside good
  ones: the good rows are `applied`, the bad one is `rejected: invalid`, and the
  response is **200**); and the lost-tombstone
  pair `TestSyncRejectsATombstoneForAnInvalidRow` /
  `TestRepairingTheTitleUnblocksTheTombstone`, which pin both the defect and its
  only recovery.
- The M15 block (three cases at the end of `sync_convergence_test.go`) is
  **test-only** and pins that creating a task *outside the inbox* needs no
  server change, because an item's first status is not a transition (see
  `../domain/DOX.md`): `TestConvergeDirectlyCreatedTasksRoundTripAtEveryEngageStatus`
  (three rows created directly as `next_action`, `waiting_for` with a who, and
  `someday`, one carrying a context link — the server stores each with the
  status it was created at, `created_at == updated_at`, the link live, and **no
  rejection**); `TestConvergeTwoDevicesAddTheSameTitleOfflineKeepsBothRows`
  (distinct UUIDv7 ids, so both rows land and stay live — there is no dedupe by
  title and none is wanted); and
  `TestConvergeAddWithAContextAnotherDeviceJustDeleted` (A links a new task to
  `@home` while B deletes `@home` offline: the context is tombstoned, **A's link
  survives** because B's cascade never saw it, and the item is untouched — the
  documented dangling-link state, which M13's untagged rule already counts as
  untagged so the chip and the filter agree). All three assert
  `assertMirrorsAgree` and both outboxes empty.
- The M13 block (three cases at the end of `sync_convergence_test.go`) is
  **test-only** and pins that the Engage row menu's verbs need no server
  change, because they are ordinary whole-row writes:
  `TestConvergeParkARepeatWhileTheOtherDeviceCompletesIt` (a park racing a
  completion of the same recurring instance, **both HLC orders**: the later
  write wins the source row, the minted successor is a separate row neither
  write touches and stays live and `next_action` on both, no tombstone
  anywhere, and when the park wins the series legitimately holds **two** open
  instances — the state the amber ↻ marker already flags);
  `TestConvergeParkOnOneDeviceRetagOnTheOther` (different entities, so both
  survive — the M11 context-only-edit property, now reachable in one tap); and
  `TestConvergeUnparkAndDelegateTheSameTask` (same row, so whole-row LWW,
  asserted in both orders **including** that the loser's `delegated_to` goes
  with the losing row — recorded so nobody expects a field-level merge).
- The M11 block (the end of `sync_convergence_test.go`, plus three cases in
  `recurrence_convergence_test.go`) is **test-only** and pins what the client's
  `editItem` leans on. Its one helper, `(*fakeClient).UnlinkContext`,
  tombstones **every** live link for the pair, each at its own fresh HLC, as
  `editItem`'s remove step does; `liveContextIDsFor` and `assertOutboxesEmpty`
  read the result. **Every case asserts `assertMirrorsAgree` and both outboxes
  empty — "no unresolved rejection", not "no rejection".** A same-row race's
  loser legitimately gets a transient `stale`. In this rig an `invalid` or
  `missing_parent` rejection keeps its outbox entry and `clock_drift` blocks
  pushes, so an empty outbox after `reconcile` already rules out every
  rejection that does not resolve. Probed at review: relabelling every LWW
  loser `invalid` server-side left all 13 cases green, because the pull
  supersedes a losing entry whatever its label — so the reason is **not**
  re-pinned here; `internal/gtd/store/sync_test.go` and this package's
  `sync_test.go` pin `stale`. The winner's exact fields are asserted in every
  race. The cases that must never be weakened:
  - the link lost-tombstone pair
    `TestConvergeUnlinkBeatsAnEarlierRestoreOfTheSameLink` /
    `TestConvergeRestoreBeatsAnEarlierUnlinkOfTheSameLink` (a tombstone is
    ordered, not privileged);
  - `TestConvergeContextOnlyEditNeverReopensACompletion` — a later retag leaves
    the item `done` with the completer's `completed_at`, because a context-only
    edit writes no item row;
  - the title-versus-completion pair `TestConvergeTitleEditBeatsAnEarlierCompletion`
    / `TestConvergeCompletionBeatsAnEarlierTitleEdit` (whole-row LWW, both
    orders);
  - `TestConvergeTwoDevicesRetagTheSameItemOffline` — a per-context merge: both
    adds live, the shared removal tombstoned;
  - `TestConvergeRetagVersusDeleteItem`, in both push orders — the new link
    stays live under a tombstoned item;
  - `TestConvergeRetagOntoAContextDeletedElsewhere` — the link keeps its
    tombstoned context, and after a same-name recreate synced first,
    `liveNameWinnerFor` repoints it;
  - the mandatory recurring case
    `TestConvergeTwoDevicesCompleteARecurringTaskAfterOneEdited` — exactly
    three items in the series, the editor's successor carrying the new title,
    note and exactly `@phone`, the other device's the old ones and exactly
    `@home`, and two open instances on both mirrors.

  `TestConvergeRetagVersusCompleteOfARecurringInstance` pins the limit the user
  accepted: the successor keeps the pre-retag contexts.
- `dates_test.go` guards the date wire surface: item rows carry the **five**
  fields
  in both DTO sets and as **explicit nulls** when unset, and **no** `due_date`
  key at all; project rows carry none; both rule grammars survive
  byte-identically and no `recurrence_mode` key appears; a dated recurring row
  from `GET` POSTs back as `duplicate`, and so does a one-off; the 422s above,
  including `TestPatchARuleWithNoAnchorIsStill422` after `datePatchTouched` lost
  its fifth key; `PATCH {"defer_date": null}` and
  `TestPatchClearsOccurrenceDateOnExplicitNull` clearing (the latter leaving
  `rrule` and `series_id` untouched) while `TestPatchOmittingOccurrenceDateDoesNotClearIt`
  does not; a stale `due_date` accepted and dropped on sync, create and patch
  (200/201, never 400/422, never `invalid`); a mode switch replacing the rule
  wholesale; and unknown date-ish query parameters being ignored.
- `occurrence_minutes_test.go` guards M17's wire surface: the key on the sync row
  and **absent** from the project row; an explicit `null` when unset (asserted in
  `dates_test.go`'s five-key list); a `GET` row with a length POSTing back as
  `duplicate` with **zero** server writes; `POST` accepting it; `0` and `1440`
  **422**; `"90"` and `90.5` **400** (the decode boundary — stated executably
  because on the sync path the same shape is a whole-batch 400); an explicit-null
  `PATCH` clearing it while leaving `occurrence_date` / `rrule` / `series_id`
  untouched; omitting the key not clearing it; a length on a **dateless** row a
  plain **200**; clearing `occurrence_date` leaving the length; a minutes-only
  `PATCH` of `1440` a 422 (so `datePatchTouched` really does carry the fifth
  key); an unknown `occurrence_end` accepted and dropped with nothing stored; and
  unknown duration-ish query parameters ignored.
- `end_time_convergence_test.go` runs the M17 multi-client cases on the
  `fakeClient` rig. **Every case asserts `assertMirrorsAgree` and both outboxes
  empty.** The cases that must never be weakened:
  `TestConvergeAnEndTimeRoundTripsBothWays` (a re-push is `duplicate` with
  `server_seq` unmoved); `TestConvergeAMintCarriesTheOccurrenceMinutes` and
  `TestConvergeACompletionModeMintCarriesTheOccurrenceMinutes` — the length is
  carried **verbatim** in both modes, including across a late completion, which is
  the "every Monday 2–3pm keeps its 2–3pm" guarantee;
  `TestConvergeTwoDevicesCompleteTheSameRecurringTaskWithAnEnd` (**the mandatory
  recurring case**: exactly three item rows, both twins live with the **same**
  length — the accepted degraded outcome, now pinned for the new field);
  `TestNoLostTombstoneWhenTheOtherDeviceEditsTheEndTime` (**the mandatory
  lost-tombstone case, both HLC orders** — a tombstone is ordered, not
  privileged, and the loser's outbox drains rather than retrying);
  `TestConvergeEndTimeEditVersusCompletionOfTheSameInstance` (both orders: the
  successor carries the value the **completing** device saw — the accepted limit,
  pinned rather than left to be discovered);
  `TestConvergeAStaleClientPushesARowWithNoMinutesKey` (a pre-M17 client's push
  really omits the key and really loses that row's length — the accepted deploy
  cost, which is why the runbook's relaunch step is not optional);
  `TestConvergeUndoDeleteOfARowWithAnEndTime`; and
  `TestConvergeAnOrphanMinutesValueSurvivesAndIsNotRejected`, which asserts the
  orphan applies **and then that the row is still deletable** — the second half is
  the point, because rejecting the orphan would reject its tombstone too.
  - `recurrence_convergence_test.go`'s `completeInstance` — the server-side
    mirror of the client's `mintOps` — **must stay honest** about this too: it
    carries `occurrence_minutes` verbatim behind the same
    `domain.ValidOccurrenceMinutes` self-heal the client uses, with **no** offset
    arithmetic. If it diverges from `mintOps`, the three mint cases above pin the
    wrong thing.
- `retire_due_date_convergence_test.go` runs the M10 multi-client cases on the
  `fakeClient` rig, against a store **really migrated** from the 00004 schema
  (`migratedDueDateRig` seeds a due-dated row by SQL, then a later project write
  so the counter sits above the items maximum — the fixture is what makes the
  first case able to fail). The cases that must never be weakened:
  `TestConvergeMigratedRowReachesAClientAtAnOldCursor` (the migrated
  `occurrence_date` arrives at an old cursor with `updated_at` **unchanged** and
  **nothing** enqueued); `TestConvergeStaleClientPushesTheOldRowAndAdoptsTheMigratedOne`
  (`duplicate` with the server's row, **zero** server writes, the outbox
  cleared — the same-HLC window closes in one cycle);
  `TestConvergeAPendingOfflineEditBeatsTheMigration` (a strictly newer offline
  edit wins whole-row, the row ends with **no** date, no rejection, the outbox
  drains); `TestConvergeTwoDevicesCompleteTheSameOneOff` (**one** row, `done`,
  **zero** minted — contrast the recurring case); the lost-tombstone case
  `TestNoLostTombstoneWhenTheOtherDeviceEditsAOneOffsDate` in **both** HLC
  orders; and `TestConvergeUndoDeleteOfAOneOff`.
- `retire_due_date_scan_test.go`'s `TestNoDueDateAnywhereInGo` is the backend
  completeness gate: no `due_date`/`DueDate` in any non-test `.go` or `.sql`
  file under `cmd/` or `internal/` except `00004_dates.sql` and
  `00005_retire_due_date.sql`.
- `recurrence_convergence_test.go` runs the M5 multi-client cases on the same
  rig. Its `completeInstance` helper is the server-side mirror of the client's
  `mintOps` and **must stay honest**: a plain `domain.NewID()` mint (the tests
  assert the two devices' ids **differ**), the soft guard compared against
  **today**, a whole-day **defer** offset and no due offset
  (`TestConvergeRecurringMintCarriesTheDeferOffsetOnly`), links re-minted with
  fresh ids, and the real `domain.ParseRule`/`NextOccurrence` rather than a
  reimplementation. The cases that must never be weakened: two devices
  completing the same instance offline converge to **two** valid instances with
  no data loss and no lost tombstone (the accepted degraded outcome, not a
  bug); deleting one twin is a **one-action** fix that leaves the survivor's
  `server_seq` and `updated_at` byte-identical; completing a twin mints **no
  third** instance; a reopen-and-recomplete mints nothing in **either** mode; a
  stale past-dated open instance does **not** block the mint
  (`TestStaleOverdueInstanceDoesNotBlockTheMint` — the name predates M10; the
  concept is a missed occurrence, not a deadline); and calendar catch-up and a
  late completion-mode interval both survive the wire unchanged. The design's
  `TestRecurrenceConvergenceSuiteStillPasses` **names this whole file, not a
  test** — there is no function by that name, and there should not be one.
- Static coverage must keep asserting: `no-cache` on `/`, `/sw.js` and
  `/manifest.webmanifest` (with `application/manifest+json`); `immutable` on
  `/assets/*` and **not** on `/icons/*`; `/capture` and `/share` byte-identical
  to `GET /`; an unknown `/api` path 404 **JSON** and not the shell;
  `GET /api/items` still 401 rather than 404; a missing file with an extension
  404 and not the shell; no directory listing; `If-None-Match` -> 304; HEAD;
  traversal; and a nil `WebFS` returning 404 without panicking.
- `embed_test.go` is the committed-`dist` drift guard, and it fails loudly when
  `make build-web` was skipped: the embed contains `sw.js`,
  `manifest.webmanifest`, `icon.svg` and the three icons; **every URL the
  manifest names** (`start_url`, `scope`, `share_target.action`, every shortcut
  and every icon) returns 200 through the real handler; `sw.js` precaches
  `index.html` and caches no `/api/` route; and `index.html` references only
  files that are in the embed.

## Feature Map
- **Health endpoint** — liveness/readiness with a ping of both `gtd.db` and the
  shared `auth.db`, and the build revision. Start: `api.go`.
- **Auth perimeter (HTTP)** — login, bearer-token middleware, logout, device
  token listing, per-device and revoke-all revocation, `CF-Connecting-IP`
  extraction — mounted from the shared layer since M28. Start:
  `../../platform/authhttp/authhttp.go`. Files: `api.go` (the mount and the
  wrapping), `auth_guard_test.go`. Detail in ../../platform/DOX.md.
- **Sync endpoint** — the authenticated `GET`/`POST /api/sync` pair: paged pull
  feed and batched last-writer-wins push, with the tombstone-carrying sync DTOs.
  Since M23 it carries a fifth kind, `project_template`, with its `actions`
  as a raw JSON array.
  Start: `sync.go`. Files: `../store/sync.go`, `../store/sync_apply.go`,
  `templates_test.go`. Detail in ../store.
- **Item REST API** — capture, list/filter, status transitions, the M4 detail
  fields (`delegated_to`, `sort_key`, `source_item_id`), the five scheduling
  fields (`defer_date`, `rrule`, `series_id`, `occurrence_date` and
  `occurrence_minutes` — all but `series_id` clearable by explicit null) with
  post-patch validation, (M38) the `pin_at` / `pinned` marker (post-patch
  pair validated), soft delete, and context linking. Start: `items.go`.
  Files: `render.go`, `pin_test.go`.
- **Project REST API** — project CRUD plus the child-items listing and
  `source_item_id` provenance. Since M20, `note`, the description, is on the
  DTO and the sync row and is accepted on POST and PATCH. Absent means
  untouched, and it is trimmed like an item note. A pre-M20 client's sync row
  omits it and wipes it, as `TestConvergeAStaleClientWipesProjectNote` pins.
  Start: `projects.go`. Files: `render.go`, `sync.go`, `project_note_test.go`.
- **Context REST API** — context CRUD. Start: `contexts.go`. Files: `render.go`.
- **Static PWA serving** — serves the embedded `web/gtd/dist` tree at `/`: two cache
  rules, per-build ETags with 304 revalidation, the SPA fallback for
  extensionless paths (`/capture`, `/share`), hard 404s for missing files with
  an extension, no directory listings, and the `/api/` JSON 404 that keeps the
  fallback off the API. Start: `../../platform/webstatic/webstatic.go`. Files:
  `api.go` (the mount and the /api/ 404), `static_test.go`,
  `../../../web/gtd/web.go`.
  Detail in ../../../web/gtd.

## Child DOX Index
- (none)
