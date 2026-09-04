# M3 — Instant capture (design + test plan)

Status: **awaiting user review**. Nothing here is implemented.

The one thing M3 must deliver: **icon tap → caret in the capture field in under
500 ms, cold, offline, signed out or not.** Everything below is subordinate to
that. `internal/domain` is untouched by this milestone — no new DB or HTTP
imports are introduced anywhere near it.

---

## 1. Decisions (each one, and why)

| Question | Decision | Tradeoff taken |
| --- | --- | --- |
| SW plugin | `vite-plugin-pwa@1.3.0`, `strategies: 'generateSW'` | Workbox generates the precache; we write no SW source. Gives up custom `fetch` handlers — which is why the share target is GET (below). |
| Update strategy | `registerType: 'autoUpdate'`, **silent**, applied on next cold launch. No prompt, and **never** `location.reload()` on `controllerchange`. | An update prompt or an auto-reload is a modal//flash between the user and the input. A one-launch delay in getting new JS is cheaper than losing a half-typed thought. |
| Registration | Hand-written `src/pwa/register.ts` calling `navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })`. `injectRegister: null`. | Avoids the `virtual:pwa-register` module (vitest would have to resolve it) and the `workbox-window` dependency; gives us `updateViaCache: 'none'`, which is the browser-cache half of the stale-SW problem. |
| Runtime caching | **None. `runtimeCaching: []`.** | The app is offline-first via Dexie, not via cached responses. A cached `GET /api/sync` page would replay a stale cursor and silently stall sync — the worst failure mode in this system. |
| Manifest | **Hand-written `web/public/manifest.webmanifest`**, `manifest: false` in the plugin, `<link rel="manifest">` written explicitly in `index.html`. | The manifest is product surface (`share_target`, `shortcuts`, `launch_handler`); a plain file is diffable and readable by both the vitest suite and the Go suite. Loses the plugin's icon-precache integration — recovered by `globPatterns`. |
| Share target | **`method: GET`, `action: /share`.** | GET is a plain navigation: it works with zero custom SW code and degrades to the Go SPA fallback if the SW is missing or mid-update. POST would require `injectManifest` and a hand-written SW `fetch` handler for the one capability we have explicitly deferred (files). Cost: shared text rides in the query string, and no file sharing until we need it. |
| Launch behaviour | `launch_handler.client_mode: ["navigate-existing", "auto"]` | Reuses a running instance — that is precisely what avoids the cold start. Cost: sharing into an already-open app performs a real navigation and discards in-progress typed text. Accepted. |
| First paint | A pre-React **boot shell** (a real focused `<input>` in `index.html` plus a ~10-line inline script), which React adopts on mount. | This is the difference between ~300 ms and ~900 ms on a mid-range Android cold start. Cost: a small handoff protocol, fully unit-tested. |
| Backend static serving | New `internal/api/static.go`: **two cache rules only** — `/assets/*` immutable one year, **everything else `no-cache`** — plus per-build ETags, SPA fallback, and an explicit `/api/` 404. | One allowlist to keep in sync is one allowlist that goes stale. Icons revalidate with a 304 and are SW-precached anyway. |

---

## 2. Frontend

### 2.1 `web/index.html` (rewritten)

Head, in this order — nothing here may require a network round trip:

- `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">` (unchanged)
- `<meta name="theme-color" content="#111111">` — must equal the manifest's `theme_color`
- `<link rel="manifest" href="/manifest.webmanifest">`
- `<link rel="icon" href="/icon.svg" type="image/svg+xml">`
- `<style>` — **inlined critical CSS** for the boot shell only (~15 declarations: box-sizing, body font/margin, `#boot` layout, the input's size/border/font-size ≥16px so Android does not zoom). Tailwind's stylesheet is a `<link>` and must not gate the boot shell.

Body:

```html
<div id="boot">
  <form id="gtd-boot-form">
    <input id="gtd-boot-input" type="text" aria-label="Capture"
           placeholder="Capture a thought…" autofocus
           inputmode="text" enterkeyhint="done"
           autocapitalize="sentences" autocomplete="off" spellcheck="true">
    <button type="submit">Add</button>
  </form>
</div>
<div id="root"></div>
<script>/* inline, non-module, no imports */</script>
<script type="module" src="/src/main.tsx"></script>
```

The inline script does exactly two things and touches no storage:

1. `document.getElementById('gtd-boot-input').focus()` (belt-and-braces beside `autofocus`).
2. `#gtd-boot-form` submit handler: `e.preventDefault(); window.__gtdBootSubmit = true;` — nothing else. It does **not** write to Dexie, does not mint ids, does not touch `localStorage`.

Rationale for the minimal handler: a human cannot type a whole thought and press
Enter before React mounts. The requirement is "no keystroke is lost and the caret
is already there", which the native input value satisfies for free. The submit
flag exists only so an unusually fast Enter is honoured rather than swallowed.

`#boot` is a **sibling** of `#root`, not its content, so React never owns it and
we control the exact swap frame.

### 2.2 `web/public/manifest.webmanifest` (new)

```json
{
  "id": "/",
  "name": "gtd",
  "short_name": "gtd",
  "description": "Offline-first GTD capture and review.",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "orientation": "portrait",
  "lang": "en",
  "dir": "ltr",
  "theme_color": "#111111",
  "background_color": "#ffffff",
  "launch_handler": { "client_mode": ["navigate-existing", "auto"] },
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ],
  "share_target": {
    "action": "/share",
    "method": "GET",
    "enctype": "application/x-www-form-urlencoded",
    "params": { "title": "title", "text": "text", "url": "url" }
  },
  "shortcuts": [
    {
      "name": "Quick capture",
      "short_name": "Capture",
      "description": "Open straight into the capture field",
      "url": "/capture",
      "icons": [{ "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png" }]
    }
  ]
}
```

`id` is `"/"` **permanently**. Changing `id` (or `start_url` while `id` is
absent) makes Chrome treat this as a brand-new app: the installed icon stays on
the home screen pointing at a dead identity. Do not touch it, ever.

### 2.3 Icons — `web/public/`

- `icon.svg` — the source mark and the favicon. Keep it trivial: a rounded square
  in `#111111` with a white check-in-tray glyph.
- `icons/icon-192.png`, `icons/icon-512.png` — `purpose: any`, mark filling the
  canvas.
- `icons/icon-maskable-512.png` — `purpose: maskable`, mark scaled to ~60% of the
  canvas on a solid `#111111` field so it survives every Android mask shape
  (Android needs a maskable icon or it draws a white-bordered "shrunken" badge).

Generated **once** from `icon.svg` and **committed**. Record the command used in
`web/DOX.md`; do not add an image toolchain to the build. `web/public/*` is
copied verbatim into `dist/` by Vite, so it lands in the Go embed.

### 2.4 `web/vite.config.ts`

```ts
VitePWA({
  registerType: 'autoUpdate',
  injectRegister: null,
  manifest: false,
  filename: 'sw.js',
  strategies: 'generateSW',
  devOptions: { enabled: false },
  workbox: {
    globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
    navigateFallback: '/index.html',
    navigateFallbackDenylist: [/^\/api\//, /^\/healthz$/],
    runtimeCaching: [],
    cleanupOutdatedCaches: true,
    clientsClaim: true,
    skipWaiting: true,
    navigationPreload: false,
  },
})
```

`clientsClaim`/`skipWaiting` are set explicitly rather than relying on
`registerType` alone. `devOptions.enabled: false` keeps the SW out of `npm run
dev`, where it only makes HMR miserable.

### 2.5 `web/package.json`

Add as devDependencies, **exact pins** (no `^`), per the sub-root contract:

- `vite-plugin-pwa: 1.3.0`
- `workbox-build: 7.4.1`
- `workbox-window: 7.4.1`

(`workbox-*` are both peer and real dependencies of the plugin; pinning them
explicitly keeps `npm ci` deterministic and silences the peer warning.) Commit
the regenerated `package-lock.json`.

### 2.6 `web/src/routes.ts` (new — pure, no DOM writes, no Dexie)

```ts
export interface SharePayload { title: string; text: string; url: string }
export type Route =
  | { kind: 'app' }
  | { kind: 'capture' }
  | { kind: 'share'; payload: SharePayload }

export function readRoute(loc?: Pick<Location, 'pathname' | 'search'>): Route

export interface SharedItemFields { title: string; note: string; sourceKey: string }
export function sharedItemFields(p: SharePayload): SharedItemFields | null
```

`readRoute`:
- `/` → `{kind:'app'}`
- `/capture` (any query) → `{kind:'capture'}`
- `/share` with at least one non-blank `title`/`text`/`url` → `{kind:'share', payload}`
- `/share` with nothing usable → `{kind:'capture'}` (a stray navigation must not create an empty item)
- anything else → `{kind:'app'}` (the Go SPA fallback served the shell; the app just renders normally)

`sharedItemFields` — the payload→item mapping, in this order:

1. `url = trim(p.url)`. If empty, extract the **first** `https?://\S+` from
   `trim(p.text)` (YouTube, Twitter and many Android apps put the link inside
   `text` and send no `url` param).
2. `body = trim(p.text)`, minus the URL if the URL came out of it.
3. `title = ` first non-empty of `trim(p.title)`, `body`, `url`, else `'Shared'`.
   Collapse all whitespace runs (including newlines) to a single space, then
   truncate to **500 Unicode scalar values** — `Array.from(s).slice(0, 500).join('')`,
   never `String.prototype.slice`, or an emoji splits into a lone surrogate.
4. `note = ` the URL on its own line (when there is one), then the original
   `p.text` when it is not identical to the title — joined with `\n`, trimmed,
   truncated to 100 000 scalar values. **Invariant: if a URL was found, it
   appears verbatim in the note.**
5. `sourceKey = [p.title, p.text, p.url].join(' ')` — the raw payload,
   used only for dedupe.
6. Returns `null` when all three params are blank after trimming.

The 500/100 000 limits are not cosmetic: `internal/domain/validate.go` enforces
them, `store.validateChange` rejects a violating row as `invalid`, and the sync
loop's `invalid` branch **bumps attempts and never clears the outbox entry**. An
over-long shared page title would therefore wedge that entry in the outbox
forever. Truncation on the client is mandatory.

### 2.7 `web/src/boot.ts` (new — the boot-shell handoff)

```ts
export interface BootState { value: string; submitted: boolean; hadFocus: boolean }
export function readBootState(doc?: Document): BootState   // pure read, no mutation
export function removeBootShell(doc?: Document): void      // idempotent
```

`readBootState` is called **synchronously in `main.tsx` before the first React
render**, so the value cannot be clobbered. `removeBootShell` is called from
`Capture`'s `useLayoutEffect`, so the boot shell disappears and the React input
paints in the same frame — no blank flash.

### 2.8 `web/src/pwa/register.ts` (new folder, new file)

```ts
export function registerServiceWorker(nav?: Navigator): Promise<ServiceWorkerRegistration | null>
export function __resetRegisterStateForTests(): void
```

- Returns `null` immediately when `serviceWorker` is absent or `import.meta.env.DEV`.
- Module-scope guard: registers **at most once** per page.
- `nav.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })`.
- On success, adds a `visibilitychange` → visible listener calling
  `registration.update()`, throttled to once per hour. This is what makes a new
  deploy reach a long-lived installed client without a cold start.
- **Never** registers a `controllerchange` → `location.reload()` handler. A
  reload mid-typing loses the thought; a silent swap on next launch is correct.
- All failures are caught and `console.warn`ed. Registration can never throw
  into the boot path.

### 2.9 `web/src/main.tsx` (rewritten — the load order is the milestone)

```
const boot  = readBootState()                 // sync DOM read
const route = readRoute()                     // sync location read
createRoot(#root).render(<StrictMode><App route={route} boot={boot} /></StrictMode>)
afterFirstPaint(() => void startup())         // rAF → requestIdleCallback (fallback setTimeout 0)

async function startup() {
  await ensureClock()
  await requestPersistence()
  void registerServiceWorker()
  startSync()
}
```

**Contract, asserted by test:** at the moment the module's top level finishes,
`ensureClock`, `requestPersistence`, `registerServiceWorker` and `startSync`
have each been called **zero** times. Nothing — not IndexedDB open, not the
clock, not `persist()`, not the SW, not auth — is allowed on the path to first
paint.

### 2.10 `web/src/db/meta.ts` — lazy clock

```ts
export function ensureClock(wall?: () => number): Promise<Clock>   // memoised initClock()
```

`initClock()` and `getClock()` stay for the sync loop and tests.
`__resetClockForTests()` clears the memo.

### 2.11 `web/src/db/mutate.ts` — still the only write path

Two changes:

1. `applyLocal` does `const clock = await ensureClock()` **before** opening the
   Dexie transaction. Awaiting inside a Dexie transaction leaves the zone and
   aborts it — this ordering is not optional.
2. New:

```ts
export interface ShareResult { id: string; deduped: boolean }
export async function captureShared(f: SharedItemFields): Promise<ShareResult>
```

`captureShared` does, in **one** `db.transaction('rw', ALL_TABLES(), ...)`:

- read `meta.last_share` → `{ key, id, at } | undefined`;
- if `key === f.sourceKey` **and** `Date.now() - at < 60_000` **and** `db.items.get(id)`
  still exists → return `{ id, deduped: true }`, writing nothing;
- otherwise mint `uuidv7()`, run the **same per-op body** `applyLocal` uses
  (fresh HLC → mirror row with `status:'inbox'`, `title`, `note` → outbox upsert
  on `[kind+id]` → `meta.hlc`), and write
  `meta.last_share = { key: f.sourceKey, id, at: Date.now() }`;
- `scheduleSync()` after the transaction commits.

**Implementer note:** extract the per-op body of `applyLocal` into an inner
`writeOp(clock, op)` that assumes it is already inside the transaction, and have
both `applyLocal` and `captureShared` call it. Do not duplicate the
HLC/outbox/`meta.hlc` logic — `mutate.ts` staying the single write path is a
`web/DOX.md` contract.

New `meta` key: `last_share`. `meta` is a plain key-value table (`meta: 'key'`),
so this needs **no** `db.version(2)`.

### 2.12 `web/src/App.tsx` (rewritten)

Props: `{ route: Route; boot: BootState }`.

Two behaviour changes, both required by the budget:

1. **Capture-only first commit, on every route.** `App` holds
   `const [full, setFull] = useState(false)` and `useEffect(() => setFull(true), [])`.
   The first commit renders `<Capture>` (plus `<ShareTarget>` on the share
   route) and nothing else; `SyncStatus`, `ItemList` and `Login` arrive on the
   next tick. One extra render, and it guarantees the input paints alone.
2. **No login wall in front of capture, ever.** Today `App` renders `<Login/>`
   while `useLiveQuery` still returns `undefined`, so a cold start flashes a
   login screen. New rule: `<Capture>` is rendered **unconditionally**;
   `<Login>` renders *below* it, and only once `token` has actually resolved to
   a falsy value. A signed-out capture lands in Dexie and the outbox and pushes
   after the next login. This is the plan's "no login prompt" requirement made
   literal.

### 2.13 `web/src/ui/Capture.tsx`

New optional props `{ initialValue?: string; autoSubmit?: boolean }`.

- `useState(initialValue ?? '')`, `inputRef` on the input.
- `useLayoutEffect(() => { removeBootShell(); inputRef.current?.focus(); }, [])` —
  same frame as the first paint, so no flicker and the caret survives the swap.
- `useEffect` (async): if `autoSubmit` and the initial value is non-blank,
  `captureItem(...)` once, then clear the field. Guarded by a `useRef` so
  StrictMode's double-invoked effect cannot double-capture.
- Unchanged: `void captureItem(t)` on submit, never awaited, never a fetch.

### 2.14 `web/src/ui/ShareTarget.tsx` (new)

- Module-scope `let ingestedKey: string | null` — first line of defence against
  a StrictMode double effect or a remount.
- On mount: `sharedItemFields(payload)`; if `null`, render nothing extra and
  write nothing. Otherwise `captureShared(fields)`, then
  `history.replaceState(null, '', '/')` so back/forward or a reload cannot
  re-fire the same query string, then show a one-line
  "Saved · *title*" confirmation.
- Renders **beside** the live capture input, never instead of it and never
  behind a spinner: a second thought must be typeable immediately.

### 2.15 Files — frontend

| File | Action |
| --- | --- |
| `web/package.json`, `web/package-lock.json` | add the three exact pins |
| `web/vite.config.ts` | add `VitePWA(...)` |
| `web/index.html` | manifest link, theme-color, inline critical CSS, `#boot` shell, inline boot script |
| `web/public/manifest.webmanifest` | new |
| `web/public/icon.svg` | new |
| `web/public/icons/icon-192.png` | new (committed) |
| `web/public/icons/icon-512.png` | new (committed) |
| `web/public/icons/icon-maskable-512.png` | new (committed) |
| `web/src/routes.ts` | new |
| `web/src/boot.ts` | new |
| `web/src/pwa/register.ts` | new (new folder) |
| `web/src/main.tsx` | rewritten load order |
| `web/src/App.tsx` | route switch, capture-first, no login wall |
| `web/src/ui/Capture.tsx` | boot adoption, autoSubmit |
| `web/src/ui/ShareTarget.tsx` | new |
| `web/src/db/meta.ts` | `ensureClock`, `last_share` key |
| `web/src/db/mutate.ts` | `await ensureClock()`, `writeOp` extraction, `captureShared` |
| `web/src/index.css` | boot-shell classes matching the inline critical CSS |
| `web/dist/**` | regenerated and committed (`make build-web` + `git add web/dist`) |

---

## 3. Backend

### 3.1 `internal/api/static.go` (new)

```go
func init() { mime.AddExtensionType(".webmanifest", "application/manifest+json") }

type staticHandler struct {
    fsys      fs.FS
    etags     map[string]string // clean path (no leading "/") -> quoted ETag
    index     []byte
    indexETag string
}

func newStaticHandler(fsys fs.FS) *staticHandler        // never fails; tolerates nil
func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request)
func cacheControlFor(p string) string
```

`newStaticHandler` walks the FS once at construction, hashing each file
(sha256, first 16 bytes, base64url, RFC-quoted) into `etags`, and caches
`index.html` plus its ETag. A `nil` FS yields a handler that 404s everything —
this keeps the M0 `api_test.go` rig (which builds `Handler` with a nil `Auth`)
from panicking and keeps `Handler(Config) http.Handler` signature-stable, so
nothing ripples into `cmd/gtdd`.

`cacheControlFor`:

- `strings.HasPrefix(p, "assets/")` → `public, max-age=31536000, immutable`
- everything else → `no-cache`

That covers `index.html`, `sw.js`, `manifest.webmanifest`, `workbox-*.js` and
the icons with one rule. `no-cache` means *revalidate*, not *do not store*, and
with an ETag every check is a 304.

`ServeHTTP`:

1. `p := path.Clean(strings.TrimPrefix(r.URL.Path, "/"))`; `""`/`"."` → serve the shell.
2. `!fs.ValidPath(p)` → 404 (path-traversal guard).
3. Open `p`. If it exists and is a **regular file**: set `Cache-Control`, `ETag`,
   `Content-Type` (by extension), then
   `http.ServeContent(w, r, p, time.Time{}, bytes.NewReader(body))` —
   `ServeContent` handles `If-None-Match` → 304 and HEAD for us. Read via
   `fs.ReadFile`; `dist` is a sub-megabyte embed already resident in RAM, and
   this sidesteps the question of whether `embed.FS` files implement `io.Seeker`.
4. If it exists and is a **directory** → treat as not found. No directory
   listings (today `http.FileServerFS` happily lists `/assets/`).
5. Not found:
   - `path.Ext(p) != ""` → **404, plain text**. A missing `.js` must never get
     the HTML shell — that is how you get `Unexpected token '<'`, and how a SW
     ends up precaching the shell under an asset URL.
   - otherwise → **SPA fallback**: the shell, status **200**, `no-cache`, the
     index ETag.

### 3.2 `internal/api/api.go`

Two edits:

```go
// Unknown API paths must never fall through to the SPA shell.
mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
    writeError(w, http.StatusNotFound, "not found")
})

// The PWA, with SPA fallback for /capture, /share and any deep link.
mux.Handle("GET /", newStaticHandler(cfg.WebFS))
```

Placement: the `/api/` catch-all is registered **after** the real API routes;
Go 1.22 `ServeMux` resolves by pattern specificity, so `GET /api/items` still
wins over `/api/`. `GET /` also matches `HEAD /` per `ServeMux` semantics, so
HEAD needs no separate registration.

**Documented behaviour change:** an unregistered *method* on a known `/api` path
(e.g. `PUT /api/items`) now returns `404 {"error":"not found"}` instead of
`ServeMux`'s bare 405. That is a single consistent error shape and no existing
test asserts 405. `/healthz` with a wrong method is unaffected (still 405).

### 3.3 Files — backend

| File | Action |
| --- | --- |
| `internal/api/static.go` | new |
| `internal/api/api.go` | `/api/` catch-all + `newStaticHandler` wiring; delete the M3 follow-up comment |
| `docs/operations.md` | Cloudflare cache rule, Rocket Loader, install + redeploy procedure |

No changes to `internal/domain`, `internal/store`, `internal/auth`, `cmd/gtdd`,
`web/web.go`, `Dockerfile`, `compose.yml`, or `Makefile`.

---

## 4. Operator configuration (config, not code — goes in `docs/operations.md`)

- **Cloudflare Cache Rule** — one negative rule, so it cannot go stale:
  *Bypass cache when `URI Path` does not start with `/assets/`.* This covers
  `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, `/icons/*` and every
  SPA-fallback path. `/assets/*` is Vite-fingerprinted and safe to cache
  forever.
- **Rocket Loader: OFF** for this hostname. It defers and rewrites inline
  scripts — it would break the boot shell's focus and blow the 500 ms budget
  outright.
- **Auto Minify / Mirage: OFF.** Brotli: on. "Always Use HTTPS": on (the service
  worker requires a secure context; the tunnel provides it).
- **Install:** open the tunnel hostname in Chrome on Android → ⋮ → *Install app*.
  `share_target` and `shortcuts` only exist for an installed PWA.
- **Redeploy check:** after deploying, launch the installed app twice. The
  second launch must be running the new build (`/healthz` `commit` changes).

---

## 5. Explicitly out of scope for M3

Push notifications. Background Sync / Periodic Background Sync API (the existing
60 s interval + `online` + `visibilitychange` triggers are sufficient). Offline
analytics. File/image sharing. Badging API. The clarify/engage UI, projects view,
contexts view, and any router library — all M4. Dates and recurrence — M5.

---

## 6. Edge cases (named)

1. **Over-long shared text wedges the outbox forever.** `domain.ValidateItem`
   caps title at 500 runes; `store.validateChange` rejects a longer row as
   `invalid`; the loop's `invalid` branch bumps `attempts` and *never clears the
   entry*. Client-side truncation is the only fix. Truncate by **Unicode scalar
   value** (`Array.from`), not UTF-16 code unit, or an emoji splits into a lone
   surrogate and the server's UTF-8 view differs from ours.
2. **Blank share wedges the outbox the same way.** `title is required` is also
   `invalid`. `/share` with all-blank params must write **nothing**.
3. **Share double-fire, three sources:** React StrictMode's double effect,
   Android delivering the intent twice, and back/forward re-entering
   `/share?...`. Three defences: the module-scope `ingestedKey` guard, the
   `meta.last_share` 60 s window keyed on the raw payload, and
   `history.replaceState(null,'','/')` after ingest.
4. **`meta.last_share` and a jumping wall clock.** A backwards jump makes the
   window always match — dedupes, the safe direction. A forward jump over 60 s
   defeats it and a duplicate is possible; `replaceState` remains the primary
   guard. Accepted.
5. **URL living inside `text` with no `url` param.** YouTube, Twitter and many
   Android apps do this. Extract it, or the note silently loses the link.
6. **Login flash on cold start.** `useLiveQuery` returns `undefined` before the
   first Dexie read resolves; today's `App` renders `<Login/>` in that window —
   a login screen between the user and the field on every cold start. Fixed by
   rendering `<Capture>` unconditionally and gating `<Login>` on a *resolved*
   falsy token.
7. **Clock not initialised at first write.** Moving `initClock()` off the boot
   path means `getClock()` can be reached before init. `await ensureClock()`
   must happen **before** `db.transaction(...)` opens — awaiting inside a Dexie
   transaction leaves the zone and aborts it.
8. **Boot-shell text loss.** Read `#gtd-boot-input.value` synchronously in
   `main.tsx` *before* the first React commit, and remove `#boot` in a
   `useLayoutEffect` so there is no blank frame between the two inputs.
9. **Boot submit double-capture.** StrictMode double-invokes the auto-submit
   effect; a `useRef` guard must make it exactly one item.
10. **SW auto-reload destroying a capture.** No `controllerchange` →
    `location.reload()`. Ever.
11. **Stale service worker pinned on every client.** Three independent layers,
    each necessary: server `Cache-Control: no-cache` + ETag (origin),
    `updateViaCache: 'none'` at registration (browser HTTP cache), and the
    Cloudflare bypass rule (edge). This failure only appears on the *second*
    deploy, which is why the plan calls it out as its own check.
12. **SPA fallback swallowing API 404s.** Without the explicit `/api/`
    catch-all, `GET /api/typo` falls through to `GET /` and returns the HTML
    shell with a **200** — the sync client then `JSON.parse`s HTML and reports
    something unrelated.
13. **SPA fallback swallowing missing assets.** A missing `.js` returning the
    shell yields `Unexpected token '<'` and can get the shell precached under an
    asset URL. Extension present + not found ⇒ 404.
14. **Directory listing at `/assets/`.** `http.FileServerFS` lists it today. The
    new handler must not.
15. **`.webmanifest` MIME type.** Not in Go's built-in table; must be registered
    as `application/manifest+json` or Lighthouse flags the manifest.
16. **`manifest.id` is permanent.** See §2.2.
17. **`/share` and `/capture` must be inside `scope`** and servable by *both*
    the Go handler and the SW navigation fallback — an offline share is a
    navigation the SW answers from precache.
18. **Navigation fallback must not answer `/api/`.** `navigateFallbackDenylist:
    [/^\/api\//, /^\/healthz$/]`.
19. **Zero runtime caching.** A cached `GET /api/sync` page would replay a stale
    cursor and stall sync silently — the single worst failure available here.
20. **Committed `dist/` drift.** `sw.js`, `manifest.webmanifest` and `icons/`
    are new files in `dist/`. `git add web/dist`, not `git add -u`, or the embed
    404s its own service worker while compiling and deploying cleanly. The Go
    embed tests are the guard.
21. **Edge script rewriting (Rocket Loader).** Would defer the inline boot
    script. Operator config, verified by viewing source on the tunnel host.
22. **Android soft keyboard.** Programmatic `focus()` on a fresh navigation
    usually does not raise the keyboard without a user gesture. The budget is
    measured to *caret in field*, per the plan; the mitigation is a large
    top-of-screen tap target, `font-size: 16px` (no zoom), and
    `enterkeyhint="done"`. Known platform limitation, not a bug to chase.
23. **`navigate-existing` discards in-progress text** in a running instance when
    a share arrives. Accepted — reusing the process is exactly what avoids the
    cold start.
24. **Offline launch immediately after install.** The SW precaches during the
    first page view. Installing and going offline within those first seconds
    leaves nothing precached. Unavoidable; note it, do not engineer around it.
25. **Share while signed out** must still land in Dexie and the outbox. `/share`
    is never gated on a token.
26. **`server_seq: 0` on locally-created rows.** The share path must use the
    existing `emptyRow` defaults; inventing a different default changes the push
    comparison.

---

## 7. Test-case list

The implementer writes these. Names are the contract — keep them.

### 7.1 Frontend unit — vitest (`web/`)

**`src/routes.test.ts` — routing**

| Name | Input | Expected |
| --- | --- | --- |
| `TestRouteAppForRoot` | `/` | `{kind:'app'}` |
| `TestRouteCaptureForCapturePath` | `/capture`, `/capture?focus=1` | `{kind:'capture'}` both |
| `TestRouteShareWithParams` | `/share?title=T&text=X&url=https%3A%2F%2Fe.com` | `{kind:'share', payload:{title:'T',text:'X',url:'https://e.com'}}` |
| `TestRouteShareWithNoParamsFallsBackToCapture` | `/share`; `/share?title=&text=&url=` ; `/share?text=%20%20` | `{kind:'capture'}` in all three |
| `TestRouteUnknownPathIsApp` | `/whatever/deep` | `{kind:'app'}` |

**`src/routes.test.ts` — `sharedItemFields`**

| Name | Input | Expected |
| --- | --- | --- |
| `TestShareChromeLinkTitleAndUrl` | `{title:'Example Domain', text:'Example Domain', url:'https://example.com/a'}` | `title === 'Example Domain'`; note contains `https://example.com/a` |
| `TestShareUrlInsideTextOnly` | `{title:'', text:'Cool video\nhttps://youtu.be/abc', url:''}` | `title === 'Cool video'`; note contains `https://youtu.be/abc`; title does **not** contain `http` |
| `TestSharePlainTextNoUrl` | `{title:'', text:'buy milk', url:''}` | `title === 'buy milk'`; `note === ''` |
| `TestShareUrlOnly` | `{title:'', text:'', url:'https://example.com/x'}` | `title === 'https://example.com/x'`; note contains the URL |
| `TestShareTitleTruncatedTo500Runes` | `text` = 1200 ASCII chars | `Array.from(title).length === 500`; the **full 1200 chars** appear in `note` |
| `TestShareTitleCountsRunesNotBytes` | `text` = 600 repetitions of an astral emoji | `Array.from(title).length === 500`; `title` round-trips through `TextEncoder`/`TextDecoder` unchanged (no lone surrogate) |
| `TestShareNoteTruncatedTo100kRunes` | `text` = 120 000 chars | `Array.from(note).length <= 100_000` |
| `TestShareCollapsesNewlinesInTitle` | `{text:'line one\nline two'}` | `title === 'line one line two'`; `note` still contains the `\n` |
| `TestShareAllBlankReturnsNull` | `{'','',''}` and `{'  ','\n',' '}` | `null` for both |
| `TestShareNoteAlwaysCarriesTheUrl` | table over every fixture that has a URL | note contains the exact URL string in every row |

**`src/db/mutate.test.ts` — the share write path**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestCaptureSharedWritesItemAndOutboxEntry` | `captureShared(fields)` once | `db.items.count() === 1` with `status:'inbox'`, `live:1`, 34-char `updated_at`; `db.outbox.count() === 1` with `{kind:'item', id}`; **`fetch` called 0 times** |
| `TestCaptureSharedIsIdempotentWithinWindow` | same `sourceKey` twice, back to back | `db.items.count() === 1`; `db.outbox.count() === 1`; second result `{id: <same>, deduped:true}`; the item's `updated_at` is **unchanged** by the second call |
| `TestCaptureSharedDifferentPayloadsCreateTwoItems` | two distinct `sourceKey`s | 2 items, 2 outbox entries, distinct ids |
| `TestCaptureSharedAfterWindowCreatesSecondItem` | same payload, `Date.now` stubbed +61 s | 2 items |
| `TestCaptureSharedMatchesTypedCaptureShape` | compare a `captureShared` row against a `captureItem` row | identical key sets; `created_at === updated_at`; `deleted_at === null`; `server_seq === 0`; `live === 1`; `meta.hlc` equals the row's `updated_at` |
| `TestCaptureSharedRollsBackAsOneTransaction` | make `db.outbox.add` throw mid-transaction | **0** items, **0** outbox entries, `meta.last_share` unset |
| `TestCaptureSharedSurvivesOffline` | `navigator.onLine = false`, `fetch` stub throws | resolves; item + outbox entry present; `fetch` call count **0** |
| `TestCaptureUsesLazyClock` | reset the memoised clock; call `captureItem('x')` with no prior `initClock()` | succeeds, one item, valid HLC — proves `ensureClock()` is awaited inside the write path, not required at boot |

**`src/ui/ShareTarget.test.tsx`**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestShareRouteCreatesOneItemOnMount` | render `<App route={shareRoute}/>` inside `<StrictMode>` | exactly 1 item with the expected title/note; `history.replaceState` called with path `'/'` |
| `TestShareRouteDoubleMountCreatesOneItem` | render, unmount, render again with the same route | `db.items.count() === 1` |
| `TestShareRouteRendersCaptureInputImmediately` | assert **synchronously** after `render()`, without awaiting the ingest | the `aria-label="Capture"` input is in the document |
| `TestShareRouteWithNoPayloadWritesNothing` | route derived from `/share` with blank params | 0 items; the capture input is still rendered |
| `TestShareRouteNeverCallsFetch` | global `fetch` stub; mount and flush | call count 0 |
| `TestShareRouteWorksSignedOut` | no `token`, no `auth_state` in meta | 1 item + 1 outbox entry; no `<Login>` gate in front of it |

**`src/main.test.ts` / `src/App.test.tsx` — cold start and ordering**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestRenderHappensBeforeStartup` | import `main.tsx` with `ensureClock`, `requestPersistence`, `registerServiceWorker`, `startSync` mocked | immediately after the module's top level: all four have **0** calls and `createRoot().render` **has** been called. After flushing the idle callback: all four called, in the order `ensureClock` → `requestPersistence` → `registerServiceWorker` → `startSync` |
| `TestCaptureInputIsInTheFirstCommit` | render `<App route={{kind:'app'}} boot={empty}/>`, inspect the first commit only | the Capture input is present; `SyncStatus` and `ItemList` are **absent**. After a flush, both are present |
| `TestNoLoginFlashWhileTokenIsUnresolved` | no token written; inspect the first commit | Capture input present, `<Login>` **absent**. After the liveQuery resolves to `undefined`: `<Login>` appears and the Capture input is **still** present |
| `TestCaptureWorksWhileSignedOut` | no token; type `'signed out thought'` and submit | 1 item in Dexie, 1 outbox entry, `fetch` call count 0 |
| `TestCaptureAdoptsBootShellValue` | DOM pre-seeded with `#boot` / `#gtd-boot-input` value `'half typed'`, `document.activeElement` = that input | React input's value is `'half typed'`; React input has focus; `document.getElementById('boot')` is `null` |
| `TestBootSubmitFlagCapturesOnce` | boot value `'quick thought'`, `submitted: true`, rendered under `<StrictMode>` | exactly **1** item titled `quick thought`; the React input is cleared to `''` |
| `TestBootShellRemovalIsIdempotent` | call `removeBootShell()` twice | no throw; `#boot` absent |
| `TestReadBootStateWithNoShell` | empty document | `{value:'', submitted:false, hadFocus:false}`; no throw |

**`src/pwa/register.test.ts`**

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestRegisterServiceWorkerCalledOnce` | call `registerServiceWorker()` three times | `navigator.serviceWorker.register` called **exactly once**, with `'/sw.js'` and `{ scope: '/', updateViaCache: 'none' }` |
| `TestRegisterServiceWorkerNoopWithoutSupport` | `navigator` stub without `serviceWorker` | resolves `null`, no throw, `register` never referenced |
| `TestRegisterServiceWorkerSwallowsFailure` | `register` rejects | resolves `null`; `console.warn` called; no unhandled rejection |
| `TestServiceWorkerUpdateOnVisible` | after registration, dispatch `visibilitychange` (visible) twice, then advance 61 min and dispatch again | `registration.update()` called 1, then 1, then 2 times (hourly throttle) |
| `TestNoAutoReloadOnControllerChange` | dispatch `controllerchange` on `navigator.serviceWorker` | stubbed `location.reload` **not** called |

**`src/manifest.test.ts` — manifest validity (reads the real files from disk)**

| Name | Expected |
| --- | --- |
| `TestManifestParsesAsJSON` | `web/public/manifest.webmanifest` parses without error |
| `TestManifestRequiredMembers` | `name`, `short_name` non-empty; `id === '/'`; `start_url === '/'`; `scope === '/'`; `display === 'standalone'`; `theme_color` and `background_color` are hex strings |
| `TestManifestHasMaskableIcon` | icons include a `512x512` `image/png` whose `purpose` includes `maskable`, **and** at least one `192x192` with `purpose` `any` |
| `TestManifestShareTarget` | `share_target.method === 'GET'`; `action === '/share'`; `params` = `{title:'title', text:'text', url:'url'}` |
| `TestManifestShortcutQuickCapture` | `shortcuts` has ≥1 entry with `url === '/capture'`, a non-empty `name`, and at least one icon |
| `TestManifestLaunchHandler` | `launch_handler.client_mode` includes `'navigate-existing'` |
| `TestManifestIconFilesExist` | every `icons[].src` and `shortcuts[].icons[].src`, with the leading `/` stripped, resolves to a real file under `web/public/` |
| `TestIndexHtmlWiring` | `web/index.html` contains `rel="manifest"` → `/manifest.webmanifest`; a `<meta name="theme-color">` whose content **equals** the manifest's `theme_color`; `id="boot"`; `id="gtd-boot-input"`; `id="root"` |

### 7.2 Backend — Go `httptest` (`internal/api/static_test.go`)

All against the real `Handler` with `WebFS: web.FS()`.

| Name | Request | Expected |
| --- | --- | --- |
| `TestIndexServedNoCache` | `GET /` | 200; `Cache-Control: no-cache`; `Content-Type` prefix `text/html`; non-empty quoted `ETag` |
| `TestServiceWorkerServedNoCache` | `GET /sw.js` | 200; `Cache-Control: no-cache`; `Content-Type` contains `javascript` |
| `TestManifestServedNoCacheAndCorrectType` | `GET /manifest.webmanifest` | 200; `Cache-Control: no-cache`; `Content-Type: application/manifest+json`; body parses as JSON |
| `TestHashedAssetsImmutable` | `GET /assets/<first file found in the embed>` | 200; `Cache-Control: public, max-age=31536000, immutable` |
| `TestIconsAreNotImmutable` | `GET /icons/icon-512.png` | 200; `Cache-Control: no-cache`; `Content-Type: image/png` |
| `TestSPAFallbackServesShell` | `GET /capture`; `GET /share?title=a&url=https%3A%2F%2Fx` | 200 both; `text/html`; body **byte-identical** to `GET /`; `Cache-Control: no-cache` |
| `TestSPAFallbackDeepPath` | `GET /a/b/c` | 200; body identical to `GET /` |
| `TestUnknownAPIPathIs404JSON` | `GET /api/nope`; `GET /api/`; `POST /api/nope/deep` | 404 each; `Content-Type` `application/json…`; body `{"error":"not found"}`; body does **not** contain `<div id="root"` |
| `TestKnownAPIRoutesStillWork` | `GET /api/items` with no token | **401**, not 404 — proves the `/api/` catch-all did not shadow the real routes |
| `TestMissingFileWithExtension404s` | `GET /assets/does-not-exist.js`; `GET /nope.png`; `GET /favicon.zzz` | 404 each; body does **not** contain `<div id="root"` |
| `TestNoDirectoryListing` | `GET /assets/`; `GET /assets` | not a listing: 404 or the shell, and the body must not contain the filename of a real asset |
| `TestETagRevalidation` | `GET /` capturing `ETag`, then `GET /` with `If-None-Match: <etag>`; then with `If-None-Match: "bogus"` | 304 with an empty body; then 200 with a body |
| `TestHeadRequestOnIndex` | `HEAD /` | 200; empty body; same `Cache-Control` and `ETag` as the GET |
| `TestPathTraversalRejected` | `GET /../go.mod`; `GET /%2e%2e/go.mod`; `GET /assets/../../go.mod` | never a 200 containing Go source; 404 or the shell |
| `TestNilWebFSDoesNotPanic` | `Handler(Config{DB: db})` with `WebFS: nil`, then `GET /` | 404, no panic |

### 7.3 Embed / build integration — Go

| Name | Expected |
| --- | --- |
| `TestEmbedContainsPWAAssets` | `web.FS()` contains `index.html`, `sw.js`, `manifest.webmanifest`, `icon.svg`, `icons/icon-192.png`, `icons/icon-512.png`, `icons/icon-maskable-512.png`, and ≥1 file under `assets/`. Fails loudly when `make build-web` was skipped |
| `TestManifestURLsAreServable` | parse the **embedded** manifest; `GET` each of `start_url`, `scope`, `share_target.action`, every `shortcuts[].url`, every `icons[].src`, every `shortcuts[].icons[].src` through the real handler — **every one returns 200**. This is the single test that catches a manifest pointing at a path the server cannot serve |
| `TestServiceWorkerPrecachesShell` | `sw.js` from the embed references `index.html` in its precache list, and contains no cached route matching `/api/` |
| `TestIndexHTMLReferencesOnlyEmbeddedAssets` | every root-relative `src=`/`href=` in the embedded `index.html` resolves to a file in `web.FS()` — the committed-`dist` drift guard |

### 7.4 Build gate

- `make build-web` emits `dist/sw.js`, `dist/manifest.webmanifest`,
  `dist/icons/*.png` and `dist/assets/*.js`; §7.3 fails if any is missing.
- `make test` (Go suite + `npm ci` + vitest) green against the regenerated,
  committed `dist/`.
- `npm --prefix web run lint` and `npm --prefix web run typecheck` clean.

### 7.5 Manual — recorded in `web/DOX.md` Verification, not automated

| Name | Procedure | Pass condition |
| --- | --- | --- |
| `Lighthouse PWA audit` | Chrome Lighthouse against the **real tunnel hostname** (not localhost) | "Installable" passes; offline start_url responds 200; no `Cache-Control` warning on `sw.js` |
| `Deploy-twice SW pickup` | deploy build A, install on the phone, note `/healthz` `commit`; deploy build B; launch the installed app twice | the second launch runs build B (`chrome://serviceworker-internals` shows the new SW; the build stamp changes) |
| `Cloudflare cache bypass` | `curl -sI https://<host>/sw.js`; `curl -sI https://<host>/assets/<hash>.js` twice | `sw.js` → `cache-control: no-cache` and `cf-cache-status: BYPASS`/`DYNAMIC`; the asset → `HIT` on the second request |
| `Rocket Loader off` | view source on the tunnel host | the inline boot script is unmodified (no `type="text/rocketscript"`, no injected loader) |
| `Offline cold launch` | install; airplane mode; kill the app from recents; relaunch from the icon | boots to the capture field with no network, no error screen |
| `Physical Android end-to-end` | install; airplane mode; share a link from Chrome into gtd; type two more items; disable airplane mode | all three appear on the desktop web app within one sync interval; the shared item's **note contains the URL** |
| `Share into a running instance` | gtd open in the background; share a link from Chrome | the running instance is reused (no splash screen); the item lands once, not twice |
| `Capture latency` | screen-record at 60 fps; cold start (killed from recents) from the home-screen icon, and again from the long-press *Quick capture* shortcut; measure tap → caret visible | **< 500 ms** on both paths. Record the measured numbers in `web/DOX.md` |

---

## 8. DOX closeout (after implementation, by the architect)

Expected touches: `web/DOX.md` (new `src/pwa/` folder ownership, `src/routes.ts`
and `src/boot.ts`, the `last_share` meta key, the manifest/SW/icon contracts,
the "no service worker yet" paragraph deleted, new Feature Map entries for
*Instant capture boot path*, *Share target*, and *Service worker & install*,
plus the recorded latency number); `internal/api/DOX.md` (static-serving
contract, the cache rules, the SPA fallback, the `/api/` 404 behaviour change,
the ".webmanifest MIME" note, and deletion of the "SPA fallback attaches in M3"
follow-up); root `DOX.md` (Status M3 → complete, Feature Map entry for instant
capture, the "Not built yet" line trimmed). `cmd/gtdd/DOX.md`,
`internal/domain/DOX.md`, `internal/store/DOX.md` and `internal/auth/DOX.md` are
expected to be **unchanged** — M3 touches none of their contracts.
