# M6 — Polish (design + test plan)

Status: **awaiting user review** (milestone review gate, root `DOX.md`). Nothing
is implemented.

M6 is the last milestone before v1. Five workstreams, all decided below:

1. `gtdd backup` — a subcommand, plus a snapshot before every pending migration.
2. **Restore recovery** — the client-side half of `gtdd backup`. This is the one
   non-obvious addition; read §2 first if you read nothing else.
3. The **global** keyboard layer: `g`-chord navigation, a unified `?` overlay,
   `/`, `Escape`.
4. Stalled projects pinned to the top of the Projects list.
5. The `act()` warning cleanup, the manual-verification backlog, and the small
   debts (`api_test.go` nil `Auth`, the `downTo` migration helper, README).

**M6 adds no migration, no schema change, no Dexie `db.version()` bump, no
server endpoint and no GTD feature.** The weekly review workflow stays v2.

---

## 1. `gtdd backup`

### 1.1 The decisions

| Question | Decision |
| --- | --- |
| Dispatch | `switch` on `os.Args[1]` in `main()` before `run()`. No CLI framework; `flag.NewFlagSet` for the subcommand's own flags. |
| Subcommands | `backup`, `version` (+ `--version`/`-v`), `help` (+ `-h`/`--help`). No args → the server, exactly as today. |
| Mechanism | SQLite `VACUUM INTO`. One consistent, compacted, WAL-free file. |
| **Does NOT run migrations** | `gtdd backup` never calls `store.Open`. `Open` runs goose **and writes** (`ensureNodeID` inserts a row). A backup command must not mutate the database it is backing up. It uses a standalone `store.VacuumInto`. |
| Default output | `<dir(GTD_DB)>/backups/gtd-<UTC stamp>.db`, i.e. `/data/backups/gtd-20260902T041530Z.db`. `backups/` is created `0o750` only when a file is actually written. |
| Timestamp format | `20060102T150405Z` — RFC3339 with the colons and dashes removed. Colons are hostile in filenames and shell paths; the format still sorts lexically as it sorts chronologically. This deliberately deviates from the plan's literal "RFC3339". |
| Explicit path arg | `gtdd backup /somewhere/x.db` → that exact file. `gtdd backup /somewhere/` (an existing directory) → `<dir>/gtd-<stamp>.db`. |
| Overwrite | Never. `VACUUM INTO` itself errors on an existing destination; the command surfaces that as exit 1. On a same-second auto-name collision it retries `-1` … `-9`, then fails. |
| Retention | **Operator's job** (restic holds the real history). `--keep N` exists so the volume cannot fill: it prunes only files in the **auto-named output directory** matching `gtd-<15 chars>.db` exactly, newest N kept, sorted by name descending. It never runs when an explicit file path was given, never touches a non-matching name, never follows a symlink, and never touches `pre-migration-*.db`. Default: no pruning. |
| stdout | **Exactly one line: the absolute path of the created file.** `BACKUP=$(gtdd backup)` must work. |
| stderr | Everything else — a single slog JSON line with path, byte size and duration, and any error. The server's logger stays on stdout; the subcommand builds its own on stderr. |
| Exit codes | `0` success · `1` runtime failure (missing DB, unwritable dir, SQLite error) · `2` usage error (unknown subcommand, bad flag). |
| Missing `GTD_DB` file | Stat first and exit 1. Never let `sql.Open` create an empty database and then "successfully" back up nothing. |
| While the server runs | **Supported, and the point of the command.** `VACUUM INTO` takes a read transaction; in WAL a reader neither blocks nor is blocked by the writer. The output is the state as of the read transaction's start — a consistent snapshot, not a smear. |
| Which user | Must run **as the user that owns the DB file** — i.e. `docker exec gtdd gtdd backup`, not from the host. A WAL database needs write access to `-shm` even for a pure reader. |
| Output journal mode | `VACUUM INTO` writes a plain, fully-checkpointed file with no `-wal`/`-shm` sidecars, in `journal_mode=delete`. That is the single file restic gets. |
| Durability | `os.File.Sync()` on the destination after the vacuum. No directory fsync — a machine crash mid-backup just means running it again. |
| Auth | The subcommand never calls `auth.EnsureAccount`; `GTD_INITIAL_*` are irrelevant to it. |

### 1.2 Snapshot before migration

**Decision: always on, gated by a size guard, disable-able by env, and a failure
to snapshot aborts `Open` rather than migrating anyway.**

Migrations are rare (four in the project's life), the database is small, and a
bad `00005` on a personal self-hosted app with no other pre-migration backup is
unrecoverable. Doubling disk for a few seconds, a handful of times ever, is the
cheapest insurance in the system.

- **Taken iff `0 < currentVersion < maxEmbeddedVersion`.** A fresh database
  (version 0, or a file that does not exist / is 0 bytes) is skipped — there is
  nothing to lose. An up-to-date database is skipped.
- `maxEmbeddedVersion` is derived by parsing the leading integer of every
  `migrations/*.sql` name in the embedded FS. `currentVersion` is
  `goose.GetDBVersion`, called **after** the zero-length-file check so a fresh
  file is never touched.
- Destination: `<snapshotDir>/pre-migration-<currentVersion>-<stamp>.db`, where
  `snapshotDir` defaults to `<dir(GTD_DB)>/backups`.
- **Order inside `Open`:** open conn → pragmas → snapshot-if-pending →
  `migrate()` → clock bootstrap (`ensureNodeID` / `MaxHLC`). The snapshot must
  precede the first write of any kind.
- **A snapshot error aborts `Open`** with a wrapped error and the migration does
  not run. Silently migrating without the safety net defeats the feature.
- Size guard: skip (do not fail) when the DB file exceeds `maxBytes`, default
  **1 GiB**. No free-space check — that needs `Statfs` and the repo is
  deliberately pure-Go/portable; the write failing loudly is the backstop.
- **Never pruned.** Pre-migration snapshots are the safety net and there will be
  a handful in the product's life. `--keep` ignores them.
- The snapshot is a pure read of the source, so `counters.server_seq`, every
  row's `server_seq` and every `updated_at` are untouched — the store's "a
  migration must never look like a change event" rule is preserved.

**Configuration lives in `cmd/gtdd`, not in `store`.** `cmd/gtdd/DOX.md` says
config is env vars read once in `loadConfig`; `store` must not call
`os.Getenv`. So the store takes functional options and `main` supplies them:

| Env var | Default | Meaning |
| --- | --- | --- |
| `GTD_BACKUP_DIR` | `<dir(GTD_DB)>/backups` | Output dir for both `gtdd backup`'s auto-name and the pre-migration snapshot. |
| `GTD_MIGRATION_SNAPSHOT` | `on` | `off` disables the pre-migration snapshot entirely. |
| `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` | `1073741824` | Skip the snapshot above this source size. |

### 1.3 Signatures

`internal/store/backup.go` (new):

```go
// VacuumInto opens srcPath read-only-in-effect (no migrations, no writes, no
// clock bootstrap) and writes a consistent, compacted, WAL-free copy to
// dstPath. dstPath must not exist. Safe to call while a server is writing.
func VacuumInto(ctx context.Context, srcPath, dstPath string) error

// vacuumInto runs VACUUM INTO on this already-open handle. Must not be called
// inside a transaction.
func (db *DB) vacuumInto(ctx context.Context, dstPath string) error

// MigrationSnapshotPath reports the pre-migration snapshot this Open wrote, or
// "" when none was taken. cmd/gtdd logs it.
func (db *DB) MigrationSnapshotPath() string
```

`internal/store/store.go` (edited):

```go
// WithMigrationSnapshot enables the pre-migration snapshot into dir, skipping
// any source database larger than maxBytes. Zero-value option = disabled.
func WithMigrationSnapshot(dir string, maxBytes int64) Option
```

`cmd/gtdd/main.go` (edited) and `cmd/gtdd/backup.go` (new):

```go
func main()                                   // dispatch + os.Exit only
func run(log *slog.Logger) error              // unchanged: the server
func runBackup(log *slog.Logger, args []string, cfg config) (string, error)
func printVersion(w io.Writer) error          // "gtdd <commit> <goversion>"
func usage(w io.Writer)
```

`config` gains `backupDir string`, `snapshotEnabled bool`, `snapshotMaxBytes int64`.

### 1.4 Operator recipe (goes into `docs/operations.md`)

```sh
# cron in the host, or a backrest pre-backup hook
docker exec gtdd gtdd backup --keep 3
# -> /data/backups/gtd-20260902T041530Z.db  (one line, stdout)
```

backrest then backs up the Docker volume with **`/data/gtd.db*` excluded** and
`/data/backups/` included. Backing up `gtd.db` + `-wal` + `-shm` as three loose
files through a non-atomic snapshot is exactly the consistency risk this
command removes; leaving them in the source set gives restic a torn copy to
choose by mistake at restore time.

Restore drill (documented, and worth running once): stop the container, replace
`/data/gtd.db`, delete any stray `-wal`/`-shm`, start. Every client's cursor is
now ahead of the server — see §2.

---

## 2. Restore recovery (the sync-critical part of M6)

**The problem `gtdd backup` creates.** Restoring a snapshot rewinds
`counters.server_seq` and every row's `server_seq`. A client whose cursor is
ahead gets `reset: true`, drops its cursor to 0 and re-pulls — that already
works (`loop.ts` `pullPhase`, `sync_test.go` asserts the server side). But:

- Rows the client wrote **after** the snapshot point were pushed, applied, and
  their outbox entries **cleared**. The restored server has never seen them.
- The reset re-pull delivers the **older** version of those rows.
- `applyRemote` skips a row whose local copy is strictly newer — correctly —
  **and never enqueues**, because the comment reasons "its outbox entry will
  push it". After a clear, there is no outbox entry.
- Result: the client keeps its newer local row forever and never pushes it. The
  server and every other device stay permanently behind, with no error, no
  banner and no way to notice. This is precisely the class of silent divergence
  the whole sync design exists to prevent.

**Decision: on a `reset` pull only, a local row that beats the remote row is
re-enqueued.** The `applyRemote` invariant is narrowed, not abolished:

> `applyRemote` never enqueues, **except during a reset pull, where a strictly
> newer local row is re-enqueued at its existing `updated_at`.**

Why this is safe:

- **No fresh HLC.** The re-enqueue writes an outbox *reference* carrying the
  mirror row's existing `updated_at`. Re-stamping would turn last-writer-wins
  into last-syncer-wins — the single most important client rule, unchanged.
- **Reset is rare and operator-triggered.** It cannot fire on a normal pull, so
  no push storm and no livelock is introduced into the steady state.
- **Converges in one cycle.** Push sends the rows, the server applies them
  (newer HLC wins) or replies `duplicate`/`stale`, and the entries clear
  through the existing compare-and-clear path.
- **Tombstones are covered for free.** `deleted_at` is just a column under LWW,
  so a local tombstone that beats the server's restored live row is re-enqueued
  like any other row. Without this, a restore silently resurrects everything
  deleted since the snapshot.

**Durability of the reset state.** A reset re-pull spans many pages and can be
interrupted by a tab kill. A local variable would lose the mode mid-way and the
remaining pages would silently fall back to the lossy behaviour. So:

- `meta.reset_pending = true` is written in the same transaction that sets
  `cursor = 0` when `resp.reset` arrives.
- Every page applied while the flag is set uses re-enqueue mode.
- The flag is deleted in the **same transaction** as the final page's cursor
  write (the page with `has_more === false`).
- `meta` is keyed on `key` alone, so this needs **no `db.version()` bump**.

Signatures:

```ts
// web/src/db/applyRemote.ts
export interface ApplyOpts { reenqueueLocalWins?: boolean }
export async function applyRemoteRow(env: ChangeEnvelope, opts?: ApplyOpts): Promise<void>
export async function applyPage(changes: ChangeEnvelope[], cursor: number, opts?: ApplyOpts): Promise<void>
```

`loop.ts` reads `meta.reset_pending` once per `pullPhase` iteration and passes
it through; nothing else changes. No wire-format change, no server change.

---

## 3. Keyboard: the global layer

M4/M5 built per-screen verbs (`web/src/ui/DOX.md` has the table). M6 adds one
global layer above them.

### 3.1 Decisions

**`g`-prefix chords, Gmail/Linear style — not number keys.** Engage already
binds `1`–`9` to context toggles; number keys are gone. `g` is unused by every
existing screen handler (clarify `a s r t e k u ? d w n p x`, organize
`c j d u r`, project `a j k [ ] # Enter Space`, engage `/ j k Enter 1-9`).

| Chord | Goes to |
| --- | --- |
| `g` `c` | `/` (Capture) |
| `g` `i` | `/inbox` |
| `g` `e` | `/engage` |
| `g` `p` | `/projects` |
| `g` `m` | `/more` |

Chord rules: 1200 ms window; `g` alone does nothing; an unmapped second key
cancels silently and is **not** re-interpreted as a bare key; pending `g` is
cleared on route change and on window `blur`; `e.repeat` events are ignored.

| Single key | Action |
| --- | --- |
| `?` | Open/close the **shortcut overlay**. |
| `/` | Focus the current screen's **primary input**, or nothing if it has none. |
| `Escape` | While the overlay is open: close it, and **stop there**. While an input is focused: blur it, and **stop there**. Otherwise: falls through to the screen (clarify's undo). |

**Ignored entirely:** any event with `ctrlKey`, `metaKey` or `altKey`, and any
event with `isComposing` (IME). Browser and OS shortcuts are untouched.

**Nothing fires while typing.** One shared `isTyping()` — `input`, `textarea`,
`select`, or `contenteditable` focused — moves to `web/src/ui/keys.ts` and
replaces the three private copies in `Engage.tsx`, `ActionList.tsx` and
`Clarify.tsx`. `Escape` is the only key allowed through while typing, and it
only blurs.

**Deliberate consequence, stated so nobody "fixes" it:** on `/` the capture
input holds focus from the first frame, so `g`-chords and `?` are unreachable
there until you press `Escape` or click away. That is correct — the capture
field must never lose a keystroke to a navigation shortcut. It is also why
`Escape`-to-blur exists.

**What gets no global shortcut, ever:**
- Anything that mutates. No global complete / delete / trash / promote. A
  mis-typed global that writes is unrecoverable muscle memory.
- Anything needing Dexie. The global layer reads no mirror table.
- Anything on the `TabBar`. `TabBar` keeps zero key logic, zero Dexie, and no
  count badge — the first-commit rule is unchanged.
- Any bare single letter beyond `?` and `/`. Single letters belong to screens.

**Where it lives.** `web/src/ui/GlobalKeys.tsx`, rendered from `App` **inside
the `full` gate** — it must not exist in the first commit and must not install
a listener before first paint. It is the *second* permitted static
screen-adjacent import, on the same terms as `TabBar`: it may import only
`../nav`, `./keys` and types, and **may never import Dexie, `queries.ts`,
`mutate.ts` or `fetch`**. It must be static (a lazily-loaded key handler would
not be listening). The overlay itself, `web/src/ui/ShortcutHelp.tsx`, is
`React.lazy` — the help text is not on the cold path, and the service worker
precaches its chunk so it works offline.

**Handler precedence.** `GlobalKeys` registers its `document` listener in the
**capture phase**. Screen handlers stay on the bubble phase. When the global
layer consumes a key (a chord, `?`, `/`, or any key at all while the overlay is
open) it calls `stopPropagation()`, so no screen verb also fires. This is
deterministic regardless of mount order — mount-order-dependent key routing is
how `Escape` ends up both closing a dialog and undoing a decision.

**The `/` registry.** A tiny context (`PrimaryInputContext`) holding a
`React.RefObject<HTMLElement>` setter. Screens register their own:

| Screen | Primary input |
| --- | --- |
| `/` (Capture) | the capture field |
| `/projects` | "New project title" |
| `/projects/<id>` | the add-action input (duplicating `a`, which stays) |
| `/engage` | the filter bar (replaces Engage's own `/` handler) |
| `/inbox`, `/clarify`, `/more` | none — `/` is a no-op |

**The help table is data, not a registry.** `web/src/ui/keys.ts` exports a pure
`KEYMAP` — `{ global: KeyHelp[], screen: Record<Route['kind'], KeyHelp[]> }`,
with no imports. The overlay renders `KEYMAP.global` plus
`KEYMAP.screen[route.kind]`. A runtime registry that screens push into would
let the documentation and the handlers drift with nothing to catch it; a table
plus the parity test in §6 catches it.

**Clarify's `?` is deleted.** Its `level === 'help'` state and the `'?'` case go
away; `?` is global everywhere now. `Escape` at clarify L1 keeps meaning undo.

**Mobile.** Nothing here applies — there is no keyboard. `GlobalKeys` adds
exactly one `keydown` listener and zero pointer/touch/click listeners, reads no
Dexie and writes nothing, so it is inert on a phone. The overlay stays reachable
on touch through **More → Keyboard shortcuts**, which opens the same lazy
component.

### 3.2 The `?` overlay — flow (for diagramming)

```
any screen, not typing
        │  press ?                                (or More -> "Keyboard shortcuts")
        ▼
┌──────────────────────────────────────────────────────┐
│  Keyboard shortcuts                            [x]   │   role="dialog"
│  ──────────────────────────────────────────────────  │   aria-modal, focus trapped
│  GLOBAL                                              │
│    g c / g i / g e / g p / g m   go to Capture /     │
│                                  Inbox / Engage /    │
│                                  Projects / More     │
│    /            focus this screen's main input       │
│    ?            this help          Esc   close/blur  │
│  ──────────────────────────────────────────────────  │
│  THIS SCREEN — Project detail                        │
│    a  add action        [ ]  move up / down          │
│    j k  move focus      Enter  promote to next       │
│    Space  complete      #  delete                    │
│  ──────────────────────────────────────────────────  │
│  Nothing here fires while a text field is focused.   │
└──────────────────────────────────────────────────────┘
        │  Esc, ?, or [x]           (every other key is swallowed)
        ▼
   back to the screen, focus restored to where it was
```

---

## 4. Stalled-project surfacing

**Decision: a pinned "Needs a next action (N)" section at the top of the
Projects list, above "Active", with the stalled projects moved into it — not
duplicated.**

- Purely presentational, inside `ProjectList.tsx`. **No new query, no new index,
  no domain change.** `projectSummaries()` already returns `stalled`, and
  `isStalled` stays date-blind and active-only.
- `N` renders in that section header **only**. Not on the `TabBar` (it would
  force a Dexie import into the first commit) and not in the Engage header
  (which already owns the overdue count).
- Section is **absent entirely** when `N === 0`. No "0 stalled" noise.
- The existing per-row "no next action" badge **stays** inside the section rows;
  it survives the header scrolling away and keeps M4's tests honest.
- The current `Active` sort — `Number(b.stalled) - Number(a.stalled)` over an
  arbitrary Dexie order — is replaced by a deterministic
  `(title localeCompare, id)` sort applied to **every** group. Two devices
  showing the same list in different orders is a small bug that becomes a
  confusing one.
- Someday / done / dropped projects are never stalled and never appear in the
  section, because `IsStalled` is active-only.

Flow (for diagramming):

```
/projects
  ┌────────────────────────────────────────────┐
  │ Projects                                   │
  │ [ New project…                    ][+ New] │
  ├────────────────────────────────────────────┤
  │ NEEDS A NEXT ACTION (2)      <- only when N>0, always first
  │   Kitchen remodel   [no next action] 3 open│
  │   Tax return        [no next action] 1 open│
  ├────────────────────────────────────────────┤
  │ ACTIVE                                     │
  │   Book club     Read ch. 4           2 open│
  │   ...                                      │
  ├── SOMEDAY / DONE / DROPPED ────────────────┤
  └────────────────────────────────────────────┘
        │ tap a stalled row
        ▼
  /projects/<id>  -> M4's empty next-action slot with the focused
                     "add the next action" input (unchanged)
        │ add an action
        ▼
  live: the row leaves the section, N decrements, section
        disappears at 0 — no reload, no fetch, no write beyond
        the one item
```

**Explicitly still v2:** the guided weekly review — a sweep that walks every
project, an "empty the inbox" flow, a review checklist, a `last_reviewed_at`
column, snooze/dismiss on a stalled project, any stalled-only screen or route.
M6 only makes a stalled project impossible to miss in the normal Projects view.

---

## 5. The `act()` warnings

**Measured now, not taken from the doc.** Five consecutive runs of the frontend
suite gave **27, 29, 31, 32, 31** warnings, with attribution moving between runs
(`Clarify` 18–19, `ProjectDetail` 1–4, `App` 2–3, `SyncStatus` 2, plus singles
from `Engage`, `ActionList`, `ItemList`, `ContextManager`, `Decompose`).

That measurement decides the question. `web/DOX.md`'s current rule — "no growth
in any component's count" — **is not enforceable**: the count is timing
dependent and drifts by ±5 between runs of unchanged code. Option (c) is
therefore off the table, and option (b) (a test-friendly `useLiveQuery` wrapper)
means shipping a production seam that exists only for tests.

**Decision: option (a) — settle every test, then gate on zero.** A binary
invariant is the only one that can be enforced.

- `web/src/test/settle.ts` (new) exports the shared helpers. `settle()` flushes
  pending Dexie/liveQuery work inside `act()`; per-screen helpers
  (`settleApp`, `settleClarify`, …) await a concrete rendered outcome.
- `web/src/test/setup.ts` installs a `console.error` spy that collects messages
  matching `/not wrapped in act/`. `afterEach` fails the test if the collector
  is non-empty and clears it; `afterAll` fails on stragglers that land after the
  file's last test.
- Applied across all 18 test files; the work is concentrated in
  `Clarify.test.tsx` and `ProjectDetail.test.tsx`.

**The hygiene rules that stop `settle()` from hiding a race** (they go into
`web/DOX.md`):

- `settle()` may only appear **after** the test's own assertions, or as the
  awaited form of an action the test then asserts on. It is never the assertion.
- It may never replace a `findBy*`. Any claim about content stays a
  `findBy`/`getBy`.
- It may not be wrapped in `try`/`catch`, and it may not be a long-timeout
  `waitFor` that papers over a slow path.
- It may not be added to a test that is *failing*. A failing test is fixed, not
  settled.

`web/DOX.md`'s baseline paragraph is replaced at closeout with: **zero `act()`
warnings; the suite fails on one.**

---

## 6. Small debts — all in scope

| Item | Decision |
| --- | --- |
| `api_test.go` nil `Auth`/`Limiter` | **Fix.** Move it onto the real rig so an authenticated route in that file cannot nil-deref. Delete the follow-up note from `internal/api/DOX.md` at closeout. |
| `downTo(t, db, version)` | **Write it now**, even though M6 adds no migration. `internal/store/DOX.md` says "write it the next time a migration is added"; doing it in the polish milestone means the v2 migration author cannot get the hand-counted `goose.Down` wrong. Convert `TestMigration00003Down` (currently Downs twice) and the 00004 down test onto it. |
| `gtdd version` | **In.** Trivially reuses `commit()`. `gtdd version` / `--version` / `-v` → `gtdd <commit> <goversion>` on stdout, exit 0. |
| README | **Rewrite.** It still says "M1 — domain + CRUD… the web UI at `/` is a throwaway dev console" — three milestones stale and actively misleading. New: what it is, the v1 feature set, install-the-PWA, the env table incl. the three new vars, `gtdd backup`, and the DOX pointer. |
| `docs/operations.md` | Backup section rewritten (the backrest recipe, `--keep`, the `gtd.db*` exclude, snapshot-before-migration, the restore drill and its `reset` consequence), plus the new env vars. |
| TODO / FIXME sweep | **None found** — `grep -rn 'TODO\|FIXME\|XXX'` across `internal/`, `cmd/`, `web/src/`, `Makefile`, `docs/` is empty. No work. |
| `docs/keyboard.md` | **No.** The shortcut list lives in `keys.ts` (rendered by the overlay) and in `web/src/ui/DOX.md`. A third copy would drift. |

---

## 7. The manual verification backlog

Nothing here goes into `make test`: the gate must keep running with Go + node
only, no Chrome and no network.

**New: `make verify HOST=<origin>`** → `scripts/verify.sh`, default
`HOST=http://127.0.0.1:8080`. It is the only automation M6 adds, and it exists
because the highest-value checks (`sw.js` caching, the `/api` 404, the SPA
fallback) are meaningful only against a **real origin** — pointing it at the
tunnel hostname is the whole point. It never runs in CI, never gates a commit.

`scripts/verify.sh` asserts, via `curl`:

| # | Assertion |
| --- | --- |
| V1 | `GET /sw.js` → 200, `Cache-Control: no-cache`, an `ETag`. |
| V2 | `GET /manifest.webmanifest` → 200, `Content-Type: application/manifest+json`, `no-cache`. |
| V3 | `GET /assets/<a real hashed file>` → 200, `max-age=31536000, immutable`. |
| V4 | `GET /icons/icon-maskable-512.png` → 200 and **not** `immutable`. |
| V5 | `GET /capture` and `GET /share` → 200 and byte-identical to `GET /`. |
| V6 | `GET /api/nope` → 404 with `{"error":"not found"}`, not the shell. |
| V7 | `GET /api/items` → 401 (not 404) — the routes are still mounted. |
| V8 | `GET /missing.js` → 404, not the shell. |
| V9 | `GET /` twice with `If-None-Match` → 304. |
| V10 | `GET /healthz` → 200, and prints the `commit` (the deploy-twice check reads this). |
| V11 | Against a non-localhost host only: `cf-cache-status` is `BYPASS`/`DYNAMIC` on `/sw.js` and `HIT` on `/assets/*` on the second request. |
| V12 | Prints the remaining human checklist (below) and exits non-zero if any of V1–V11 failed. |

Lighthouse: invoked as `npx --yes lighthouse` **only if available**, otherwise
the script prints the instruction. It is not a `package.json` dependency —
`npm ci` runs on the `make test` path and must not grow a Chrome download.
Playwright is **rejected**: a second browser toolchain for two checks, both of
which need a real deploy or a real device to mean anything.

The full backlog, with who can run it:

| # | Check | Who | Status |
| --- | --- | --- | --- |
| M-1 | Lighthouse PWA audit (installable, offline `start_url` 200, no `Cache-Control` warning on `sw.js`) — **on the tunnel host** | user, Chrome | not yet run |
| M-2 | Deploy twice; installed client picks up the new SW on the **second** launch; `/healthz` `commit` changes | user, real deploy | not yet run |
| M-3 | `sw.js` no-cache + CF BYPASS; `/assets/*` HIT on second request | `make verify HOST=…` | automatable now |
| M-4 | View source on the tunnel host: Rocket Loader has not rewritten the inline boot script | user, browser | not yet run |
| M-5 | Physical Android: install, airplane mode, kill from recents, relaunch → capture field offline; share a link from Chrome; type two items; reconnect; all three on desktop with the URL in the note | user, phone | not yet run |
| M-6 | Share into a **running** instance → reused, not cold-started | user, phone | not yet run |
| M-7 | **Capture latency:** 60 fps screen record, cold from the icon and from the Quick-capture shortcut, tap → caret. Budget < 500 ms. Record the number in `web/DOX.md` | user, phone | **the binding constraint — not yet run** |
| M-8 | Two browser profiles against `make run`: DevTools-offline capture in one, go online, appears in the other within one sync interval | implementer, desktop | not yet run |
| M-9 | Clean checkout builds with no node toolchain (`go build ./...`) | implementer | scriptable |
| M-10 | Two devices complete the same recurring instance offline → two flagged instances, one tap resolves | user, two devices | not yet run |
| M-11 | App left open across local midnight → a deferred item surfaces with no reload | user, any device | not yet run |
| M-12 | **New:** `gtdd backup` on the live deployment while capturing from the phone; the output file opens and contains the item captured just before it | user, real deploy | new in M6 |
| M-13 | **New:** restore drill — restore a backup, relaunch a device that had synced past it, confirm the `reset` re-pull happens **and** the device's post-snapshot rows reappear on the server | user, real deploy | new in M6 |

M-13 is the acceptance test for §2. It is the one that proves the backup is a
backup and not a data-loss button.

---

## 8. File list

**Backend (new)**
- `internal/store/backup.go` — `VacuumInto`, `(*DB).vacuumInto`,
  `pendingMigration`, `snapshotBeforeMigrate`, `MigrationSnapshotPath`.
- `cmd/gtdd/backup.go` — the `backup` subcommand: flags, destination
  resolution, pruning, stdout contract.

**Backend (edited)**
- `cmd/gtdd/main.go` — `os.Args[1]` dispatch, `version`, `help`, exit codes;
  `loadConfig` gains three vars and passes `store.WithMigrationSnapshot`.
- `internal/store/store.go` — the new `Option`, and the snapshot step between
  the pragmas and `migrate()`.

**Backend (tests — implementer)**
- `internal/store/backup_test.go` (new), `internal/store/migrate_test.go`
  (`downTo` helper + the converted 00003/00004 down tests),
  `internal/api/api_test.go` (rig fix), `internal/api/sync_test.go`
  (the restored-backup `reset` case).

**Frontend (new)**
- `web/src/ui/keys.ts` — `isTyping()`, `KEYMAP`, chord constants. Pure, no imports.
- `web/src/ui/GlobalKeys.tsx` — capture-phase handler, chord state, `/` registry
  provider, overlay mounting. Static; nav + keys + types only.
- `web/src/ui/ShortcutHelp.tsx` — the overlay. **Lazy.**
- `web/src/test/settle.ts`.

**Frontend (edited)**
- `web/src/App.tsx` — `<GlobalKeys route={r} />` under the `full` gate.
- `web/src/ui/clarify/Clarify.tsx` — delete the `help` level and the `?` case;
  use shared `isTyping`.
- `web/src/ui/engage/Engage.tsx` — delete the local `/` handler; register the
  filter bar; shared `isTyping`. (`1`–`9` unchanged.)
- `web/src/ui/engage/ActionList.tsx`, `web/src/ui/project/ProjectDetail.tsx`,
  `web/src/ui/clarify/OrganizePanel.tsx` — shared `isTyping`; register primary
  inputs where they have one.
- `web/src/ui/project/ProjectList.tsx` — the pinned stalled section,
  deterministic sort, register the new-project input.
- `web/src/ui/more/More.tsx` — "Keyboard shortcuts" entry.
- `web/src/db/applyRemote.ts` — `ApplyOpts` / re-enqueue mode.
- `web/src/sync/loop.ts` — `meta.reset_pending` set/clear, threaded into
  `applyPage`.
- `web/src/test/setup.ts` — the act-warning collector.
- All 18 `*.test.ts(x)` files — settle application.
- `web/dist/` — `make build-web`, `git add web/dist` (never `git add -u`).

**Docs / tooling**
- `README.md`, `docs/operations.md`, `docs/m6-polish-design.md` (this file),
  `scripts/verify.sh` (new), `Makefile` (`verify` target).

**Untouched on purpose:** `internal/domain/` (M6 adds no rule),
`internal/store/migrations/` (no migration), `web/src/db/schema.ts` (no
`db.version()` bump — `meta` is keyed on `key` alone), `web/src/db/queries.ts`
(the stalled flag already exists), `web/src/routes.ts`, `web/src/nav.ts`,
`web/src/ui/nav/TabBar.tsx`, every DTO and wire type.

---

## 9. Edge cases, named

### `gtdd backup`
1. **Source file absent** → exit 1, and no empty database is created.
2. **Destination exists** → exit 1 (`VACUUM INTO` refuses); auto-names retry
   `-1`…`-9` on a same-second collision, then fail.
3. **Destination directory missing** → created `0o750`, but only when a file is
   actually about to be written.
4. **Destination unwritable / disk full** → exit 1 with the SQLite error; no
   partial file is left claimed as a backup (delete it on failure).
5. **Server writing concurrently** → the snapshot is the read transaction's
   view; consistent, and it neither blocks the writer nor is blocked by it.
6. **Run as the wrong uid** (from the host instead of `docker exec`) → WAL read
   fails on `-shm`; the error must surface, not be swallowed into a 0-byte file.
7. **`gtdd backup` never migrates.** A binary newer than the on-disk schema
   backs up the *old* schema. That is the correct behaviour and makes
   backup-then-upgrade safe.
8. **`gtdd backup` never writes the source** — in particular it must not create
   `meta.node_id`, which `store.Open` does.
9. **`--keep` never deletes** a non-matching filename, a `pre-migration-*.db`, a
   symlink, or anything when an explicit path was given.
10. **stdout purity** — a warning or a progress line on stdout breaks
    `BACKUP=$(gtdd backup)`. Everything but the path goes to stderr.
11. **Unknown subcommand** → usage on stderr, exit **2** (distinct from 1, so a
    cron typo is distinguishable from a backup failure).
12. **`gtdd` with no args** is still the server. No behaviour change.

### Snapshot before migration
13. **Fresh database** (absent, 0 bytes, or version 0) → no snapshot, and no
    empty `backups/` directory left behind.
14. **No pending migration** → no snapshot, no file, `MigrationSnapshotPath()`
    is `""`.
15. **Snapshot fails** → `Open` returns an error and **the migration does not
    run**. Verified by re-opening with snapshots disabled and finding the old
    version.
16. **Over the size guard** → skip, `Open` proceeds, path is `""`. The guard
    must not become a silent abort.
17. **`GTD_MIGRATION_SNAPSHOT=off`** → never taken, even with a pending
    migration and a writable directory.
18. **The snapshot must not look like a change event** — `counters.server_seq`,
    every `server_seq` and every `updated_at` byte-identical across it.
19. **Snapshot precedes every write**, including `ensureNodeID`'s insert.
20. **Snapshot is not pruned** by `--keep`.

### Restore / reset (the sync-critical set)
21. **Client cursor ahead of a restored server** → `reset: true`, cursor to 0,
    `meta.reset_pending` set in the same transaction.
22. **Locally-newer row during a reset pull** → mirror row untouched
    (`updated_at` byte-identical, no fresh HLC, `meta.hlc` unmoved) and **one**
    outbox entry created at that same `updated_at`.
23. **Local tombstone beats the restored server's live row** → the tombstone is
    re-enqueued and the mirror keeps `live === 0`. Without this a restore
    resurrects every deletion since the snapshot.
24. **Equal HLC during a reset pull** → adopt, no enqueue. `duplicate` is not a
    conflict.
25. **Older local row during a reset pull** → adopt, no enqueue, no re-stamp.
26. **Multi-page reset** → every page re-enqueues; `reset_pending` clears only
    with the `has_more === false` page's cursor write, in the same transaction.
27. **Tab dies mid-reset** → `reset_pending` survives in `meta`; the next pull
    resumes in re-enqueue mode.
28. **Normal (non-reset) pull still never enqueues.** The narrowed invariant
    must be pinned in both directions or it will widen by accident.
29. **Convergence in one cycle** — re-enqueued rows push, the server applies or
    replies `duplicate`/`stale`, entries clear through the existing
    compare-and-clear. No livelock, no re-stamp, no last-syncer-wins.
30. **A restored backup keeps `meta.node_id`**, so the server's HLC identity and
    `MaxHLC` seeding are continuous. Nothing to do — but a test pins it, because
    a "helpful" node-id regeneration would break causal identity silently.

### Keyboard
31. **Typing is sacred** — `g`, `i`, `?`, `/` typed into any focused field are
    plain characters. `Escape` while typing blurs and does nothing else.
32. **Capture screen** — chords are unreachable while the capture field is
    focused. By design; `Escape` is the escape hatch.
33. **Chord expiry** — `g`, wait 1201 ms, `i` → nothing. `g`, `z` → nothing, and
    `z` is not re-dispatched to the screen.
34. **Chord cancels on route change and on window blur.**
35. **Overlay swallows everything.** While open, no screen verb fires — in
    particular `#` on ProjectDetail must not delete an action.
36. **`Escape` precedence** — overlay close beats clarify undo; blur beats both.
37. **Modifier keys** — `Ctrl+G`, `Cmd+E`, `Alt+P` are ignored and not
    `preventDefault`ed.
38. **IME composition** ignored (`isComposing`).
39. **`e.repeat`** ignored for chords (holding `g` must not queue five chords).
40. **`/` on a screen with no primary input** → no focus change, no navigation,
    no error.
41. **Off the boot path** — no `keydown` listener exists on `document` before
    the `full` tick; the first commit at `/` is `Capture` alone, unchanged.
42. **`GlobalKeys` imports no Dexie**, and `ShortcutHelp` is lazy.
43. **Touch** — one `keydown` listener, zero pointer/touch listeners, zero Dexie
    reads, zero writes. The overlay is reachable from More.
44. **Help/handler parity** — a documented key that does nothing, or an
    undocumented key that does something, is a bug.

### Stalled section
45. **`N === 0`** → the section is absent entirely, not an empty header.
46. **No duplication** — a stalled project appears exactly once in the page.
47. **Only active projects** — someday/done/dropped with no next action are
    never listed (`IsStalled` is active-only and unchanged).
48. **A deferred leader is not stalled** (M5 rule, unchanged) — that project
    must not appear in the section.
49. **Live update** — adding a next action removes the row and decrements `N`
    with no reload and no fetch.
50. **Deterministic ordering** across devices: `(title, id)` in every group.
51. **`TabBar` gains nothing** — no count, no Dexie import.

---

## 10. Test-case list

The implementer writes these. Every name below is the test's name.

### 10.1 Domain (`internal/domain`) — **empty, deliberately**

M6 adds no domain rule. `IsStalled`, `LeadingNextAction` and `ActionLess` are
untouched; `TestLeadingNextActionEmptyIsStalled` and
`TestIsStalledOnlyAppliesToActiveProjects` remain the contract and must keep
passing unchanged. **A new domain test in this milestone is a signal the design
drifted.**

### 10.2 Store (`internal/store`, real temp-file SQLite)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestVacuumIntoProducesAnOpenableCopy` | Seeded DB (items, projects, contexts, links, tombstones) | The copy opens; row counts per table and `counters.server_seq` are identical to the source |
| `TestVacuumIntoIsConsistentUnderConcurrentWrites` | Goroutine creating 500 items via `ItemStore.Create` while `VacuumInto` runs | Copy opens; **every** item in the copy has `server_seq <= counters.server_seq` in the copy, and no item's `server_seq` exceeds it; no torn/partial row |
| `TestVacuumIntoDoesNotWriteTheSource` | DB opened, `VacuumInto` run against its path from a second handle | Source `counters.server_seq`, `meta` row set (incl. `node_id`), `goose_db_version` max and every `(id, updated_at, server_seq)` byte-identical before/after |
| `TestVacuumIntoNeverCreatesNodeID` | Source DB whose `meta` has **no** `node_id` (built by raw SQL, never `Open`ed) | After `VacuumInto`, the source still has no `node_id` row — proof the command does not route through `Open` |
| `TestVacuumIntoRefusesAnExistingDestination` | Destination file already exists (even 0 bytes) | Error; destination byte-identical to before |
| `TestVacuumIntoRefusesAMissingSource` | `srcPath` does not exist | Error; **no** file created at `srcPath` |
| `TestVacuumIntoOutputHasNoWalSidecars` | Source in WAL mode with a non-empty `-wal` | `<dst>-wal` and `<dst>-shm` absent; `PRAGMA journal_mode` on the copy is `delete` |
| `TestVacuumIntoCompactsAfterHeavyTombstoning` | Create 2000 items, soft-delete 1500, then `VacuumInto` | Copy's byte size < source's; all 2000 rows (1500 tombstoned) still present — compaction never drops a tombstone |
| `TestSnapshotBeforeMigrationRunsWhenPending` | `downTo(t, db, 3)`, close, re-`Open` with `WithMigrationSnapshot(dir, 1<<30)` | Exactly one `pre-migration-3-*.db` in `dir`; it opens at version 3; its `items` table has **no** `defer_date` column; `MigrationSnapshotPath()` names it; the live DB is at head |
| `TestSnapshotSkippedWhenUpToDate` | Already-migrated DB, re-`Open` with snapshots on | No new file in `dir`; `MigrationSnapshotPath() == ""` |
| `TestSnapshotSkippedOnAFreshDatabase` | `Open` a path that does not exist | Migrations run; no snapshot file; **`backups/` was not created** |
| `TestSnapshotFailureAbortsOpenAndTheMigration` | `downTo(t, db, 3)`, snapshot dir chmod `0500` | `Open` returns an error; re-`Open` with snapshots **off** reports `goose.GetDBVersion == 3` — the migration did not run |
| `TestSnapshotDisabledSkipsEvenWhenPending` | `downTo(t, db, 3)`, snapshot option not supplied, unwritable dir | `Open` succeeds and migrates to head; no file written |
| `TestSnapshotSizeGuardSkipsALargeDatabase` | `downTo(t, db, 3)`, `WithMigrationSnapshot(dir, 1)` (1-byte cap) | `Open` succeeds and migrates; no file; `MigrationSnapshotPath() == ""` |
| `TestSnapshotDoesNotLookLikeAChangeEvent` | Seeded DB, `downTo(t, db, 3)`, re-`Open` with snapshots on | Every pre-existing row's `created_at`, `updated_at`, `deleted_at`, `server_seq` byte-identical, and `counters.server_seq` unmoved |
| `TestDownToReachesTheRequestedVersion` | DB at head | `downTo(t, db, 2)` → `GetDBVersion() == 2`; calling it again at 2 is a no-op and does not error |
| `TestMigration00003DownLeavesRowCountsUnchanged` | **Existing test, rewritten onto `downTo(t, db, 2)`** | Unchanged assertions: `items` **and** `item_contexts` row counts unchanged (the rebuild-and-cascade guard) |
| `TestMigration00004DownPermutedOrder` | **Existing test, rewritten onto `downTo(t, db, 3)`** | Unchanged assertions |

### 10.3 API (`internal/api`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestM0RigServesAnAuthenticatedRoute` | The repaired `api_test.go` rig; `GET /api/items` with a real token | 200 and a JSON array — no nil-deref. Proves the follow-up is closed |
| `TestRestoredBackupServesResetToAnAheadClient` | Seed DB → `VacuumInto` a copy → write 20 more rows to the original → serve the **copy** → `GET /api/sync?since=<original cursor>` | `reset == true`; `changes == []`; a follow-up `?since=0` returns the copy's full state including tombstones |
| `TestResetIsFalseWhenCursorEqualsMaxSeq` | `since == MaxSeq` | `reset == false` (boundary: ahead means strictly greater) |
| `TestRestoredBackupKeepsTheServerNodeID` | `VacuumInto` a copy, `store.Open` the copy | `meta.node_id` is byte-identical to the source's, and `MaxHLC` seeding reproduces the same clock floor |

### 10.4 Frontend unit — restore recovery (`web/src/db`, `web/src/sync`)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `resetPullReEnqueuesALocallyNewerRow` | Mirror item at HLC `B`; pull page (reset mode) carries the same id at HLC `A < B` | Mirror row byte-identical (incl. `updated_at`); **exactly one** outbox entry for `(item,id)` with `updated_at === B`; `meta.hlc` unmoved |
| `normalPullStillNeverEnqueues` | Same setup, **no** reset mode | Mirror row untouched; **zero** outbox entries |
| `resetPullAdoptsAnOlderLocalRowWithoutEnqueueing` | Local HLC `A`, remote `B > A`, reset mode | Remote adopted verbatim (no re-stamp); zero outbox entries |
| `resetPullAdoptsAnEqualRowWithoutEnqueueing` | Local and remote `updated_at` identical, reset mode | Remote adopted; zero outbox entries |
| `resetReEnqueuesALocalTombstoneThatBeatsALiveServerRow` | Local row `live === 0` at HLC `B`; remote live row at `A < B`; reset mode | Mirror keeps `live === 0` and `deleted_at`; one outbox entry at `B`. **Mandatory lost-tombstone case** |
| `resetReEnqueuesAcrossEveryKind` | One locally-newer row of each kind (item, project, context, item_context), reset mode | Four outbox entries, one per `[kind+id]` |
| `resetFlagIsSetAtomicallyWithTheCursorDrop` | `GET` returns `reset: true` | `meta.cursor === 0` **and** `meta.reset_pending === true`, written in one transaction |
| `resetFlagSurvivesPagesAndClearsOnTheLastPage` | Reset, then two pages (`has_more: true`, then `false`) | `reset_pending` true after page 1; absent after page 2; **both** pages applied in re-enqueue mode |
| `resetPendingSurvivesATabDeathMidReset` | `meta.reset_pending` pre-set, ordinary pull with `reset: false` | The page still applies in re-enqueue mode, and clears the flag on `has_more === false` |
| `resetReEnqueueConvergesInOneCycle` | Full `syncOnce()`: reset pull re-enqueues 3 rows, next cycle pushes, server echoes `applied` | Outbox empty; mirror rows byte-identical to before the cycle; **no** fresh HLC minted |
| `resetReEnqueueDoesNotMintAnHLC` | As above | `meta.hlc` identical before and after; every re-enqueued entry's `updated_at` equals its mirror row's |
| `pageFailureDuringResetLeavesFlagAndCursorUnchanged` | Reset in progress, `applyPage` throws mid-page | Zero rows written, cursor unchanged, `reset_pending` still true |

### 10.5 Frontend unit — the keymap (`web/src/ui/keys.ts`, pure)

| Name | Expected |
| --- | --- |
| `everyRouteKindHasAHelpEntry` | `KEYMAP.screen` has a key for every member of `Route['kind']` (exhaustive; an added route fails the test) |
| `globalKeymapHasNoBareLetter` | Every global entry is a chord, `?`, `/` or `Escape` — no bare single letter |
| `globalKeymapHasNoMutatingAction` | Every global entry's `action` is `navigate` / `focus` / `overlay`; none is `write` |
| `chordPrefixDoesNotCollideWithAnyScreenKey` | `g` appears in no `KEYMAP.screen[*]` entry |
| `keysModuleImportsNothing` | Source scan: `keys.ts` has zero `import` statements |

### 10.6 Frontend component — the global keyboard layer

| Name | Scenario | Expected |
| --- | --- | --- |
| `gChordNavigatesToEachTab` | Table over `c/i/e/p/m` from `/inbox`, nothing focused | `location.pathname` becomes `/`, `/inbox`, `/engage`, `/projects`, `/more`; `location.reload` never called |
| `gAloneExpiresAfterTheWindow` | Press `g`, advance fake timers 1201 ms, press `i` | Route unchanged |
| `gThenUnmappedKeyCancels` | `g`, `z` | No navigation; `z` is not re-dispatched to the screen handler |
| `chordResetsOnRouteChange` | `g`, then tab-bar click to `/engage`, then `i` | No second navigation |
| `chordResetsOnWindowBlur` | `g`, `blur` event, `i` | No navigation |
| `heldGDoesNotQueueChords` | `keydown g` with `repeat: true` ×5, then `i` | Exactly one navigation |
| `noGlobalShortcutFiresWhileTyping` | Focus the capture input, type `g` then `i` then `?` then `/` | Input value is `gi?/`; route unchanged; no overlay |
| `escapeWhileTypingBlursAndNothingElse` | Clarify with the edit field focused, `Escape` | `document.activeElement` is no longer the input; **zero** writes (no undo fired) |
| `modifierChordsAreIgnored` | `Ctrl+g` then `i`; `Meta+e`; `Alt+p` | No navigation; `preventDefault` not called on any of them |
| `imeCompositionIsIgnored` | `keydown` with `isComposing: true` | No chord state, no navigation |
| `questionMarkOpensAndClosesTheOverlay` | `?` on `/engage`, then `?` again | Dialog appears with a "Global" section and an "Engage" section; second `?` closes it |
| `helpOverlayShowsTheCurrentScreensVerbs` | Overlay on `/projects/<id>` vs `/engage` | Project detail lists `a`, `[`, `]`, `j`, `k`, `Enter`, `Space`, `#`; Engage lists `j`, `k`, `Enter`, `/` and the `1`–`9` context toggles |
| `escapeClosesTheOverlayAndDoesNotReachTheScreen` | Overlay open on `/clarify`, `Escape` | Overlay closed; **zero** writes (clarify undo did not fire) |
| `overlaySwallowsEveryScreenVerb` | Overlay open on `/projects/<id>` with an action focused, press `#` then `Space` | Item not deleted, not completed; **zero** writes |
| `overlayRestoresFocusOnClose` | Focus a row, open, close | Focus returns to the element that had it |
| `slashFocusesTheScreensPrimaryInput` | `/` on `/projects`, `/engage`, `/` (after blur) | New-project input / filter bar / capture field focused respectively |
| `slashIsANoOpWhereNoPrimaryInputIsRegistered` | `/` on `/clarify` | Focus unchanged; no navigation; no error |
| `globalKeysIsNotInTheFirstCommit` | Profiler render of `App` at `/` | First commit is `Capture` alone; `document.addEventListener('keydown', …)` has **zero** calls at the moment `render()` returns |
| `globalKeysAddsOnlyAKeydownListener` | Mount/unmount `GlobalKeys` | Exactly one `keydown` listener added and removed; **zero** `pointerdown`/`touchstart`/`click` listeners; zero Dexie reads; zero writes; zero fetches |
| `globalKeysImportsNoDexie` | Source scan of `GlobalKeys.tsx` | No `db/`, `queries`, `mutate` or `fetch` reference (same shape as the TabBar rule) |
| `helpOverlayIsLazyLoaded` | Source scan of `App.tsx` and `GlobalKeys.tsx` | No static `ShortcutHelp` import |
| `moreScreenOpensTheShortcutOverlay` | Click "Keyboard shortcuts" in More | The same dialog opens (the touch-reachable path) |
| `documentedScreenKeysAllHaveAnEffect` | Per screen, fire every key in `KEYMAP.screen[kind]` at the mounted screen | Each produces an observable effect (focus move, state change, or a mirror write). A documented key that does nothing fails |
| `clarifyNoLongerHandlesQuestionMark` | `?` on `/clarify` | The global overlay opens; clarify's old inline help panel does not render (it is deleted) |
| `engageNumberKeysStillToggleContexts` | `1` on `/engage` with contexts seeded | Regression guard: the first context toggles in the URL; the global layer did not steal it |
| `tabBarUnchanged` | Source scan + render | `TabBar` imports only `../../nav` and types; no count badge; no key handling |

### 10.7 Frontend component — stalled section

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `stalledProjectsAppearInAPinnedSectionWithACount` | 4 projects: 2 active stalled, 1 active with a next action, 1 someday with none | Header "Needs a next action (2)" renders **before** the "Active" header in DOM order; both stalled projects inside it; the someday project is not |
| `stalledProjectIsNotDuplicatedInActive` | Same | Each stalled title appears exactly once in the whole list |
| `stalledSectionAbsentWhenNothingIsStalled` | Every active project has a next action | The string "Needs a next action" does not appear at all |
| `stalledSectionDisappearsWhenTheLastOneIsFixed` | 1 stalled project; add a next action through `mutate.ts` | The section disappears live — no reload, no fetch, and exactly one item row written |
| `stalledCountDecrementsLive` | 2 stalled; fix one | Header reads "(1)"; the fixed project moves into "Active" |
| `stalledBadgeStillRendersInsideTheSection` | 1 stalled project | The per-row "no next action" badge is still present (M4 behaviour preserved) |
| `deferredLeaderProjectIsNotInTheStalledSection` | Active project whose only next action has a future `defer_date` | Not in the stalled section (M5's date-blind leader rule); appears under Active with its next-action title. (`ProjectList` renders no date badge — the "Deferred until …" badge is `ProjectDetail`'s, covered by M5's `projectDetailBadgesDeferredLeaderAndIsNotStalled`.) |
| `nonActiveProjectsAreNeverStalled` | someday / done / dropped, each with no next action | None appears in the section, none badged |
| `projectGroupsSortDeterministically` | Projects inserted in scrambled order with colliding titles | Every group renders in `(title, id)` order — asserted against the scrambled insert order, and stable across a re-render. (The `id` tiebreak itself is proven by `projectGroupComparatorBreaksTitleTiesById`, a direct total-order test on `byTitleThenId`, because a component-level test cannot discriminate it — fake-indexeddb returns index queries in primary-key order and `Array.sort` is stable.) |

### 10.8 Frontend — test hygiene

| Name | Expected |
| --- | --- |
| `actWarningCollectorCapturesAMatchingMessage` | A synthetic `console.error('Warning: An update to X inside a test was not wrapped in act(...)')` lands in the collector; an unrelated `console.error` does not; the collector is cleared afterwards so the guard does not fail the suite |

**Suite-level gate (not a test case, a verification step):** run
`npm --prefix web run test` **three times consecutively**; every run must emit
**zero** `not wrapped in act` warnings. Three runs, because the current count is
measurably nondeterministic (27–32 across five runs today), and a single green
run proves nothing.

### 10.9 Tooling / manual

- `make verify` assertions V1–V12 (§7) against `make run`, then against the
  tunnel host.
- Manual checklist M-1 … M-13 (§7). M-7 (capture latency) and M-13 (the restore
  drill) are the two that decide the milestone.

---

## 11. What M6 does not do

- The weekly review workflow — guided sweep, "review each project", empty-the-
  inbox flow, review checklist, `last_reviewed_at`, snooze/dismiss. **v2.**
- Any new GTD feature, field, status, route or endpoint.
- Any migration, any `db.version()` bump, any wire-format change.
- Automated backup scheduling inside `gtdd` (no cron, no timer, no job — the
  operator's scheduler calls the command; the product still has zero
  schedulers).
- Backup encryption or off-site upload — restic does both, better.
- Lighthouse or Playwright in `make test`.
- Push notifications, the Badging API, Background Sync — still not wanted.
