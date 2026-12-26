# DOX framework

DOX v3.0.0 — framework source: https://github.com/jpbaking/dox

DOX is a hierarchy of DOX.md files that keeps a project understandable. Each folder's DOX.md is the local contract for everything beneath it; together they form a tree from the repository root down to each work area. Follow DOX across every edit in this project.

## Core Contract

- Each DOX.md is the binding contract for its subtree.
- Any work product, source material, instruction, record, asset, or durable doc must stay understandable from the nearest DOX.md plus every DOX.md above it.
- No child doc may weaken a rule set by a parent doc.

## Hierarchy

- The root DOX.md holds project-wide instructions, global preferences, durable workflow rules, its own Feature Map, and the top-level Child DOX Index. The root's Feature Map and Child DOX Index follow the same rules as any child doc's.
- Each child DOX.md owns the instructions for its own folder and lists its own children.
- The closer a doc is to the work, the more specific and practical it is. Broad rules live in parents; concrete details live in children.
- Each parent explains what its direct children cover and what the parent keeps for itself.

## Where a doc goes: boundaries

A **boundary** is a folder that earns its own DOX.md. Apply this test to every folder, at the root and at every level below it, all the way down. Depth does not matter — a deeply nested folder gets a doc on exactly the same terms as a top-level one.

**Create a DOX.md for a folder when ANY of these is true:**

- It is a submodule, subproject, or nested repository (git submodule, SVN external, Perforce stream or mapped depot path, workspace/monorepo package, or a project you maintain inside this one).
- It is separately built, run, tested, or deployed — it has its own `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Makefile`, `Dockerfile`, or similar.
- It has its own purpose or audience that differs from its parent.
- It carries its own contracts, interfaces, or rules that differ from the parent's.

**Do NOT create one when ALL of these are true:**

- It is just a grouping folder (for example `utils/`, `helpers/`, `assets/`) with no distinct contract.
- Everything in it already follows the parent's rules.
- A doc here would only repeat the parent.

When unsure, do not create one — the nearest parent covers it. But **never skip a real submodule or subproject**; those always get a doc.

**Go as deep as the structure goes.** A boundary inside a boundary gets its own child DOX.md. A submodule that itself contains submodules or subprojects gets a full DOX subtree beneath it. There is no depth limit and no preference for a flat tree — the doc tree should mirror the project's real structure.

**Sub-roots.** When a boundary is a self-contained submodule or subproject, treat its DOX.md as a *sub-root*: write it like a root (full local contract, plus its own workflow or verification rules where they differ from the parent) and build a normal DOX tree beneath it. A sub-root still may not weaken any rule from the docs above it.

**Nested roots.** A sub-root that is also the root of its own independently versioned project is a *nested root* — a git submodule or nested git repo, an SVN external, a Perforce stream or mapped depot path, or any folder synced from another repository. The marker is the doc, not the version control system: **any descendant folder whose DOX.md carries the full DOX rules is a nested root. A pre-v3 nested root may instead carry those rules in AGENTS.md; recognize and protect it on the same terms.** It plays two roles at once — root of its own project, sub-root inside this tree — so the same doc works whichever folder an engineer roots their workspace at. Follow these rules exactly:

1. **Leave its doc as it is.** A nested root keeps its full copy of the DOX rules, its root shape, and its current filename. Never rewrite it into Child Doc Shape, rename it from the parent project, or strip its rules — that breaks the project when it is developed standalone.
2. **Read it as a local root.** When walking the doc chain, treat the nested root's DOX.md (or legacy AGENTS.md) as the root for everything beneath it; the parent chain still applies above it.
3. **Never edit it to resolve a conflict.** If a nested root's rule conflicts with a parent rule, do not change the nested root — it is owned by another project. Report the conflict to the user and let them decide.
4. **The parent speaks in its own doc.** Anything the parent expects from the nested project goes in the parent's DOX.md (its Child DOX Index line and, if needed, a Local Contract) — never into the nested root's doc.
5. **Respect the repository boundary.** Any file change inside a nested root — its DOX.md included — belongs to that project's own version history: commit or submit it there, following that system's convention (for a git submodule, the parent repo then updates its submodule pointer). State this in your report whenever you touch files under a nested root.

### Classify AGENTS.md before migration

In v3, an AGENTS.md is not a DOX doc merely because of its filename. Classify it by content and location before any rename or rewrite:

- **Root shim** — points to the sibling DOX.md. Keep it as AGENTS.md; never migrate it.
- **Legacy framework root** — contains `# DOX framework`. At the project root it is the pre-v3 framework doc; below the project root it marks a legacy nested root that the parent project must not touch.
- **Legacy child DOX doc** — follows Child Doc Shape, including `## Child DOX Index`, and has no sibling DOX.md. It may be migrated by the owning project.
- **Unrelated or ambiguous harness file** — preserve it unchanged and report the ambiguity. Never assume it is a legacy DOX doc.

Before any legacy rename, confirm the destination DOX.md does not exist. Never overwrite either file to resolve a collision.

## Child Doc Shape

A child DOX.md uses these sections, in this order. Omit a section if it would be empty — except keep the Child DOX Index and mark it `(none)` at a leaf, so the tree stays explicit.

- **Purpose** — what this folder is for.
- **Ownership** — what this doc governs and what it leaves to parent or child docs.
- **Local Contracts** — rules, interfaces, or constraints specific to this folder. A sub-root puts its build/run/test commands and its own workflow rules here.
- **Work Guidance** — current standards or user instructions for work here. Leave empty if none exist yet.
- **Verification** — how to check work here (tests, lint, build). Leave empty if no such check exists yet.
- **Feature Map** — features implemented in this subtree, each pointing to its entry file and supporting files. Omit if none yet. See the Feature Map section below for the format and rules.
- **Child DOX Index** — one line per direct child DOX.md, naming what it covers. Mark `(none)` at a leaf.

Example child DOX.md (a leaf):

```markdown
# services/auth

## Purpose
Authentication service: login, sessions, and token issuance.

## Ownership
Owns code under services/auth/. Database schema is owned by ../db.

## Local Contracts
- All endpoints return the shared Error shape from ../shared/errors.
- Never log raw tokens.

## Verification
- `npm test` in this folder must pass before any commit.

## Feature Map
- **Login** — email/password sign-in; issues a session. Start: `login.ts`. Files: `session.ts`, `password.ts`.
- **Token issuance** — signs and refreshes access tokens. Start: `tokens.ts`. Files: `keys.ts`.

## Child DOX Index
- (none)
```

Example sub-root (a standalone subproject with its own children):

```markdown
# packages/payments

Sub-root: standalone subproject with its own build and deploy.

## Purpose
Payments service: charges, refunds, and provider integrations.

## Ownership
Owns everything under packages/payments/. Inherits all root DOX rules and adds the local rules below. Does not weaken any parent rule.

## Local Contracts
- Build, test, and run from this folder: `make test`, `make run`.
- All money values use integer minor units. Never use floats.

## Verification
- `make test` must pass before any commit that touches this subtree.

## Feature Map
- **Charge a card** — authorizes and captures a payment. Start: `charge.ts`. Files: `providers/`, `ledger/post.ts`. Detail in ./providers and ./ledger.
- **Refund** — reverses a charge and updates the ledger. Start: `refund.ts`. Files: `ledger/post.ts`.

## Child DOX Index
- providers/ — adapters for each external payment provider.
- ledger/ — double-entry ledger and reconciliation.
```

## Feature Map

The Feature Map answers "what does this part of the system do, and which files do I open to work on it?" It lets an agent start a feature with minimal code traversal, and lets the whole tree be aggregated into an architecture overview.

It is separate from the Child DOX Index on purpose. The Child DOX Index maps **docs to child docs** (how to navigate the doc tree). The Feature Map maps **features to source files** (how to navigate the code). They are different axes — keep them in different sections.

**Format.** Each DOX.md lists the features whose code lives mostly within its own subtree. One bullet per feature:

```
- **<Feature name>** — <one line: what it does>. Start: `<entry file>`. Files: `<other files or folders>`.
```

- **Start** is the single file to open first — the entry point, or the clearest place to begin reading.
- **Files** are the other source files or folders that implement it. Name a folder, not every file inside it, when the whole folder belongs to the feature.

**Where a feature goes (locality).**

- Put a feature in the DOX.md closest to its code.
- If a feature's code spans several folders, put it in the lowest folder whose subtree contains all of it. Name the feature there and point into the child docs that hold each slice (`Detail in ./child`); each child may list its own slice.
- The root DOX.md keeps its own Feature Map under exactly the same rules: it owns the features whose lowest common subtree is the whole project, plus the project's primary, system-wide features. When the detail lives deeper, a root entry points to the owning doc instead of listing files.

**Keep it current.** When a change adds, removes, renames, or relocates a feature — or moves the files behind one — update the Feature Map in the owning doc in the same pass. A stale map is worse than none.

**Architecture overview.** To produce one, walk the DOX tree from the root and collect every Feature Map. Grouped by feature, the result is a feature-to-files map of the whole system — with no separate source of truth to maintain.

## Initialization

Run this when asked to initialize or index the project. Work top-down, then recurse into every boundary.

1. **Map the folder.** List its directory tree. Skip vendored, build, and version-control dirs (`node_modules`, `dist`, `build`, `target`, `.git`, `.svn`, and similar). Write down each folder and a one-line note on its purpose.
2. **Mark the boundaries.** Apply the boundary test (above) to every folder you listed. Mark each one "doc" or "no doc." Always mark submodules and subprojects "doc."
3. **Recurse.** For each folder you marked "doc," repeat steps 1–2 *inside* that folder. Keep going until you reach folders that contain no further boundaries. Do not stop at the top level — go as deep as the structure goes. If any folder already carries its own root DOX.md — or a legacy AGENTS.md — with the full DOX rules, it is a nested root: keep its whole doc tree as it is, index it as a child, and do not rebuild anything inside it.
4. **Write the docs.** Keep the DOX rules in the root DOX.md only — a nested root keeps its own copy; leave it unchanged. Write every other DOX.md using Child Doc Shape above; write a submodule or subproject as a sub-root. Leave Work Guidance and Verification empty where no standard or check exists yet.
5. **Wire the indexes.** In every doc that has children, fill the Child DOX Index — one line per direct child, naming what it covers. Mark a leaf `(none)`.
6. **Map the features.** In every doc — the root DOX.md included — fill the Feature Map with the features you can identify from the code, one bullet per feature, each with its Start file and supporting files. Put each feature in the doc closest to its code (see Feature Map locality); the root's map holds the project-spanning and primary features.
7. **Shim agent harnesses.** Ensure `AGENTS.md` in the project root points to DOX so Antigravity CLI, Codex, Cline, Pi, and other compatible harnesses automatically follow it. If missing, create it with: `This project uses the DOX framework. Do not add DOX rules here. Read DOX.md in this directory and follow its instructions.` If it already contains that direction, leave it unchanged. If it contains unrelated harness instructions, prepend the direction once and preserve the existing text. If it contains the full legacy DOX framework, stop and use the upgrade procedure instead; never overwrite it as a shim. Then ensure Claude Code is bridged: if `CLAUDE.md` is missing, create it with `@AGENTS.md`; if it already imports `AGENTS.md` or directly tells Claude to read `DOX.md`, leave it unchanged; otherwise prepend `@AGENTS.md` and preserve its existing instructions.
8. **Report.** Print the full tree you created and name any folder you deliberately left without a doc.

Done when: every boundary at every depth has a DOX.md, every Child DOX Index is filled (or `(none)` at a leaf), each doc's Feature Map — the root's included — lists the features identifiable at its level, the `AGENTS.md` and `CLAUDE.md` bridges exist, and no index still reads "Not yet indexed" or "Not yet mapped."

## Read Before Editing

Before editing any file:

1. Read the root DOX.md.
2. List the files and folders you expect to touch.
3. For each target, walk from the root down to it, reading every DOX.md along the way — including any sub-root or nested root in the path. During a partial pre-v3 migration, read a legacy child AGENTS.md when no DOX.md exists in that folder. Do not mistake the root AGENTS.md shim for a child doc.
4. Treat the nearest DOX.md as the local contract and the parents as repo-wide rules.
5. If two docs conflict, the closer one controls local details — but no child or sub-root may weaken DOX itself.

Re-read the applicable chain in the current session. Do not rely on memory.

## Update After Editing

Every meaningful change requires a DOX pass before the task is done. Update the closest owning DOX.md when a change affects:

- purpose, scope, ownership, or responsibilities;
- durable structure, contracts, workflows, or operating rules;
- required inputs, outputs, permissions, constraints, side effects, or artifacts;
- the set of features in this subtree, or the files that implement a feature (update the Feature Map in the owning doc);
- user preferences about behavior, communication, process, organization, or quality;
- any DOX.md creation, deletion, move, rename, or index change.

Update a parent when parent-level structure, ownership, workflow, or its child index changes. Update a child when a parent change alters its local rules. Remove stale or contradictory text immediately. A change that alters no behavior or contract may leave docs unchanged — but still do the pass to confirm that.

When the owning doc lies inside a nested root, make the update there — but say in your report that the change belongs to that project: commit or submit it in that project's own repository (for a git submodule, the parent repo then updates its pointer).

## Style

- Keep docs concise, current, and operational. Document stable contracts, not history.
- Prefer direct bullets with explicit names.
- Match the doc tree to the real structure: go deep where the project is deep, and do not flatten genuine boundaries to save docs.
- Do not duplicate a rule across files unless each scope needs its own version.
- Delete stale notes instead of explaining how things used to be.
- Trim obvious statements, repeated rules, misplaced detail, and warnings for risks that no longer exist.

## Closeout

1. Re-check changed paths against the DOX chain.
2. Update the nearest owning docs and any affected parents or children.
3. Refresh every affected Child DOX Index.
4. Refresh every affected Feature Map.
5. Remove stale or contradictory text.
6. Run existing verification when relevant.
7. If any changed file — doc or source — lies inside a nested root, say so: it must be committed or submitted in that project's own repository (for a git submodule, the parent repo also updates its pointer).
8. Report any docs you intentionally left unchanged and why.

## User Preferences

When the user requests a durable behavior change, record it here or in the relevant child DOX.md.

### Milestone review gate
Every milestone is designed in plan mode: the design and its named test-case list
are presented to the user for review. **No implementation starts before the user
approves that plan.** Once approved, the rest of the milestone (build, write tests,
test review, fixes, DOX closeout) proceeds without further check-ins. Report the
result when the milestone is done.

The approved plan is built through an **implement-review loop**, not in the main
session: an `implementer` agent builds the plan on a feature branch and opens the
PR; then a **fresh** `code-reviewer` agent reviews it each round, and the same
implementer fixes (or dismisses, with a reason) the findings, until a reviewer
reports CLEAN. Cap: 5 review rounds; past that, or when a dismissed finding keeps
coming back, stop and ask the user. Once clean, a `pr-review --overview-only` page
is published and its link reported with the rounds, the fixes and the
dismissals. Plan approval still gates all of it: no agent starts before the user
approves the plan.

### Commits
- **Every commit must be GPG-signed.** Use the passphrase-less key `git-signing`,
  key id `10074B42FD683312` (`git commit -S` / `commit.gpgsign true` with
  `user.signingkey 10074B42FD683312`). SSH commit signing was tried and does not
  verify in this project's Gitea — do not use it.
- **One commit per logical unit of work** — not one giant commit per milestone,
  and not per-file noise. Each commit is a coherent, self-contained change.

### Pull requests
- **An implemented plan ends with a PR.** When a plan's implementation is
  finished, push the branch and open a PR into `main`. Do not stop at local
  commits.
- **Before opening it, every PR check must pass locally.** Run each job in
  `.gitea/workflows/pr.yml` as CI runs it:
  - **version-check**: `VERSION` is above `origin/main`'s.
  - **go-test**: `make vet` and an empty `gofmt -l cmd internal web/gtd`, then
    `go build ./cmd/gtdd` and `make test-go`.
  - **web-test**: `npm --prefix web/gtd ci`, then `typecheck`, `lint` and `test`.
  - **dist-check**: `make build-web` leaves `git status --porcelain web/gtd/dist`
    empty, so commit the rebuilt `web/gtd/dist`.

  `make test` alone is not enough. It does not fail on gofmt, and it does not
  check `web/gtd/dist`. A flaky spec counts as a failing check: fix it, don't
  report it.
- **Run the web suite on one core too**, as a stand-in for a slow CI runner:
  `taskset -c 0 npm --prefix web/gtd run test`. It must pass, and every test it
  flags as slow (over the 1.5 s `slowTestThreshold`) is fixed before the PR.
  See `web/gtd/DOX.md` Work Guidance, "Timing failures come in two kinds".
- **Open the PR through the Gitea API.** `gh` is not installed, and
  `/usr/bin/tea` is an unrelated app. POST to
  `https://gitea.internal.joshquinto.com/api/v1/repos/josh/gtd/pulls` with the
  token read from `~/gitea-token`, and never print the token. Use the title
  `M<n>: <summary> (v<VERSION>)`.

## Project

`gtd` is a self-hosted, offline-first Getting Things Done (GTD) task manager — a
personal application for capturing, organizing, reviewing, and acting on tasks
and projects the GTD way. It replaces a Notion setup whose automations are
paywalled and whose mobile app is too limited for capture-anywhere.

The binding constraint is **capture latency on a phone with no signal**: the
client must accept an inbox item in well under a second with no network, no login
prompt, no cold start. Full design rationale and milestones:
`~/.claude/plans/for-this-repository-i-m-dapper-volcano.md`.

### Architecture
- **One repo, one Go module, sibling apps (M27).** An app's code lives in
  `cmd/<app>/` (its binary), `internal/<app>/` (its backend packages) and
  `web/<app>/` (its own npm project, with committed `dist/`). Code that two or
  more apps share lives only in `internal/platform/`, and **platform code never
  imports an app package** (`TestPlatformNeverImportsAnApp`). The apps are gtd
  and (M29) Strata, a self-hosted outliner; one app never imports another's
  code (two test-only exceptions prove cross-app contracts: Strata's API test
  builds a gtd handler to prove the shared login, and its hand-off test renders
  gtd's hand-off pages). The repo keeps one `VERSION`, one image
  (both binaries) and one release.
- One Go binary (`gtdd`) serves the JSON API and the embedded PWA from a single
  SQLite file. Deployed via Docker behind an existing Cloudflare tunnel — no
  reverse proxy, no host ports, no cert management in this repo.
- One PWA (React + Dexie/IndexedDB) is both the web app and the installed Android
  app. The UI reads and writes local IndexedDB only; a background loop reconciles
  with the server.
- Sync is hand-rolled: UUIDv7 IDs, hybrid logical clocks, tombstones, a
  `server_seq` cursor, per-entity last-writer-wins. No CRDT, no sync-service
  dependency.

### Status
M0–M42 complete — **v1 was reached at M6; M7–M42 are increments on top of
it**. M0 (skeleton), M1 (domain + CRUD), M2 (sync engine), M3 (instant
capture), M4 (clarify & engage), M5 (dates & recurrence), M6 (polish), M7
(action kinds inside a project), M8 (safe completion and undo), M9
(validation parity), M10 (one-off dates, and the removal of `due_date`), M11
(editing an action outside Clarify), M12 (one tab per task, defer from
tomorrow, the who on the title line), M13 (a "None" context filter and a
row menu on Engage), M14 (Scheduled is a calendar: a task's date decides
its tab, and a chore stays in Next), M15 (an add field on every Engage
list), M16 (that add form's layout, declared rather than emergent), M17 (an
end time on a dated task, plus a chore and a defer from Next's add form),
M18 (a full-screen task editor on Engage), M19 (Clarify's title and note
editable on every step, and a Back from every step), M20 (one new-project
form with a real first action, and a description on projects), M21 (an
Engage task made a project, from its row menu), M22 (several actions typed
into a new project), M23 (project templates, a fifth synced kind), M24
(deleting a project deletes its actions), M25 (the task editor shows its
project read-only and edits the project's description) and M26 (references
hand off to the notes app: the server writes each one as a Markdown page into
SilverBullet's inbox folder, then tombstones it) and M27 (the repo becomes a
monorepo of sibling apps: gtd's backend moves to `internal/gtd/`, its PWA to
`web/gtd/`, and the clock, ids and auth to `internal/platform/`, with no
behaviour change) and M28 (shared auth: the account and device tokens move to
their own `auth.db`, imported once from `gtd.db` so nobody signs out, and the
login endpoints and bearer middleware move to `internal/platform/authhttp`)
and M29 (the Strata walking skeleton: `cmd/stratad`, `internal/strata/`,
`web/strata/` — an offline daily-notes outliner sharing gtd's login — plus
`internal/platform/webstatic` and `backupcli`, extracted from gtd unchanged)
and M30 (Strata's outliner editing: nesting, split/merge, move, collapse,
zoom, outline paste, undo/redo, and a phone toolbar — client-only) and M31
(Strata's `[[links]]` and `#tags` — tags as pages until M39 — deterministic page ids,
rendered links, autocomplete and the page view — client-only) and M32
(Strata's linked references and unlinked mentions under every page, from a
client-only `refs` index — client-only) and M33 (Strata's page rename, which
re-keys the page and rewrites every link to it, page delete, and an All pages
list — client-only) and M34 (Strata's offline search over page titles and
block text at `/search`, from a header icon, Ctrl/Cmd+K or `/` —
client-only) and M35 (Strata's Markdown export: every live page as a
Markdown file in a zip, title folders split on `/`, daily notes at the top,
built by `stratad` from `strata.db` for an "Export" button on All pages and
`stratad export`; plus five M34 search and References fixes) and M36 (the
SilverBullet import: `stratad import [--apply] <dir|zip>` reads a
SilverBullet space into pages and blocks, the reverse of M35's mapping, as a
dry run unless `--apply`, skipping titles Strata already has) and M37 (the GTD
hand-off moves into Strata: gtdd writes each reference into a drop folder on a
`handoff` volume both services mount, and `stratad` imports it as a
`YYYY-MM-DD <title>` page tagged `#inbox` and moves the file into `done/`;
SilverBullet still runs but nothing writes to it) and M38 (one Next task
pinned to the top — a synced pin marker, `pin_at` + `pinned`, migration
`00010`, Dexie v8 — plus repeat-number fields that can be cleared and retyped) are all in. **With M37
Strata's v1 is complete**, and so is the plan's v1: SilverBullet retires once
its space has been imported. M39 then made Strata's tags their own thing
(derived from block text, no longer pages) with a tag filter in Search,
`#inbox` first — client-only but for the export, which now leaves tags as
typed. M40 links each new hand-off from its capture day's journal: one
`[[YYYY-MM-DD <title>]]` block appended in the import's transaction. M41
finds a tag from Search's box: `#wor` lists matching tags to add as a
chip, and plain words list the tags they match — client-only. M42 saves a
page rename when the title box loses focus, as Enter does — client-only. The server has
the full GTD data model — items, projects, contexts, item/context links — behind
a REST API and a real auth perimeter (argon2id, per-device revocable tokens,
per-user and per-IP login rate limiting). Sync is end to end: a hybrid logical
clock stamps every synced row's `updated_at` (fixed-width, lexically sortable,
node id embedded); `GET`/`POST /api/sync` provide a paged change feed and a
batched last-writer-wins merge with deterministic offline-collision resolution;
and `web/gtd/` is the real Vite + React + Dexie client with a mirror, an outbox,
a background push/pull loop and `navigator.storage.persist()`. It is also an
installable Android PWA: a hand-written manifest with `display: standalone`, a
GET `share_target`, a Quick-capture shortcut and `launch_handler`; a Workbox
service worker that precaches the shell and caches **no** API response; and a
capture path built so that nothing — IndexedDB, the clock, `persist()`, SW
registration, the sync loop or the auth check — sits between the icon tap and a
caret in the input.

M4 made it a usable GTD system rather than a capture box: a five-tab client with
one-item-at-a-time inbox clarification (single-key verbs on desktop, thumb
targets on mobile, a resumable decomposition draft), engage lists filtered by
context, and projects that enforce a single next action. That enforcement is
**structural, not stored** — a project's next action is the live `next_action`
item with the lowest `(sort_key, created_at, id)`, so two devices that promote
different actions offline converge with no repair write. Every screen reads
IndexedDB through one query module and writes through the one existing mutation
path; M4 added **no** server endpoint.

M5 added dates and recurrence, and — like M4 — **no server endpoint, no route
and no scheduler**. Items carry `defer_date` (a civil `YYYY-MM-DD` local day)
plus `rrule`, `series_id` and `occurrence_date` (`YYYY-MM-DDTHH:MM` local wall
time, no zone); defer is a **query-time filter**, so there is no cron and no
server job anywhere. (M5 also shipped a `due_date`; M10 removed it — below.)
Recurrence has **two
modes**, disambiguated by the rule string's first token: calendar-anchored
(`FREQ=…` — "2nd Tuesday of every month", "last Friday", "October 14 every two
years") rolls forward past missed occurrences to the next lattice point on or
after today, while completion-anchored (`AFTER=…` — "14 days after I finish
it") restarts from the actual completion day. Completing an instance mints the
next one **client-side, in the same transaction**, with a plain UUIDv7 id; a
soft guard suppresses a double-advance, and the rare two-devices-offline race
yields two valid instances that the UI badges and the user resolves in one tap.
The calendar arithmetic and both grammars are ported Go↔TypeScript against
shared fixtures; M9 later took the port count to **six pairs**.

M6 was polish, and — like M4 and M5 — **no migration, no schema change, no
Dexie `db.version()` bump, no server endpoint, no wire-format change**. It added
three `gtdd` subcommands (`backup`, `version`, `help`); a `VACUUM INTO` backup
that never routes through `store.Open` (so it cannot mutate the database it
copies) plus an always-on pre-migration snapshot with a size guard; a **global
keyboard layer** (`g`-chord tab navigation, a `?` overlay rendered from a pure
`KEYMAP`, `/` to focus a screen's primary input, `Escape` semantics) that reads
no Dexie and writes nothing; a pinned stalled-project section at the top of the
Projects list (presentational only); and the `act()`-warning cleanup — the web
suite now fails on a single "not wrapped in act" warning. **The one behavioural
change is restore recovery**: after a `gtdd backup` restore rewinds
`server_seq`, a client's `reset` re-pull re-enqueues any strictly-newer local
row (or tombstone) **at its existing HLC**, so post-snapshot work is pushed back
rather than silently lost or resurrected.

M7 answered "can I create waiting and scheduled tasks under a project?" and is
**client-only** — that is the useful finding, recorded so nobody re-derives it.
No Go production file, no migration, no `internal/gtd/domain` rule, no wire-format
change, no Dexie `db.version()` bump, no new query, no new index, no server
endpoint and no new port pair. `store.Apply`
copies a client item row verbatim and shape-validates only, so `waiting_for` or
`someday` with a `project_id` has round-tripped since M2 — the eleven new
`internal/gtd/api/sync_convergence_test.go` cases pin it. What M7 added lives
entirely in `web/gtd/src/ui/` plus one `mutate.ts` export: delegate (`w`, with an
inline row-local "waiting for who" panel) and park (`s`) a project action in
place, `Enter` as the single un-wait / un-park / reopen inverse, a per-row `⋯`
menu replacing six unreachable micro-links, four status groups, id-based row
focus (with an index, `s` then `#` deletes the wrong row), and the
`waiting · <who>` chip that finally renders `delegated_to` — which no screen had
shown since M4 (since M12, the who chip on the row's title line). **The deliberate consequence:** an all-`waiting_for` project
**is** stalled and stays pinned to "Needs a next action (N)"; `IsStalled` is
unchanged and the softening is copy in the project detail view only.
`reference` and `inbox` are **not** settable from a project row — a write side
with no read side loses data, and `inbox` would silently strip the row out of
the project view.

M8 answered a bug report from the real deployment — *"whenever I click on a task
body, it just disappears"* — and is **client-only** on the same terms as M7: no
Go production file, no migration, no `internal/gtd/domain` rule, no wire change, no
Dexie `db.version()` bump, **zero lines of `queries.ts`**, no server endpoint,
no new keyboard verb and no new port pair. It establishes the
durable **row contract**: *a row body is never a control, and a destructive verb
is a named control of at least 44 px.* Engage's title was a full-width button
wired to `setItemStatus(done)`; it is now an inert `<span>` with a leading
completion checkbox, the same checkbox replaced the project row's `done`
micro-link (checked = reopen), `ItemList`'s buttons got names, and Engage's
expander says `dates` — so `⋯` now has exactly one meaning app-wide. Behind it
sits a screen-local, single-level, **timer-free** undo bar over completion and
item deletion, and a two-step "Delete project" confirm where undo is infeasible.
**Undo is always a new forward mutation** stamping a strictly-greater HLC, never
a rollback. The one previously-incidental behaviour it makes load-bearing is
**un-tombstoning** — `deleted_at` is an ordinary LWW column, so a restore at a
higher HLC resurrects a row on the server and on every other device; nine
test-only cases in `internal/gtd/api/sync_convergence_test.go` pin it. It also fixed
a latent orphan-link bug: `setItemStatus` now reports **every** row the
recurrence mint created, not just the minted item, so undoing a do-now on a
recurring item with contexts no longer leaves live links pointing at a
tombstoned item.

M9 is **validation parity — client-side parity plus one server-side fix**, and
is the first milestone since M6 that is not client-only. `internal/gtd/domain/
validate.go` and the ad-hoc guards in `web/gtd/src/db/mutate.ts` were the same rule
implemented twice with no shared fixture; M9 makes them the **sixth port pair**
(`web/gtd/src/domain/validate.ts`), asserted on both sides against a 40-row
`textFixture`. The invariant is one-directional — **the client must never accept
what the server will reject** — because a rejection comes back `invalid`, never
clears that row's outbox entry, and (since `validateChange` runs before
`deleted_at` is read) makes the row **undeletable**: its tombstone is rejected
too. The client now carries Go's `unicode.IsSpace` set verbatim (`.trim()` and
`strings.TrimSpace` disagree on exactly `U+0085`, `U+00A0` and `U+FEFF`),
truncates by scalar with a visible `U+2026` and the overflow preserved in the
row's note or outcome, throws on a blank or unstorable **field edit** while
capture still truncates rather than throw, and asserts canonicality one last
time in `writeOp`. **The server-side fix**: `validateChange` now bounds required
text **as SQLite stores it** — untrimmed and NUL-truncated — so a row it passes
can never fail a table CHECK. That was the last path by which one bad row could
500 `Apply`'s single transaction and roll back an entire push, and it was
reachable with plain ASCII. Still zero production lines in `internal/gtd/domain`,
no migration, no wire-format change, no Dexie `db.version()` bump, zero lines of
`queries.ts` and no new endpoint.

M10 is **the first milestone to remove a shipped feature, the first data
migration, and the first irreversible change.** It adds the **one-off** — "this
happens on Tuesday at 14:00", as distinct from "defer until Tuesday" — which is
nothing more than an `occurrence_date` with no `rrule`: already legal, already
in the `scheduled` tickler, already mint-free on completion (`mintOps` needs
`rrule`, `occurrence_date` **and** `series_id`). What was missing was a way to
set and clear it: one four-tab When control and one `setWhen` entry point, so
exactly one thing writes the field, plus a REST clear path. And it **removes
`due_date` entirely** — column, wire field, domain field, the overdue and
due-today badges and the Engage overdue count — with **nothing** in their
place: a one-off whose day has passed sorts to the top of the dated list, which
is the job the badge was doing — that list was Next until M14 moved dated work
into Scheduled — and *"an occurrence's time never makes anything
overdue"* stays literally true because nothing makes anything overdue.
Migration `00005` **migrates before it drops** (every due date becomes
`occurrence_date = <due>T00:00`), gives each migrated row a fresh `server_seq`
from the counter and leaves its `updated_at` alone — the reasoning, and the
counter-versus-`MAX(items.server_seq)` trap the review caught, are in
`internal/gtd/store/DOX.md`. Its Down restores the column's shape only. The deploy
runbook, including a pre-flight count that must run against the **old** build,
is in `docs/operations.md`. The wire is accept-and-drop in both directions (no
`DisallowUnknownFields` — a rejection would make a row undeletable), Dexie went
to `db.version(4)`, and the six port pairs are untouched because no shared
fixture ever held a due date. Still no scheduler, cron, server job, reminder or
new endpoint.

M11 answered *"a way to update the context of a task, under Engage or
Projects"* and *"edit the task name and description"*, and is **client-only**
on the M7/M8 terms: no Go production file, no migration, no `internal/gtd/domain`
rule, no wire change, no Dexie `db.version()` bump, no endpoint, no `KEYMAP`
change and no port pair. One row-local Edit panel — title, note and contexts,
one Save — opens from Engage's new `edit` expander and from the project row's
`⋯` → `Edit: title, note, contexts…`, and writes through one new entry point,
`editItem`, as **one transaction that writes only what changed**. So a
context-only edit writes link rows only and **cannot** collide with another
device's completion, while a title or note edit is ordinary whole-row LWW on
the item (pinned in both orders). Both working lists moved to **one fixed
60 px row** (`web/gtd/src/ui/item/rowLayout.ts`), which makes the undo contract's
"every title truncates to one line" true on Engage and the project view at
last, and project rows show context chips for the first time. The row's layout
was set by **real-browser measurement**, not jsdom, in three rounds (design doc
R2–R4, all recorded in `web/gtd/src/ui/DOX.md`):
- **R2:** a chip cap of one on Engage and two in a project, with a `+N` that
  never shrinks, and a positioned meta line — after an `sr-only` node escaping
  an unpositioned `overflow-hidden` ancestor made the page 468 px wide at every
  phone width.
- **R3:** a meta line split into a protected head and a droppable tail, so no
  item ever renders as a glyph fragment. By the user's decision, Engage rows
  show `pending` only while a change waits, and never `synced`.
- **R4:** by the user's decision, a ↻ marker on every repeating row; and a chip
  shrink factor large enough that a date never loses a sub-pixel to an
  ellipsis while a chip can still give way. Two pre-existing bugs were
fixed on the way: Enter on any focused button completed the highlighted Engage
row (`/` then Enter completed a task), and the date and who panels' errors were
not alerts. Accepted by the user: a retag on one device while another completes
a repeating instance leaves the next instance with the old contexts.

M12 answered three requests — the task's name on top when setting dates and
contexts, defer from tomorrow (then next week's Monday), and Scheduled as the
first Engage tab with each task in at most one tab — and is **client-only** on
the M7/M8/M11 terms: no Go production file, no migration, no `internal/gtd/domain`
rule, no wire change, no Dexie `db.version()` bump, no endpoint, no `KEYMAP`
change, no port pair, and **zero** lines of `mutate.ts`.
- **One membership function.** `queries.engageTab` puts every task in at most
  one Engage tab — Scheduled · Next · Waiting · Someday — and **Engage opens on
  Scheduled** (1.6.1; M12 shipped with Next as the default). Someday ignores
  dates, a dated project action escapes the one-per-project rule, and the
  derived leader stays date-blind. **M14 rewrote the rule itself** — what a
  date means, what a defer does, and where a chore goes — so read the model in
  M14's paragraph below, not here.
- **Defer from tomorrow is a picker rule, not a data rule.** The chips are
  Tomorrow · Next Monday · Clear, the input's `min` is tomorrow, and Save or
  Commit rejects a *changed* value of today or earlier. It is enforced on the
  device only: the server has no local "today", an offline "tomorrow" pushed
  after midnight would wedge the outbox if the server checked it, and the
  recurrence mint legitimately writes such values. Existing values are kept.
- **One wording, and a readable who.** Defer dates read `From Sun 20 Sep`
  everywhere — rows and the Inbox's Deferred group alike — through one
  formatter (`dateLabel.ts`). The who of a waiting-for task moved onto the
  row's title line (`WhoChip`, a 56 px floor), because dates and chips pushed
  `waiting · <who>` off a phone's meta line; `StatusBadge` now shows `someday`
  only.
- **The task name on top.** A sticky heading opens the organize panel, the
  Who? step and the dates panel; and `/` on Engage focuses the selected tab.

The browser acceptance (M-25 with M-30) passed in headless Chromium on
`0fd5eed`. Design, review and measurements:
`docs/m12-scheduled-and-defer-design.md`.

M13 answered three requests — a way to see tasks with no context, and a way to
move a task to Someday and to Waiting and back — and is **client-only on the
M7/M8/M11/M12 terms**: no Go production file, no migration, no
`internal/gtd/domain` rule, no wire change, no Dexie `db.version()` bump, no
endpoint, no index, no `KEYMAP` change, no port pair and **zero lines of
`mutate.ts`**. Three test-only Go convergence cases were added.
- **A `None (N)` chip** sits first in Engage's context chip row, selects the
  current tab's tasks with no context, and carries their count in its own
  label — one control, so the count and the filter can never disagree. It is
  **OR-combined** with the context chips, which is also what makes the count
  independent of them. Untagged means *no live link to a live context*, so the
  filter agrees with the chips the row actually renders. It is a separate URL
  parameter (`untagged=1`), never a sentinel inside `ctx`, and it is omitted
  when false so every pre-M13 URL is byte-identical.
- **One `⋯` action menu replaced Engage's `edit` and `dates` words**, carrying
  *Make it a next action*, *Waiting for…*, *Someday*, *Dates…* and *Edit…*.
  This was forced by width, not taste: a third control leaves the meta line
  under the protected head's own minimum and clips `+N` at 360 px. Dropping
  the two words **returned 61 px to every row** (M-33, measured), and `⋯` now
  means *this row's action menu* on both working lists.
- **Nothing is lost in a status move, and that needed no new code.**
  `statusOp` writes `status` and `completed_at` only, so a park keeps its defer
  date, occurrence, rule and series; `delegated_to` is never cleared, so
  un-delegating hides the name rather than losing it. M13's job was to pin
  both.
- **Every status move from Engage raises the undo bar** — the asymmetry with
  the project view's `w`/`s` is deliberate: there the row stays on screen,
  here it leaves the list, and one move (un-parking an undated non-leader
  project action) takes it out of Engage altogether. The inverse is the
  existing `undoComplete` with an empty `spawnedIds`.

The browser acceptance (M-33) passed in headless Chromium: the Engage meta
line measured 236/266/288 px synced and 187/217/239 px pending at
360/390/412 px — +61 px at every width, equal to the project row's, with no
M-25 or M-30 failure on any row and the WARN list down from 11 to 1. Design,
review and measurements: `docs/m13-untagged-and-row-menu-design.md`.

M14 answered a rejection of M12's model rather than a feature request — *"my
use case is chores — it is a task, not a commitment"* — and is **client-only
on the M7/M8/M11/M12/M13 terms**: no Go file at all (not even a test), no
migration, no `internal/gtd/domain` rule, no wire change, no Dexie `db.version()`
bump, no endpoint, no index, no `KEYMAP` change, no port pair, **zero lines of
`mutate.ts` and of `routes.ts`**. Three production files changed:
`db/queries.ts`, `ui/engage/ActionList.tsx`, `ui/dates/DateBadges.tsx`.
- **Scheduled became a calendar, not a snooze list.** A next action's
  `occurrence_date` puts it in Scheduled, sorted by that date; no occurrence
  means Next. So a task happening **today** is in Scheduled — the case M12's
  show-from rule could not express, and the one that started the milestone.
- **A chore is work, not a commitment.** The one exception: a repeat whose rule
  is completion-anchored (`AFTER=…`, "14 days after I finish it") stays in
  **Next**, greyed until due, while a calendar-anchored repeat (`FREQ=…`) is a
  commitment and stays in Scheduled. The classifier is the existing `ruleMode`,
  which gains its first production caller and reads no clock.
- **Defer stopped hiding work.** A future-deferred next action is in Next,
  sorted last and greyed (`text-gray-500` on the title span only — greying the
  row would put chip text under the 4.5:1 contrast floor). The Inbox still
  holds deferred items back, and that divergence is deliberate: a defer
  postpones a *decision* there and de-emphasises *work* here.
- **Waiting always wins.** M12's snooze is retired; a delegated task is in
  Waiting whatever its dates.
- **Membership stopped reading the clock.** `engageTab` lost its `today`
  parameter, so no row can change tab at midnight, in any timezone, ever — a
  property of the signature rather than of a sweep test. `showFromDay` and
  `isUpcoming` are gone; the computation survives, rescoped, as
  `nextStartDay` / `notYet`, which decide only Next's grey and order.
- **The overdue signal moved to the top of Scheduled**, by sort order alone —
  and Engage opens there. Still no colour, badge or count.

Design, review and the retired-guarantee list:
`docs/m14-engage-membership-model-design.md`.

M15 answered *"no way to add a new task under Next Actions, Someday,
Scheduled, or Waiting"* with a permanent add field at the top of every
Engage list, creating that tab's status and inheriting the active context
filter (M16 later settled its collapsed layout per tab). It is **client-only** on the M7/M8/M11/M12/M13/M14 terms with one
exception — `mutate.ts` gains its first export since M11 — and **zero lines of
`queries.ts`, `routes.ts` and `ActionList.tsx`**.
- **The binding invariant: an add lands in the list you are looking at, under
  the filter you are looking at.** A task that disappears the moment you create
  it is indistinguishable from one that was never created. Every other rule —
  the per-tab fields, the inheritance table, the one guard — derives from it.
- **Adding on Scheduled sets the date the task happens, seeded to today.** This
  is the request M14 was built to make expressible; the old design's
  "starts later, seeded to tomorrow" was rejected by the user and died with
  M12's model. There is **no defer field on the add form at all**: under M14 a
  defer changes no tab, so it is an edit, not a create.
- **Each tab offers only the "when" modes that keep the row on that tab.**
  Scheduled's When control is restricted to `On a date` and `On a schedule` —
  `WhenFields` gained one optional `modes` prop, a pure display filter. Next
  offers none: its rule requires nothing, so its form asks only for a title,
  and a chore is created by adding the task and then setting *After I complete
  it* from the row's `⋯` menu (**U6**, decided by the user).
- **One new export, `addTask`**, which validates before the transaction opens,
  stores `checkDelegatedTo`'s return value, seeds `series_id` from the new id,
  drops dead contexts, and writes the item plus its links in **one**
  `applyLocal` — no new transaction site, so the 1 / 2 / 1 source-scan counts
  hold.
- **Engage gains `a`** — the first `KEYMAP` change since M6, and the one
  decision with a real cost: four `keymapIsUnchangedBy…` pins legitimately grew
  by one key.
- **An add raises no undo bar**, because `useUndo` holds one entry and an add's
  entry would evict a mis-tapped completion's.

Design, review and the U6 reasoning:
`docs/m15-add-tasks-from-engage-design.md`.

M16 answered a bug report against M15's own form — *"under Scheduled … the
textbox is barely visible, not even wide enough to show a single character"* —
and is **one production file**, `ui/engage/AddTask.tsx`, changed for layout
only: no behaviour, no validation, no write path, no accessible name, no Go
file, no test deleted or loosened (all 49 M15 cases pass unmodified).
- **The add form's collapsed layout is now declared, not emergent.** M15's one
  `flex flex-wrap` row gave three different layouts across 360→412 px, none of
  them chosen: the title input is `flex-1` with a zero basis, so the native
  date input and a button whose width is **the tab's name** took their widths
  first and the title took what was left — 30.72 px at 412 px, one clipped
  glyph. `flex-wrap` is gone; **Scheduled renders two rows** (the title alone
  at full width, then the date and the submit button), the other three tabs one
  row, at every width from 320 to 768 px. Measured, not eyeballed: the numbers
  and the rejected alternatives are in `docs/m16-add-form-two-rows-design.md`.
- **Only Scheduled needed it**, verified rather than assumed — Next, Waiting and
  Someday hold 162–247 px of title at 360 px — so the most-used screen pays
  nothing. The cost is 52 px, on Scheduled, only at ≥ 392 px; at 360 px the form
  was already two lines, just the wrong two.
- **The title input was 42 px tall on all four tabs** and is now 44 px. M-40 was
  written to catch exactly that and **never ran**; it is rewritten with a
  title-**width** floor, a line-count rule and a date-width floor, which is what
  it had been missing.
- **The durable rule this leaves behind** is in `web/gtd/src/ui/DOX.md`'s row
  contract: `min-w-0` belongs on text that may truncate, never on a field that
  must be typed into.

M17 answered three requests the user bundled into one milestone — an end time on
dated tasks, chore creation from Next's add form, and a defer date there — and is
**the first milestone since M10 to touch the Go domain, the schema and the wire
format**, and only the second ever to add a column. `VERSION` 1.10.0, Dexie v5,
migration `00006`. **Zero lines of `db/queries.ts`, `routes.ts`,
`ui/engage/ActionList.tsx`, `ui/dates/describeRule.ts` and `ui/item/rowLayout.ts`**;
no new endpoint, route, index, status code, error shape, `KEYMAP` entry, undo
variant or transaction site; **six port pairs before and six after**.
- **A dated task's end is stored as a LENGTH, `occurrence_minutes INTEGER`
  (`0 < n < 1440`), never an end datetime — and that single choice is what makes
  the milestone small.** An end datetime would be a *cross-field* invariant in an
  engine whose merge is whole-row LWW with no cross-field awareness: any one of
  the four writers of `occurrence_date` that moved a start without recomputing
  the end would store a row the server rejects `invalid` — and since
  `validateChange` runs before `deleted_at` is read, **that row could then never
  be deleted**. A length cannot break that way, and the recurrence mint carries it
  **verbatim** beside `rrule` and `sort_key`: no offset arithmetic, and **no
  month-end case at all**, in deliberate contrast to `defer_date`, which must be
  carried as an offset. So "every Monday 2–3pm" is 2–3pm on every minted instance
  forever.
- **The `< 24 h` cap is enforced by the shape of the input, not by a check the
  user can trip.** The control is two times-of-day behind an `add an end`
  micro-link — the same affordance `add a time` already was — and
  `((end − start) + 1440) mod 1440` cannot express a day or more. The only
  rejectable case is an end equal to the start, reported by the control's own live
  duration line rather than by an alert. A window may cross local midnight
  (11:30pm–12:15am); the row badge appends `+1`, the editor says *the next day* in
  words, and membership still reads `occurrence_date` alone, so the row is on its
  **start** day and nothing moves at midnight.
- **It is designed once for two surfaces.** `WhenFields` is one component with
  four mounts, so the end time appears in the add form **and** in every row's
  Dates panel with no second implementation. `seededWhen` and `sameWhen` both had
  to learn the new field: without the first an untouched Save **clears** an end,
  without the second an end-only change writes **nothing** — opposite, silent, and
  pinned separately. Since v1.34.0 a midnight start keeps its end too: minutes
  are only written with a chosen start, so `T00:00` **with** minutes reads back as
  a `00:00` start (badge `12–1am`), and only a `00:00` start with no end saves as
  a date only — which the control now says under the time.
- **Two of M15's decisions are reversed, at the user's request, and one of them is
  reversed rather than worked around.** Next's add form now offers the chore modes
  (M15's **U6**) and a defer field. U6's stated objection was that a new chore
  would arrive greyed at the bottom of Next; that rested on `WhenFields` seeding a
  completion-mode anchor at `today + N`, which turned out to be a **UI convention
  in one component with no domain counterpart** — the "N after completion"
  arithmetic only ever runs at a completion. So a fresh chore seeds to **today**,
  arrives live and un-greyed, and the objection is gone. The seed is deleted in
  every host with no flag: the rule means the same thing wherever it is set.
- **The one accepted deploy cost:** a device still on a pre-M17 build silently
  drops the end time from any row it pushes (whole-row LWW, and the key is not on
  its wire at all). Its *reads* are unaffected — the old formatter never looked at
  the key, so there is no `Due undefined`-style artefact this time. The runbook's
  "relaunch every installed client" step is therefore not optional; it is **M-44**.
- **The durable rules this leaves behind:** a migration's data shape includes the
  **head schema version number**, so sweep `gooseVersionRaw`/`GetDBVersion`
  alongside the column names (five assertions in `internal/gtd/store/backup_test.go`
  went stale in exactly that blind spot); a `vNStoresIsByteIdenticalTo…` test must
  read the real source, never two frozen fixtures (M17's shipped vacuous and was
  caught at review); and a commit plan may not promise per-commit greenness across
  a change to an exported signature used by more than one package.

Design, the test-case list, the review findings and the recorded corrections:
`docs/m17-end-times-chores-and-defers-design.md`.

M18 replaced Engage's two inline row panels (Edit and Dates, behind `⋯`) with
**one full-screen task editor**, at the user's request: tap a task, see every
field — title, note, list, waiting-for, project, contexts, defer, When — on one
scrollable screen; save with the check at the top right, leave with the arrow at
the top left. **Client-only**: no Go file, migration, wire field, index or
`KEYMAP` verb beyond the editor's own `Esc`. `VERSION` 1.11.0.
- **It reverses a recorded rejection, deliberately.** The row contract kept
  Engage's title inert after a full-width title button once silently completed
  tasks, and it listed "tap the title, open an editor" as rejected. Opening a
  screen writes nothing, so the contract's actual danger cannot come back
  through it; the project view keeps its inert title until a later milestone
  moves it to the same editor (`web/gtd/src/ui/DOX.md`).
- **Save is enabled only by a real change and writes once.** Dirty is a field
  comparison against seeds taken once at mount (an edit undone by hand is
  clean again), and Save sends only changed fields through one new entry
  point, `saveItem` — one transaction, built from the same private helpers
  `setWhen` and `editItem` use, so no rule gained a second copy.
- **Leaving with unsaved changes asks first, however you leave.** The arrow,
  `Esc`, the tab bar, a `g`-chord and **Android's back gesture** all hit one
  leave guard in `web/gtd/src/nav.ts`; a `popstate` cannot be cancelled, so the
  guard undoes it and asks. This is the app's first navigation that can be
  refused, and there is one way to do it.
- **The row `⋯` menu keeps only the one-tap moves** (Make it a next action,
  Waiting for…, Someday), because those carry undo. The project view's
  inline Edit and Dates panels are unchanged.

Design and the test-case list: `docs/m18-item-edit-screen-design.md`.

M19 answered two frictions in processing the inbox — the title and note locked
after the first screen, and no way off the Organize screen except filing the
task — and is **client-only**: no Go file, migration, wire field, `mutate.ts`,
`queries.ts` or `KEYMAP` change. `VERSION` 1.12.0.
- **The title and note are live on every step that keeps the item:** L1, L2,
  Who? and Organize. Project and Decompose are exempt because both trash the
  source, so an edit there would land on a discarded row.
- **Every forward verb flushes first and stops on a failed flush; Back never
  writes.** The flush compares against what the fields were seeded with, not the
  live row, because a longer stay on Organize makes a sync landing mid-step
  realistic, and that must not read as a user edit.
- **Who?, Organize and Project gained a Back.** Organize's returns to whichever
  step led to it and drops its unsaved picks; `Esc` there still files the task.

Design and the test-case list: `docs/m19-clarify-edit-and-back-design.md`.

M20 answered *"there is a lot of friction on creating projects, to the point
that I avoid it"*. Clarify's Project form copied the title into the next action
and left the outcome empty, and neither it nor the Projects tab could give the
first action a context, a date or a waiting-for. It is **not client-only**:
`projects` gains `note` (migration `00007`, Dexie `version(6)`, the shared text
fixture 40 → 43). `VERSION` 1.13.0.
- **One form, two doors.** `ui/project/NewProjectForm.tsx` is Clarify's Project
  step and the Projects tab's full-screen `/projects/new`. Title and outcome
  start as the item's title, and the outcome follows the title until edited.
  The description starts as the item's note. The first action starts empty,
  and the user writes it with Next or Waiting, contexts, a description, a When
  and a defer. Left blank, the project is created stalled.
- **One write, built for templates.** `createProject(ProjectDraft, {sourceItemId})`
  takes an **ordered list** of actions and writes them all in one `applyLocal`,
  with `sort_key` 1…N so the first leads. Templates (a later milestone) will
  seed that list. Each action goes through `taskOps`, `addTask`'s own
  validation. `clarifyToProject` is gone.
- **The accepted cost:** a pre-M20 client that pushes a project row wipes its
  description (whole-row LWW; the runbook's relaunch step).
- An all-waiting project is still stalled (M7), so a Waiting first action pins
  the project under "Needs a next action".

Design and the test-case list: `docs/m20-new-project-form-design.md`.

M21 answered *"there are times where I realize that tasks aren't as simple as
they seem, and I want to turn them into projects"*. It is **client-only**: no
`mutate.ts`, schema or wire change. `VERSION` 1.14.0.
- **Clarify's Project step, from Engage.** The row menu's last entry, *Make it
  a project…*, opens `/engage/project/<id>`. That route hosts `NewProjectForm`,
  seeded exactly as Clarify's `p` seeds it: the title becomes the title and
  the outcome, the note becomes the description, and the first action is left
  blank. Create is the same `createProject(d, { sourceItemId })`, so the task is
  trashed in the same transaction. It then lands on the new project's page.
- **Back changes nothing.** It asks first only when the draft differs from its
  seed.
- **The accepted costs:** there is no undo bar (Create leaves the screen), a
  repeating task's series ends, and a task's old project loses the action.

Design and the test-case list: `docs/m21-task-to-project-design.md`.

M22 answered *"as I think of whether the item is actionable or not (and decide
that it's a project), I already get a gist of the tasks needed for it."* It is
**client-only**: `createProject` already wrote an ordered action list, and only
the form was missing. `VERSION` 1.15.0.
- **Other actions on the one form.** Under the first action, *Add another
  action…* takes one title per Enter, or one per line of a paste, and Enter on
  it empty creates. Rows edit in place and can be removed. They are written
  after the first action, in order. It applies to all three doors (Clarify,
  `/projects/new`, Engage). Since v1.33.0 each row also carries its own kind,
  who, contexts, When and defer, behind per-row Contexts and Dates toggles,
  because Clarify never lands on the project page.
- **Clarify's Back asks first** when the step differs from its seed, through
  the same leave guard as the other two doors.
- **The accepted cost:** no reordering before Create; the project page does
  that afterwards.

Design and the test-case list: `docs/m22-project-actions-design.md`.

M23 answered *"I want now to create project templates, which makes it easier
for me to start up projects of the same type."* It is **not client-only**: a
fifth synced kind, migration `00008`, the **seventh port pair**, and Dexie v7.
`VERSION` 1.17.0.
- **`project_template` is one synced row.** It holds a name, an outcome, a
  description and `actions`: an ordered JSON array of `{title, status,
  delegated_to, context_ids}`, with status Next or Waiting and no dates. The
  whole template is one LWW unit. The server stores `actions` verbatim and
  parses it **per row in `validateChange`**, never at decode, so a bad list is
  that row's `invalid` and not a batch 400. Context ids are soft references,
  never parents.
- **Set up in More → Templates** (`/templates`, `/templates/new`,
  `/templates/<id>`): name, outcome, description, and ordered actions with a
  kind, who and contexts. There is no REST endpoint; writes go through sync.
- **Applied from the new-project form**, at all three doors. *Start from
  template* replaces the actions, copies the outcome and appends the
  description under the project's own note. The title stays unless it is
  blank. A template is **copied** when it is applied, so a project never
  refers back to it.
- **The client now skips a kind it does not know** on pull (`knownKind`), so
  the next new kind will not stall an un-updated client.
- **The accepted cost:** a pre-M23 client stalls on its first pulled template
  until it is relaunched (the runbook's step).

Design and the test-case list: `docs/m23-project-templates-design.md`.

M24 answered *"deleting a project should delete its associated tasks too"*,
after a deleted test project left its actions loose on Engage. **Delete
project** now tombstones the project, every live action in it (any status) and
their live context links, in one transaction, on the client (`deleteProject`,
sharing `itemDeleteRefs` with `deleteItem`) and on the server
(`ProjectStore.SoftDelete`). It used to detach them. No migration, wire change
or Dexie version. An action added offline on another device still survives,
because the server never cascades on sync. `VERSION` 1.18.0. Design:
`docs/m24-delete-project-cascade-design.md`.

M25 took the Project picker out of the task editor and put the **project's
description** in its place: the project's title as plain text, and a
**Project description** textarea that is staged like every other field. That
way one task can leave notes for the next. For example, "Record measurements"
writes the numbers, and "Cut wood to dimension" reads them. `saveItem` gained
`projectNote`, written as a project op in the same transaction. No migration,
wire change, Dexie version or Go change. `VERSION` 1.19.0. Design:
`docs/m25-task-editor-project-note-design.md`.

M38 answered two requests from daily use. `VERSION` 1.37.0 (it landed after
M39's 1.36.0).
- **Pin one Next task to the top.** Next's row menu has *Pin to top* and
  *Unpin*; the pinned row shows first with a 📌, even when it is deferred,
  and context chips never hide it. Items carry a synced pin marker:
  `pin_at`, the HLC of the row's last pin or unpin, and `pinned`, which it
  was (migration `00010`, Dexie v8). The server checks the pair's shape only.
  "At most one pin, only while in Next" is the client's, and it never
  rewrites a row the user did not act on (whole-row LWW): the row with the
  newest marker is the pin if that marker is a pin and the row is in Next.
  Unpin writes an unpin marker on the tapped row. An edit that takes the pin
  out of Next stamps an unpin marker onto a row the same edit writes, so the
  pin never comes back on its own; Undo of that edit re-pins it unless
  another task was pinned since. Sync merges the marker as a register (the
  greater `pin_at` wins on server and client alike), so a stale whole-row
  push or an older client never lowers it, and REST sends only `pinned`
  (the server stamps `pin_at` from its own clock).
- **Repeat numbers can be cleared.** Interval, Day of month, Day of year and
  After are one `NumberField`: the field may be empty while typing, and a
  blank, zero or out-of-range value reverts on blur with no message.

An **M1-era database cannot be carried into M2** — its RFC3339 `updated_at`
strings outsort every HLC. Discard it; M1 was dev-only.

### Build & run
- `make test` — the milestone gate: the Go suite, then `npm ci`, the frontend
  `tsc -b` type-check, and the frontend vitest suite in `web/gtd/`. **The gate
  requires node**, because the frontend is half the product; a Go-only gate
  would let the client's tests rot. The `typecheck` step is load-bearing:
  `vitest run` transpiles without type-checking, so without it a type error in a
  `*.test.ts` file would pass the gate while breaking `make build-web` — and
  `web/gtd/dist` is committed, so that is a broken deploy. (This bit M5.)
- `make test-go` — Go tests only, the fast inner loop for backend work.
- `make verify HOST=<origin>` — the manual end-to-end curl checks (V1–V12) in
  `scripts/verify.sh` against a running server (`make run` locally, or the
  tunnel host). **Not** part of `make test` — it needs a live origin and,
  for the Lighthouse check, Chrome.
- `make build-web` — `npm ci` + Vite build into `web/gtd/dist`. **`web/gtd/dist` is
  committed build output**: run this and `git add web/gtd/dist` (never `git add -u`)
  after any change under `web/gtd/src`, `web/gtd/index.html` or `web/gtd/public`, or the
  served app references assets — now including `sw.js` and the manifest — that
  are not in the repository. `go test ./internal/gtd/api/` fails loudly when this is
  skipped. See `web/gtd/DOX.md`.
- `npm --prefix web/gtd run icons` — regenerates the committed PWA icons from
  `web/gtd/public/icon.svg`. Run by hand only; there is no image step in the build.
- `.gitattributes` forces `text` on every source extension so a stray control
  byte can never make `git diff` treat a source file as binary. This actually
  happened — a NUL in `web/gtd/src/sync/loop.ts`'s `mapKey` made the sync loop, the
  most safety-critical file in the client, unreviewable from M2 until M6.
- `make run` — local server on `127.0.0.1:8080` with a gitignored dev DB. On a
  **fresh database this now needs `GTD_INITIAL_USER` and
  `GTD_INITIAL_PASSWORD`** or it exits 1:
  `GTD_INITIAL_USER=me GTD_INITIAL_PASSWORD=... make run`.
- `make docker` / `docker compose up` — containerised; attach to the cloudflared
  network and point a tunnel ingress rule at `http://gtdd:8080`.
- Config: `GTD_ADDR` (default `:8080`), `GTD_DB` (default `/data/gtd.db`),
  `GTD_INITIAL_USER` / `GTD_INITIAL_PASSWORD` (no default — see
  `docs/operations.md`), `GTD_BACKUP_DIR` (default `<dir(GTD_DB)>/backups`),
  `GTD_MIGRATION_SNAPSHOT` (`on` by default; `=off` disables the pre-migration
  snapshot), `GTD_MIGRATION_SNAPSHOT_MAX_BYTES` (default 1 GiB).
- There is **no default account**. The app refuses to start rather than ship a
  known password onto the public internet. Both `GTD_INITIAL_*` vars are ignored
  once an account exists.
- `gtdd` also has non-server subcommands, all of which exit without binding the
  listener: `gtdd backup [path] [--keep N]` writes a consistent, compacted,
  WAL-free SQLite copy (`VACUUM INTO`, never `store.Open`); `gtdd version`
  (`--version` / `-v`) prints `gtdd <commit> <goversion>`; `gtdd help`
  (`-h` / `--help`) prints usage. An unknown first argument is a usage error
  (exit 2), never a fall-through to the server. See `cmd/gtdd/DOX.md` and
  `docs/operations.md`.

### Release
`./VERSION` (semver) is the single source of truth for image tags and release
names, and the client bundle embeds it (the header's version label), so
bump it **before** the final `make build-web`. **Every PR must increment it** — `.gitea/workflows/pr.yml`'s
`version-check` enforces it. Pushing to `main` runs the full gate, then builds
and pushes `gitea.internal.joshquinto.com/josh/gtd` tagged with the version and
`latest`, and cuts a `v<VERSION>` Gitea release. Nothing in CI deploys:
`compose.yml` is pull-based, so a deploy is bumping the tag and
`docker compose up -d` on the host. See `.gitea/DOX.md` — including the two
prerequisites that are repo settings rather than code (the `PAT` Actions secret
and branch protection requiring the four PR checks).

The runtime image is a supported Alpine release with `apk upgrade` applied and
no added packages: the `HEALTHCHECK` uses BusyBox `wget`, so GNU `wget` stays
out. The builder tag floats; the `go` line in `go.mod` is the patch-level floor.

## Feature Map

- **Server bootstrap** — single binary serves the JSON API and the embedded PWA
  from one SQLite file: env config, migrations on open, first-run account
  bootstrap, graceful shutdown, build-revision in `/healthz`; plus the
  `backup` / `version` / `help` subcommands that run instead of the server.
  Start: `cmd/gtdd/main.go`. Files: `cmd/gtdd/backup.go`, `internal/gtd/api/`,
  `internal/gtd/store/`, `web/gtd/web.go`. Detail in ./cmd/gtdd, ./internal/gtd/api,
  ./internal/gtd/store.
- **Backup & migration safety** — `gtdd backup` writes a consistent compacted
  copy via `VACUUM INTO` on a read-only handle (never `store.Open`, so it never
  writes the source), with auto-naming, same-second collision retry, `--keep N`
  pruning of auto-named files only, and an fsync; plus an always-on
  `VACUUM INTO` snapshot before any pending migration, size-guarded and
  abort-on-failure. Start: `internal/gtd/store/backup.go`. Files:
  `cmd/gtdd/backup.go`, `docs/operations.md`. Detail in ./internal/gtd/store,
  ./cmd/gtdd.
- **GTD domain model** — the item/project/context entities, the status state
  machine (`inbox -> next_action | waiting_for | someday | reference | done |
  trash`) that every write path is checked against, the derived
  single-next-action and stalled-project rules, the civil-date and recurrence
  rules, and the text-validation rules. Implemented once in Go and ported to
  TypeScript — **six** file pairs against shared fixtures — so client and server
  can never disagree. Start: `internal/gtd/domain/transitions.go`. Files:
  `internal/gtd/domain/`, `web/gtd/src/domain/`. Detail in ./internal/gtd/domain, ./web/gtd.
- **Auth perimeter** — the app's own auth is the only gate in front of the
  tunnel: argon2id passwords, per-device revocable tokens, per-user and per-IP
  login rate limiting, no default account. Start: `internal/platform/auth/password.go`.
  Files: `internal/platform/auth/`, `internal/gtd/api/auth.go`. Detail in ./internal/platform/auth,
  ./internal/gtd/api.
- **Persistence and change ordering** — SQLite storage for every entity, plus
  the global transactional `server_seq` counter and tombstone rules that the
  sync cursor is built on. Start: `internal/gtd/store/seq.go`. Files:
  `internal/gtd/store/`. Detail in ./internal/gtd/store.
- **Offline-first sync** — the project-spanning feature: a hybrid logical clock
  stamped on every synced row, the `GET`/`POST /api/sync` pair (a paged change
  feed plus a batched last-writer-wins merge that resolves concurrent offline
  edits, tombstones and duplicate-name collisions deterministically), and the
  client mirror/outbox/loop that lets the UI read and write IndexedDB only. The
  same HLC encoding is implemented twice — `internal/platform/hlc/hlc.go` and
  `web/gtd/src/sync/hlc.ts` — and must stay byte-identical. Includes **restore
  recovery**: when a `gtdd backup` restore rewinds `server_seq`, the server
  replies `reset: true` to an ahead client, and the client's re-pull re-enqueues
  any strictly-newer local row or tombstone at its existing HLC
  (`meta.reset_pending`, durable across a mid-reset restart). Start:
  `internal/gtd/store/sync_apply.go`. Files: `internal/gtd/store/sync.go`,
  `internal/gtd/api/sync.go`, `internal/platform/hlc/hlc.go`, `web/gtd/src/sync/`,
  `web/gtd/src/db/`. Detail in ./internal/gtd/store, ./internal/gtd/domain, ./web/gtd.
- **Capture, Clarify & Organize (REST)** — create an inbox item, move it through
  the GTD states, attach it to a project, tag it with contexts, and list by
  status. The server-side surface; the offline client reaches the same data
  through `/api/sync`, not through these endpoints. Start:
  `internal/gtd/api/items.go`. Files: `internal/gtd/api/projects.go`,
  `internal/gtd/api/contexts.go`. Detail in ./internal/gtd/api.

- **The GTD loop (client)** — the milestone that made the app usable: five-tab
  navigation, one-item-at-a-time inbox clarification with single-key verbs and a
  resumable decomposition draft, engage lists filtered by context, projects with
  a structurally-enforced single next action, a per-row stalled badge and (M6) a
  pinned "Needs a next action (N)" section at the top of the Projects list,
  context management, and (M11) editing an action's title, note and contexts
  from Engage and the project view — one row-local panel, one changed-only
  `editItem` transaction — on a shared fixed-height row that shows context
  chips on both screens, with (M12) the task's name pinned on top of every
  date and organize panel, (M13) a `None (N)` chip for untagged tasks plus
  one `⋯` action menu per Engage row, (M14) deferred work shown in Next —
  greyed and sorted last — instead of hidden, and (M15) a permanent add field
  at the top of every Engage list that creates that tab's status and inherits
  the active context filter, and (M38) one task pinned to the top of Next
  (the only part with server columns, `pin_at` and `pinned`). Entirely client-side over the
  Dexie mirror — one read
  module, one write path, no new server endpoint. Start:
  `web/gtd/src/ui/clarify/Clarify.tsx`. Files: `web/gtd/src/ui/`, `web/gtd/src/ui/item/`,
  `web/gtd/src/db/queries.ts`, `web/gtd/src/db/mutate.ts`, `web/gtd/src/routes.ts`,
  `web/gtd/src/nav.ts`, `internal/gtd/api/sync_convergence_test.go`. Detail in ./web/gtd,
  ./web/gtd/src/ui, ./internal/gtd/api.
- **Reference hand-off (M26, M37, M40)** — GTD keeps no reference library: a
  reference filed in Clarify is written by gtdd as a Markdown page into a drop
  folder on the `handoff` volume, and tombstoned in GTD only once the page is
  on disk; `stratad` imports each file as a `YYYY-MM-DD <title>` page tagged
  `#inbox`, links it from its capture day's journal (M40), and moves it into
  `done/` (no network link between the apps).
  More shows how many wait to send. Start: `internal/gtd/notes/exporter.go`.
  Files: `internal/gtd/store/notes.go`, `internal/gtd/api/sync.go`,
  `cmd/gtdd/main.go`, `internal/strata/handoff/`, `cmd/stratad/main.go`,
  `compose.yml`, `Dockerfile`, `web/gtd/src/ui/more/More.tsx`, and the
  client's hand-off Undo expiry: `web/gtd/src/db/handoff.ts`,
  `web/gtd/src/ui/clarify/useHandoffUndo.ts`, `web/gtd/src/sync/loop.ts`
  (`first_push_at`, `syncSoon`). Detail in ./internal/gtd/notes,
  ./internal/strata, ./web/gtd/src/ui.
- **Pinning a Next task (M38)** — at most one task pinned to the top of
  Engage's Next list, synced across devices. A pin marker on items (`pin_at`
  HLC + `pinned`), shape-checked by the server and stored verbatim; the
  one-pin and only-in-Next rules are the client's — the newest marker is the
  pin if it is a pin and its row is in Next (`engageList`, before context
  narrowing), with `pinItem` / `unpinItem` writing only their row, a sweep
  inside `applyLocal` that stamps an unpin marker onto a row the batch
  already wrote when the pin leaves Next, and the undos re-pinning. Start:
  `web/gtd/src/db/mutate.ts`. Files: `web/gtd/src/db/queries.ts`,
  `web/gtd/src/db/schema.ts`, `web/gtd/src/ui/engage/ActionList.tsx`,
  `internal/gtd/store/pinned.go`,
  `internal/gtd/store/migrations/00010_pin_marker.sql`,
  `internal/gtd/api/items.go`, `web/gtd/src/ui/useUndo.ts`. Detail in ./web/gtd, ./web/gtd/src/ui,
  ./internal/gtd/store, ./internal/gtd/api.
- **Creating a project (M20)** — one form, used by Clarify's Project step and
  the Projects tab's `/projects/new`. It holds the title, the outcome (which
  follows the title until edited), the project description, an optional
  first action with Next or Waiting, contexts, a description, a When and a
  defer, and other actions that each carry a kind, who, contexts, a When and
  a defer. The one write takes an ordered action list, which M23's templates
  fill. The description is a stored column end to end. Start:
  `web/gtd/src/ui/project/NewProjectForm.tsx`. Files:
  `web/gtd/src/ui/project/NewProjectScreen.tsx`, `web/gtd/src/ui/clarify/Clarify.tsx`,
  `web/gtd/src/db/mutate.ts` (`createProject`, `taskOps`), `web/gtd/src/db/schema.ts`
  (v6), `internal/gtd/store/migrations/00007_project_note.sql`,
  `internal/gtd/store/projects.go`, `internal/gtd/api/projects.go`. Detail in
  ./web/gtd/src/ui, ./web/gtd, ./internal/gtd/store, ./internal/gtd/api.
- **Project templates (M23)** — reusable project shapes, synced as the fifth
  kind. More → Templates lists and edits them (name, outcome, description,
  ordered actions with Next/Waiting, who and contexts). The new-project form's
  *Start from template* copies one into the draft at all three doors. The
  seventh port pair validates a template on both sides. Start:
  `web/gtd/src/ui/templates/TemplateEditor.tsx`. Files:
  `web/gtd/src/ui/templates/`, `web/gtd/src/ui/project/NewProjectForm.tsx`,
  `web/gtd/src/domain/template.ts`, `web/gtd/src/db/mutate.ts` (`saveTemplate`,
  `deleteTemplate`), `web/gtd/src/db/queries.ts`, `web/gtd/src/db/schema.ts` (v7),
  `internal/gtd/domain/template.go`, `internal/gtd/store/templates.go`,
  `internal/gtd/store/sync_apply.go`, `internal/gtd/store/migrations/00008_project_templates.sql`,
  `internal/gtd/api/sync.go`. Detail in ./web/gtd/src/ui, ./web/gtd, ./internal/gtd/domain,
  ./internal/gtd/store, ./internal/gtd/api.
- **Making an Engage task a project (M21)** — the row menu's *Make it a
  project…* runs Clarify's Project step on an organised task: the same seed,
  the same `createProject` with the task as its trashed source, landing on the
  new project. Client-only. Start: `web/gtd/src/ui/engage/TaskToProjectScreen.tsx`.
  Files: `web/gtd/src/ui/engage/ActionList.tsx`,
  `web/gtd/src/ui/project/NewProjectForm.tsx`, `web/gtd/src/routes.ts`. Detail in
  ./web/gtd/src/ui.
- **Action kinds, in a project and (M13) on Engage** — delegate (`waiting_for`,
  with the "who")
  and park (`someday`) an action without leaving the list, one
  `Enter` verb that un-waits, un-parks and reopens, a per-row `⋯` menu, four
  status groups, and the who of a waiting-for row — since M12 the `WhoChip` on
  the row's title line, the only place `delegated_to` is rendered. **M13 gives
  Engage the same three verbs**, in its own `⋯` menu, sharing one who panel
  (`WhoPanel.tsx`) and raising the undo bar on every move, because on Engage
  the row leaves the list.
  Client-only: one new `mutate.ts` export in M7 and none in M13, zero lines of
  `queries.ts` in M7, no
  server, schema or domain change — an all-`waiting_for` project is still
  stalled, by design. Start: `web/gtd/src/ui/project/ActionRow.tsx`. Files:
  `web/gtd/src/ui/project/ProjectDetail.tsx`, `web/gtd/src/ui/engage/ActionList.tsx`,
  `web/gtd/src/ui/item/WhoChip.tsx`, `web/gtd/src/ui/item/WhoPanel.tsx`,
  `web/gtd/src/ui/useUndo.ts`,
  `web/gtd/src/ui/keys.ts`, `web/gtd/src/db/mutate.ts`,
  `internal/gtd/api/sync_convergence_test.go`. Detail in ./web/gtd/src/ui, ./internal/gtd/api.
- **Safe completion and undo** — the row contract (an inert title, a named
  ≥44 px leading checkbox that completes and reopens, labelled row buttons) plus
  a screen-local, single-level, timer-free undo bar over completion and item
  deletion on Engage, the project view and the recent-captures list, and a
  two-step "Delete project" confirm (since M24 it deletes the project's
  actions and their links too; `ProjectStore.SoftDelete` matches). Undo is always a fresh forward write, so
  un-deleting works through ordinary last-writer-wins with no server change.
  Client-only: one new `mutate.ts` export, zero lines of `queries.ts`, no schema
  or wire change. Start: `web/gtd/src/ui/UndoBar.tsx`. Files:
  `web/gtd/src/ui/useUndo.ts`, `web/gtd/src/ui/engage/ActionList.tsx`,
  `web/gtd/src/ui/project/`, `web/gtd/src/ui/ItemList.tsx`, `web/gtd/src/db/mutate.ts`,
  `internal/gtd/api/sync_convergence_test.go`. Detail in ./web/gtd/src/ui, ./internal/gtd/api.
- **Validation parity** — the guarantee that a row the client accepts is a row
  the server can store, so the outbox always drains. The sixth Go↔TypeScript
  port pair (Go's `unicode.IsSpace` trim and scalar rune counts carried
  verbatim, asserted on both sides against one `textFixture`), plus
  capture-truncates / edit-throws / blank-always-throws with the overflow kept
  in the row's own free-text field, `assertStorable` at the head of the one
  local write path, and — on the server — `validateChange` bounding required
  text as SQLite stores it, so a CHECK constraint can never be what catches a
  bad row and 500s a whole push. M23 adds the seventh pair,
  `web/gtd/src/domain/template.ts` against `internal/gtd/domain/template.go`.
  Start: `web/gtd/src/domain/validate.ts`. Files:
  `internal/gtd/domain/validate.go`, `internal/gtd/store/sync_apply.go`,
  `web/gtd/src/db/mutate.ts`, `web/gtd/src/routes.ts`, `web/gtd/src/ui/`. Detail in
  ./internal/gtd/domain, ./internal/gtd/store, ./web/gtd.
- **Global keyboard layer** — a single capture-phase `keydown` listener above
  the screens: `g`-chord tab navigation, a `?` shortcut overlay rendered from a
  pure `KEYMAP` (also the source of the per-screen verb docs), `/` to focus the
  current screen's registered primary input, and `Escape` semantics. Reads no
  Dexie, writes nothing, adds no mutating shortcut. Start:
  `web/gtd/src/ui/GlobalKeys.tsx`. Files: `web/gtd/src/ui/keys.ts`,
  `web/gtd/src/ui/ShortcutHelp.tsx`, `web/gtd/src/ui/PrimaryInputContext.tsx`. Detail in
  ./web/gtd/src/ui.
- **Manual verification** — the curl/Lighthouse end-to-end checks that are not
  in the automated gate (they need a live origin and Chrome), run with
  `make verify HOST=<origin>`, plus the M-1…M-40 manual checklist in
  `docs/operations.md` (M-7 capture latency and M-13 the restore drill both now
  **pass** — 2026-09-05 and 2026-09-09; M-14, M-16, M-19 and M-22 to M-24 need a
  phone; M-18 is the M10 migration on the live deployment; M-25, the M11 row
  height, width, sliver and repeat-marker check, **passed** in headless
  Chromium on `b9b3069` (R4) from a fresh database — the numbers are in
  `docs/m11-edit-contexts-design.md` R4.9; M-27 to M-29 are M12's phone checks,
  and M-30 — the who and the defer label — **passed** with M-25 in headless
  Chromium on `0fd5eed`, recorded in `docs/m12-scheduled-and-defer-design.md`
  §12; M-31, M-32 and M-34 are M13's phone checks, and M-33 — the row width
  after the `⋯` swap — **passed** in headless Chromium, recorded in
  `docs/m13-untagged-and-row-menu-design.md` §12; M-35 and M-37 are M14's
  phone checks — the calendar model and the midnight grey — and M-36 is its
  headless-Chromium re-measure, which must show **no** geometry change,
  because M14 adds only a colour class; M-38 and M-39 are M15's phone checks —
  adding on each tab, and adding to Scheduled including the today seed, M-39
  now also confirming Scheduled's two-row form — and **M-40 is M16's add-form
  geometry check**: one declared line on Next/Waiting/Someday and two on
  Scheduled, a title input at ≥ 50 % of the form and ≥ 150 px, every control
  ≥ 44 px, the Scheduled date ≥ 137 px, and no M-25/M-30/M-33/M-36 row line
  broken. It is the check that would have caught the bug M16 fixed: M15's
  version of M-40 had no title-**width** floor and was never run, which is
  exactly how a 30.72 px field shipped); and **M-41 to M-44 are M17's** —
  **M-41** the range badge and the expanded form measured in headless Chromium
  (its decisive FAIL line is that **no element may move by more than 0.5 px versus
  the same seed without an end**, since the badge may truncate but nothing else
  may shift), **M-42** an end time end to end on the phone offline including the
  overnight wrap and the untouched-Save-keeps-the-end case, **M-43** the two-device
  recurring check, and **M-44** the `00006` migration on the live deployment —
  whose relaunch-every-client step is **not optional**, because a pre-M17 build
  silently drops the end time from any row it pushes. Start: `scripts/verify.sh`.
  Files: `docs/operations.md`, `Makefile`.
- **CI / release** — Gitea Actions: four required PR checks (version bump, Go
  build/vet/test, web type-check/lint/test, and a committed-`web/gtd/dist` drift
  guard) and, on push to main, the full gate followed by a Docker image push to
  the Gitea registry plus a `v<VERSION>` release. Start:
  `.gitea/workflows/pr.yml`. Files: `.gitea/workflows/release.yml`, `VERSION`,
  `Dockerfile`, `Makefile`. Detail in ./.gitea.

- **Instant capture** — the milestone that justifies the project: an installable
  Android PWA whose capture field is on screen and focused before any module
  runs, plus the Android share sheet as an inbox. The manifest (`standalone`,
  GET `share_target`, Quick-capture shortcut, `navigate-existing`), the Workbox
  service worker with zero runtime caching, the pre-React boot shell and its
  handoff into React, and the static-serving rules (two cache rules, ETags, SPA
  fallback) that let a new service worker actually reach an installed client.
  Start: `web/gtd/src/main.tsx`. Files: `web/gtd/index.html`,
  `web/gtd/public/manifest.webmanifest`, `web/gtd/src/boot.ts`, `web/gtd/src/routes.ts`,
  `web/gtd/src/pwa/`, `web/gtd/src/ui/ShareTarget.tsx`, `internal/gtd/api/static.go`. Detail
  in ./web/gtd, ./internal/gtd/api.

- **Dates, one-offs, end times & recurrence** — defer dates, one-off dated items
  (an
  `occurrence_date` with no rule), an optional **end time** on any dated task
  (M17 — stored as `occurrence_minutes`, a length in whole minutes under 24 h,
  never an end datetime, carried verbatim across every recurrence mint and
  rendered as `On Mon 9 Mar, 2–3pm` with a `+1` when the window crosses
  midnight), and one Engage membership function
  (`engageTab`, M12, rewritten by M14) that puts each task in at most one tab:
  **a next action's occurrence sends it to Scheduled — the calendar — unless
  its rule is completion-anchored, because a chore is work and belongs in
  Next**; a defer never changes a tab, it only greys a Next row and sorts it
  last; and a waiting-for task is always in Waiting. **Membership reads no
  clock**, so no row changes tab at midnight in any timezone. Plus a defer
  picker whose earliest choice is tomorrow, one `From <date>` wording for defer
  dates, and two-mode repeating tasks (calendar-anchored with roll-forward,
  completion-anchored from the actual completion day) whose next instance is
  minted client-side in the same transaction as the completion. One When
  control and one `setWhen` own the whole "when" fact. **No due date, no
  overdue state, no scheduler, no cron, no server job, no reminders** — a
  missed occurrence is simply first in Scheduled; the
  server stores and shape-validates four strings and one bounded integer, and
  **all end-time arithmetic is client-only** (Go never renders, so the port
  surface is one predicate). Start:
  `internal/gtd/domain/recurrence.go`. Files: `internal/gtd/domain/dates.go`,
  `internal/gtd/domain/validate.go`, `internal/gtd/store/migrations/00004_dates.sql`,
  `internal/gtd/store/migrations/00006_occurrence_minutes.sql`,
  `web/gtd/src/domain/`, `web/gtd/src/db/mutate.ts`, `web/gtd/src/db/queries.ts`,
  `web/gtd/src/ui/dates/`. Detail in ./internal/gtd/domain, ./internal/gtd/store, ./web/gtd.
- **`due_date` retirement** — the removal of a shipped field end to end: migration
  `00005` (migrate into `occurrence_date`, fresh `server_seq` from the counter,
  `updated_at` untouched, then `DROP COLUMN`; irreversible), accept-and-drop on
  both wire decoders, the Dexie v4 upgrade that deletes the mirror key without
  replicating the migration, and source scans on both sides that keep the name
  from coming back. Start: `internal/gtd/store/migrations/00005_retire_due_date.sql`.
  Files: `internal/gtd/store/sync_apply.go`, `internal/gtd/api/sync.go`,
  `internal/gtd/api/retire_due_date_convergence_test.go`, `web/gtd/src/db/schema.ts`,
  `docs/operations.md`. Detail in ./internal/gtd/store, ./internal/gtd/api, ./web/gtd.

_v1 is complete (M0–M6); M7–M18 are increments on top of it. Next: the weekly
review workflow — v2, which is where a "recently completed" list belongs. M13
brought the status verbs into Engage's row controls, because the user asked for
exactly them; `⋯` now means *this row's action menu* on both working lists, and
still means nothing else. M14 then settled what each Engage tab **means**:
Scheduled is the calendar, Next is everything you can just do, and the user has
said they intend to render Scheduled as an actual calendar view eventually —
which M14 makes buildable, because that list is now exactly "the rows with a
date, in date order". M15 closed the loop by letting a task be created directly
into any of those lists, so a thought no longer has to pass through the inbox
to reach the list it belongs in — and M16 made that form usable on the tab the
user actually adds from. M17 then gave a dated task a real duration, which is the
last piece the eventual calendar view needs: Scheduled is now "the rows with a
date and, where it matters, a length, in date order". It also reopened two of
M15's own cuts, which is the pattern worth noticing — M15 declined chore creation
from Next on a premise (`today + N` seeding) that turned out to be a UI convention
rather than a domain rule, so the right move was to delete the premise, not to
work around the objection._
_Deliberately cut, not deferred: time-available and energy fields and filters;
`reference` and `inbox` as settable statuses from a project row; a status
picker on the add-action field; bulk operations; a "recently completed" / `done`
list; a timed undo toast, an app-level undo stack, a redo and a `u` keyboard
verb; undo for delegate/park, "Complete all", `deleteProject` and
`deleteContext` (the last three are confirm-guarded instead); and any reminder or
follow-up nag on a waiting item — there is still no scheduler, cron or server
job. From M9: Unicode normalisation (NFC/NFD) on either side — it changes the
scalar count, so adding it to one side *is* the bug it would claim to fix; a
`blocked` outbox state and an outbox-health surface (the right eventual answer
to a stuck `invalid` row, and its own milestone); a repair sweep over existing
rows; a toast or banner for truncation; and `Intl.Segmenter` grapheme-aware
truncation — the server counts scalars, so the client must too. From M10: any
form of "overdue" (on `occurrence_date`, date-only, as a colour or as a count);
migrating `due_date` into `defer_date` (it would hide every dated row until its
day); keeping `due_date` on the wire as an always-null key "for one release";
a client-side replica of the data migration; a separate "Happens on" field
beside Defer; a new tab or route for one-offs; `ClearSeriesID`; any
time-of-day filter, reminder or notification; and a repair sweep for rows a
stale client writes after the deploy (the key is dropped on arrival). From M11:
separate text and context panels or a third row button; folding dates into the
Edit panel; Clarify-style live fields that flush on blur; undo for edits;
tap-the-title-to-edit; editing a `done`, `inbox`, `reference` or `trash` row;
editing `delegated_to` in the Edit panel; a note preview on rows; a series-wide
edit, and carrying an edit into an instance another device already minted
(accepted by the user for contexts); a sticky row or notice when a filtered row
leaves on Save; staging an inline context create until Save; a keyboard verb, an
`Esc` close or Enter-to-create for the panel; dirty-aware navigation; and a chip
count that depends on layout (a squeezed-away chip makes `+N` lie). From M12:
a time of day on defer; a domain or server rule against a today-or-past defer
(the server has no local today, and the mint writes such values); a repair
sweep of existing past defers; a Scheduled group
in the project view; minute-resolution landing; the who in the protected head
(infeasible at 360 px pending); a year on date labels; a heading on the Edit
panel, the Clarify project form or decompose; a sticky Commit or Save bar; and
chip date hints. From M13: pinning untagged tasks to the top of a list (the
user's own rejected alternative — it would change the sort M12 froze and park
untagged work above what is due); a separate "untagged: N" line beside the
chip; an exclusive or AND meaning for the None chip; a count on any other chip
or tab; a `0` key for the None chip, or any new `KEYMAP` entry; counting
untagged rows across tabs; Delete, Move up and Move down in the Engage row
menu; undo for the project view's `w`/`s`; id-based row focus on Engage; a
"defer indefinitely" control in the dates panel (Someday is a status, not a
date); and hiding a parked task's date badges — showing them is the proof its
dates were kept. From M14: a calendar view (M14 makes one buildable and does
not build it); a "Later" heading, divider or collapsed group for the greyed
rows in Next; greying anything but the title span, or greying in Waiting or
Someday; any form of overdue beyond the plain ascending Scheduled sort; a
horizon or day-grouping on Scheduled; a third tab or a "Chores" list; any new
field to mark a task a chore (the rule's mode already says it); blocking or
warning on `defer` + `occurrence`, or sweeping either away; and teaching
`mintOps`, `setWhen` or the When control anything about tabs — the mode split
is read-side only. From M15 (**two of its cuts were reversed by M17 at the
user's request and are deleted from this list: a defer field on the add form,
and chore creation from Next — see M17 below**): a status picker or
"where does this go?" dropdown on the add
field; adding to a project from Engage (`project_id`, `sort_key`); `inbox` and
`reference` as creatable statuses; a note field on the add form; offering a
When mode that would move the row off the tab it was added from, or rejecting
such a choice after the fact instead of omitting it; undo for an add; scrolling
to, flashing or focusing the new row, and any toast or timer; autofocus on the
add field, a `+` FAB, or a global "new task" button in the header or tab bar;
title dedupe, multi-line paste splitting and bulk add; and refactoring
`addProjectAction` into `addTask`. From M16: two rows on Next, Waiting or
Someday (measured unnecessary, and 52 px on the most-used screen is not free);
a visible bare `Add` button with the tab name kept only as the accessible name
(the recorded remedy **if** a tab is ever renamed longer than `Scheduled`, not
part of this fix); a 44 px `More…` target, and any app-wide micro-link sweep
(its own accessibility milestone); responsive breakpoints, container queries or
any JS measurement in the component; moving the date behind `More…`, replacing
`input[type=date]`, or labelling it visibly; and extracting the form's class
strings into a shared module — `rowLayout.ts` exists because two screens share
a row, and one call site does not need one. From M17: multi-day and all-day
spanning events (the `< 24 h` bound is structural, by the user's decision); an
`occurrence_end` / `occurrence_end_time` column, or any second stored datetime on
an item (the analysis against it is in `internal/gtd/domain/DOX.md`, and a test pins
that no such column exists); an end on a chore's anchor, or on a date-only
`T00:00` occurrence; a duration-chip picker (30 m / 1 h / 2 h / custom) and any
visible `Starts` / `Ends` relabelling of the existing time input; a CHECK
constraint on `occurrence_minutes` (it would turn a slipped value into a raw
constraint error and a whole-batch rollback inside `Apply` instead of
`validateChange`'s clean per-row rejection — see `internal/gtd/store/DOX.md`; an
earlier version of this line said it would make the migration's Down
impossible, which is false against `modernc.org/sqlite`); rejecting a length that has no date (it would make that row
undeletable); calendar-anchored repeat creation from Next (it would land the row
in Scheduled); any change to Waiting's or Someday's add form; an end-time control
in any collapsed add row; sorting, filtering, grouping or a calendar view by the
end — Scheduled still sorts by `occurrence_date` alone; a conflict or
overlap warning between two dated tasks; a time zone, an offset or seconds
anywhere; and a wire shim keeping old clients' end times alive across the deploy —
the answer is the runbook's relaunch step (M-44), not a deprecated key. From
M18: moving the project view's rows to the task editor (a later milestone, by
the user's choice — they keep their inline panels); an undo for an editor save;
autosave, or Enter saving from a field; a `Done`/complete control or a delete
inside the editor (completion stays the row's checkbox); `window.confirm` for
the discard prompt; offering Scheduled as a List choice (it follows from the
When date); and a second way to refuse a navigation besides
`useLeaveGuard`._

## Child DOX Index

- cmd/gtdd/ — the `gtdd` executable: process wiring, config, startup order,
  HTTP lifecycle, and the `backup` / `version` / `help` subcommands.
- cmd/stratad/ — the `stratad` executable (M29): Strata's server; requires
  the account gtdd creates in the shared auth.db.
- internal/gtd/ — the gtd backend: its domain rules, SQLite store and sync
  engine, HTTP API, and the notes hand-off. Each has its own child doc.
- internal/strata/ — Strata's backend (M29): its store (pages, blocks, the
  feed and the LWW merge), API, (M35) Markdown export, (M36) SilverBullet
  import and (M37) the GTD hand-off importer.
- internal/platform/ — code shared by every app in this repo: the hybrid
  logical clock, UUIDv7 ids, SQLite plumbing, the auth library with the shared
  `auth.db`, its HTTP layer, PWA serving, the backup subcommand and (M37) the
  mount-point check. It imports
  no app package.
- web/ — the frontends, one npm project per app: `gtd/` and (M29) `strata/`,
  each a sub-root.
- .gitea/ — Gitea Actions CI/CD: the PR gate and the release/publish workflow.
