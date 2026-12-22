# web/gtd

Sub-root: gtd's frontend is its own project with its own build toolchain. Treat
this DOX.md as the local root for everything under `web/gtd/`. It inherits every
root DOX rule and does not weaken any.

## Purpose
The gtd PWA — the only client, serving as both the web app and the installed
Android app. Offline-first: all reads and writes go to a local IndexedDB store
(Dexie); a background loop reconciles with the server through
`GET`/`POST /api/sync`. **The UI never awaits the network**, and **nothing
blocks first paint of the capture input.**

## Ownership
Owns everything under `web/gtd/`. Five parts:
- **The app** (`src/`, `index.html`, and the Vite/TS/Tailwind/ESLint config) —
  React + TypeScript, built by Vite. This is the frontend proper.
- **`public/`** — static assets copied verbatim into `dist/`: the hand-written
  `manifest.webmanifest`, the source mark `icon.svg`, and the committed
  `icons/*.png`.
- **`scripts/`** — `gen-icons.mjs`, run by hand via `npm run icons`. Not part of
  the build.
- **`dist/`** — committed build output (see Local Contracts).
- **`web.go`** — a thin Go bridge, package `gtdweb` (imported as
  `gtdweb "…/web/gtd"`): `//go:embed all:dist` plus `FS()`, so `gtdd`
  can serve the built assets. The only Go file under `web/gtd/`; it belongs to the
  backend build, not the frontend, and is covered by the root DOX's Go rules.

Not owned: the static-serving contract (cache headers, ETags, the SPA
fallback) — that is `../../internal/gtd/api/static.go`; this package only has to keep
`dist/` internally consistent.

Not owned: the wire contract itself (`../../internal/gtd/api/sync.go` defines it; this
package mirrors it), the merge semantics of `POST /api/sync`
(`../../internal/gtd/store`), and the HLC's normative definition
(`../../internal/platform/hlc/hlc.go` — see the port obligation below).

## Local Contracts

### Toolchain and layout
- React 18 + TypeScript (strict) + Vite 5 + Tailwind 3. No component library, no
  router, no state-management library — `dexie-react-hooks` `useLiveQuery` **is**
  the state layer.
- Dependency versions in `package.json` are **pinned exactly** (no `^`/`~`);
  `package-lock.json` is committed. `npm ci`, never `npm install`, in any
  scripted path.
- Source layout, and what each folder owns:
  - `src/db/` — the Dexie mirror, the only two paths that write it, and
    `queries.ts`, the only path that reads it for a screen.
  - `src/sync/` — the HLC port, the wire types, the fetch client, the loop.
    The loop, the client and the HLC are unchanged since M6; M10's only edit
    here is removing `due_date` from `WireItem` in `types.ts`.
  - `src/domain/` — the `transitions`, `actions`, `dates`, `recurrence` and
    `validate` ports of `internal/gtd/domain`. Pure: no Dexie, no React, no fetch,
    no imports at all in `validate.ts`, and (for the two M5 files) **no `Date`
    at all**.
  - `src/ui/` — presentational components and the screens. **Its own DOX
    boundary** — see `src/ui/DOX.md`. `src/ui/dates/` (the defer field and
    its tomorrow rule, the four-mode When control, the badges, the one date
    formatter and `useToday`) and `src/ui/item/` (M11: the shared one-line row
    classes, the context chips and picker, and the row Edit panel; M12: the
    task-name heading and the who chip) are grouping folders inside it with no
    doc of their own.
  - `src/storage/` — `navigator.storage` interaction.
  - `src/pwa/` — service-worker registration and update policy.
  - `src/test/` — vitest setup, shared fixtures and the M4 `seed.ts` helpers.
  - `src/routes.ts` — pure route parsing, engage-filter parsing and the
    share-payload mapping. No DOM writes, no Dexie.
  - `src/nav.ts` — `navigate()` / `useRoute()`. The DOM-touching half of routing.
  - `src/boot.ts` — the boot-shell → React handoff (`readBootState`,
    `removeBootShell`).
- `sharp` is a devDependency solely for `npm run icons`. It is a native binary
  and it is on the `npm ci` path of `make test`; that is a known cost, accepted
  because the icons are committed and the alternative was a hand-maintained
  binary blob with no reproducible source.
- `tsconfig.json` is `composite` with `emitDeclarationOnly` into
  `node_modules/.tmp/`. That is deliberate: `tsc -b` needs an output target, and
  emitting real JS beside the sources would confuse Vite. Do not "simplify" it
  into a non-composite config — `tsc -b` then fails with TS6310.

### Build output
- Build output goes to `web/gtd/dist/` and is **committed to git**, so
  `go build ./...` and the Docker image work with no node toolchain present.
  `web/gtd/.gitignore` deliberately does not ignore it.
- After any change under `web/gtd/src/` or `index.html`, run **`make build-web`** and
  commit the regenerated `dist/` in the same commit. Vite fingerprints the asset
  filenames, so a rebuild produces **new files under `dist/assets/` and deletes
  the old ones** — `git add web/gtd/dist` (not `git add -u`), or the committed
  `index.html` will reference assets that are not in the repository and the
  served app will 404 its own JavaScript while still compiling and deploying
  cleanly.
- The build now also emits `sw.js`, `workbox-<hash>.js` and, copied from
  `public/`, `manifest.webmanifest`, `icon.svg` and `icons/*.png`. All of them
  are new files under `dist/` — `git add web/gtd/dist`, never `git add -u`, or the
  embed 404s its own service worker while still compiling and deploying
  cleanly. `internal/gtd/api/embed_test.go` is the guard.
- **The bundle embeds `../../VERSION`.** `src/version.ts` imports it with `?raw`
  (`vite.config.ts` allows `..` for the dev server), so **a `VERSION` bump
  changes `dist/` too**: bump first, then `make build-web`, or `dist-check`
  fails. The number is the client bundle's, not the server's — a tab still on
  an old service worker shows the old one, which is the point.

### Service worker and installability
- Generated by `vite-plugin-pwa` (`strategies: 'generateSW'`, `filename:
  'sw.js'`). We write no service-worker source.
- **`runtimeCaching` is deliberately empty.** The app is offline-first through
  Dexie, not through cached responses. A cached `GET /api/sync` page would
  replay a stale cursor and stall sync silently — the worst failure available
  in this system. `navigateFallbackDenylist: [/^\/api\//, /^\/healthz$/]` keeps
  the navigation fallback off the API for the same reason.
- `navigateFallback: '/index.html'` is what serves `/capture` and `/share`
  offline. The Go handler's SPA fallback covers the same paths when the SW is
  absent or mid-update; **both layers are required**, neither is redundant.
- Updates are **silent**: `clientsClaim` + `skipWaiting`, applied on the next
  cold launch. There is no update prompt and **no `controllerchange` →
  `location.reload()`** — a reload mid-typing loses the thought. Do not add one.
- Registration is hand-written in `src/pwa/register.ts`, not
  `virtual:pwa-register`: at most once per page, `updateViaCache: 'none'`, and
  `registration.update()` on a visible tab at most once an hour so a new deploy
  reaches a long-lived installed client without a cold start. All failures are
  warned and swallowed — registration can never throw into the boot path.
- A stale `sw.js` pinned on every client is prevented by **three independent
  layers**, all needed: the server's `Cache-Control: no-cache` + ETag,
  `updateViaCache: 'none'`, and a Cloudflare cache-bypass rule
  (`docs/operations.md`). The failure only shows up on the *second* deploy.

### Manifest and icons
- `public/manifest.webmanifest` is **hand-written**; `manifest: false` in the
  plugin, and `index.html` carries the `<link rel="manifest">` itself. It is
  product surface — `share_target`, `shortcuts`, `launch_handler` — and must
  stay diffable and testable from both suites.
- **`"id": "/"` is permanent.** Changing `id` (or `start_url` while `id` is
  absent) makes Chrome treat this as a new app: the installed icon stays on the
  home screen pointing at a dead identity.
- Android needs a **maskable** icon or it draws a shrunken white-bordered badge.
  `icons/icon-maskable-512.png` keeps the mark at ~60% on a solid field.
- Icons are regenerated with `npm run icons` (`scripts/gen-icons.mjs`, `sharp`)
  from `public/icon.svg` and **committed**. There is no image step in the build.
- `<meta name="theme-color">` in `index.html` must equal the manifest's
  `theme_color`; a test asserts it.

### The capture path — nothing blocks first paint
This is the binding constraint of the whole product (icon tap → caret in the
field under 500 ms, cold, offline). The order is the contract:

1. `index.html` paints a **pre-React boot shell**: a real focused
   `<input id="gtd-boot-input">` inside `<div id="boot">` (a *sibling* of
   `#root`, so React never owns it), styled by **inlined critical CSS** — the
   Tailwind stylesheet is a `<link>` and must not gate it. A ~10-line inline,
   non-module script focuses the input and, on submit, only sets
   `window.__gtdBootSubmit = true`. It touches no storage and mints no ids.
   **The shell paints on capture URLs only.** A second inline script,
   `#gtd-screen-guard` in `<head>`, runs before `#boot` is parsed and marks
   `<html data-screen>` on a screen URL (`/inbox`, `/clarify`, `/engage`,
   `/projects`, `/projects/<id>`, `/more`); the critical CSS then hides `#boot`.
   Without it an installed PWA that the OS discarded reopens at its last tab
   with a dead capture field above the screen — Capture never mounts there to
   take the shell over, and the shell's Add only sets a flag nothing reads after
   boot (the reported 1.4.3 bug). The guard restates `readRoute`'s screen paths
   because it cannot import `routes.ts`; `bootShellGuardMatchesReadRoute` runs
   the guard's real source against `readRoute` for seventeen paths, so **a new
   screen route must be added to both**. It is a regex over `location.pathname`
   — no storage, no DOM beyond one attribute, so the icon-tap path at `/` pays
   nothing but that one test.
2. `main.tsx` calls `readBootState()` and `readRoute()` synchronously, then
   `createRoot(...).render(...)` — **with no `await` before it**.
3. Only in `afterFirstPaint` (rAF → `requestIdleCallback`) does `startup()` run:
   `ensureClock()` → `requestPersistence()` → `registerServiceWorker()` →
   `startSync()`. `main.test.ts` asserts all four are at **zero** calls at the
   moment `render()` returns, then asserts that exact order.
4. `Capture` adopts the boot value as its initial state, takes the caret and
   calls `removeBootShell()` in a **`useLayoutEffect`** — same frame as its own
   first paint, so there is no blank flicker and no lost keystroke. A pending
   `__gtdBootSubmit` is honoured once, behind a `useRef` guard so StrictMode's
   double-invoked effect cannot double-capture. **`App` also calls
   `removeBootShell()` in its own `useLayoutEffect`, unconditionally**, so the
   shell never outlives the first commit on any route: a no-op on a capture
   route (a child's layout effect runs first, so Capture has already taken
   over), and the only removal there is on a screen route. The guard stops the
   shell *painting*; this removes the node. Each covers the other's gap: without
   the guard the dead field paints on a screen URL until the bundle loads;
   without this, a screen route the guard's copy of the path list missed would
   keep the shell for the life of the page
   (`bootShellIsGoneByTheFirstCommitOnAScreenRoute`).
5. `App` renders `<Capture>` **alone** in the first commit; `SyncStatus`,
   `ItemList`, `TabBar`, `GlobalKeys` and `Login` arrive on the next tick (the
   `full` gate). `PrimaryInputProvider` wraps the whole tree — it is above the
   `full` gate, but is React-only (no listener, no Dexie) so it costs nothing.
   On a deep link (`/engage`, `/projects/<id>`) the first commit is **empty** —
   the screen mounts on the `full` tick. A deep link is never the icon-tap path;
   the manifest's `start_url` is `/`.
6. **Every screen module is `React.lazy`.** `Inbox`, `Clarify`, `Engage`,
   `ProjectList`, `ProjectDetail` and `More` are dynamic imports, so the clarify/
   engage/project module graph — Dexie queries, filter parsing, the action
   comparator — is not in the entry chunk. `Capture` is the **only** static
   screen import. `screensAreLazyLoaded` asserts `App.tsx` contains no static
   `./ui/{clarify,engage,project,inbox,more}/` import. **The M5 date and
   recurrence code is off the cold-start path on the same terms**: neither
   `App.tsx` nor `Capture.tsx` statically imports `domain/dates`,
   `domain/recurrence` or anything under `ui/dates/` — every consumer sits
   inside an already-lazy screen, and `WhenFields`, `InlineDateEditor` and
   `useToday` build as their own chunks. `recurrenceNotOnTheCapturePath`
   asserts it.
7. **`TabBar` and `GlobalKeys` are the two permitted static screen-adjacent
   imports.** Both are tiny, sit inside the `full` gate (absent from the first
   commit — `tabBarNotInFirstCommit`, `globalKeysIsNotInTheFirstCommit`), and
   **may never import Dexie, `queries.ts`, `mutate.ts` or `fetch`** — that is the
   condition on which they stay static. `TabBar` imports only `nav.ts` and a
   type. `GlobalKeys` imports only `../nav`, `./keys`, `./PrimaryInputContext`,
   the `Route` type, React, and `./ShortcutHelp` **via `lazy()`** (the overlay
   chunk is not on the cold path). A key handler cannot be lazy — it would not be
   listening — so `GlobalKeys` itself is static but installs its one
   capture-phase `keydown` listener only on mount. See `src/ui/DOX.md`.
8. **`<Login>` never gates capture.** It renders *below* `<Capture>`, and only
   once the auth `useLiveQuery` has actually resolved to a falsy value — never
   while it is still `undefined`, or every cold start flashes a login screen.
   A signed-out capture lands in Dexie and the outbox and pushes after the next
   login.
9. The clock is therefore **not** on the boot path: `ensureClock()` memoises
   `initClock()` and the write path awaits it. Known Android limitation:
   programmatic `focus()` on a fresh navigation usually does not raise the soft
   keyboard without a user gesture. The budget is measured to caret-in-field;
   the mitigation is a large top-of-screen target at `font-size: 16px` (no
   zoom). Do not chase it further.

### Login must name the failure
- **A dead backend is indistinguishable from a wrong password unless the client
  says so.** This app is offline-first and installs as a PWA, so the entire
  shell loads from the service worker cache with the server stopped: a
  crash-looping container renders a completely normal login screen, served from
  the phone. One generic "Login failed." for every status is therefore not a
  cosmetic shortcoming — it is the difference between "check the container" and
  "retype your password", and a real deployment lost time to exactly that.
- `failureMessage(res)` in `Login.tsx` maps status to cause: **401** wrong
  credentials · **429** lockout, with the `Retry-After` seconds, and worded so
  the user stops retrying (every attempt while locked extends the backoff) ·
  **400** missing field · **5xx** the server is not answering · anything else
  reports its status number. A rejected `fetch()` is a transport failure and
  says so separately. Never collapse these back into one string.
- **A 200 must still carry a token.** A proxy interstitial or the SPA fallback
  answering `200 text/html` used to store `undefined` as the token with
  `auth_state: 'active'` — no error, no session, stuck on the login screen
  permanently. The response is now rejected unless `token` is a non-empty
  string.
- `Login.tsx` had **no test at all** through v1.0.0. `Login.test.tsx` covers the
  submitted payload, the token write, Enter-to-submit, and each failure mode
  above.

### Colour scheme and contrast
- **The app is light-only, and it must say so.** `index.html` declares
  `<meta name="color-scheme" content="light">` and both stylesheets set
  `html { color-scheme: light }`. This is not cosmetic: `color-scheme` chooses
  the UA's form-control palette, so declaring `light dark` while shipping only
  light colours makes the browser paint `<input>`/`<textarea>`/`<select>` with a
  dark background while Tailwind's preflight leaves them at `color: inherit`
  (`#111111` from `body`) — **black text on a black box**, on the login screen
  and in every text field. The CSS property is also what opts the page out of
  Chrome for Android's "Auto dark theme" force-darkening; the meta tag alone
  does not.
- **Form controls carry explicit colours in `@layer base`**, not per component.
  ~30 controls across the app have no `bg-`/`text-` class of their own; one base
  rule fixes all of them and cannot be forgotten at the next call site. Do not
  "tidy" this into utility classes on each `<input>`.
- **`#gtd-boot-input` states its own `background` and `color` in *both* copies of
  the critical CSS** (`index.html` and `src/index.css`). It paints before
  Tailwind's stylesheet lands, so it cannot inherit the base layer — and it is
  the field on the 500 ms path, so it is the worst one to lose.
- **Contrast floor: 4.5:1 for text, 3:1 for control boundaries.** `#6b7280` on
  white (4.8:1) is the darkest-permitted "muted" tone and is what placeholders
  and form-control borders use; Tailwind's default border `#e5e7eb` is 1.2:1 and
  is invisible on a white field. **`text-gray-400` (#9ca3af, 2.5:1) is banned** —
  a source scan fails on it.
- Adding a dark theme means changing the declaration and the palette **together**
  and rewriting `theme.test.ts`, which pins all of the above and fails on a
  stray `dark:` variant precisely so a half-finished dark theme cannot ship.

### Share target
- `share_target` is **GET**, `action: /share`. A plain navigation works with
  zero custom service-worker code and degrades to the Go SPA fallback if the SW
  is missing or mid-update; POST would need `injectManifest` and a hand-written
  `fetch` handler for file sharing, which is deferred. Revisit only when files
  are actually needed.
- `routes.ts::sharedItemFields` maps the payload: `url` falls back to the first
  `https?://\S+` **inside `text`** (YouTube, Twitter and many Android apps send
  no `url` param); title is the first non-empty of `title`, the URL-stripped
  text, the URL; whitespace collapsed. **Invariant: a found URL always appears
  in the note**, so nothing is lost to truncation.
- **Bounding is `../domain/validate.ts`'s job, not `routes.ts`'s.**
  `sharedItemFields` calls `ellipsize(title, MAX_TITLE_LEN)` and
  `truncateRunes(note, MAX_TEXT_LEN)` — the same functions every capture path
  uses. There is no local `truncateScalars` any more; one implementation, so the
  share path cannot drift from the typed path.
- **A share that is blank by the *canonical* rule writes nothing.**
  `sharedItemFields` returns `null` under `isBlank`, not under
  `String.prototype.trim`. `readRoute`'s JS `.trim()` passes a lone `U+0085`
  and `collapseWhitespace`'s `/\s+/` does not match it, so before M9 a
  whitespace-only share reached the wire as a row the server rejects.
- **Keep `collapseWhitespace` separate from the canonical trim.** Its `/\s+/`
  is a *presentation* rule that flattens a multi-line share into a one-line
  title; the canonical trim runs after it. Do not "simplify" the two into one.
- A double-fire (StrictMode, Android delivering the intent twice, back/forward)
  is defended **three times**: the module-scope `ingestedKey` guard in
  `ShareTarget.tsx`, the `meta.last_share` 60 s window checked **inside**
  `captureShared`'s transaction, and `history.replaceState(null,'','/')` after
  ingest. Removing any one of them re-opens a duplicate path.
- `launch_handler.client_mode: ["navigate-existing","auto"]` reuses a running
  instance — that is what avoids the cold start. Accepted cost: sharing into an
  already-open app performs a real navigation and discards in-progress text.

### The Go ports — seven files, one rule
Seven TypeScript files are behaviour-identical ports of a Go original: six in
`../../internal/gtd/domain`, and `hlc.ts`, whose original moved to
`../../internal/platform/hlc` in M27. **Each asserts the same fixture table as
its Go test.**
Change a fixture on both sides or on neither — a silent divergence means two
devices disagree about ordering, legality, *when the next occurrence falls*, or
*whether a row can be stored*, which no test would catch.

| TypeScript | Go original | Shared fixture |
| --- | --- | --- |
| `src/sync/hlc.ts` | `platform/hlc/hlc.go` | the five golden vectors |
| `src/domain/transitions.ts` | `transitions.go` | the 7x7 matrix |
| `src/domain/actions.ts` | `actions.go` | the action-order fixture + expected sequence |
| `src/domain/dates.ts` | `dates.go` | the date/datetime parse + arithmetic tables |
| `src/domain/recurrence.ts` | `recurrence.go` | both grammar tables + `mode1Fixture` (29 rows) + `mode2Fixture` (7 rows) |
| `src/domain/validate.ts` | `validate.go` | `textFixture` (43 rows since M20: `field`, `raw`, `accept`, `stored`) |
| `src/domain/template.ts` | `template.go` | `templateFixture` (24 rows, M23: `name`, `tname`, `actions` JSON, `accept`) + the two count bounds |

- **HLC**: the same `<12 hex physical ms>-<4 hex logical>-<16 hex node id>`
  encoding, the same 34-character fixed width, the same `now()` / `update()`
  rules, the same 10-minute drift tolerance. Changing the encoding on one side
  silently breaks every LWW comparison in the system.
- **transitions**: `canTransitionTo` closes a real hole — `mutate.ts` used to
  perform no transition check and `store.Apply` deliberately performs none
  either, so an illegal transition written offline would sync cleanly and
  permanently. Every status-writing entry point in `mutate.ts` calls it first and
  **throws** on an illegal move. `done -> inbox` stays rejected: the clarify undo
  writes `done -> next_action -> inbox` as two ops in one transaction, and the
  outbox coalesces so the intermediate never reaches the wire.
  `next_action`, `waiting_for` and `someday` are mutually reachable (active ->
  active) and `done -> next_action` is the reopen edge, which is what the project
  view's `w` / `s` / `Enter` verbs rest on; `done -> waiting_for` and
  `done -> someday` stay rejected, which is why the project row menu renders
  neither entry on a completed row.
- **actions**: `actionLess` / `leadingNextActionId` / `isStalled`. The single
  next action is **derived, never stored** — see `src/db/queries.ts`.
- **dates / recurrence**: the civil `Date` and `DateTime` string types and all
  their arithmetic, plus both rule grammars and the mode-branching
  `nextOccurrence`. **Neither file may contain `new Date`, `Date.now`,
  `toISOString` or `getTimezoneOffset`** — a source-scan test asserts it — and
  neither may contain a hash: there is no `uuidv5`, no namespace constant and no
  SHA-1 anywhere in this client. "Today" is always an argument. The monthly and
  yearly lattice searches start at **k = 0** with a `cand > from` guard (weekly
  at j = 0, daily at k = 1), matching Go exactly; the shared fixtures do **not**
  currently distinguish k = 0 from k = 1, so this is a code-level obligation
  when either side is edited.
- **validate**: the only **one-directional** pair. The invariant is *the client
  must never accept what the server will reject*; the reverse is at worst a
  spurious UI error, never a stuck row and never a lost tombstone. So the shared
  `textFixture` is asserted both ways (`raw` in, `stored` out on accept rows;
  a throw on reject rows), but the TypeScript side legitimately does **more**
  than Go — it truncates, it strips `U+0000`, and every `check*` **returns the
  canonical value to store**, so a caller physically cannot store something
  other than what it validated. Go returns only an error.
  - `trimSpace` carries Go's 25-member `unicode.IsSpace` set **verbatim**, as
    `\u` escapes at module scope. It is not `String.prototype.trim`: Go trims
    `U+0085` and `U+00A0` and JS does not; JS trims `U+FEFF` and Go does not.
    Neither a superset nor an intersection trim is safe in both directions —
    that is why the set is copied rather than approximated.
  - `countRunes` is `Array.from(s).length`, matching
    `utf8.RuneCountInString` **including on astral scalars** — measured on both
    sides, no longer an assumption.
  - `stripNul` runs at the **head** of the canonical pipeline for **required
    text only** (`requireText`, `checkContextName`, `captureText`) — the three
    columns that carry a SQL CHECK. SQLite's `length()` truncates at the first
    NUL, so a title of one `U+0000` is one rune to Go and **zero-length** to the
    CHECK. It is deliberately **not** applied to `boundOptionalText` (`note`,
    `outcome`): those columns carry no CHECK, and those fields are bound but
    never trimmed. The server half is `storableText` in
    `../../internal/gtd/store/sync_apply.go`.
  - `validate.ts` is on the capture path, so it stays small and cheap:
    **zero imports**, no `Intl.`, no `normalize(`, no `RegExp`, the space set
    built once at module scope, `withinRunes` short-circuiting on
    `s.length <= max` (UTF-16 length is always ≥ the scalar count, so the cheap
    check is conclusive for a typed title) and `stripNul` returning the input
    unchanged when `indexOf` finds no NUL.
    `validateIsSmallEnoughForTheCapturePath` is the guard.
  - **No Unicode normalisation, on either side.** `normalize('NFC')` changes the
    scalar count, so adding it to one side would *be* this bug again; and it
    changes stored bytes, which under per-entity LWW lets two devices flap
    between visually identical strings.
- **template (M23)**: also one-directional, like validate. `checkTemplate`
  returns the canonical template to store: a trimmed name and titles, a
  trimmed who, and context ids as given. `checkTemplateActionsJson` is the
  wire-text entry point the fixture drives. It reads optional fields the way
  Go's decoder does: absent or `null` is `''` or `[]`, and any other non-string
  is a shape error. It ignores unknown keys. The client is **stricter on
  purpose** in one place: `isUuidText` takes only the canonical 36-character
  form, where `uuid.Parse` also accepts braces, `urn:uuid:` and bare hex. No
  fixture row exercises those, so the two sides agree on every row. **It is
  its own file, not part of `validate.ts`**, because `validate.ts` is on the
  capture path (zero imports, the 150-line cap in
  `validateIsSmallEnoughForTheCapturePath`). `template.ts` imports only
  `./validate`, and the capture path never calls it.
- `src/sync/hlc.ts` must stay **free of Dexie imports**. The clock singleton and
  its persistence live in `src/db/meta.ts`; this keeps the port comparable to the
  Go original and avoids a `db` ↔ `sync` import cycle. `src/domain/` is pure for
  the same reason and imports nothing but `src/sync/hlc` types.
- `src/domain/` gets **no DOX.md of its own**: six pure files whose only real
  contract is the port-parity rule stated here, alongside the identical rule for
  the HLC port. Splitting it across two docs would fragment one rule. Revisit
  only if `src/domain/` ever gains a **non-port** module.
- **`src/ui/dates/describeRule.ts` is deliberately NOT a port.** Go never renders
  a rule, so only the machine grammar is fixture-shared; the human wording is
  TypeScript-only and free to change without touching Go.
- **M10 removed `due_date` and touched no pair.** No shared fixture ever
  contained a due date — `src/domain/` never mentioned one — so it is six pairs
  before and six after, with no fixture edited on either side. Do not go
  looking for a TypeScript twin of the Go-only `ValidateItemDates` table.
- **M17 added the occurrence length and touched no pair either — it added one
  shared fixture to the `dates` pair.** The *entire* shared semantic is the
  integer bound (`MAX_OCCURRENCE_MINUTES` / `validOccurrenceMinutes` here,
  `MaxOccurrenceMinutes` / `ValidOccurrenceMinutes` in Go), asserted on both sides
  against the 11-row `occurrenceMinutesFixture`. **Every piece of end-time
  arithmetic is TypeScript-only** — the midnight wrap, the shared-meridiem
  elision, the `+1` suffix and the duration wording all live in
  `src/ui/dates/dateLabel.ts`, on `describeRule.ts`'s standing precedent that Go
  never renders. So it is **six pairs before M17 and six after**. Do not go
  looking for a Go twin of `endTimeOfDay` or `durationLabel`; there is none and
  there should be none. `checkOccurrenceMinutes` is the TS-only
  canonical-returning, throwing variant, the same extra `validate.ts` has over
  `validate.go`.
- **M14 gave `ruleMode` its first production caller and touched no pair
  either.** `src/db/queries.ts` imports it to classify a repeat as a chore or a
  commitment. That is a *use* of an existing port, not a new pair: the grammar
  stays defined once, in `recurrence.ts` against `recurrence.go`. A
  `startsWith('AFTER=')` written anywhere else would be a second copy of a
  ported grammar and is forbidden. The import is free on the capture path —
  `queries.ts` is reached only from lazy screens, and `mutate.ts` already
  pulls `domain/recurrence` for the mint.

### Local writes: one path only
- **`src/db/mutate.ts` is the only path that writes a local mutation.** Every
  mutation, in a **single Dexie transaction**: stamps a fresh HLC, persists it to
  `meta.hlc`, writes the mirror row (maintaining `live`), and upserts one outbox
  entry on `[kind+id]`. The row and its outbox entry are two halves of one write;
  if either fails, both roll back.
- **`assertStorable(kind, set)` is `writeOp`'s first statement — and its last
  line of defence.** The one local write path is also the one local validation
  point. It **asserts, it does not repair**: it checks only the fields
  actually *present* in `op.set` (ops are partial patches) and throws if one is
  not already canonical. Since M17 that covers one **non-text** field —
  `occurrence_minutes` must be `null` or a whole number in `1..1439` — because it
  is the second field after `sort_key` whose malformed value is a whole-batch 400
  rather than a per-row rejection, and that class of hazard deserves the same
  last-line-of-defence `sort_key`'s `finiteKey()` gets. An entry point that
  forgets to trim, truncate or
  overflow therefore fails loudly in test rather than minting a row that wedges
  on the wire — which is exactly how the pre-M9 holes got in. Because
  `applyLocal` wraps its ops in one transaction, a throw aborts the whole
  transaction, so a multi-entity clarify write stays all-or-nothing.
  `captureShared` calls `writeOp` directly and gets the guard for free.
  **M23 scoped `name` by kind and added `actions`.** A `project_template`
  name is bounded at `MAX_TITLE_LEN`, because it can become a project title;
  a context name keeps `checkContextName`'s 100. A present `actions` must
  equal `checkTemplateActions(actions)` by value (JSON-compared).
- **Template writes (M23): `saveTemplate(draft, id?)` and `deleteTemplate(id)`.**
  `saveTemplate` runs `checkTemplate` **before** `applyLocal`, so a bad draft
  writes nothing, and then writes the whole row as **one op** (name, outcome,
  note and the full `actions` array), because a template is one LWW unit.
  It is a field edit, not a capture path: a blank or over-long value throws.
  `deleteTemplate` is a plain tombstone with no cascade. A project made from a
  template is a copy and never refers back to it, so nothing else changes.
  Applying a template writes **no** template row: the form copies it, and
  `createProject` is the only write (`applyingATemplateNeverWritesTheTemplate`).
  - Cost on the capture path is O(edges), not O(n): `trimSpace` walks in from
    both ends and allocates nothing, and the rune count runs only when
    `s.length > max`. No `Array.from` runs for a typed title.
  - **The recurrence mint must pass `ellipsize(cur.title, MAX_TITLE_LEN)`, not
    `cur.title` verbatim.** On a legacy row with an over-long title the
    assertion would otherwise turn a completion into a thrown error. Identity
    for every valid row, self-healing for a legacy one.
  - `applyRemote.ts` is **not** validated. A server row is authoritative even if
    a future client rule would reject it; validating it would silently diverge
    the mirror from the server.
  - The generic `mutate(kind, input)` entry point stays **unvalidated** at the
    entry level (tests construct raw rows through it) but still passes through
    `writeOp`, so the assertion applies anyway. It is safe because no UI
    component calls it, and `genericMutateIsNotReachableFromTheUi` pins that
    with a source scan rather than leaving it to habit.
- **Capture truncates. Field edits throw. Blank always throws.** The rule is
  chosen by what the *call site* can no longer recover, not by taste.
  - **Capture paths truncate, mechanically.** `Capture.tsx`, `AddAction.tsx` and
    `ContextManager.tsx` clear the field **synchronously, before the promise
    settles** (`void captureItem(t); setTitle('')`). A throw there does not
    surface an error, it deletes the user's text — and awaiting on the capture
    path is what the latency budget forbids. Losing a thought is the one failure
    this product exists to prevent. `captureText` returns
    `{ value, overflow }`.
  - **Field edits throw** — `updateItemText`, `updateProject`, `createContext`,
    `renameContext`, `setDelegatedTo`, `updateItemDetail`, `delegateItem`,
    M11's `editItem` and M18's `saveItem`. The
    user is looking at the field with the text still in it, so an error they can
    act on beats silently rewriting what they can see. See `src/ui/DOX.md` for
    the surfacing obligation.
  - **Blank throws everywhere, capture included.** A value that is whitespace by
    the server's definition carries no thought, so refusing it loses nothing.
    The UI guards use `isBlank`, not `.trim()`, so the throw is practically
    unreachable; `mutate.ts` throws anyway, so it can never again depend on
    caller discipline.
- **Truncation is visible, and it costs zero UI code.** `ellipsize` keeps the
  first `max - 1` scalars and appends `U+2026`, for a total of exactly `max`.
  The ellipsis is the signal, it is inside the bound, it survives sync, and it
  needs no component state on the 500 ms path. A banner or toast is **rejected**
  for that reason. At exactly `max` scalars the value is untouched — no
  ellipsis, no overflow.
- **Overflow goes to the row's own free-text field, so nothing typed is lost.**
  A truncated item `title` overflows into that item's `note`; a truncated
  project `title` into that project's `outcome`. If the target already has
  content the overflow is appended after a blank line, and the result is then
  bounded with `truncateRunes(..., MAX_TEXT_LEN)`. Text beyond 100 000 scalars
  is the one loss M9 accepts, and it beats a permanently stuck row.
- Truncation cuts an `Array.from` array, so a **surrogate pair is never split**.
  A grapheme cluster (emoji ZWJ sequence, combining mark) **may** be split —
  intended, because the server counts scalars too. Do not reach for
  `Intl.Segmenter`.
- That per-op body is `writeOp(clock, op)`, and it is called from **exactly
  two** entry points: `applyLocal` (typed capture, status change, delete) and
  `captureShared` (the share target, which additionally reads and writes
  `meta.last_share` in the same transaction). `captureShared` is a second entry
  into the one write path, **not a second write path** — never duplicate the
  HLC/outbox/`meta.hlc` logic to add a third. `setItemDates`, `setWhen`,
  `undoComplete` and the recurrence mint all build a `LocalOp[]` and go through
  `applyLocal` like everything else, and so do M7's `delegateItem(id, to)`,
  M8's `undoDelete(refs)`, M11's `editItem` and M18's `saveItem`.
- **`saveItem(id, s: ItemSave)` (M18) is the task editor's one write**: every
  field the editor can change (text, status, `delegated_to`, project, defer,
  When, context links — and, since M25, `projectNote`, the description of the
  task's current live project), in ONE `applyLocal` — one item op, then the
  project op, then the link ops. `projectNote` uses `checkProjectText`
  (updateProject's check), and it throws when the task has no live project.
  The editor no longer sends `projectId`. The field stays for the API.
  It restates no rule: it calls the private helpers its single-purpose
  siblings call — `whenSet` (setWhen's validation and set-building),
  `checkContextChange` + `contextOps` (editItem's link logic) — plus
  `checkItemText`, `checkDelegatedTo`, `canTransitionTo`, `parseDate` and
  attachToProject's `maxProjectSortKey + 1` append. Every validation and read
  runs before the transaction (any throw = zero writes); a field equal to the
  stored value is dropped; nothing left to write opens no transaction.
- **`setWhen(id, w: WhenValue)` is the one entry point that edits the "when"
  fact on its own** — it replaced `setRecurrence` in M10. Its rules live in the
  private `whenSet`, which `saveItem` shares (M18), so there is still exactly
  one copy of them. `WhenValue` is `{kind:'none'}`
  (clears `rrule`, `occurrence_date` **and** `occurrence_minutes`; `series_id`
  kept as provenance),
  `{kind:'once', occurrenceDate, occurrenceMinutes}` (a one-off: the anchor,
  `rrule: null`, no
  `series_id` write) or `{kind:'repeat', rrule, occurrenceDate, occurrenceMinutes}`
  (`series_id`
  defaults to the item's own id on first set, never overwritten). It validates
  and **throws before** the transaction opens.
  - **`occurrenceMinutes` (M17) is REQUIRED on both dated shapes, `number | null`,
    and that is deliberate.** Optional would let a construction site forget it and
    silently leave a stale length behind; required makes `tsc -b` name every site,
    the same discipline `../../internal/gtd/domain/DOX.md` credits for the Go arity
    changes. It is the occurrence's **length** in whole minutes (`0 < n < 1440`),
    validated by `checkOccurrenceMinutes` before the transaction opens — never an
    end datetime, for the reasons in `../../internal/gtd/domain/DOX.md`.
  - **`{kind:'none'}` clearing all three is load-bearing.** The server tolerates a
    length with no anchor (it is inert), but a stale one would reappear as an end
    time the user never asked for the next time they set a date. Client stricter
    than server, the direction M9 permits. The only other writers of
  `occurrence_date` are `clarifyToNextAction` (the same `WhenValue`, inside the
  status-change transaction) and `mintOps` (the successor) —
  `mutateExportsNoSetRecurrence` pins it. `WhenValue` is declared in
  `mutate.ts`, not `ui/` (which `mutate.ts` may not import) and not
  `src/domain/` (ports only). M10 added no transaction site, `clock.now()`,
  `meta.hlc` write or `upsertOutboxEntry` call: the 1 / 2 / 1 counts hold.
- **An untouched organize panel writes nothing to a date field.** Both the When
  control and the defer field are **seeded from the row**, and each is sent to
  `clarifyToNextAction` / the delegate branch **only when it differs from its
  seed** (`OrganizeSelection.when?` and `.deferDate?` are both
  present-only-when-changed). The reason is a real path, not an edge case:
  `undoClarify` only flips `status` back to `inbox` and **keeps** `rrule`,
  `occurrence_date` and `defer_date` on the row, so *clarify with a schedule →
  undo → re-clarify touching only the context* is ordinary use. With an
  unseeded panel that sequence silently wiped the schedule and the defer date.
  - The When half was an M10 regression — the pre-M10 Repeat control wrote a
    rule only when touched; `WhenFields` was first seeded as `{kind:'none'}`. It
    was briefly recorded here as "known and accepted" and was then fixed before
    1.4.0 shipped, because it is the same defect the review had ruled blocking
    for `InlineDateEditor` (gap 5).
  - The defer half was **pre-existing since M5** and fixed alongside it: the
    field was seeded `null` and always committed.
  - Seeding alone is not enough. `WhenFields` re-emits its seed from a
    mount-time effect, so "onChange fired" never means "the user touched it" —
    the comparison against the seed (`sameWhen`, and plain equality for the
    defer string) is the only reliable signal.
  - The delegate branch now gates on `deferDate !== undefined`, not `!== null`.
    The old gate skipped an untouched field correctly but made it impossible to
    **clear** a defer date through delegate; both branches now have identical
    semantics.
  - `seededWhen` / `sameWhen` live in `src/ui/dates/whenSeed.ts`, a module with
    zero runtime imports, not in `InlineDateEditor.tsx` — exporting plain
    functions from a component file breaks react-refresh's boundary
    (`only-export-components`) and dragged that component into the clarify
    chunk. Every host of `WhenFields` must reuse them rather than re-derive.
  - **Both of them must know about every field on `WhenValue`, and M17's length
    is the worked example of why.** If `seededWhen` did not read
    `occurrence_minutes` from the row, opening the Dates panel to change an
    unrelated defer and saving would **clear** an existing end time — gap 5's
    defect, in a new field. If `sameWhen` did not compare it, an end-only change
    would look untouched and write **nothing**. The two failures are opposite and
    both silent, which is why they are pinned separately
    (`anUntouchedDatesPanelSaveDoesNotClearAnExistingEnd`,
    `anEndOnlyChangeIsWritten`). **Any future field on `WhenValue` inherits both
    obligations.**
  - Pinned by both mutation directions: reinstating the original bug fails the
    untouched and undo-round-trip tests; a guard that swallows every write fails
    the changing/clearing tests. Tests (full names, so they grep):
    - `anUntouchedOrganizePanelKeepsAnExistingSchedule`
    - `anUntouchedOrganizePanelKeepsAnExistingOneOff`
    - `anUntouchedOrganizePanelKeepsAnExistingDeferDate`
    - `theClarifyUndoClarifyRoundTripKeepsTheScheduleEndToEnd`
    - `theClarifyUndoClarifyRoundTripKeepsTheDeferDateEndToEnd`
    - `changingTheWhenControlInOrganizeStillWrites`
    - `changingTheDeferFieldInOrganizeStillWrites`
    - `clearingTheDeferFieldInOrganizeStillClearsIt`
- **`InlineDateEditor` is seed-gated for defer too (M12).** It captures the
  defer seed once, at mount, and writes `defer_date` only when the value
  differs, as the organize panel already does. So an untouched dates-panel Save
  writes nothing at all (`anUntouchedDatesPanelSaveWritesNothing`), and the
  guard below can ignore a legacy value nobody touched.
- **Defer picks start tomorrow — a picker rule, not a data rule (M12).** The
  defer field offers Tomorrow · Next Monday · Clear
  (`src/ui/dates/deferChoice.ts`) with `min` = tomorrow, and both hosts
  (`OrganizePanel.commit`, `InlineDateEditor.save`) run
  `deferError(value, seed, today)` **before** writing anything: a changed
  value of today or earlier is rejected with an inline alert, and nothing is
  written, on either Clarify branch. It lives on the device only and must
  never move into `mutate.ts`, `validate.ts` or the server:
  - the server has no local "today" — civil dates carry no zone;
  - a "tomorrow" written offline at 23:59 and pushed after midnight would come
    back `invalid`, wedge its outbox entry and make the row undeletable;
  - any edit of an existing today-or-past row would wedge the same way, which
    would force a sweep of a synced table;
  - the recurrence mint writes today-or-past defers legitimately (the offset
    carry);
  - such a value corrupts nothing: `isDeferred` is strict, so it means "not
    deferred".

  The client being stricter than the server is the direction M9's one-way
  invariant permits.
- **`applyLocal` is exported, but only so the tests can drive `assertStorable`
  and the transaction semantics directly.** It is not an invitation for a screen
  to assemble its own ops: `src/ui/` still writes through the named entry points
  and nothing else (`src/ui/DOX.md`).
- **`restore` is the exact inverse of `tombstone`, and the only way to clear
  `deleted_at`.** `writeOp` handles it in one line (`if (op.restore)
  row.deleted_at = null`, before the existing `live` recompute); no entry point
  may smuggle a raw `deleted_at` through a `set:` literal. It added **no** new
  transaction site, no new `clock.now()`, no new `meta.hlc` write and no new
  `upsertOutboxEntry` call — `everyDateMutationGoesThroughWriteOp`'s three
  source-scan counts (1 / 2 / 1) are unchanged, and
  `restoreOpFlagIsTheOnlyWayToClearDeletedAt` pins the other half.
- **`undoDelete(refs)` restores exactly the rows `deleteItem` reported, and
  nothing else.** `deleteItem` now returns `SpawnedRef[]` — the item first, then
  each link it actually tombstoned — and `undoDelete` writes one `restore` op
  per ref, each at its own fresh HLC, in one `applyLocal`. Restoring "every link
  on the item" instead would resurrect a link the user removed separately,
  *before* the delete.
- **`undoDelete` restoring the original row id does not contradict "`linkContext`
  never un-tombstones" — the two answer different questions.** `linkContext` is
  the user asking for that tag *again*, so the remove and the re-add must both
  survive as changes and it mints a **new** id. `undoDelete` says *that deletion
  did not happen*, and restoring the original id is the only honest expression of
  it: minting new ids would leave both a tombstone and a new live row, which is
  more rows on the wire and a worse two-device story. Even a collision converges
  — `applyItemContext` resolves a duplicate live `(item, context)` pair by lower
  id. Keep both rules; do not "unify" them.
- **A restored link whose context has since been deleted is accepted, not
  guarded.** `deleteContext` only tombstones *live* links, so a link tombstoned
  earlier by `deleteItem` survives and can be restored against a tombstoned
  context; `contextsForItems` filters `c.live === 1`, so the dangling link
  renders nothing. A parent-liveness check inside undo would be more logic than
  the symptom. `undoDelete` on rows that are already live is likewise idempotent
  and deliberately unguarded — it rewrites them at a fresh HLC.
- **`delegateItem(id, to)` is the one general delegate entry point**; the
  clarify-vocabulary `clarifyDelegate` is a one-line alias over it, so there is
  exactly one implementation of "set `waiting_for` and record the who". M7 added
  **no** new op shape, no new transaction site and no new
  `writeOp` / `ensureClock` / `meta.hlc` call site; parking a row is the existing
  `setItemStatus(id, 'someday')`, called directly, exactly as Engage calls
  `setItemStatus(id, 'done')`.
- **`delegated_to` is provenance and is never cleared by a later status change.**
  Un-waiting a row keeps the name, which is why the project view's who panel
  prefills — and is why the inverse verb is not perfectly lossless.
- **`delegated_to` is bounded at 200 Unicode scalars by
  `checkDelegatedTo(to)`, which returns the trimmed value to store.** Storing
  `to` after validating a trimmed copy was a real bug: the check passed on 200
  and the row stored 202. Every `delegated_to` write site —
  `setDelegatedTo`, `updateItemDetail`, `delegateItem` — stores the **returned**
  value, and `assertStorable` re-checks it in `writeOp`.
  - **Known inconsistency, recorded not fixed (found by mutation at the M13
    review).** `ui/item/WhoPanel.tsx` passes `who.trim()` — a **second** trim,
    by JS rules, before the canonical one. It is redundant for every input any
    test uses, so deleting it fails nothing; but the two trims differ on
    exactly M9's set, and a who whose only whitespace is `U+FEFF` is therefore
    stored as `''` through the panel and as the BOM through `setDelegatedTo`.
    The canonical answer is `setDelegatedTo`'s (the server keeps a BOM). It
    predates M13 — M7 wrote it and M13's extraction carried it verbatim — and
    it is deliberately **not** fixed here: the change alters stored bytes and
    belongs in its own commit with its own gate, not inside a milestone whose
    approved test list never mentioned it.
- **`addTask(t: NewTask)` is the one entry point that creates a task outside
  the inbox (M15)** — the Engage add form's only write. One `applyLocal`: the
  item op, then one `item_context` op per surviving context id.
  - **Creation is not a transition**, which is why this needed no
    `internal/gtd/domain` change: `canTransitionTo` governs *moves*, and an item's
    first status may be any valid status. See `../../internal/gtd/domain/DOX.md`.
  - **Three statuses only** — `next_action`, `waiting_for`, `someday`. `inbox`,
    `reference`, `done` and `trash` throw: a write side with no read side loses
    the row (M7's standing rule), and the tab *is* the status, so there is no
    picker.
  - **Every validation and every read happens before the transaction opens**:
    `captureText` on the title (it **truncates** and routes the overflow into
    the new row's own `note`, as `addProjectAction` does — this is a capture
    surface, not a field edit), `checkDelegatedTo` on the who (**throws**, and
    its *return value* is what is stored), and `parseDateTime` / `parseRule` on
    a `when`.
  - **`series_id` is the new item's own id** for a repeat — the first instance
    is the series root — and is not written otherwise. `project_id` and
    `sort_key` are **never** written: adding to a project is `AddAction`'s job.
  - **A missing or tombstoned context id is dropped, never thrown**, exactly as
    `editItem`'s add step does; ids are deduped.
  - **It writes `defer_date` when given one (M17), and only Next's form gives
    one.** `NewTask.deferDate?: string | null`, validated with `parseDate` before
    the transaction opens. This **reverses** M15's rule (*"a defer is an edit,
    never a create"*) at the user's explicit request: under M14 a defer changes no
    tab, so a deferred add still lands in Next — greyed and sorted last — and the
    form says so before you add. The old pin `addTaskNeverWritesADeferDate` is
    replaced by `addTaskWritesADeferDate` +
    `addTaskWritesNoDeferDateWhenNoneIsGiven`. The *device-side* tomorrow-or-later
    guard stays in the form (`deferError`), never here — see the defer-picker rule
    below.
  - It added **no** new transaction site, `clock.now()`, `meta.hlc` write or
    `upsertOutboxEntry` call — the 1 / 2 / 1 counts hold — and
    `addProjectAction` is deliberately **not** refactored into it: that one also
    owns `project_id` and the `maxProjectSortKey + 1` rule.
  - It is the **fourth** permitted `occurrence_date:` writer, so
    `mutateExportsNoSetRecurrence` was tightened to brace-bound four functions
    rather than three. Since M17 that test bounds `occurrence_minutes:` to the
    **same four** functions — the length has no writer of its own, by design.
- **`editItem(itemId, { title?, note?, contexts?: { add, remove } })` is the one
  entry point behind the row Edit panel (M11). It writes only what changed, in
  one transaction.**
  - **Every validation and every read happens before the transaction opens:**
    - `checkItemText` on the present fields throws on a blank or over-long
      title, or an over-long note;
    - an id in both `add` and `remove` throws;
    - a missing or tombstoned item throws.

    Each of these writes nothing.
  - **Text.** A field is kept only if its canonical value differs from the
    stored value. The canonical title is what `checkItemText` returns; the note
    is kept verbatim and never trimmed. Any surviving field becomes **one** item
    op.
  - **Removes** tombstone **every** live link for the pair.
  - **Adds:**
    - skip a context that is already linked;
    - drop one whose context is missing or tombstoned;
    - otherwise write a **new** row with a new `uuidv7()`. It never
      un-tombstones.
  - **No ops → return before `ensureClock`:** no transaction, no HLC, no outbox
    entry.
  - **Otherwise one `applyLocal`:** the item op first, then the removes, then
    the adds.
  - **A context-only edit writes no item row.** That is what keeps a retag on
    one device from reopening another device's completion under whole-row LWW
    (`TestConvergeContextOnlyEditNeverReopensACompletion`). A title or note edit
    is an ordinary whole-row LWW write.
  - It added no transaction site, no `clock.now()`, no `meta.hlc` write and no
    `upsertOutboxEntry` call.
  - **`linkContext` and `unlinkContext` are one-line wrappers over it**
    (`linkAndUnlinkAreWrappersOverEditItem`), so there is one implementation of
    link and unlink. Both are strictly safer than before:
    - `linkContext` on a dead item now throws instead of writing an orphan link;
    - `unlinkContext` tombstones every live duplicate, not just the first.
  - Unchanged: `updateItemText` (Clarify's live fields),
    `clarifyToNextAction`'s inline links, and Clarify's delegate branch.

- **The pin (M38): `pinItem(id)`, `unpinItem(id)` and the pin sweep.**
  At most one task shows pinned at the top of Next, and only while it is in
  Next. **Every item carries a pin marker: `pin_at`, the HLC of its last pin
  or unpin (null if never), and `pinned`, which it was. The pin is the item
  with the greatest `pin_at` in the whole mirror** (any status, tombstones
  too), if its marker is a pin and its tab is `'next'`
  (`queries.pinnedOf` / `effectivePinId`); otherwise nothing is pinned. A
  newer marker outranks every older one, so nothing ever has to clear an
  old row. The design rule behind it: **never rewrite a row the user did
  not act on.** Sync is whole-row LWW, so rewriting an untouched row could
  overwrite another device's offline edit to it.
  - `pinItem` throws unless `engageTabOf(row)` is `'next'` (the membership
    rule `engageList` uses, project leadership included), then writes **only
    that row**, with the `pin` op flag (`writeOp` sets `pin_at` to the op's
    own HLC and `pinned` to true, as `complete` stamps `completed_at`).
  - `unpinItem` writes **only that row**, with the `unpin` flag (`pin_at` =
    the op's HLC, `pinned` false). Being the newest marker, it beats every
    older pin, so no older pin can surface. A row that is not the pin writes
    nothing.
  - **`assertStorable` forbids `pin_at` and `pinned` in an op's `set`**; the
    marker comes from the `pin` / `unpin` flags alone, so `pin_at` is always
    a canonical HLC and `pinned` is never true without one, the pair the
    server's `ValidatePin` requires.
  - **The sweep (`pinBeforeBatch` + `sweepPin`) runs inside `applyLocal`'s
    transaction and writes only a row the batch already wrote.** Before the
    ops it reads the newest marker and, when it is a pin, whether its row
    was in Next (one index read when nothing is pinned; skipped when the
    batch writes no item). After the ops it reads the newest marker again.
    It stamps an **unpin marker** when that marker is a pin the batch did
    not pin and either (a) it was the effective pin before and its row is
    no longer in Next (an edit took it out), or (b) its row was outside
    Next before — moved out by a REST call or a pulled edit the sweep never
    saw, including a pulled edit to a sibling that took the lead — and the
    batch put it back in Next, by writing that row or another (completing
    the sibling that led). A row the batch
    re-pinned (an undo) that did not land in Next is unpinned too. The
    marker goes onto the pinned row if the batch wrote it, otherwise onto
    the batch's first item row. That covers completion,
    delete, Someday, Waiting, a one-off/schedule date, and a sibling
    promoted or reordered above a pinned project leader: the leader is not
    rewritten, the sibling carries the unpin marker, and the leader stays
    unpinned when it leads again. A remote pin outside Next that the batch
    does not bring back into Next is left alone.
  - **So a pin that leaves Next never comes back on its own**, whether the
    row returns by hand, by clearing its date or by regaining leadership,
    and a pin the user replaced long ago never resurfaces. A minted
    recurring instance never inherits a marker, because `mintOps` lists its
    fields. A chore's date keeps the task in Next and keeps the pin.
  - **Undo re-pins explicitly, but never steals a pin.** `UndoEntry.wasPinned`
    (set by the screen from `pinnedNextId()` before the write) makes
    `undoComplete` put the `repin` flag on the op that restores the row's
    status; `undoDelete(refs, repinId)` puts it on that item's `restore` op.
    `writeOp` honours `repin` only when the newest marker at write time is
    not a pin, so a task the user pinned since keeps the pin; an unpin
    since does not block the re-pin. Both are one `applyLocal` group, and
    the sweep unpins again if the row did not land back in Next. Engage's `ActionList` (complete, Someday, Make it a next
    action, Waiting for) and `ProjectDetail` (complete, delete) pass it;
    ItemList and Clarify handle inbox rows, which are never pinned.
  - Remote applies are not swept (`applyRemote` never writes the outbox);
    the read rule covers them, and rule (b) above catches a pin a remote
    edit hid when a local edit brings it back.
  - **The marker merges as a register on every remote path**, the
    server's rule mirrored (`pinMarkerNewer` / `withNewerPin` in
    `schema.ts`): a pulled or reconciled row never lowers the local
    `pin_at`, and a newer remote marker lands on a strictly-newer local
    row. See "Remote applies: one path only".

### Recurrence: the mint lives inside `setItemStatus`
- **The mint is part of the completion, not a separate call.** Every completion
  site — the Engage row, the project row, clarify's do-now, `ItemList` — routes
  through `setItemStatus(id, 'done')`, which returns
  `{ mintedId, spawned: SpawnedRef[] }`. Putting the mint anywhere else
  guarantees one site forgets it. `completeItem` and `clarifyDoNow` are aliases
  over it and return the same pair.
- **The completion and the mint are ONE `applyLocal` transaction.** Two
  transactions with a crash between them loses the series.
- **The soft guard**: skip the mint when the series already has *another* open
  instance (`status` not `done`/`trash`, live) whose `occurrence_date` date part
  is **on or after today**. It catches reopen-and-recomplete, completing from two
  screens, and any device that pulled a sibling's instance before acting. A
  stale **past-dated** open instance does **not** block — a forgotten occurrence
  must never silently stall a series. It cannot catch a true simultaneous
  offline race and does not pretend to.
- **Nothing mints unless `rrule`, `occurrence_date` and `series_id` are all
  set.** So a one-off completes with `{ mintedId: null, spawned: [] }` and its
  undo tombstones nothing — and so does a row that *was* recurring
  (`series_id` kept, `rrule` cleared). Such a row still counts in
  `openInstancesOfSeries` / `duplicateSeriesIds` and can be badged beside a
  live sibling; that is correct (it is still a member of the series), so do not
  "fix" it by clearing `series_id`, which would destroy provenance.
- **`today` comes from `queries.localToday()`, never from `completed_at`.**
  `completed_at` is an HLC (UTC ms plus a logical counter); a calendar day taken
  from it is off by a day near midnight for anyone not on UTC, which would
  corrupt every completion-mode interval.
- Carried forward to the new instance **verbatim**: `title`, `note`,
  `project_id`, `sort_key`, `delegated_to`, `rrule`, `series_id`,
  `occurrence_minutes`, and the time
  of day. `sort_key` verbatim is load-bearing — a `maxKey + 1` computation would
  march the series to the end of its project every cycle, and it is what lets
  the project's next-action slot re-derive to the new instance with **no promote
  write**. Status is always `next_action`; `source_item_id` records the
  completed instance; `defer_date` keeps its whole-day offset from the
  occurrence. The id is a plain `uuidv7()`,
  and so is each re-minted context link.
- **`occurrence_minutes` is carried verbatim, and `defer_date` as an offset — the
  asymmetry is the point, not an inconsistency (M17).** A defer date is an
  *absolute day* that must be re-expressed against the new occurrence
  (`diffDays` out, `addDays` back). A length is *already relative*, so the mint
  copies the integer and is done: no arithmetic, no re-anchoring, and **no
  month-end case at all** — `BYMONTHDAY=31` walking 31 Jan → 28 Feb → 31 Mar and
  `AFTER=1;UNIT=MONTH` clamping both move the date only, so "every Monday 2–3pm"
  is 2–3pm on every instance forever. **Do not "unify" the two mechanisms**;
  `theMintStillCarriesTheDeferOffsetAndTheMinutes` pins them side by side. The
  copy is guarded by `validOccurrenceMinutes`, which is the same self-heal
  `ellipsize(cur.title, MAX_TITLE_LEN)` is: identity for every valid row, `null`
  for a legacy or foreign row holding an out-of-range value, so a completion is
  never turned into a thrown error.
- **An edit carries forward because the mint reads the row as it is at
  completion (M11).**
  - Edit and then complete on one device, and the successor has the new title
    (elided), the new note and exactly the live links
    (`editThenCompleteCarriesTitleNoteAndContextsForward`).
  - Already-minted siblings are **never** rewritten; there is no series-wide
    edit.
  - An edit on one device while another completes the same instance does not
    reach the other device's successor:
    - a retag lands on the done instance, and the next instance keeps the old
      contexts. **Accepted by the user**;
    - a title or note edit is whole-row LWW on the instance.

    Both are pinned in `../../internal/gtd/api/recurrence_convergence_test.go`.
- **Undo tombstones only what the mint actually wrote — and a caller must build
  `spawnedIds` from `spawned`, never from `mintedId`.** `setItemStatus` reports
  **every** row the mint created: the minted item *and* its re-minted context
  links. Reporting only `mintedId` was a real bug — clarify's do-now built its
  entry as `mintedId ? [{kind:'item', id:mintedId}] : []`, so undoing a do-now on
  a recurring item with contexts left live `item_contexts` rows pointing at a
  tombstoned item. When the guard suppressed the mint, `mintedId` is `null` **and
  `spawned` is `[]`**, so `undoComplete` tombstones nothing and the pre-existing
  instance is untouched.
- **The duplicate-series flag is a different predicate from the guard, on
  purpose.** The guard asks "is there already a **future** open instance, so I
  need not mint?"; the flag (`duplicateSeriesIds`) asks "does this series have
  **more than one** open instance at all?" and is date-blind, so a missed
  occurrence sitting beside a current one is surfaced too. That breadth is
  wanted, not a false positive.
- `ensureClock()` is awaited **before** `db.transaction(...)` opens. Awaiting
  inside a Dexie transaction leaves the zone and aborts it; this ordering is not
  optional.
- The outbox stores a **reference** (`kind`, `id`, `updated_at`, `attempts`,
  `last_error`, and the unindexed `first_push_at`), never a payload. Repeated edits to one row coalesce into one
  entry; the push reads the current mirror row at push time.
- **`upsertOutboxEntry` preserves an existing entry's `seq`**, so a row's push
  position is fixed by its *first* enqueue. That is what keeps a minted item
  ahead of its minted links when a mint is later tombstoned by an undo — the
  tombstone updates the entries in place rather than re-ordering them — so
  `checkParents` is satisfied in one batch. It is **not** directly asserted by an
  M8 test: it is pre-existing behaviour covered by the M2 push-ordering tests and,
  from the server side, by `TestSyncAcceptsARestoredLinkForATombstonedItem`, which
  proves a link arriving *before* its parent is accepted anyway. Known and
  deliberate; if the upsert is ever changed to re-`seq`, both halves of that
  safety net must be re-examined.
- Deleting an item tombstones the item **and every live link on it** in that same
  transaction, enqueuing all of them. The server never cascades on sync — the
  client does, here. The same rule applies to the two M4 cascades:
  `deleteContext` tombstones the context **and every live link on it**, and
  `deleteProject` tombstones the project, every **live** child whatever its
  status, and each child's live links (M24; it used to set `project_id: null`
  instead). Already-tombstoned children are left completely alone — no
  resurrect, no re-broadcast. Each child goes through `itemDeleteRefs`, the
  same set `deleteItem` writes, and each cascade mirrors the store's own.
- Ids are UUIDv7 (`uuidv7()` in `mutate.ts`), matching `domain.NewID()`. The
  server's "lower id wins" collision rule depends on v7's time ordering.
- **`completed_at` follows `status`.** Every status write clears it for a
  non-`done` status and stamps it for `done`, mirroring `ItemStore.Update`.
  Getting this wrong is not cosmetic: `Apply` copies the client row verbatim, so
  a stale `completed_at` on a reopened item becomes authoritative server-side.
- **A clarify decision that produces more than one entity is ONE `applyLocal`.**
  `createProject(draft, { sourceItemId })` (M20, which replaced
  `clarifyToProject`) writes the project, each non-blank draft action with its
  context links, and the source's move to `trash` in one transaction; `clarifyDecompose` writes every child
  plus the source in one. All-or-nothing, one outbox entry each, every spawned
  row carrying `source_item_id`. A single-entity decision (`s`/`r`/`t`/`d`/`w`/
  `n`) re-statuses the source in place instead.
- **`sort_key` must always be finite.** `finiteKey()` guards every computed key
  and `renumberProject()` rewrites a project's list to `1.0 … N` when midpoints
  collapse below `1e-9`. This is load-bearing, not defensive: it is stall
  **mechanism 2** in the sync-loop table — a whole-batch 400 that wedges the
  entire outbox, not just the bad row. See `../../internal/gtd/api/DOX.md`.
- **`linkContext` never un-tombstones.** A live link is a no-op; otherwise it
  inserts a **new row with a new id**, so both the removal and the re-add survive
  as separate changes — matching the store. Since M11 it is a wrapper over
  `editItem`, whose add step carries the rule (`editItemNeverUnTombstones`);
  `linkContextIsIdempotentAndNeverUnTombstones` passes unmodified.

### Screen reads: one path only
- **`src/db/queries.ts` is the only path a screen reads the mirror through, and
  it never writes.** Screens call it inside `useLiveQuery`; they do not build
  Dexie queries themselves. Everything is client-side — none of M4, M5 or M7
  added a server endpoint, and **M15 changed this file by zero lines**: the add
  form's one guard ("is there a date?") reads the component's own `WhenValue`,
  not the read layer.
- **M17 changed this file by zero lines too, and `occurrence_minutes` appears in
  it zero times** (`queriesNeverReadsTheOccurrenceMinutes` is a source scan). A
  task's **length** is presentation plus storage: it does not reach `engageTab`,
  `isChore`, `nextStartDay`, `notYet`, `sortNext`, `sortScheduled`, `isDeferred`,
  `openInstancesOfSeries`, `duplicateSeriesIds` or `untaggedCount`. Two rows
  identical but for a length are in the same tab in the same order
  (`aMinutesBearingRowIsInTheSameTabAsOneWithout`). Do not teach any of them about
  it — Scheduled still sorts by `occurrence_date` alone, and the end's *date* is
  deliberately never stored, so there is nothing here to sort by even if someone
  wanted to.
- **`projectActions` already returns every live row of a project, with no status
  filter.** The project view's Next action / Other actions / Waiting for /
  Someday grouping is therefore derived in the component from `item.status`:
  M7 changed `queries.ts` by **zero lines** and needed no new query, no new index
  and no new `ProjectSummary` field. Keep it that way — grouping is presentation,
  and a per-group query would have to re-derive the leader per group.
- Every read filters the indexed `live` flag; a tombstoned row and a `trash`-
  status row are two different exclusions and both are asserted.
- The surface is `localToday`, the `isDeferred` predicate, `engageTab` and
  M14's `nextStartDay` / `notYet`, `inboxQueue`, `inboxDeferred`, `engageList`,
  `openInstancesOfSeries`, `seriesOpenCounts`,
  `duplicateSeriesIds`, `projectActions`, `leadingNextActionId`,
  `projectSummaries`, `contextsForItems`, `liveContexts`, M11's
  `pendingItemIds`, M13's `untaggedCount`, `referenceHandoffs` (Clarify's
  hand-off Undo: each item's liveness, status and outbox entry), M23's `liveTemplates` (by name,
  ties by id) and `liveTemplate(id)` (the row while live, else `null`), and
  M38's `pinnedNextId` and `engageTabOf` (the latter read by `mutate.ts`'s
  pin write path, inside its transaction). There is no overdue or due-today
  predicate and no overdue count (`queriesExportsNoOverduePredicate`), and
  **M12's `showFromDay` / `isUpcoming` are gone** — M14 rescoped that
  computation into `nextStartDay` / `notYet`, which membership never calls
  (`queriesNoLongerExportsShowFromDayOrIsUpcoming`).
- **`pendingItemIds()` is what Engage's `pending` badge reads (M11).** It
  returns the ids with an `item` outbox entry, plus the `item_id` of every link
  row that has an `item_context` entry — a pending tombstone included. An
  `item_context` entry whose link row is absent contributes nothing and does
  not throw. It exists because a context-only `editItem` writes no `item` entry,
  so the inline `item`-only outbox query it replaced would have shown no
  `pending` word while a retag sat unpushed — and since R3, a synced Engage row
  shows no status word at all, so `pending` is the row's only sync signal. It
  also moved that read out of `ActionList` into the one read module.
- **`localToday(now = new Date())` is the ONE place the client reads the wall
  clock for date purposes.** It derives `YYYY-MM-DD` from **local** components —
  never `toISOString().slice(0,10)`, which is UTC and is off by a day for half
  the planet for part of every day. Everything else takes `today` as an
  argument, which is why `inboxQueue(today)` and `engageList(f, today)` require
  it: a query module that reads the clock is untestable and would force fake
  timers into every screen test.
- **The defer boundary is strict and asserted**: `defer_date === today` is
  **not** deferred (it has arrived). A plain string compare — `YYYY-MM-DD`
  sorts lexically as it sorts chronologically, which is the whole reason for
  the format.
- **Nothing is ever overdue, and an occurrence's time never makes anything
  overdue** — which stays literally true because M10 deleted the only thing
  that ever produced an overdue state. Minute-resolution overdue would need a
  minute-resolution ticker, and a date-only variant would re-import the whole
  boundary problem to give back a feature the user removed. The time surfaces
  in exactly two places: **Scheduled's sort order within a day** and **row
  display**. Since M14 the `next` list holds no row with an occurrence except a
  chore, so there is no time for it to order by.
- **The sort is the surfacing (M14).** Two keys, each total over its own list:
  - `scheduled` sorts `(occurrence_date, created_at, id)`. Every member has an
    occurrence, so **missed work is first** — that is where the overdue signal
    lives now, and Engage opens on this tab. No red, amber or "late" styling
    for a past occurrence; that would be overdue under another name, and a test
    pins that a past badge's class is byte-identical to a future one's.
  - `next` sorts `(rank, startKey, created_at, id)` where `rank` is
    `notYet(r, today) ? 1 : 0`. So immediately actionable work comes first in
    M4's oldest-first order (`engageUndatedOrderIsUnchangedFromM4` passes
    unmodified), then the not-yet rows by the day they start. `startKey` is
    compared **only within rank 1**, so a past or today defer neither demotes
    nor greys.
  - **`sortNext` stays at module scope**, called as
    `rows.sort((a, b) => sortNext(a, b, today))`, so `engageList`'s body
    contains no `isDeferred(` and both source scans still pass.
  - **Resolved at review (U2): a due or overdue chore keeps its ordinary
    `(created_at, id)` position.** It is not lifted to the top of Next. A
    chore's occurrence is a *derived* "due again" day, not a commitment, and
    chores recur forever — floating them would permanently park housework above
    one-off work. Its date badge is the signal.
- **One membership function: each task is in at most one Engage tab (M12,
  rewritten by M14).** `engageTab(row, leaderOf)` is the only membership
  predicate, and `engageList(f, today)` returns exactly the rows whose tab is
  `f.list`, context-filtered and sorted
  (`engageListUsesOnlyTheMembershipFunction` pins it). In order:
  1. not live → none;
  2. `someday` → Someday, dates ignored (the review list — an item invisible
     everywhere is an item you will believe you lost);
  3. `waiting_for` → **Waiting, always**. M12's snooze is retired: a delegated
     task's date says when the other person's thing happens, which is
     information about the wait, not a change of who should look at it;
  4. any other status that is not `next_action` → none;
  5. an undated project action that is not its project's leader → none;
  6. an `occurrence_date` **and not a chore** → Scheduled;
  7. otherwise → Next.
  - **`engageTab` takes no `today`, and that is the point.** A row's tab is a
    pure function of `(live, status, occurrence_date, rule mode, leadership)`,
    so **no row can change tab at midnight, in any timezone, ever** — a
    property of the signature rather than of a sweep test
    (`aRowsTabNeverChangesWithTheClock` asserts the arity, scans the body for
    every clock-shaped token, and sweeps 53 days asserting each list's id set
    is identical). The clock now decides only Next's order and Next's grey.
  - **A chore is work, not a commitment (M14's R3).** `isChore(r)` is
    `r.rrule !== null && ruleMode(r.rrule) === 'completion'` — a
    completion-anchored repeat (`AFTER=14;UNIT=DAY`, "14 days after I finish
    it") stays in **Next**, greyed until due, while a calendar-anchored repeat
    (`FREQ=…`, "the 1st of every month") is a commitment and stays in
    Scheduled. It goes through `ruleMode`, never a hand-rolled
    `startsWith('AFTER=')`: that would be a second copy of a ported grammar.
  - **An unclassifiable rule means Scheduled.** `isChore` is a *positive* test,
    so `ruleMode` returning `null` falls to the general rule — a stated date
    means the calendar. The `FREQ=` family is the extensible one, Scheduled is
    the default tab and sorts by date so the row is *more* visible there, and
    the state is unreachable through every client write path anyway.
  - **Day granularity, never the time:** a 14:00 task is in Scheduled from
    00:00 on its day and stays there afterwards.
  - **The calendar escape:** a project action with an `occurrence_date` is
    eligible whatever its place in the project — into Scheduled, or into Next
    if it is a chore. Undated and defer-only non-leaders stay in the project
    view only. **A leader dated with a one-off or a schedule repeat therefore
    holds its project out of Next for as long as that date is set**, and its
    peer still does not step up; the exits are to do it, clear its date, or
    promote a peer. A chore leader does not do this — it is in Next.
  - `scheduled` and `next` both load the full live `next_action` set (one read,
    one leader computation), so a `waiting_for` row cannot reach Scheduled even
    if step 3 were wrong; `waiting` and `someday` keep `(created_at, id)`.
- **The pin goes first on Next (M38).** `engageList` finds the pin
  **before** context narrowing: the item with the greatest `pin_at` in the
  mirror (`pinnedOf`, the last row of the `pin_at` index), kept only if its
  marker is a pin and its `engageTab` is `'next'`. After the filter and the sort it is moved
  first, ahead of the not-yet rank (a deferred pin is first and still
  greyed), and even when the chips would have hidden it. A newer marker
  (an unpin, or a pin outside Next) hides every older pin, and two pins set offline on two
  devices resolve to the later one everywhere with no repair write.
  `pinnedNextId()` returns the same row's id for the 📌 marker and the menu.
  `untaggedCount` passes `{ pin: false }`, so a tagged pin is never counted
  as untagged; no other count changes. `engageTab` itself is untouched.
- **"Untagged" is a third filter dimension, OR-combined with the contexts
  (M13).** `EngageFilters.untagged` selects the rows of the chosen tab with
  **no live link to a live context**; with context ids also set, the two are
  a union (`None` + `@home` = untagged rows *plus* `@home` rows), exactly as
  two context chips are.
  - **Liveness of the context is part of the definition, not an optimisation.**
    `contextsForItems` filters `c.live === 1`, so a row whose only link points
    at a deleted context renders **no chips**; defining untagged as "no live
    link" alone would leave that row outside the None filter while it looks
    untagged on screen. One small read of the contexts table buys the
    agreement.
  - It reads `[live+item_id]` over the rows already in hand — no new index, and
    the query runs **only** when the chip is on or the count is being computed.
  - **`untaggedCount(list, today)` is `engageList` with `contextIds: []` and
    `untagged: true`, counted** — not a second predicate. Because OR only ever
    *adds* rows, the count does not depend on which context chips are on, which
    is what lets the chip carry it as a label that never goes stale.
  - It changes no date rule and adds no membership predicate: `engageTab` is
    still the only one (`engageListStillUsesOnlyTheMembershipFunction`).
- **The engage leader is computed BEFORE the context filter.** `engageList`
  derives each project's leading next action over its **full** live
  `next_action` set, then applies the context intersect, then keeps
  `project_id === null` or the project's leader. The leader is a property of the
  **project**, not of a filtered view — otherwise two devices with different
  filters would display different next actions for the same project and the
  engage list would contradict the project view, repealing the invariant the
  whole derived-`min` design rests on. Accepted consequence: a project whose
  leader is `@home` does not appear in an `@errands` list even if it has an
  `@errands` action further down. If that errand were doable now it should have
  been promoted — one keystroke in the project view.
  `engageLeaderIsProjectWideNotFilterScoped` pins this.
- The leader rule applies to `next` and `scheduled` — leaders are computed for
  both, over the full live `next_action` set, before the context filter — and
  dated project actions escape it. `waiting` and `someday` list every matching
  row.
- **The date test is applied AFTER the leader is computed**, for the same
  reason as the context filter. `leadingNextActionId` and `isStalled` stay
  completely **date-blind**: a leader that depended on `today` would depend on
  the device's timezone and on the current minute, repealing the derived-`min`
  invariant. So a deferred or dated leader still leads, the project is
  **not** stalled, and the project view badges it `From <date>` rather than
  hiding it — while Engage shows an occurrence-dated leader in Scheduled and a
  defer-only one in Next (greyed), and in neither case does its next peer step
  up.

### Remote applies: one path only
- **`src/db/applyRemote.ts` is the only path that writes a pulled row.** In the
  default case it **never enqueues** — it only ever *deletes* an outbox entry it
  has superseded.
- Per row: a strictly-newer local `updated_at` wins and the remote row is skipped
  (its outbox entry will push it); otherwise the remote row is adopted and any
  outbox entry for that id is deleted.
- **A losing local row is adopted as-is, never re-stamped with a fresh HLC.**
  Re-stamping turns last-writer-wins into last-syncer-wins and, with two devices
  retrying, into a livelock. This is the single most important client rule.
- **The one exception to "never enqueues": a `reset` pull.** `applyPage` /
  `applyRemoteRow` take `ApplyOpts { reenqueueLocalWins?: boolean }`. When it is
  set (only the sync loop sets it, only during a restore's `reset` re-pull), a
  strictly-newer local row that would otherwise just be skipped is re-enqueued
  via `upsertOutboxEntry(kind, id, local.updated_at)` — **at the mirror row's
  existing `updated_at`, never a fresh HLC** (re-stamping would still be
  last-syncer-wins). A strictly-newer local **tombstone** is re-enqueued the
  same way, so a post-snapshot deletion is pushed back, not resurrected. Equal
  or older local rows: remote wins, no enqueue, exactly as always. Without opts
  the code path is byte-unchanged.
- **The M38 pin marker is merged, not adopted (`withNewerPin`).** An item's
  `pin_at` / `pinned` follow a register rule apart from LWW: the greater
  `pin_at` wins, and null or a missing key is the lowest. An adopted
  remote row keeps a newer local marker; a skipped (strictly older) remote
  row still writes its newer marker onto the local row, leaving
  `updated_at` and the outbox alone. When an adopted row loses to a newer
  local marker that still has an outbox entry, the entry is **kept**,
  re-pointed at the adopted row's `updated_at`, so the marker still
  pushes (the server merges a duplicate's newer marker). `compareAndClear`
  in `loop.ts` applies the same guard. Pinned by `applyRemote.test.ts`.
- **The mirror keeps tombstones.** Nothing is ever `.delete()`d from a mirror
  table; the UI filters the indexed `live` flag (1 = live, 0 = tombstoned), which
  is client-only and stripped before a row goes on the wire.
- A page's rows and `meta.cursor` are written in **one transaction**. Advancing
  the cursor outside it silently loses a page forever.
- **A kind this client does not know is skipped (M23).** `applyRemoteRow`
  returns at once when `knownKind(env.kind)` is false. Before M23, `tableFor`
  returned `undefined` for an unknown kind and `table.get` threw. That rolled
  back the page, and the loop retried the same page forever, so one row from a
  newer server froze the client's cursor. That is exactly what a pre-M23
  client does on its first `project_template`, which is why the M23 runbook
  says to relaunch first. Skipping drops nothing that client could show
  (`unknownKindIsSkippedAndThePageStillCommits`).

### The sync loop
- Order is **push, then pull**. Pushing first means the server has merged this
  device's edits before the pull, so the pull returns the resolved state and the
  device converges in one cycle.
- **Compare-and-clear runs on the push response, not after the pull.** An outbox
  entry clears only if the mirror row's `updated_at` still equals what was
  pushed; a row edited again mid-flight keeps its entry, refreshes it, and is
  **not** clobbered by the server's now-stale row. Deferring the clear past the
  pull would compare against a mirror the pull may already have replaced.
- Triggers, all funnelled through one single-flight guard: `online` event,
  post-`mutate()` 2 s debounce, `visibilitychange` → visible, and a 60 s
  `setInterval` backstop. `syncSoon()` is for a write that must go out
  promptly (Clarify's Undo of a reference): with a cycle in flight, whose push
  may already have read the outbox, it queues **one** more cycle to start
  when that one ends (further calls share it), and the running cycle's pull
  stops after its current committed page so the queued push goes out next
  (the queued cycle pulls the rest from the saved cursor); otherwise it is
  `syncOnce()`.
- **`first_push_at`** (wall ms) is the first push attempt of the entry's
  **current version**. `pushPhase` stamps it just before the request, only on
  an entry still at the version the batch carries. For that version a later
  attempt, a network error or 5xx (the server may have applied it) and the
  `attempts`/`last_error` bump of an earlier attempt's stamp keep it. A new
  version drops it (`upsertOutboxEntry`, when `updated_at` changes; an edit
  mid-flight stays unstamped through compare-and-clear's keep branch, so the
  next push stamps it). A push the server definitely did not apply undoes the
  stamps that attempt set: any 4xx for the batch (401, 413, a malformed
  batch), and a `missing_parent`, `clock_drift` or `invalid` rejection for
  its row. Compare-and-clear ignores it. Unindexed, so no Dexie version.
  Clarify's hand-off Undo counts from it, because a push the server applied
  may still leave its entry (`src/ui/DOX.md`).
- **`meta.reference_pushes`** keeps the same stamp for each `reference` item
  version (`"id@updated_at"` → ms), written in the stamping transaction and
  removed by the same refusals, because compare-and-clear deletes the entry
  and with it the stamp. Every write prunes it to live references.
  `queries.referenceHandoffs` reads it for the row's current version.
- Failure handling, by case:
  - **offline** (`navigator.onLine === false`) — return `skipped`, issue **zero**
    fetches, leave the outbox untouched.
  - **401** — stop the loop, set `meta.auth_state = 'signed_out'`, and **keep the
    outbox intact** (byte-identical: the refused attempt's `first_push_at` stamp
  is undone). Never clear the outbox on an auth failure.
  - **network error / 5xx** — exponential backoff 2 s → 4 s → … capped at 5 min,
    reset on success.
  - **413** — halve the push batch size (floor 50) and retry; the attempt's
    `first_push_at` stamps are undone, as for any other 4xx (the batch was
    applied by nothing).
  - **`stale` / `duplicate`** — adopt the authoritative row, clear the entry.
  - **`missing_parent` / `clock_drift` / `invalid`** — the server did not apply
    the row, so besides the handling below, `bumpAttempts` removes
    `first_push_at` when it is this attempt's stamp (an earlier attempt's,
    possibly applied, stays).
  - **`missing_parent`** — bump `attempts` and retry next cycle (the parent may
    be arriving from another device). Transient by nature, so retrying is right.
  - **`invalid`** — bump `attempts` and **keep the entry, forever**. Unlike
    `missing_parent` this is *deterministic*: the same row is rejected
    identically every cycle, so the pending count never returns to zero. That
    is deliberate and **must not** be changed to "drop the entry": after M9 an
    `invalid` is impossible by construction, and a permanently visible pending
    count is the correct alarm for an impossible state, where a silent drop
    would be a permanent, invisible mirror/server divergence. The right eventual
    answer is a `blocked` outbox state with a `SyncStatus` surface; it needs a
    new outbox state, a `queries.ts` change and a UI, and it is its own
    milestone. Build it only if the real deployment ever produces one.

**Three ways a bad row stalls the outbox — they are not the same failure.**
Keep them distinct; the docs used to conflate the first two.

| # | Trigger | Server response | Blast radius |
| --- | --- | --- | --- |
| 1 | A row the server's `validateChange` rejects — over-long or blank-after-trim required text, an over-long `delegated_to`, a malformed date or rule, an unknown status | 200, that row `rejected: invalid` | **That row only.** Its outbox entry never clears |
| 2 | A body the server cannot decode — a non-finite `sort_key` (JSON has no `NaN`/`Infinity`), a non-integer `occurrence_minutes` (`90.5`, `"90"`, `1e400` — the field is `*int` in Go), malformed JSON | **400 for the whole batch** | The **entire outbox**: 400 is not a case the loop handles, so it falls to the catch-all retry and nothing behind the bad row ever ships |
| 3 | A real SQLite constraint failure inside `Apply`'s single transaction — a required-text value that passes the domain check but violates `length(col) BETWEEN 1 AND max` | **500**, whole transaction rolled back | The **entire outbox**, via the 5xx backoff branch |

Mechanism 3 was the worst of the three and the only one reachable with **plain
ASCII** (a 500-character title plus a trailing space; a title of one `U+0000`).
It is closed on the server by `storableText` in
`../../internal/gtd/store/sync_apply.go` and on the client by `stripNul` +
`assertStorable`. Mechanism 2 is closed by `finiteKey()` / `renumberProject()`
for `sort_key`, and by `checkOccurrenceMinutes` + `assertStorable` for the
occurrence length — whose value is computed with integer arithmetic over
two-digit substrings and so cannot be fractional by construction. **Both guards
are load-bearing; do not simplify either away.** Mechanism 1 is closed by the
`check*` family at every entry point.

**A rejected row cannot be deleted, either.** `validateChange` runs *before*
`deleted_at` is looked at and has no tombstone exemption, so a row the server
rejects has a tombstone that is also rejected: the deletion never reaches the
server and no other device ever sees it. The recovery is edit-the-title-then-
delete. Exempting tombstones server-side is **rejected** — M8 made
un-tombstoning load-bearing, so an exempted tombstone would store a row a later
`undoDelete` resurrects into a state the server rejects on the next push.

  - **`clock_drift`** — set `meta.sync_state = 'clock_blocked'`: the **push phase
    stops, the pull phase keeps running**, and the header shows a banner. Data is
    never dropped and the loop never spins. The block clears when a pull's
    `server_hlc` comes back within the 10-minute drift tolerance of the local
    clock's last physical component — that is exactly the server's own admission
    test, so an unblock is immediately followed by a push that succeeds, and if
    it does not the next rejection simply re-blocks.
- Drift is **asymmetric on purpose**: the server rejecting a *fast* client blocks
  pushes, because that client's rows would outrank everything forever. A client
  finding the *server* more than 10 minutes ahead only warns and keeps pushing —
  a slow client merely loses LWW ties, it poisons nothing.
- `meta.cursor` absent means 0, which pulls the full state including tombstones.
  There is no separate initial-sync path.
- **`reset` pull (a restored server).** When `GET /api/sync` replies
  `reset: true` (the client's cursor is ahead of the rewound `server_seq`),
  `pullPhase` sets `meta.cursor = 0` **and** `meta.reset_pending = true` in one
  `db.transaction`, then re-pulls from 0. Every page pulled while
  `reset_pending` is set is applied with `{ reenqueueLocalWins: true }` (see
  "Remote applies"). On the **final** page (`has_more === false`), `applyPage`
  and `deleteMeta('reset_pending')` run in one `db.transaction('rw',
  allTables())` — Dexie nests `applyPage`'s own rw tx inside it — so the flag
  clears in the same transaction that commits the last page's cursor; a
  mid-page failure rolls back both. `reset_pending` is durable, so a tab killed
  after `cursor = 0` but before the final page resumes in re-enqueue mode. The
  server side is unchanged — see `internal/gtd/api/DOX.md`.

### Dexie schema (version 8)
```
items:         'id, live, status, [live+status], project_id,
                [live+project_id], [live+status+project_id], series_id,
                pin_at'             (pin_at: v8, M38)
projects:      'id, live, status, [live+status]'
contexts:      'id, live, name'
item_contexts: 'id, live, item_id, context_id, [item_id+context_id],
                [live+item_id], [live+context_id]'
outbox:        '++seq, kind, id, [kind+id]'
meta:          'key'
project_templates: 'id, live'      (v7, M23)
```
**Version 4 (M10) is the first bump since M5, and its `.stores()` is
byte-identical to v3** — the only change is a field removed, and `due_date` was
never an index. The v4 upgrade does exactly one thing: `delete r.due_date` on
every `items` row. The key has to go, not merely be ignored: `toWireRow` strips
only `live`, so a mirror row that kept it would push a dead key forever. For the
same reason `emptyRow('item')` no longer carries it, or a row first built from
an op would reintroduce it after the upgrade cleaned the rest.

**Version 5 (M17) adds `occurrence_minutes`, and its `.stores()` is
byte-identical to v4** — a new column, not a new index, because the read layer
never filters or sorts by the length (`queries.ts` changes by zero lines). The
v5 upgrade does exactly one thing: backfill the key to `null` on every `items`
row. `emptyRow('item')` carries it for the same reason v4 had to drop
`due_date`, and `src/test/seed.ts` and `src/test/helpers.ts` default it too —
otherwise a seeded row has the key **absent** rather than `null`, which is a
different value from the mirror's and makes a `!== null` guard lie.
**The `.stores()` claim is now actually tested:** `v5StoresIsByteIdenticalToV4`
reads `schema.ts?raw` and compares the real object literal following each
`this.version(N)` call. It used to compare two frozen *test fixtures* to each
other, which could never fail whatever `schema.ts` contained — a vacuous guard
caught at the M17 test review. **Any future `vNStoresIsByteIdenticalTo…` must
read the source, not a fixture.**

**Version 6 (M20) adds `projects.note`, and its `.stores()` is byte-identical
to v5** (`v6StoresIsByteIdenticalToV5` reads the source). The upgrade backfills
`note: ''` on every `projects` row and touches nothing else, not even items.
`emptyRow('project')` and `src/test/seed.ts` carry `note: ''`. Opening `GtdDB`
runs every upgrade, so the older `…TouchesProjectsNotAtAll` tests expect the
v6 key and nothing more. A row pulled from a pre-M20 server lacks the key, so
readers use `project.note ?? ''`.

**Version 7 (M23) adds one table, `project_templates: 'id, live'`, and has no
upgrade function.** The six existing tables' keys are carried forward
byte-identical, which `v7CarriesV6ForwardAndAddsOnlyProjectTemplates` asserts
by reading the source. `v7HasNoUpgradeFunction` keeps it that way: a new
table has nothing to backfill, and an upgrade would be the most dangerous
code in the client for no gain. A template's mirror row is the wire row
(`actions` a real array) plus `live`, and `emptyRow('project_template')`
carries every key. `live` is the one index, because the list is small and
read whole (`liveTemplates` sorts in JS). Every `ALL_TABLES` /
`allTables` list (in `mutate.ts`, `applyRemote.ts` and `loop.ts`) includes
the table, or a write to it would throw outside the transaction's scope.

**Version 8 (M38) adds a `pin_at` index to items and backfills the pin
marker to `pin_at: null, pinned: false`.** The other six tables' keys are
carried forward byte-identical (`v8CarriesV7ForwardAndAddsOnlyThePinAtIndex`
reads the source). The upgrade sets the two keys on every `items` row and
touches nothing else, under v5's prohibitions
(`v8UpgradeBackfillsThePinMarkerWithoutTouchingOutbox`). Unlike
`occurrence_minutes`, `pin_at` **is** indexed, because the write path and
the read rule both need the newest marker (`orderBy('pin_at').last()`), and
**IndexedDB does not index `null`, so the index holds only stamped rows**,
never a scan of all items. `pinned` is not indexed: only the newest row's
value is ever read. `emptyRow('item')`, `src/test/seed.ts` and
`src/test/helpers.ts` carry `pin_at: null, pinned: false`; a row pulled from
a pre-M38 server lacks the keys, so readers treat `undefined` as unpinned.

Mirror rows are the wire row plus `live`. Any schema change needs a new
`db.version(n)` with an upgrade function — never edit an earlier version in
place, or existing installs fail to open. Removing a key from a version
**drops** that index, so every earlier version's keys are carried forward
rather than pruned.

`series_id` is the one index M5 added. It backs `openInstancesOfSeries()` — the
mint's soft guard, which runs on the **write path** and must not be a table
scan — and the duplicate-series flag. **IndexedDB does not index `null`, so this
index contains only recurring rows.** Here the null trap works in our favour;
`seriesIdIndexOmitsNonRecurringRows` pins it so nobody "fixes" it into a scan.

What each M4 key is for: `[live+status]` (inbox queue, engage status set) ·
`[live+status+project_id]` (the leader query) · `[live+project_id]` (a project's
action list, the `deleteProject` live-children cascade) · `[live+context_id]`
(the engage context filter) · `[live+item_id]` (context chips on both rows,
`editItem`'s one link read, the mint's link copy, and the `deleteItem`
cascade). M11 needed no new index.

**The compound-index null trap.** IndexedDB does not index `null`, so
`[live+project_id]` and `[live+status+project_id]` **silently omit every row
with `project_id === null`** — that is, every standalone next action. The "no
project" case must be queried as `[live+status]` plus a JS
`project_id === null` filter and **never** through a compound index containing
`project_id`. Two tests pin this (`compoundProjectIndexOmitsNullProject`,
`engageIncludesStandaloneAndLeadingActions`).

**Every upgrade function is the most dangerous code in the client.** v2
backfills `delegated_to: ''`, `sort_key: 0`, `source_item_id: null` on items and
`source_item_id: null` on projects; v3 backfills the five M5 date keys to `null`
on items; v4 deletes `due_date` from items; v5 backfills
`occurrence_minutes: null` on items; v6 backfills `note: ''` on projects; v8
backfills `pin_at: null, pinned: false` on items. v3,
v4 and v5 **touch `projects` not at all**, and v6 touches nothing else. All
five MUST NOT touch `updated_at`, `created_at`, `deleted_at`, `live`
or `server_seq`, MUST NOT add or modify any `outbox` entry, and MUST NOT call
`ensureClock`, `writeOp` or anything in `mutate.ts`. If one stamped an HLC and
enqueued, every device would push its entire mirror on upgrade and the last
device to upgrade would win LWW on every row in the database. They are schema
fixes, not mutations.
- **v4 additionally MUST NOT write `occurrence_date`.** The server's migration
  `00005` already carried each due date into `occurrence_date`; those values
  reach the mirror through the ordinary change feed. Replicating the transform
  here would be a second, independent migration of the same fact — the
  divergence the whole design exists to prevent (`v4UpgradeDoesNotWriteOccurrenceDate`).
- **Known and deliberate: v3's `due_date` backfill line is now inert.** Opening
  `GtdDB` always runs on to v4, which deletes the key, so the backfill is not
  observable and deleting the line would fail nothing. It stays because an
  earlier version is never edited in place. `v3UpgradeBackfillsDateDefaults`'s
  `due_date` assertion was accordingly retargeted to `'due_date' in row ===
  false`. That line and v4's `delete r.due_date` are the **only two** lines in
  `schema.ts` that may name `due_date` — `noDueDateAnywhereInTheClient` permits
  exactly two there and fails on a third.

`meta` keys: `node_id` (this device's causal identity — 16 hex, minted once,
deliberately **unrelated to the auth token** so a re-login does not change the
device's causal identity), `hlc` (last issued, persisted inside the mutation
transaction so a reload can never re-issue a lower HLC), `cursor`,
`reset_pending` (`true` while a restore's `reset` re-pull is in progress — set
with `cursor = 0`, cleared with the final page; see "The sync loop"), `token`,
`last_sync`, `auth_state`, `sync_state`, `persist_requested`,
`persist_requested_installed`, `persist_granted`,
`last_share` (`{key, id, at}` — the last share payload ingested, backing the
60 s dedupe window), `clarify_draft` (`{source_id, children, at}` — the
in-progress decompose split). `meta` is keyed on `key` alone, so a new key needs
**no** `db.version()` bump — `reset_pending` added none. `meta.ts` exports
`getMeta` / `setMeta` / `deleteMeta`, all zone-scoped so they join an enclosing
rw transaction.

**`clarify_draft` is deliberately not a mutation.** It is debounced 500 ms while
the user types a decomposition, restored on mount only if `source_id` still
resolves to a live `inbox` item, and deleted inside the transaction that commits
the split. Writing it stamps **no HLC**, enqueues **nothing** and touches no
mirror table — so it is not a second write path and must never be routed through
`writeOp`. It exists because losing a half-typed 30-second decomposition to an
Android tab eviction is exactly the failure this product exists to prevent.

### Storage and latency
- `navigator.storage.persist()` is requested **at most once per display mode** —
  `meta.persist_requested` for a browser tab, `meta.persist_requested_installed`
  for the installed app. The outcome goes in `meta.persist_granted`
  (`true` | `false` | `null` when the API is absent or throws). Denial shows a
  dismissible warning and the app **continues normally** — it never blocks
  capture. Android evicts IndexedDB under pressure without this, which is data
  loss, not a cache miss.
- **Two keys, because the answer genuinely changes.** Chrome never prompts: it
  grants from heuristics (installed, bookmarked, engaged) and otherwise returns
  `false` silently. A browser tab on its first visit satisfies none of them, and
  the request fires on that first load — necessarily *before* the user can tap
  Install, which is the very thing that flips the heuristic. Asking once, ever,
  therefore recorded a permanent `denied` on the phone, the one device where
  eviction actually costs unsynced captures. The installed app shares origin
  storage with the browser, so the stale `false` follows it in.
- **`persisted()` runs on every launch; `persist()` does not.** `persisted()` is
  read-only and never prompts, so it is free and it is what corrects a stale
  `false`. `persist()` is rationed because **Firefox prompts** — a permission
  dialog on every cold start is exactly the interruption this app refuses to put
  in front of capture. Display mode is the honest trigger: it changes precisely
  when the answer might. Do not "simplify" this into asking on every launch, and
  do not collapse it back to asking once.
- When the mode has already been asked and storage is still not persisted,
  `persist_granted` is re-written `false` rather than left alone, so the More
  screen and the banner report *this* mode rather than a leftover from the
  other.
- `main.tsx` renders **before** awaiting anything at all — see "The capture
  path" above. Capture never waits on storage, clock, network or auth.
- The capture screen writes to Dexie and returns immediately. Budget: icon tap
  to caret-in-field under 500 ms.

### Routing and navigation
There is still **no router library** — the whole thing is `src/routes.ts` plus
`src/nav.ts`, about 100 lines.

- `src/routes.ts` stays **pure**: no DOM writes, no Dexie, no `history`. It owns
  the route table (`/`, `/capture`, `/share`, `/inbox`, `/clarify`, `/engage`,
  `/engage/item/<id>` (M18, the task editor — it carries the list's
  `?list=&ctx=&untagged=` so leaving lands on the same tab),
  `/engage/project/<id>` (M21, an Engage task made a project — the same
  filters, for the same reason), `/projects`,
  `/projects/new` (M20, the new-project form, `?title=` carried from the list;
  matched before the id branch), `/projects/<id>`, `/more`, and M23's `/templates`,
  `/templates/new` (matched before the id branch) and `/templates/<id>`; anything else -> `app`, never a 404), the
  share-payload mapping, and `parseEngageFilters` / `engageSearch` /
  `engageItemPath` / `engageProjectPath`.
- `src/nav.ts` owns everything that touches the DOM: `navigate(path,
  {replace, state})` over `history.pushState`/`replaceState`, and
  `useRoute(initial)` subscribing to `popstate` plus an internal event.
  `useRoute` takes the already-parsed initial route so **nothing reads
  `window.location` during the first render**.
- **The leave guard (M18) is the one way to stop a navigation.**
  `useLeaveGuard(active, onBlocked)` holds a module-level guard while
  `active`: `navigate()` then calls `onBlocked(proceed)` instead of
  navigating, and `useRoute`'s `popstate` handler **undoes** a back/forward
  (pushes the guarded URL straight back, before re-parsing — a `popstate`
  cannot be cancelled) and asks the same way; `proceed` releases the guard and
  completes the original navigation. It also holds a `beforeunload` prompt.
  The returned `release()` drops the guard for a screen leaving on its own
  terms (a save, a confirmed discard). One holder at a time — the task editor,
  `/projects/new`, (M21) the make-it-a-project step and (M22) Clarify's Project
  step, each only while it holds a change.
- **Engage filter state lives in the URL** (`?list=&ctx=&untagged=`), not in
  Dexie and not in `meta`. It survives a reload for free and needs no schema. Unknown or
  garbage parameters fall back to defaults and never throw, so an old bookmark
  cannot break the screen. `list` has **four** values — `next`, `waiting`,
  `someday` and `scheduled` (the tickler). `scheduled` is a fourth tab on an
  existing screen rather than a sixth nav tab or a new route: one value in an
  existing enum, in the URL for free, no lazy chunk, no `TabBar` change. Since
  M12 the tabs render in the order Scheduled · Next · Waiting · Someday
  (`FilterBar`; the parse set is order-free), a missing or unknown `list`
  means **Scheduled** (1.6.1; it meant Next in M12), and Engage's `/` target is
  the **selected** tab.
- **`untagged` is the third filter dimension (M13), and it is its own
  parameter.** Only `untagged=1` is true — `=0`, `=true`, `=yes`, `=` and
  `=1,1` are all false, on the same never-throw rule as `list` and `ctx` — and
  `engageSearch` **omits the key entirely when false**, so every URL the app
  produced before M13 is byte-identical after it. It is deliberately not a
  sentinel inside `ctx`: `contextIds` is passed straight to an indexed
  `anyOf` lookup and is tested with `.includes` at three more call sites, so a
  magic string would have to be stripped at each and a missed one would query
  for a context that cannot exist, while a boolean makes `tsc -b` name every
  construction site instead.
- Deep links work offline with no server change: the SW `navigateFallback` and
  the Go SPA fallback both already serve `index.html` for any extensionless
  path.

### Current scope
The client is now the full GTD loop: capture, an inbox list, the one-item-at-a-
time clarify flow, engage lists filtered by context, projects with a derived
single next action **whose actions can be delegated (`waiting_for`, with a who)
or parked (`someday`) in place**, context management, and **dates and
recurrence** — defer dates, one-off dated items, a four-tab Engage list
(Scheduled first) with each task in at most one tab — **Scheduled is the
calendar, Next is undated work plus chores plus greyed not-yet rows, and
membership reads no clock (M14)** — and two-mode repeating
tasks that mint their
own next instance on completion, **and (M17) an optional end time on a dated
task — stored as a duration in minutes, under 24 hours, carried verbatim across
every mint**. There is no due date and no overdue anything.
Adding a task directly from an Engage list is M15, with a chore and a defer
addable from Next since M17; the weekly review is v2.

**M7 (action kinds inside a project) is client-only and is entirely inside
`src/ui/` plus one new `mutate.ts` export.** No Go production file, no
migration, no `internal/gtd/domain` rule, no wire-format change, no `db.version()`
bump, no new query, no new index, no server endpoint and no new port pair.
`store.Apply` already copies a client item row verbatim
and shape-validates only, so `status='waiting_for'` with a `project_id` has
round-tripped since M2; `internal/gtd/api/sync_convergence_test.go` pins that. A `.go`
or `.sql` edit in that milestone's name means the design drifted.

**M8 (safe completion and undo) is client-only on the same terms**, and lives in
`src/ui/` plus one new `mutate.ts` export (`undoDelete`), one op flag
(`restore`) and three additive return types. **`src/db/queries.ts` changed by
zero lines**, and there was no schema bump, server endpoint, wire change,
keyboard verb, Dexie index or port pair.
What it leans on that nothing leaned on before is **un-tombstoning**, which has
always worked — `applyItem` copies `deleted_at` verbatim, `upsert` is a pure
lexical LWW compare, `toMirrorRow` derives `live` from `deleted_at`, and
`writeOp` already recomputed `live` after every op — so an undo is just a
forward write at a higher HLC. That was incidental before M8 and is load-bearing
after it; the M8 block in `internal/gtd/api/sync_convergence_test.go` pins it.

**M9 (validation parity) is client-side parity plus one server-side fix**, and
is the first milestone since M6 that is not client-only. On the client it adds
the sixth port pair (`src/domain/validate.ts`), routes every write through it,
and puts `assertStorable` in `writeOp`. On the server, `validateChange` now
bounds required text **as SQLite stores it** — untrimmed and NUL-truncated —
closing stall mechanism 3, the only whole-batch stall reachable with plain
ASCII. Still no migration, no `db.version()` bump, **zero** lines of
`queries.ts`, no wire-format change, no new endpoint and no new keyboard verb.
The behavioural changes the user can see: an over-long capture is elided with a
trailing `U+2026` and its full text lands in the row's note or outcome; a field
edit that is blank or unstorable now throws and is surfaced inline instead of
failing silently; and a whitespace-only share writes nothing.

**M10 (one-off dates) is the first milestone to remove a shipped feature**, and
the first client change that needs a Dexie bump since M5. It adds the one-off —
an `occurrence_date` with no `rrule` — through one control (`WhenFields`, four
tabs) and one entry point (`setWhen`); and it deletes `due_date` from the wire
type, the mirror (v4), `emptyRow`, the queries (`isOverdue`, `isDueToday`,
`overdueCount`), the badges, the Engage header count and the organize panel's
`u` key — with **nothing** in their place, because the `next` sort now does the
job. `queries.ts` legitimately changed (M7 and M8 held it at zero lines).
No new endpoint, no new port pair, no `KEYMAP` change. Two compatibility facts:
a stale client's `due_date` is accepted and dropped by the server (see
`../../internal/gtd/api/DOX.md`), and a device still running a pre-M10 build renders a
gray `Due undefined` chip on rows it pulls until it is relaunched onto the new
service worker — cosmetic, accepted, and why the deploy runbook in
`../../docs/operations.md` ends with "relaunch every installed client".

**M11 (editing an action outside Clarify) is client-only on the M7/M8 terms.**
No Go production file, no migration, no wire change, no `db.version()` bump, no
endpoint, no new index, no `KEYMAP` change and no port pair.

What it adds to this subtree:
- **One write entry point, `editItem`**, with `linkContext` and `unlinkContext`
  as wrappers over it.
- **One read, `pendingItemIds`.**
- **One pure helper, `keys.ts::isControl`**, which is the entry chunk's only
  addition, so M-7 is not re-run.
- **The `src/ui/item/` grouping folder:** the one-line row, the context chips
  and picker, and the Edit panel. It is imported only from lazy screens.

Its sync story rests on "writes only what changed": a context-only edit writes
link rows alone, and a title or note edit is ordinary whole-row LWW. Its layout
was decided by a real-browser measurement, not jsdom — see `src/ui/DOX.md`,
"The one-line row".

Late in M11, by the user's decision, two more things changed:
- **Engage rows show `pending` only while a change waits**, and never
  `synced`.
- **Repeating rows gained a ↻ marker.**

To carry the row's protected head and droppable tail, `DateBadges` gained a
`part` prop (`head` / `tail` / `all`). This added no read, no write, no index
and no wire change.

**M12 (one tab per task, defer from tomorrow, the who on the title line) is
client-only on the M7/M8/M11 terms.** No Go production file, no migration, no
wire change, no `db.version()` bump, no endpoint, no new index, no `KEYMAP`
change and no port pair; `mutate.ts` changed by **zero** lines.

What it adds to this subtree:
- **One read-path function, `engageTab`** — the membership contract in "Screen
  reads" above. (M12 shipped it with `showFromDay` and `isUpcoming`; M14
  rewrote the rule and rescoped those two into `nextStartDay` / `notYet`.)
- **Two pure modules in `src/ui/dates/`:** `deferChoice.ts` (the picker rule)
  and `dateLabel.ts` (the one date formatter: `formatOccurrence`, moved out of
  `DateBadges.tsx`, plus `deferLabel`).
- **Two presentational components in `src/ui/item/`:** `TaskHeading` and
  `WhoChip`.

See `src/ui/DOX.md` for the screens.

**M13 (a "None" context filter and a row menu on Engage) is client-only on the
M7/M8/M11/M12 terms**, and is the first milestone since M10 to change
`routes.ts`. No Go production file, no migration, no `internal/gtd/domain` rule, no
wire change, no `db.version()` bump, no endpoint, no new index, no `KEYMAP`
change, no port pair, and **zero lines of `mutate.ts`**.

What it adds to this subtree:
- **One read-path function, `untaggedCount`**, plus the untagged branch of
  `engageList` — the rule is in "Screen reads" above.
- **One filter dimension in the URL**, `untagged=1` — see "Routing".
- **One shared component, `src/ui/item/WhoPanel.tsx`**, extracted from the
  project row so both working lists open the same "waiting for who" form.
- **One `useUndo` variant**, `{ kind: 'status' }`, which dispatches the
  existing `undoComplete` with an empty `spawnedIds`.

Two findings worth keeping, because they are why M13 needed no write-path
change at all:
- **`statusOp` writes `status` and `completed_at` and nothing else**, so a
  park, an un-park and a delegate leave `defer_date`, `occurrence_date`,
  `rrule`, `series_id`, `sort_key` and `project_id` byte-identical. "Moving a
  task to Someday keeps its dates" is therefore a property of the existing
  write path, not a feature added on top of it.
- **`delegated_to` is never cleared by a later status change** (the rule above),
  and `WhoChip` renders it only on a `waiting_for` row — so un-delegating hides
  the name without losing it, and re-delegating prefills it.

**M14 (Scheduled is a calendar, and a chore is not a commitment) is client-only
on the M7/M8/M11/M12/M13 terms**, and is the first milestone with **no Go file
at all** — not even a test. No migration, no wire change, no `db.version()`
bump, no endpoint, no new index, no `KEYMAP` change, no port pair, and **zero
lines of `mutate.ts` and of `routes.ts`**. Three production files:
`src/db/queries.ts`, `src/ui/engage/ActionList.tsx`,
`src/ui/dates/DateBadges.tsx`.

What it changes in this subtree:
- **`engageTab` loses its `today` parameter** and gains the chore exception —
  the rule is in "Screen reads" above. `showFromDay` and `isUpcoming` are gone;
  `nextStartDay` and `notYet` replace them with a narrower job (Next's grey and
  order, never membership).
- **`ruleMode` gains its first production caller** — see "The Go ports". No new
  pair, no fixture edited.
- **One conditional class** on the Engage row's title span, and **one badge
  reorder** in `DateBadges` (occurrence first whenever the row has one).

Why it needed no write-path change: membership is *derived* on read, so every
existing row moved tab on first load with **nothing written** — no migration,
no repair sweep, and a pull that changes a row's dates moves it between tabs
with zero local writes. The sync story is unchanged end to end, which is why
M14 added no Go convergence case: tab membership is a pure function of the
converged row, its project's derived leader, and (for the grey only) the local
day.

**M15 (an add field on every Engage list) is client-only on the
M7/M8/M11/M12/M13/M14 terms**, with one exception: `mutate.ts` gains its first
export since M11. No migration, no wire change, no `db.version()` bump, no
endpoint, no new index, no port pair, and **zero lines of `queries.ts`,
`routes.ts` and `ActionList.tsx`**.

What it adds to this subtree:
- **One write entry point, `addTask`** — the rule is in "Local writes" above.
- **One optional prop on `WhenFields`, `modes`** — a display filter over the
  tablist it already renders, defaulting to all four so every pre-M15 mount is
  byte-identical. It must never change the emitted `WhenValue`, the mount-time
  re-emit or the seeding (`restrictingModesChangesNoEmittedValue`).
- **One component, `src/ui/engage/AddTask.tsx`**, and one `KEYMAP` entry — see
  `src/ui/DOX.md`.

The binding invariant is **an add lands in the list you are looking at, under
the filter you are looking at**; everything else derives from it, including why
each tab offers only the "when" modes that keep the row on that tab. `addTask`
itself is mode-blind — it can store a chore — and only the *form* restricts the
choice, so widening a tab's options later is a prop value, not a write-path
change. **M17 exercised exactly that:** Next's form now passes
`modes={['none','completion']}` and the pin moved from
`addTaskCanCreateAChoreEvenThoughTheFormDoesNot` to
`addTaskCreatesAChoreSeededToToday` — the entry point did not change.

**M17 (an end time on dated tasks, and chores and defers from Next) is the first
milestone since M10 to change the Go domain, the schema and the wire**, and only
the second ever to add a column. On this side: Dexie **v5**, `WireItem` gains
`occurrence_minutes: number | null`, `WhenValue`'s two dated shapes gain a
**required** `occurrenceMinutes`, `NewTask` gains `deferDate`, and
`src/domain/dates.ts` gains the integer bound. **Zero lines of `queries.ts`,
`routes.ts` and `ActionList.tsx`**; no new index, endpoint, `KEYMAP` entry, undo
variant, transaction site or port pair.

What it adds to this subtree:
- **One stored field, `occurrence_minutes`** — a **length**, not an end datetime.
  The reasoning is in `../../internal/gtd/domain/DOX.md` and it is the decision a later
  milestone will want to reverse without knowing the cost.
- **Three TS-only helpers in `src/ui/dates/dateLabel.ts`** — `endTimeOfDay`,
  `durationLabel`, `formatClockTime` — plus `formatOccurrence`'s optional second
  argument. Not a port; Go never renders.
- **Two reversals, both at the user's explicit request:** M15's "no defer on the
  add form" (now Next only), and M15's **U6** "no chore creation from Next" (now
  offered). U6's stated objection — a new chore would arrive greyed — is removed
  rather than worked around, because a fresh chore now seeds to **today** and
  `notYet` is strict.
- **One deletion:** `WhenFields`' `seededCompletionDate` (`today + N`) is gone, in
  every host, with no flag. Why it must not vary by call site is in
  `../../internal/gtd/domain/DOX.md` under `NextOccurrence`.

There is **no scheduler, no cron, no server job, no notification and no
reminder** anywhere in this. Defer is a query-time filter; the mint runs
on a completion tap, which is a user action, not a timer. `useToday` is a render
trigger — one `setTimeout` to the next local midnight plus a `visibilitychange`
listener — that writes nothing, stamps no HLC, touches no Dexie table and issues
no fetch. It lives in `src/ui/dates/` rather than `src/db/` because it is a React
hook: `src/db/` owns the mirror and its read/write paths, not component state.
**The undo bar has no timer either** — it is not a toast; it expires on the next
undoable mutation, on Dismiss, on Undo or on unmount. Clarify's Undo of a filed
reference is the one undo with a timer: it expires once the reference is handed
off to Strata. See `src/ui/DOX.md`.

Explicitly **not** built in the recurrence grammar: `COUNT`, `UNTIL`,
`BYSETPOS`, `EXDATE`, `BYWEEKNO`, `BYYEARDAY`, `WKST`, hourly/minutely
frequencies, a `BYMONTHDAY` below `-1`, a multi-ordinal `BYDAY`, a 5th-of-month
ordinal, and a yearly ordinal weekday. Switching a rule's mode **discards** the
other mode's qualifiers rather than translating them — there is no honest
mapping from "2nd Tuesday" to "every N days". Dates carry no timezone offset and
no seconds, and no time of day appears on `defer_date`.

Explicitly **not** built: any time-available or energy field or filter — those
were considered for M4 and **cut, not deferred**. There is no `energy` or
`time_minutes` anywhere in the schema, the wire types, the mirror or the UI.

Explicitly **not** built and not wanted yet: push notifications, the Background
Sync / Periodic Background Sync APIs (the `online` + post-mutate debounce +
`visibilitychange` + 60 s backstop triggers are sufficient), offline analytics,
file/image sharing, the Badging API.

## Work Guidance
- Frontend framework is settled (React); styling is Tailwind, no component
  library.
- `src/db/`, `src/sync/`, `src/domain/`, `src/storage/` and `src/pwa/` each
  carry a real contract but are **not** separate DOX boundaries: none is
  separately built, run or tested, and their contracts are stated above where a
  reader lands first. Splitting the sync story across three docs would fragment
  something that must be read as one piece, and `src/pwa/` is a single file.
  `src/ui/` **is** a boundary as of M4 — it grew from 5 files to ~24 with a
  genuinely different audience. Its sub-folders (`clarify/`, `engage/`,
  `project/`, `inbox/`, `more/`, `nav/`, `dates/`, `item/`) are grouping
  folders and get no docs.
  The next candidate is `src/sync/` if the loop ever outgrows one file.
- **`act(...)` warnings: the baseline is zero, and the suite fails on one.**
  `web/gtd/src/test/setup.ts` installs a `console.error` collector; any
  `/not wrapped in act/` message throws in `afterEach` (and `afterAll` for
  stragglers). The old "~27, watch the attribution" rule is gone — the count was
  timing-dependent and drifted run to run, so "no growth" was unenforceable.
  How zero is held **without editing ~100 tests**: `setup.ts` opts out of
  Testing Library's auto-cleanup (`@testing-library/react/dont-cleanup-after-each`)
  and orders `afterEach` explicitly — real timers → flush pending
  liveQuery/Dexie work inside `act()` for ~50 ms (only if something rendered) →
  `cleanup()` → `unstubAllGlobals` → collector check. That central flush covers
  the common cause (a `useLiveQuery` landing after a test's last `await`), so no
  existing test file needed a `settle()` edit. Honest trade: a blanket 50 ms
  flush means an update inside that window no longer *warns* anywhere — a
  genuinely unawaited assertion now fails as an ordinary assertion failure
  instead. A test that still needs its own `settle()` (from
  `src/test/settle.ts`, re-exported by `src/test/seed.ts`) must follow the four
  hygiene rules in that file: settle after the assertions or as an awaited
  action, never as the assertion, never replacing a `findBy*`, never in
  try/catch, never on a failing test.
- **Timing failures come in two kinds, and each has its own fix.**
  - **A race** fails fast with "Unable to find…" or a wrong value. The test
    acted before the screen caught up, for example pressing a key before the
    next Clarify step rendered. To fix it, wait for the screen to be ready
    (`findBy*`) before the next key or click. Repeat the spec about 25× to
    prove the fix.
  - **A slow test** fails as "Test timed out in 5000ms", usually only on CI.
    Reproduce it on one core with `taskset -c 0 npx vitest run <file>`. To fix
    it, make the test cheaper:
    - Set long text with `userEvent.click` plus `userEvent.paste`, never
      `userEvent.type`. A long title or name check pays one re-render per key.
    - Split a test that loops over cases into `it.each`, or into one `it` per
      scenario.

  `vitest.config.ts` sets `slowTestThreshold: 1500`, so a test that close to
  the limit is flagged in the output. Treat that as work to do. **Never raise
  the global `testTimeout` or turn on `retry`**: either one turns a red check
  green and hides a real hang.

  Example: in v1.13.1, `engageOverlongTitleShowsAnErrorAndKeepsTheText` timed
  out in the release gate. It typed 501 characters and took 2.9 s locally.
- **Test hazard: `src/test/seed.ts`'s `seq` counter is module-level and is never
  reset between tests or files.** `seedItem`/`seedProject` stamp
  `created_at`/`updated_at` as `ts(seq)` after incrementing it, so the value a
  given row gets depends on how many rows were seeded before it in that module.
  An assertion of the form `expect(row.updated_at).toBe(ts(N))` with a hard-coded
  `N` is therefore fragile, and if `N` never matches it passes **vacuously** —
  which is exactly what happened once and was fixed in M8. The whole suite was
  swept and there is **exactly one** such assertion pattern left, correct as
  written. To assert "unmoved", capture the row's `updated_at` before the action
  and compare against that; never re-derive it from `ts()`.
- **Test hazard: when a read rule changes which list a row belongs to, find the
  affected tests by grep, never from memory.** A change to `engageTab`, to
  `inboxQueue`/`inboxDeferred`, or to any future membership rule silently
  invalidates the *setup* of every test that seeds a row with the relevant
  shape and renders it from a hard-coded list — including tests whose subject
  is something else entirely (undo, layout, badges), which is exactly why they
  get overlooked. **Sweep for the data shape, not for the feature name:**
  `grep -rn "occurrence_date\|defer_date\|occurrence_minutes\|FREQ=\|AFTER=" web/gtd/src --include=*.test.tsx`
  and check, for every hit, which list its `render(<Engage filters=…>)` or
  `renderAppAt('/engage?list=…')` uses. **Sweep the rendered *wording* too**, not
  only the seeded data: a change to `formatOccurrence` invalidates every
  hard-coded badge string, so
  `grep -rn "am'\|pm'\|On Mon\|On Tue\|formatOccurrence" web/gtd/src --include=*.test.ts --include=*.test.tsx`
  belongs in the same pass (M17's badge change was safe only because a
  minutes-free row formats byte-identically — `formatOccurrenceIsUnchangedWithoutMinutes`
  is what makes that a guarantee rather than a hope).
  **And when a milestone lands a migration, the shape includes the head schema
  version**: `grep -rn "gooseVersionRaw\|GetDBVersion" . --include=*_test.go`, or
  five assertions in `../../internal/gtd/store/backup_test.go` go stale in a way no
  field-name grep can see. That one was missed in M17's change list and caught
  only by running the suite. This has now cost four milestones: the
  M13 review recorded a change list "built from names already read rather than
  from a grep", and M14's list repeated it in the other direction — it swept
  `AFTER=` but not `FREQ=`, so four cases in `EngageSafeCompletion.test.tsx`
  and `EngageDates.test.tsx` (all seeding a `FREQ=WEEKLY` row into a Next
  render) were missed and found only by running the suite. The fix in both
  cases was a one-line render-list swap with every assertion intact — the cost
  is the rework and the false confidence, not the change itself.
- **Test hazard: when a screen gains a *permanent* element, sweep for nameless
  role queries and for shared accessible names — not just for the roles you
  added.** M15 put a permanent `role="group"` above every Engage list, and the
  case it broke was not one of the shapes the change list had enumerated: it was
  an unscoped, **nameless** `queryByRole('group')` in
  `EngageRowMenu.test.tsx`, which the new group matched unconditionally. Build
  the sweep three ways — by role, by *namelessness*, and by query prefix
  (`screen.`, a destructured `const { getByRole } = render(…)`, `view.`) — and
  separately grep for any accessible name the new element **shares** with an
  existing one. Three hazards of exactly this kind survive today, all passing
  only because of a fixture detail, all one change from breaking:
  - `AddTask`'s collapsed Scheduled date input is deliberately labelled
    `On date`, the same accessible name as `WhenFields`' own anchor row, so the
    three unscoped `getByLabelText('On date')` calls in `EngageDates.test.tsx`
    and `EngageMembership.test.tsx` are ambiguous the moment one of them renders
    the **Scheduled** tab (all three currently render Next).
    `EngageAddTask.test.tsx` avoids this for itself by querying `#add-when-date`
    by id, and says so in a comment.
  - About ten nameless `queryByRole('status')` assertions mean "no undo bar";
    the `Added “X”` notice is also `role="status"` and would match — safe only
    because those tests never add.
  - `findAllByRole('tab')` in `engage/Engage.test.tsx` asserts the four list
    tabs as an exact array; `AddTask` mounts a second tablist (When mode) on
    Scheduled once `More…` is expanded.
- **Test convention: when a test's discriminating input is a non-printing
  character, write it as an escape or a named constant — never as a literal.**
  `mutate.test.ts` already defines `const NEL = ''` and uses it at five
  sites; two sites elsewhere embed the raw `C2 85` byte instead, and they are
  the only two in the suite. The literal form is correct and passes, but it is
  **invisible in every reader** — a reviewer sees `''` and concludes the case is
  missing. That produced a false "missing coverage" finding at the M15 review
  that two readers independently reached and only a byte dump (`cat -A`)
  settled. It is also silently strippable by a reformatter, which would weaken
  the test with no visible diff. Prefer the escape; if you must use a literal,
  say so in a comment on the line.

## Verification
- **`npm --prefix web/gtd run test`** — vitest + jsdom + `fake-indexeddb`, with
  `fetch` hand-stubbed (no msw). Part of the root `make test` gate, so the
  milestone gate now requires node.
- `npm --prefix web/gtd run build` (runs `tsc -b` then Vite), `npm --prefix web/gtd run
  lint`. The build must emit `dist/sw.js`, `dist/manifest.webmanifest`,
  `dist/icons/*.png` and `dist/assets/*.js`.
- **Never run two gates at once.** `make test` and `make build-web` both run
  `npm ci`, which **deletes and reinstalls `node_modules`**. A second run that
  starts while the first is mid-install observes a half-installed tree and
  fails as `tsc: not found` or as a worker crash inside vitest — both of which
  read like a defect in the code and are not. Let a running gate finish (or its
  leftover processes exit) rather than starting another or killing them
  mid-install; a killed `npm ci` leaves exactly the broken tree that produces
  the same symptom on the next run.
- **An arbitrary Tailwind class only exists if the JIT scanned the source.** A
  test that asserts a class *string* passes whether or not the rule was
  emitted, so after adding one (`max-w-[14rem]`, `min-h-[2.75rem]`) check that
  `dist/assets/index-*.css` actually contains the escaped selector. Otherwise
  the class is inert in production and every suite stays green.
- Backend bridge: `go build ./web` — the embed must resolve, which means
  `dist/index.html` and everything it references must be committed.
  `go test ./internal/gtd/api/` then checks it from the other side: the embed
  contains the SW, manifest and icons; every URL the manifest names returns 200
  through the real handler; and `index.html` references only embedded files.
- The suite must keep asserting, because each maps to a way sync silently breaks:
  the five golden HLC vectors; mirror row **and** outbox entry rolling back
  together on an aborted mutation; push-then-pull call order; the three
  pull-versus-local-edit cases (older / newer / equal) plus the mid-flight edit;
  a page failure leaving zero rows **and** an unchanged cursor; a `stale`
  rejection adopted without re-stamping; `clock_drift` blocking the push but not
  the pull; 401 preserving the outbox; offline issuing zero fetches;
  `persist()` asked at most once **per display mode** (and re-asked once the
  app is installed); and capture landing in Dexie with **zero**
  fetch calls.
- The restore-recovery suite (`src/sync/reset.test.ts`) must keep asserting:
  a `reset` pull re-enqueues a strictly-newer local row **and** a strictly-newer
  local tombstone, across every kind, **at the existing `updated_at`** (a
  `Clock.now` spy is never called; `meta.hlc` unmoved at the `applyPage` level);
  a **normal** pull still enqueues nothing; equal / older local rows are adopted
  with no enqueue; `reset_pending` is set atomically with `cursor = 0` and
  cleared with the final page; a page failure mid-reset rolls back both cursor
  and flag; `reset_pending` survives a simulated tab death; and a rewound
  server + a client with post-snapshot rows (one a tombstone) converge in one
  push+pull cycle with no resurrection.
- **The act() gate:** `npm --prefix web/gtd test` must emit **zero**
  `not wrapped in act` warnings — run it a few times, the collector in
  `setup.ts` throws on one. `src/test/setup.test.ts` proves the collector itself
  catches a synthetic warning and ignores an unrelated `console.error`.
- The M4 suite must keep asserting, because each maps to a way the client
  silently breaks: the **v2 upgrade** leaving `updated_at`/`created_at`/
  `deleted_at`/`live`/`server_seq` untouched and the outbox byte-identical
  (including `seq`/`attempts`/`last_error`), opened against a **real** v1
  database; the compound-index null trap in both directions; the three Go ports
  against their shared fixtures; `setItemStatus` clearing `completed_at` and
  refusing an illegal transition with **zero** writes; the multi-entity clarify
  writes rolling back as one; a decomposition issuing **zero** fetches with every
  spawned row carrying `source_item_id`; `clarify_draft` creating no outbox entry
  and not moving `meta.hlc`; promotion writing **only** the promoted row (the
  incumbent's `updated_at` and `server_seq` untouched); 200 successive promotes
  all leaving a finite `sort_key`; `deleteContext` cascading in **one**
  transaction; `deleteProject` deleting every live child with its links (M24) and leaving
  tombstoned children byte-identical;
  `engageLeaderIsProjectWideNotFilterScoped`; and the engage filters composing
  AND-across / OR-within over live rows only.
- The M5 suite must keep asserting, because each maps to a way dates or
  recurrence silently break: the port fixtures matching their Go tables
  row-for-row (`mode1Fixture`, `mode2Fixture` and both grammar tables are
  mechanically identical to `internal/gtd/domain/recurrence_test.go`); the source
  scans finding **no `Date` and no hash** in `domain/dates.ts` /
  `domain/recurrence.ts`; the **v3 upgrade** opened against a real v2 database
  leaving the outbox byte-identical (`seq`/`attempts`/`last_error` included) and
  `updated_at`/`created_at`/`deleted_at`/`live`/`server_seq` untouched, with
  `projects` not touched at all; the `series_id` index holding **only** recurring
  rows; `localToday` using local components and provably differing from
  `toISOString()`; the deferred **boundary** (`deferredBoundaryIsUnchanged` —
  `=== today` is not deferred); `engageUndatedOrderIsUnchangedFromM4`
  (**unmodified** by M10 — the proof that dropping the sort's first term moved
  nothing for undated rows);
  `aDeferOnlyLeaderIsInNextAndItsPeerStillDoesNotStepUp` (a defer-only leader
  still leads and is listed — greyed — in Next, and its peer does **not** step
  up, which is the part that matters here);
  `openInstancesAndDuplicateFlagUseDifferentPredicates`; the **six-case
  `mintGuardBehaviour` table run in both modes**; the mint carrying `sort_key`
  verbatim and the defer offset across a catch-up jump;
  `completionModeDoesNotDeriveTheDateFromCompletedAt`; the completion and the
  mint **rolling back as one** with zero fetches; and
  `undoCompleteTombstonesOnlyWhatItMinted` in both the minted and the
  guard-suppressed case.
- The M5 screen suite must keep asserting: the organize panel's controls
  (**four** since M10) with no minutes/energy control; the repeat modes emitting a
  **canonical** string for every shape (weekly, ordinal weekday, last weekday,
  last day of month, yearly, completion) with the UI never hand-building it; the
  mode toggle discarding the other mode's qualifiers; a time landing in the
  anchor and **not** in the rule; a **dated** row absent from `next` and
  present in `scheduled` (M14 — it was a *deferred* row until M14 moved defer
  out of membership entirely);
  `theGreyAndTheOrderClearAtMidnightWithNoWrite` crossing local midnight with
  **zero writes, zero outbox entries and zero fetches** (it replaced
  `engageDeferredRowAppearsAfterMidnight`, which asserted the same no-op
  property about a row *appearing*, back when a defer could hide one);
  `duplicateSeriesBadgeAppearsAndClearsOnDelete` end to end; a deferred leader
  still **shown** in the project slot and **not** stalled; and
  `completingRecurringLeaderRederivesSlotToTheNewInstance` writing exactly two
  rows (the completion and the mint) with **no promote write**.
- The M7 suite must keep asserting, because each maps to a way the project view
  or the outbox silently breaks: `delegateItem` writing status **and** who in one
  transaction with **one** outbox entry and **zero** fetches; an over-long who
  and an illegal transition each throwing with the mirror row byte-identical,
  **zero** outbox entries and `meta.hlc` unmoved; `clarifyDelegate` producing a
  byte-identical result to `delegateItem` (the alias refactor changed nothing);
  parking a project row keeping its `project_id` and `sort_key`; delegate-then-
  park coalescing to **one** outbox entry at the later HLC; promote from
  `waiting_for` / `someday` / `done` writing only that row and leaving
  `delegated_to` intact; `moveAction` on a non-`next_action` row writing
  **nothing**; and delegating the leader writing **exactly one** row with the
  peer's `updated_at`/`server_seq` untouched. On the read side these are
  behaviour pins on unchanged code and must not be deleted as redundant:
  `projectActions` returning every open status in `actionLess` order,
  `leadingNextActionId` ignoring a lower-`sort_key` `waiting_for`/`someday` row,
  an all-`waiting_for` and an all-`someday` project both reporting
  `stalled === true`, a deferred `waiting_for` row moving from `waiting` to
  `scheduled`, a deferred `someday` row staying in `someday`, and delegating a
  project's only next action flipping `stalled` with the **project row
  byte-identical**.
- The M8 suite must keep asserting, because each maps to a way undo silently
  becomes data loss. On the write path (`src/db/mutate.test.ts`):
  `deleteItemReportsWhatItTombstoned` (the item first, then only the **live**
  links — an already-tombstoned link is absent);
  `undoDeleteRestoresExactlyThoseRefs` (that link stays tombstoned and
  byte-identical); `undoDeleteStampsFreshHlcsAndNeverRewinds` (every restored
  row's `updated_at` strictly greater than its tombstone's and than the prior
  `meta.hlc`; no row's ever decreases); `undoDeletePreservesCreatedAt`;
  `deleteThenUndoLeavesOneLiveOutboxEntryPerRow` (one entry per row on
  `[kind+id]`, zero fetches); `undoDeleteIsIdempotentOnAlreadyLiveRows`;
  `restoreOpFlagIsTheOnlyWayToClearDeletedAt` and `undoIsNeverARollback` (source
  scans — `updated_at` is written from `clock.now()` in exactly **one** place in
  the whole file); the three `setItemStatusReports…` cases (every minted row
  including the re-minted links; `[]` when the guard suppressed the mint; `[]`
  for a non-recurring row); `undoCompleteTombstonesOnlyWhatItMinted` (the
  standing M5 pin, unchanged); `undoCompleteTombstonesTheMintedLinksToo`;
  `undoCompleteFromWaitingForWritesTwoOpsAndOneOutboxEntry`;
  `undoCompleteAfterAPushStampsAStrictlyGreaterHlc`; and
  `undoCompleteRunsWhenTheRowWasTombstonedUnderneath`. On the read path
  (`queries.test.ts`, behaviour pins on **unchanged** code — do not delete them
  as redundant): `restoredItemReappearsInEveryList`,
  `undoneCompletionReappearsInNext`, `aRestoredLinkToATombstonedContextRendersNoChip`,
  and `undoneCompletionOfALeaderReturnsItToTheSlot` (the peer byte-identical).
  Plus `clarifyDoNowUndoTombstonesTheMintedLinks` (the orphan-link fix) and
  `keymapIsUnchangedByM8` / `captureFirstCommitIsUnchanged`.
- The M9 suite must keep asserting, because each maps to a way a row wedges the
  outbox. The port (`src/domain/validate.test.ts`): the 25-member space set;
  `trimSpaceDivergesFromStringTrimOnExactlyTwoCodePoints` (over a 10-shape list
  covering `U+0085`, `U+00A0`, `U+3000`, `U+FEFF` and a NUL-bearing value);
  `textFixtureClientAgrees` feeding **`raw`** and asserting **`stored`** on
  every accept row — *not* that `stored` is a fixed point, which a plain
  `.trim()` would also satisfy; `countRunesCountsCodePointsNotUtf16Units`;
  `ellipsize` identity at the boundary, exactly `max` one over, and never
  splitting a surrogate pair; `captureTextThrowsOnlyOnBlank`;
  `boundOptionalTextDoesNotTrim`; `stripNulRemovesEveryNulAndNothingElse` and
  `requireTextStripsNulBeforeTrimming`. On the write path
  (`src/db/mutate.test.ts`): every capture entry point truncating and routing
  overflow into `note`/`outcome`; every edit entry point **throwing**;
  `delegated_to` storing the value it validated; `assertStorable` aborting the
  **whole** `applyLocal` transaction on a non-canonical op; the mint eliding a
  legacy over-long title instead of throwing; and
  `genericMutateIsNotReachableFromTheUi`. Plus
  `validateIsSmallEnoughForTheCapturePath` in `App.test.tsx` (fewer than 150
  non-blank lines, **zero** imports, no `Intl.`/`normalize(`/`RegExp`).
  Watch items, recorded so they are not mistaken for coverage:
  `stripNulRemovesEveryNulAndNothingElse` **cannot** prove its no-allocation
  fast path — string identity is unobservable in JS, so that claim rests on
  reading the code; and the rejection assertions check the error `reason` but
  never its `detail`, so they cannot distinguish the trimmed domain gate from
  the as-stored gate. Tighten both if either gate is ever changed.
- The M10 suite must keep asserting, because each maps to a way removing a
  field or adding the one-off silently breaks. The **v4 upgrade**
  (`src/db/schema.test.ts`, opened against a **real v3** database):
  `v4UpgradeDeletesDueDateFromEveryItemRow` (`'due_date' in row === false`),
  `v4UpgradeLeavesTheSyncColumnsUntouched` (items **and** projects),
  `v4UpgradeLeavesTheOutboxByteIdentical` (`seq`/`attempts`/`last_error`
  included, zero entries added or removed), `v4UpgradeDoesNotWriteOccurrenceDate`,
  `v4UpgradeTouchesProjectsNotAtAll`, `v4UpgradeStampsNoHlc`, and
  `emptyRowItemHasNoDueDateKey`; `wireItemTypeHasNoDueDate`
  (`src/sync/types.test.ts`). The read path (`queries.test.ts`):
  `scheduledSortsByOccurrenceWithMissedWorkFirst` (time-of-day ordering within
  a day, and **what replaces the overdue badge** — M14 moved that job from the
  top of Next to the top of Scheduled, along with every dated row),
  `scheduledNoLongerAdmitsARowOnADueDateAlone` and
  `queriesExportsNoOverduePredicate`.
  The write path (`mutate.test.ts`): the `setWhen…` set (once writes the anchor
  and no rule with `series_id` unchanged; none clears rule **and** anchor and
  keeps `series_id`; repeat seeds `series_id` from the item id and never
  overwrites one; a bad value throws with **zero** writes, **zero** outbox
  entries and `meta.hlc` unmoved); `completingAOneOffMintsNothing`,
  `completingAOneOffThatWasOnceRecurringMintsNothing` and
  `undoCompleteOfAOneOffTombstonesNothing` (a strictly greater `updated_at`, no
  tombstone anywhere); `mintCarriesTheDeferOffsetAndNoDueDate`;
  `setItemDatesTakesNoDueDate`; and `mutateExportsNoSetRecurrence`. The
  completeness gate: `noDueDateAnywhereInTheClient` (`App.test.tsx`) — zero
  `due_date`, `dueDate`, `isOverdue`, `isDueToday`, `overdueCount`,
  `RepeatFields` or `RecurrenceValue` in any non-test file under `src/`, with
  the two-line `schema.ts` exception above.
  Watch item, recorded so it is not mistaken for coverage:
  `mutateExportsNoSetRecurrence` scans for the object-literal form
  `occurrence_date:` only, so a `set.occurrence_date = …` assignment outside
  `whenSet` / `clarifyToNextAction` / `mintOps` / `addTask` would pass it
  (`clarifyToNextAction` itself uses that form). M18 moved setWhen's literal
  into `whenSet` and pointed the scan's bound there; `saveItem` writes the
  When fields only by merging `whenSet`'s result, so it adds no writer.
- The M11 write and read suite must keep asserting, because each maps to a way
  an edit silently writes the wrong rows.
  - **`mutate.test.ts`:**
    - `aContextOnlyEditDoesNotWriteTheItemRow` — the item row byte-identical and
      no `[item+I]` entry. The whole sync argument rests on it;
    - `editItemWritesContextAddsAndRemovesInOneTransaction` and
      `editItemWritesTitleNoteAndLinksInOneTransaction` — the transaction spy at
      exactly 1, `meta.hlc` equal to the greatest `updated_at`, zero fetches;
    - `editItemWithNothingToDoOpensNoTransaction` — five no-op shapes, spy 0,
      mirror rows and `meta.hlc` unmoved;
    - `editItemElidesATextFieldEqualToTheStoredValue`;
    - `editItemStoresTheCanonicalTitleAndTheVerbatimNote`;
    - the throw set: `editItemBlankTitleThrowsWithZeroWrites` (**no link
      written either**), `editItemOverlongTitleOrNoteThrowsWithZeroWrites`,
      `editItemThrowsForAMissingOrTombstonedItem` and
      `editItemThrowsWhenAnIdIsInBothLists`;
    - `aNoteOnlyEditOnALegacyOverlongTitleSucceeds`;
    - `editItemNeverUnTombstones`;
    - `editItemRemovesEveryLiveDuplicateOfAPair`;
    - `editItemDropsAnAddForATombstonedContext`;
    - `anEditIsAllOrNothing` — a throw on the k-th op leaves every row and
      `meta.hlc` unmoved;
    - `linkAndUnlinkAreWrappersOverEditItem`;
    - `editThenCompleteCarriesTitleNoteAndContextsForward` — the minted item's
      title, note and exactly one link, with `spawned` equal to that item plus
      that link.
  - **`queries.test.ts`:**
    - `pendingItemIdsCountsAPendingLinkAsItsItem`;
    - `pendingItemIdsCountsAPendingLinkTombstone`;
    - `pendingItemIdsStillCountsItemEntriesAndNothingElse` — an orphan
      `item_context` entry does not throw;
    - `engageFilterDropsARowOnceItsOnlyFilteredContextIsRemoved`;
    - `aTitleEditNeverReordersAnyList`.
  - `linkContextIsIdempotentAndNeverUnTombstones` and
    `everyMutationGoesThroughWriteOp` pass **unmodified**.
  - The screen half of M11 is listed in `src/ui/DOX.md`, and the convergence
    half in `../../internal/gtd/api/DOX.md`.
- The membership read suite must keep asserting (`queries.test.ts`), because
  each maps to a way a task silently lands in two tabs, or in none. M14
  rewrote this set with the rule; the names below are the current ones:
  - `engageTabTable` and `engageListsPartitionTheMirror` — the 46-row
    fixture, every row in exactly its tab and none in two;
  - `aRowsTabNeverChangesWithTheClock` — the arity, a scan of `engageTab`'s
    body for every clock-shaped token, and a 53-day sweep asserting each
    list's id set is identical. This replaced M12's weaker "only ever moves
    from Scheduled to its own tab";
  - `waitingAlwaysWins` and `scheduledHoldsOnlyDatedCommitments`;
  - `aChoreIsInNextAndNeverInScheduled` (with a `FREQ=` control on the same
    occurrence — the only difference is the rule's first token),
    `nextStartDayAndNotYetTable`, `anUnknownRuleGrammarWithAnOccurrenceIsScheduled`
    and `aChoreThatIsNotItsProjectsLeaderIsInNext`;
  - `aDatedProjectActionEscapesTheLeaderRuleIntoScheduledOnly`,
    `anUndatedOrDeferOnlyNonLeaderIsStillInNoTab`,
    `aDatedLeaderHoldsItsProjectOutOfNextPermanently` and
    `aDeferOnlyLeaderIsInNextAndItsPeerStillDoesNotStepUp`;
  - `aCalendarRecurringInstanceStaysInScheduledBeforeAndAfterItsDay`,
    `completingAChoreMintsTheNextOneIntoNextGreyed`,
    `aMintedPastLeadTimeDeferIsNotAnErrorAndStaysInScheduled` and
    `twoInstancesOfOneSeriesShareOneTabInBothModes` (the client half of two
    devices completing the same recurring instance, over both modes);
  - `aTombstonedRowIsInNoTabAndComesBackToTheTabItsDatesName` (the client half
    of the lost-tombstone case) and
    `theInboxHoldbackIsUnchangedAndIsDeliberatelyDifferentFromNext`, which
    asserts the two defer rules side by side so the divergence reads as
    intended;
  - `engageListUsesOnlyTheMembershipFunction` and
    `queriesNoLongerExportsShowFromDayOrIsUpcoming`.

  The screen half is listed in `src/ui/DOX.md`.
- The M17 suite must keep asserting, because each maps to a way an end time is
  silently lost or a chore lands wrong. The port
  (`src/domain/dates.test.ts`): `occurrenceMinutesFixtureClientAgrees` over the
  **shared** 11-row table, both edges in both directions;
  `checkOccurrenceMinutesReturnsTheValueToStore`;
  `checkOccurrenceMinutesThrowsOnANonWholeNumber` (`90.5`, `NaN`, `Infinity`,
  `'60'`) — **the guard that keeps mechanism 2 unreachable**;
  `datesPortStillHasNoDateOrHash` unmodified. The write path
  (`mutate.test.ts`): the `setWhen…` minutes set (`once` and `repeat` storing it,
  `none` clearing **all three** fields with `series_id` kept, an out-of-range or
  fractional value throwing with **zero** writes, **zero** outbox entries,
  `meta.hlc` unmoved and the transaction spy at **0**, and `null` removing an
  existing length); `addTaskWritesAnEndTime`, `addTaskWritesADeferDate` /
  `…NoDeferDateWhenNoneIsGiven` / `addTaskThrowsOnAMalformedDeferDateWithZeroWrites`,
  and `addTaskCreatesAChoreSeededToToday`;
  `theMintCarriesTheOccurrenceMinutesVerbatim` **in both modes**;
  `theMintDropsAnOutOfRangeLegacyMinutesValue` (the completion still **succeeds**);
  `theMintStillCarriesTheDeferOffsetAndTheMinutes` (the two mechanisms side by
  side); `assertStorableRejectsABadOccurrenceMinutesOp` aborting the **whole**
  transaction; `aOneOffWithAnEndMintsNothingOnCompletion`; and
  `mutateExportsNoSetRecurrence` extended to bound `occurrence_minutes:` to the
  **same four** writers, with a non-zero match count so it cannot pass vacuously.
  The mirror (`schema.test.ts`, against a **real v4** database): the five
  `v5Upgrade…` cases (backfill to `null`; sync columns untouched on items **and**
  projects; the outbox byte-identical including `seq`/`attempts`/`last_error`; no
  HLC stamped; `projects` untouched) plus `v5StoresIsByteIdenticalToV4` **read
  from `schema.ts?raw`** and `emptyRowItemHasTheOccurrenceMinutesKey`;
  `wireItemTypeHasOccurrenceMinutes` (`sync/types.test.ts`). The read path
  (`queries.test.ts`): `queriesNeverReadsTheOccurrenceMinutes` and
  `aMinutesBearingRowIsInTheSameTabAsOneWithout` — the "zero lines" claim made
  executable. The formatter (`dateLabel.test.ts`):
  `formatOccurrenceIsUnchangedWithoutMinutes` (**the case that keeps every
  pre-M17 badge assertion in the suite green** — `null`, `undefined` and absent
  all byte-identical), `formatOccurrenceRendersAMidnightStartWithMinutesAsAWindow`
  and `formatOccurrenceKeepsAMidnightStartWithNoMinutesDateOnly`,
  `formatOccurrenceRendersARangeTable` (six exact strings),
  `theSharedMeridiemIsElidedOnlyWhenTheWindowDoesNotWrap` (the rule that stops
  `11pm–10:59pm` reading backwards), `theSeparatorIsAnEnDashWithNoSpaces`,
  `endTimeOfDayWrapsAtMidnight` (including the `00:00` boundary a `>=`/`>` slip
  would mis-flag), `durationLabelTable` and
  `dateLabelStillHasNoGoTwinObligation`.
  The screen half is in `src/ui/DOX.md`; the convergence half in
  `../../internal/gtd/api/DOX.md`.
- The M13 read and routing suite must keep asserting, because each maps to a
  way the None filter silently lies:
  - **`queries.test.ts`:** `untaggedFilterReturnsOnlyRowsWithNoLiveLink`;
    `untaggedComposesWithContextsAsOr` (OR, not exclusive and not AND);
    `untaggedOffIsByteIdenticalToToday` (the branch is inert when off);
    `untaggedAppliesOnEveryTab`; `untaggedStillObeysTheMembershipFunction`
    (an untagged non-leader is still in no tab);
    `aRowWhoseOnlyLinkIsTombstonedCountsAsUntagged` and
    `aRowWhoseOnlyContextWasDeletedCountsAsUntagged` (the liveness half of the
    definition, with `contextsForItems` asserted as the control);
    `untaggedCountIsPerListAndIgnoresContextChips`;
    `untaggedCountEqualsTheFilteredListLength` (over all four tabs);
    `untaggedKeepsEachListsSort`; `theLeaderIsComputedBeforeTheUntaggedFilter`;
    and `engageListStillUsesOnlyTheMembershipFunction`.
  - **`routes.test.ts`:** `untaggedDefaultsToFalse`,
    `untaggedRoundTripsThroughTheUrl` (all 24 combinations),
    `onlyTheCanonicalOneMeansUntagged` (`=0`, `=true`, `=yes`, `=`, `=1,1` are
    all false) and `engageSearchOmitsUntaggedWhenOff` — the last is what keeps
    every pre-M13 URL byte-identical.
  - **`db/mutate.test.ts` passes entirely unmodified**, which is the check that
    M13 really did change zero lines of the write path.
- The capture-path suite must keep asserting, because each maps to a way the
  500 ms budget or the share path silently breaks: all four startup steps at
  **zero** calls at the moment `render()` returns — **on `/` and on a deep
  link** — then in the order
  `ensureClock` -> `requestPersistence` -> `registerServiceWorker` ->
  `startSync`; the capture input alone in the first commit and an **empty**
  first commit on a deep link; `App.tsx` statically importing **no** screen
  module; the tab bar **and `GlobalKeys`** absent from the first commit (no
  `keydown` listener on `document` when `render()` returns), `GlobalKeys.tsx`
  reaching no Dexie/`queries`/`mutate`/`fetch`, and `ShortcutHelp` staying
  `lazy`; **no `<Login>` while
  the auth liveQuery is unresolved**; capture working signed out; the boot
  shell's typed value and focus adopted and `#boot` removed; `#boot` gone by
  the first commit on a **screen** route too, and `#gtd-screen-guard` in
  `<head>` agreeing with `readRoute` on every path it is fed, with the CSS
  rule that hides the shell present; a pending boot
  submit captured exactly once under StrictMode; `captureShared` idempotent
  inside the 60 s window and *not* outside it, rolling back as one transaction,
  and issuing zero fetches; a share double-mount creating **one** item;
  `history.replaceState` called after ingest; a title over 500 scalars elided to
  **exactly** 500 with a trailing `U+2026` and the full text preserved in the
  note; a `/share` blank by the **canonical** rule (a lone `U+0085` included)
  writing nothing; `register()` called exactly once with
  `updateViaCache: 'none'`; and **no `controllerchange` subscription**.
- The login suite (`src/ui/Login.test.tsx`) must keep asserting: the exact JSON
  payload posted to `/api/auth/login`; the token and `auth_state` writes;
  Enter-to-submit from the password field; and **a distinct message per failure
  cause** — 401, 429 (naming the `Retry-After` wait), 5xx, a rejected `fetch`,
  and a 200 with no token, the last two storing nothing at all.
- The theme suite (`src/theme.test.ts`) must keep asserting: `index.html`
  declaring `color-scheme` **exactly** `light`; `color-scheme: light` present in
  both copies of the critical CSS; `#gtd-boot-input` painting its own background
  and colour in both; the base-layer rule giving form controls an explicit
  background and colour; **no `text-gray-400`** anywhere in `src/`; and no
  `dark:` variant while the scheme is light-only. It reads `index.css` with
  `readFileSync`, **not** an import — Vitest's `css` option defaults to false, so
  a `.css` import (`?raw` included) resolves to an empty stub and every
  assertion would pass vacuously.
- Manifest validity is asserted from the source file (`manifest.test.ts`):
  required members, `id`/`start_url`/`scope` = `/`, a maskable 512 icon,
  `share_target` GET -> `/share`, the Quick-capture shortcut,
  `launch_handler` including `navigate-existing`, every icon `src` resolving to
  a real file, and `index.html`'s `theme-color` matching the manifest's.
- Not automated (run by hand): two browser profiles against `make run` — capture
  in one with DevTools offline, go online, confirm it appears in the other within
  one sync interval; and a clean checkout building with no node toolchain.
- Not automated, M7 (filed as **M-14** and **M-15** in `docs/operations.md`):
  - Physical Android, airplane mode: open a project, `⋯` -> Waiting for… -> type
    a name -> Save. Confirm the who chip on the row's title line (M12), the
    project moving into
    "Needs a next action", and the caret landing in the add-action field.
    Reconnect and confirm the row on the desktop client within one sync interval.
  - Two browser profiles against `make run`, both offline: A delegates project
    action X, B completes X. Both go online. Confirm both settle on the **same**
    status and the **same** next action, with no duplicate row and an empty
    outbox on each.
  - Capture latency is **not** re-run for M7: nothing on the boot path changed
    (`App.tsx`, `Capture.tsx` and `main.tsx` are untouched, and `StatusBadge` is
    imported only from already-lazy screens).
- Not automated, M8 (filed as **M-16** and **M-17** in `docs/operations.md`):
  - Physical Android, installed PWA, airplane mode: Engage → Next, tap the middle
    of a task's text **ten times** — the list unchanged, the pending count
    unmoved. Then the checkbox: the row leaves and the undo bar appears. Undo:
    the row returns with its original status. Reconnect and confirm the desktop
    client shows it open within one sync interval.
  - Two browser profiles against `make run`, both offline: A completes recurring
    action X (minting X′) then undoes; B completes X (minting X″). Both go
    online. Both settle on X open, X′ tombstoned, X″ live — one open instance, no
    duplicate-series badge, and an **empty outbox on both**.
  - Capture latency is **not** re-run for M8 either: `App.tsx`, `Capture.tsx` and
    `main.tsx` are untouched, and the two new modules are leaves that add no
    dependency edge to the entry chunk (+1,862 B, +0.64%).
- Not automated, M10 (filed as **M-18**, **M-19** and **M-20** in
  `docs/operations.md`):
  - M-18 is the migration on the live deployment, and its first step — the
    pre-flight count — must run against the **old** build.
  - M-19: a one-off end to end on the phone, offline — the `On <date>, 2pm`
    badge, the row in Scheduled and in Next in date order, completion minting
    **no** second instance, and the undo bar restoring it.
  - Capture latency is **not** re-run for M10: `App.tsx`, `Capture.tsx`,
    `main.tsx`, `TabBar` and `GlobalKeys` are untouched, every changed module
    sits in an already-lazy chunk or in `ui/dates/`, and the five first-commit
    pins passed unmodified.
- Not automated, 1.4.4 (filed as **M-21** in `docs/operations.md`): the
  dead capture box, on the phone — reopen the installed app on Projects and
  confirm no capture field above it, then cold-start from the icon. This
  release **does** touch the boot path (`index.html` gained `#gtd-screen-guard`,
  `App.tsx` a layout effect), so the icon-tap check is a real M-7 re-check,
  not a formality. What was verified here, in headless Chromium at phone
  size against the built binary: on the old build a reload at `/projects`
  left one live `#boot` (`display: flex`) with its Add button above the
  screen; on the fix, none. With every script blocked, `/projects` paints no
  shell and `/` still paints it, focused. Capture at `/` still lands an item.
  The first-commit pins passed unmodified.
- Not automated, M11 (filed as **M-22** to **M-26** in `docs/operations.md`):
  - M-22 to M-24 are on the phone: an offline edit (the soft keyboard stays
    down when the panel opens), a filtered edit (nothing moves until Save), and
    the project view (chips, `Edit…`, no Edit on a completed row).
  - **M-25 — the row height and width check — passed** in headless Chromium on
    `b9b3069` (R4), from a fresh database, at 360, 390 and 412 px. Screens:
    Engage Next (closed, with an Edit panel open, after a Save, and pending),
    Engage Waiting, and a project with its completed section open.
    - no sideways overflow;
    - every `+N` inside its line;
    - every chip ≥ 44 px;
    - every closed row 60 px (61 with the divider);
    - no sliver under 16 px;
    - no `synced` on Engage;
    - the empty status wrapper at 0 px;
    - a Save, and a pending → synced transition, moved no row and no `edit`
      button;
    - the ↻ marker exactly 16 px and first in the head on every repeating row,
      and absent elsewhere;
    - no date cut while a chip in its head is still above its floor, measured
      at sub-pixel precision.

    **Earlier builds failed the same checks.** The R1 build had a 468 px page
    and dated rows with no chips. The R3 build (`f3260de`) had no marker, and at
    390 px a one-off's date was cut by 0.2 px while its chip still had room —
    which an integer width check had passed.

    The accepted WARNs are in `src/ui/DOX.md`. The full record is
    `../../docs/m11-edit-contexts-design.md` R2.1 and R4.9. The phone half is by
    eye, and the duplicate-count row needs two devices, so it is a hand check.
  - M-26 is the two-device check: contexts merge, title versus completion, and
    the repeating-task limit the user accepted.
  - Capture latency is **not** re-run for M11: `App.tsx`, `Capture.tsx`,
    `main.tsx`, `ItemList.tsx`, `TabBar` and `GlobalKeys` are untouched,
    `src/ui/item/` is reached only from lazy screens, and `isControl` is the
    entry chunk's only addition.
- Not automated, M12 (filed as **M-27** to **M-30** in `docs/operations.md`):
  - M-27 to M-29 are on the phone: the task name pinned while a panel scrolls,
    the defer picks, and one tab per task across local midnight, offline.
  - **M-30 with M-25 passed** in headless Chromium with phone emulation on
    `0fd5eed`, from a fresh database, at 360, 390 and 412 px:
    - the tab order Scheduled · Next · Waiting · Someday at every width, no
      task in two tabs, and every seeded row in its expected tab — a
      waiting-for task deferred four days out in **Scheduled**;
    - the task name on top of all eight organize panels, the Who? step and
      the Engage dates panel;
    - the defer input's `min` tomorrow, with the Tomorrow and Next Monday
      picks;
    - the who chip the title line's last element, at 56 px or more and inside
      the row, in Waiting, Scheduled and the project view — `Sam` whole at
      23.73 px of text, a 200-character who cut to a 34 px text box at 360,
      above the 30 px floor;
    - no `waiting ·`, `Deferred until` or ISO date on any row;
    - every M11 rule still holding (no overflow, `+N` inside, chips ≥ 44 px,
      60/61 px rows, no sliver, the marker 16 px and first, no `synced`, a
      Save and pending → synced moving nothing), with no page errors.

    The WARNs are M11's (dated rows' dates and chips truncated at 360, chips
    at 390). Not covered in the browser: the Inbox's Deferred group (C38
    covers it in jsdom) and the duplicate-count row (two devices).
  - **One unexplained harness one-off:** in the first full run a deferred chase
    lost its defer before Commit. It did not reproduce in four probes or a
    fresh full run, and a jsdom run of the same Delegate route writes the
    defer (`delegateRouteWithADeferStaysInWaiting`, renamed from
    `…SnoozesIntoScheduled` when M14 retired the snooze). If it recurs, read
    the row's `defer_date` in IndexedDB straight after Commit.
  - Capture latency is **not** re-run for M12: `App.tsx`, `Capture.tsx`,
    `main.tsx`, `ItemList.tsx`, `TabBar` and `GlobalKeys` are untouched, and
    the four new modules sit under `src/ui/dates/` and `src/ui/item/`, reached
    only from lazy screens.
- **Not automated, and the checks that actually decide the milestone** — run on
  the real tunnel hostname, not localhost, and record the latency number here:
  - Lighthouse PWA audit: installable, offline `start_url` 200, no
    `Cache-Control` warning on `sw.js`.
  - **Deploy twice** and confirm an installed client picks up the new SW on the
    second launch. Edge caching of `sw.js` only shows up on the second deploy.
  - `curl -sI https://<host>/sw.js` -> `no-cache` and a Cloudflare
    BYPASS/DYNAMIC; `/assets/<hash>.js` -> HIT on the second request. View
    source and confirm Rocket Loader has not rewritten the inline boot script.
  - Physical Android: install, airplane mode, kill from recents and relaunch
    (must reach the capture field offline), share a link from Chrome, type two
    items, reconnect, confirm all three on the desktop app with the shared
    item's **URL in its note**. Share into a running instance and confirm it is
    reused, not cold-started.
  - **Capture latency, the binding constraint:** screen-record at 60 fps, cold
    start from the icon and from the long-press Quick-capture shortcut, measure
    tap -> caret visible. Budget **< 500 ms**. **Result: passes** —
    confirmed on a physical Android device (Chrome, installed PWA) on
    2026-09-05; the capture field appears immediately from both the icon
    and the Quick-capture shortcut. Accepted by observation, **not** from a
    frame-accurate recording, so there is no measured millisecond figure to
    compare a future regression against. If the boot path is ever changed,
    re-run this properly and record the number.

## Feature Map
- **Frontend embed bridge** — exposes the built `dist/` tree to the Go server.
  Start: `web.go`. Files: `dist/`.
- **Client version label** — a small `v<VERSION>` at the right of the
  sync-status header, baked in at build time. The header's `synced HH:MM` is
  24-hour with no seconds (`hhmm`), so the line fits a phone width. Start:
  `src/version.ts`. Files: `src/ui/SyncStatus.tsx`, `src/ui/clock.ts`,
  `src/version.test.tsx`.
- **Local mirror and the single write path** — the Dexie schema (v8), the `live`
  flag, and the one transaction (`writeOp`) that writes a row plus its outbox
  reference, entered from `applyLocal` and `captureShared`; plus the M4 entry
  points (clarify verbs, decomposition, undo, promote/move, project and context
  cascades), the date ones (`setItemDates`, `setWhen`, `undoComplete`), M7's
  `delegateItem` (which `clarifyDelegate` now aliases), M8's `undoDelete`
  plus the `restore` op flag — the one way a row is ever un-tombstoned —
  M11's `editItem` (changed-only, one transaction; `linkContext` /
  `unlinkContext` are wrappers over it) and M15's `addTask` (the one way a task
  is created outside the inbox: three statuses, one transaction, no
  `project_id`, and — since M17 — an optional `deferDate`) and M18's
  `saveItem` (the task editor's every-field save, one transaction, built from
  the same private helpers `setWhen` and `editItem` use) and M20's
  `createProject(ProjectDraft, {sourceItemId})` (a project plus an ordered
  action list in one transaction, each action through `taskOps`, which is
  `addTask`'s own validation extracted) and M38's `pinItem` / `unpinItem`
  plus the pin sweep inside `applyLocal`.
  Start: `src/db/mutate.ts`. Files: `src/db/schema.ts`, `src/db/meta.ts`.
- **Recurrence mint** — completing a repeating item spawns its next instance in
  the **same transaction** as the completion: roll forward (calendar) or
  completion-date-plus-interval (completion mode), a plain UUIDv7 id, fields
  carried forward — the defer date as an **offset**, the occurrence's length
  **verbatim** — a soft guard against double-advancing, and an
  undo that tombstones only what it actually minted. Start: `src/db/mutate.ts`
  (`setItemStatus`). Files: `src/domain/recurrence.ts`, `src/db/queries.ts`
  (`openInstancesOfSeries`, `duplicateSeriesIds`).
- **Read-only mirror queries** — the single path every screen reads through: the
  inbox queue and its deferred group, the engage lists — each task in at most
  one tab through `engageTab` (leader-before-context, then the clock-free tab
  test, then Scheduled's `occurrence_date` sort with missed work first and
  Next's not-yet-last sort; M14) —
  a project's ordered
  actions, the derived leader, project summaries with the stalled flag, the
  series predicates, context lookups, and (M11) `pendingItemIds` — the
  outbox-derived "unpushed change" set that counts a pending link as its item.
  `localToday` is the client's one wall-clock read. Start: `src/db/queries.ts`.
  Files: `src/domain/actions.ts`, `src/domain/dates.ts`.
- **TypeScript ports of `internal/gtd/domain`** — the HLC codec, the status
  transition machine, the derived-next-action rule, the civil date/datetime
  types, the two recurrence grammars, the occurrence-length bound and the
  text-validation rules, each
  asserted against its Go test's fixture table. Start: `src/domain/actions.ts`.
  Files: `src/domain/transitions.ts`, `src/domain/dates.ts`,
  `src/domain/recurrence.ts`, `src/domain/validate.ts`,
  `src/domain/template.ts` (M23), `src/sync/hlc.ts`.
  Detail in ../../internal/gtd/domain.
- **Validation parity** — the client never accepts a value the server would
  reject: Go's `unicode.IsSpace` trim carried verbatim, scalar-accurate rune
  counts, `stripNul` for the three CHECK-bearing columns, capture-truncates /
  edit-throws / blank-always-throws, visible `U+2026` elision with the overflow
  preserved in the row's note or outcome, and `assertStorable` as `writeOp`'s
  first statement. Start: `src/domain/validate.ts`. Files: `src/db/mutate.ts`,
  `src/routes.ts`, `src/ui/clarify/`, `src/ui/more/ContextManager.tsx`,
  `src/ui/project/`. The server half is
  `../../internal/gtd/store/sync_apply.go` (`storableText`). Detail in
  ../../internal/gtd/domain, ../../internal/gtd/store, ./src/ui.
- **Project templates, data side (M23)** — the fifth synced kind on the
  client: the wire types, Dexie v7's `project_templates`, `saveTemplate` /
  `deleteTemplate`, `liveTemplates` / `liveTemplate`, and the pull path's
  skip of an unknown kind. Start: `src/db/mutate.ts` (`saveTemplate`). Files:
  `src/sync/types.ts`, `src/db/schema.ts`, `src/db/queries.ts`,
  `src/db/applyRemote.ts`, `src/domain/template.ts`. The screens are in
  ./src/ui (`ui/templates/`).
- **Client-side routing** — the pure route/filter table and the `pushState`
  navigation half, with engage filter state carried in the URL, the M18
  task-editor route (`/engage/item/<id>`) and the leave guard
  (`useLeaveGuard`) that makes leaving unsaved edits ask first. Start:
  `src/routes.ts`. Files: `src/nav.ts`, `src/ui/nav/TabBar.tsx`.
- **Background sync loop** — push/pull cycle, compare-and-clear, rejection
  handling, backoff, single-flight, the four triggers, and restore recovery
  (the `reset` re-pull that re-enqueues strictly-newer local rows and tombstones
  at their existing HLC, durable via `meta.reset_pending`). Start:
  `src/sync/loop.ts`. Files: `src/sync/client.ts`, `src/sync/types.ts`,
  `src/db/applyRemote.ts` (`ApplyOpts`), `src/db/meta.ts`.
- **Storage persistence** — asks for durable IndexedDB once and degrades to a
  warning. Start: `src/storage/persist.ts`.
- **App shell** — the route switch, the lazy-screen boundary, login, the capture
  field, the recent-captures list, sync status and warning banners, and the two
  static screen-adjacent imports (`TabBar`, `GlobalKeys`) inside the `full`
  gate, wrapped in `PrimaryInputProvider`. Start: `src/App.tsx`. Files:
  `src/ui/`, `src/main.tsx`. Detail in ./src/ui.
- **Colour scheme and contrast** — the light-only `color-scheme` declaration
  (the fix for UA-darkened, black-on-black form controls), the base-layer rule
  that gives every `<input>`/`<textarea>`/`<select>` an explicit background and
  colour, and the 4.5:1 / 3:1 contrast floor the muted tones are held to.
  Start: `src/index.css`. Files: `index.html`, `src/theme.test.ts`.
- **Global keyboard layer** — one capture-phase `document` keydown listener
  above the screens: `g`-chord tab navigation, the `?` overlay (rendered from a
  pure `KEYMAP` that is also the source of the per-screen verb docs), `/` to
  focus the current screen's registered primary input, and `Escape` semantics.
  No Dexie, no mutation, no bare-letter shortcut. M11 added `isControl`, so a
  screen's Enter/Space verb yields to a focused button. Start:
  `src/ui/GlobalKeys.tsx`. Files: `src/ui/keys.ts`, `src/ui/ShortcutHelp.tsx`,
  `src/ui/PrimaryInputContext.tsx`. Detail in ./src/ui.
- **Clarify, engage and projects (the GTD loop UI)** — one-item-at-a-time inbox
  processing with single-key verbs and a resumable decompose draft, engage lists
  filtered by context and by M13's `None (N)` untagged chip, and the project
  view with its derived single next action,
  a per-row stalled badge, and a pinned "Needs a next action (N)" section at the
  top of the project list (presentational, in `ProjectList.tsx`). Since M11,
  both working lists share one fixed 60 px row with context chips, and an
  action's title, note and contexts are editable from either through one
  row-local Edit panel. Start: `src/ui/clarify/Clarify.tsx`. Files:
  `src/ui/engage/`, `src/ui/project/`, `src/ui/item/`, `src/ui/inbox/`,
  `src/ui/more/`, `src/db/queries.ts`, `src/db/mutate.ts`. Detail in ./src/ui.
- **Action kinds, in a project and (M13) on Engage** — delegate (`w`, with an
  inline row-local "waiting for who" panel) and park (`s`) a project action in
  place, `Enter` as
  the single un-wait / un-park / reopen inverse, the per-row `⋯` menu that
  replaced six micro-links, the four status groups, id-based row focus, the
  `someday` chip, and the who of a waiting-for row (since M12 `WhoChip`, on
  the row's title line). **M13 puts the same three verbs on an Engage row**,
  in its own `⋯` menu, with the who panel shared and every move undoable
  because there the row leaves the list.
  Entirely client-side: one `mutate.ts` export in M7 and **zero** lines of it
  in M13, no schema bump, no server change. Start:
  `src/ui/project/ActionRow.tsx`. Files: `src/ui/project/ProjectDetail.tsx`,
  `src/ui/StatusBadge.tsx`, `src/ui/item/WhoChip.tsx`,
  `src/ui/item/WhoPanel.tsx`, `src/ui/keys.ts`,
  `src/ui/engage/ActionList.tsx`, `src/ui/useUndo.ts`,
  `src/db/mutate.ts` (`delegateItem`, `setItemStatus`). Detail in ./src/ui.
- **Safe completion and undo** — the row contract (an inert title, a named
  ≥44 px leading checkbox for completion and reopen, labelled row buttons) plus a
  screen-local, single-level, **timer-free** undo bar over completion and item
  deletion on Engage, the project view and the recent-captures list, and a
  two-step "Delete project" confirm. Both inverses are new forward mutations at a
  fresh HLC; un-deleting rests on `deleted_at` being an ordinary LWW column
  server-side. Client-only: **zero** lines of `queries.ts`, no schema bump, no
  server change, no keyboard verb. Start: `src/ui/UndoBar.tsx`. Files:
  `src/ui/useUndo.ts`, `src/ui/engage/ActionList.tsx`,
  `src/ui/project/ActionRow.tsx`, `src/ui/project/ProjectDetail.tsx`,
  `src/ui/ItemList.tsx`, `src/db/mutate.ts` (`undoDelete`, `restore`),
  `internal/gtd/api/sync_convergence_test.go`. Detail in ./src/ui, ../../internal/gtd/api.
- **Dates, one-offs and recurrence (client surface)** — the defer field with
  its Tomorrow / Next Monday chips, a `min` of tomorrow and the Save-time guard
  (M12, `deferChoice.ts`), the four-mode When control (`No date` / `On a date` /
  `On a schedule` / `After I complete it`) that reports a `WhenValue` and
  serialises any rule through the port, the `setWhen` entry point, **M17's
  optional end time — two time-of-day boxes behind `add an end`, a live duration
  line, and a length stored in minutes under 24 hours** —
  the `From <date>` / `On <date>` / `2–3pm` range / repeats / duplicate-series
  badges (one
  formatter, `dateLabel.ts`, shared with the Inbox) and the ↻ repeat
  marker (split by `part` into a row's head and tail), the inline editor
  mounted from a project action row (and, since M18, the same two controls in
  the Engage task editor), and `useToday` — the
  midnight + visibility render trigger that makes a defer date arrive without a
  job. Start: `src/ui/dates/WhenFields.tsx`. Files: `src/ui/dates/`,
  `src/domain/recurrence.ts`, `src/domain/dates.ts`, `src/db/queries.ts`,
  `src/db/mutate.ts` (`setWhen`, `WhenValue`), `src/db/schema.ts` (v5),
  `src/routes.ts`. Detail in ./src/ui.
- **Instant-capture boot path** — the pre-React boot shell in `index.html` (and
  its `<head>` guard that keeps it off screen URLs), the
  synchronous handoff of its typed value and caret into React, and the load
  order that keeps IndexedDB, the clock, `persist()`, SW registration and the
  sync loop off the path to first paint. Start: `src/main.tsx`. Files:
  `index.html`, `src/boot.ts`, `src/ui/Capture.tsx`, `src/App.tsx`,
  `src/db/meta.ts` (`ensureClock`).
- **Share target** — receives an Android share (`GET /share?title&text&url`),
  maps it to an inbox item with the URL preserved in the note, and dedupes a
  double-fire three ways. Start: `src/ui/ShareTarget.tsx`. Files:
  `src/routes.ts`, `src/db/mutate.ts` (`captureShared`),
  `public/manifest.webmanifest`.
- **Service worker and install** — Workbox `generateSW` precache with no runtime
  caching, the navigation fallback, the hand-written registration with
  `updateViaCache: 'none'` and the hourly visible-tab update check, the manifest
  and the icon set. Start: `src/pwa/register.ts`. Files: `vite.config.ts`,
  `public/manifest.webmanifest`, `public/icon.svg`, `public/icons/`,
  `scripts/gen-icons.mjs`. Serving rules in ../../internal/gtd/api.

## Child DOX Index
- src/ui/ — the React component and screen layer: what a screen may touch, the
  row contract and the one-line row layout (the protected head and droppable
  tail, the chip cap and chip factor, the repeat marker, Engage's
  pending-only sync word, the positioned meta line, and the single `⋯` action
  menu both working lists now carry), the undo contract (including M13's
  status moves, undoable on Engage only), the
  row Edit panel, the
  keyboard verb table (with `isControl`), the date / When controls (the
  tomorrow rule, the one date formatter, and M17's optional end time with its
  today-seeded chore anchor), the task-name heading, the who on
  the title line, the Engage tab order and its add form (per-tab fields,
  including Next's chore modes and defer field), and the first-commit /
  lazy-screen rules.
