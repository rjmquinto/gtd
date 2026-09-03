#!/usr/bin/env bash
#
# verify.sh — the manual verification backlog that cannot live in `make test`
# (it needs a real running origin, and pointed at the tunnel hostname it also
# exercises the Cloudflare cache layer). Never runs in CI, never gates a commit.
#
#   make verify HOST=https://gtd.example.com
#   HOST=http://127.0.0.1:8080 bash scripts/verify.sh
#
set -euo pipefail

HOST=${HOST:-http://127.0.0.1:8080}
HOST=${HOST%/}

pass=0
fail=0
ok()   { printf '  \033[32mPASS\033[0m  %s\n' "$1"; pass=$((pass + 1)); }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; fail=$((fail + 1)); }
skip() { printf '  \033[33mSKIP\033[0m  %s\n' "$1"; }

# headers <path> [extra curl args...] -> lowercased response headers on stdout
headers() {
  local path=$1; shift
  curl -sS -D - -o /dev/null "$@" "$HOST$path" | tr -d '\r' | tr '[:upper:]' '[:lower:]'
}
# raw_headers keeps header values verbatim (ETag is case-sensitive).
raw_headers() {
  local path=$1; shift
  curl -sS -D - -o /dev/null "$@" "$HOST$path" | tr -d '\r'
}
etag_of() {
  raw_headers "$1" | awk -F': ' 'tolower($1)=="etag"{print $2; exit}'
}
status() {
  local path=$1; shift
  curl -sS -o /dev/null -w '%{http_code}' "$@" "$HOST$path"
}
body() {
  local path=$1; shift
  curl -sS "$@" "$HOST$path"
}

echo "verifying $HOST"
echo

# V1 — GET /sw.js -> 200, Cache-Control: no-cache, an ETag.
h=$(headers /sw.js)
if [[ "$(status /sw.js)" == 200 ]] && grep -q 'cache-control:.*no-cache' <<<"$h" && grep -q '^etag:' <<<"$h"; then
  ok "V1  /sw.js: 200, no-cache, ETag"
else
  bad "V1  /sw.js: expected 200 + no-cache + ETag"
fi

# V2 — GET /manifest.webmanifest -> 200, application/manifest+json, no-cache.
h=$(headers /manifest.webmanifest)
if [[ "$(status /manifest.webmanifest)" == 200 ]] \
   && grep -q 'content-type:.*application/manifest+json' <<<"$h" \
   && grep -q 'cache-control:.*no-cache' <<<"$h"; then
  ok "V2  /manifest.webmanifest: 200, application/manifest+json, no-cache"
else
  bad "V2  /manifest.webmanifest: expected 200 + application/manifest+json + no-cache"
fi

# V3 — GET /assets/<hashed file> -> 200, max-age=31536000, immutable.
asset=$(body / | grep -oE '/assets/[A-Za-z0-9._-]+' | head -1 || true)
if [[ -n "$asset" ]]; then
  h=$(headers "$asset")
  if [[ "$(status "$asset")" == 200 ]] \
     && grep -q 'cache-control:.*max-age=31536000' <<<"$h" \
     && grep -q 'cache-control:.*immutable' <<<"$h"; then
    ok "V3  $asset: 200, max-age=31536000, immutable"
  else
    bad "V3  $asset: expected 200 + max-age=31536000 + immutable"
  fi
else
  bad "V3  could not find an /assets/ reference in GET /"
fi

# V4 — GET /icons/icon-maskable-512.png -> 200 and NOT immutable.
h=$(headers /icons/icon-maskable-512.png)
if [[ "$(status /icons/icon-maskable-512.png)" == 200 ]] && ! grep -q 'immutable' <<<"$h"; then
  ok "V4  /icons/icon-maskable-512.png: 200 and not immutable"
else
  bad "V4  /icons/icon-maskable-512.png: expected 200 and no immutable"
fi

# V5 — GET /capture and GET /share -> 200 and byte-identical to GET /.
root=$(body /)
cap=$(body /capture)
shr=$(body /share)
if [[ "$cap" == "$root" && "$shr" == "$root" && -n "$root" ]]; then
  ok "V5  /capture and /share are byte-identical to /"
else
  bad "V5  /capture or /share differs from / (SPA fallback broken)"
fi

# V6 — GET /api/nope -> 404 with {"error":"not found"}, not the shell.
s=$(status /api/nope)
b=$(body /api/nope)
if [[ "$s" == 404 ]] && grep -q '"error":"not found"' <<<"$b" && ! grep -qi '<!doctype html' <<<"$b"; then
  ok "V6  /api/nope: 404 JSON, not the shell"
else
  bad "V6  /api/nope: expected 404 {\"error\":\"not found\"}"
fi

# V7 — GET /api/items -> 401 (not 404): the routes are still mounted.
s=$(status /api/items)
if [[ "$s" == 401 ]]; then
  ok "V7  /api/items: 401 (routes mounted)"
else
  bad "V7  /api/items: got $s, want 401"
fi

# V8 — GET /missing.js -> 404, not the shell.
s=$(status /missing.js)
b=$(body /missing.js)
if [[ "$s" == 404 ]] && ! grep -qi '<!doctype html' <<<"$b"; then
  ok "V8  /missing.js: 404, not the shell"
else
  bad "V8  /missing.js: expected a hard 404"
fi

# V9 — GET / twice with If-None-Match -> 304.
etag=$(etag_of / || true)
if [[ -n "$etag" ]]; then
  s=$(status / -H "If-None-Match: $etag")
  if [[ "$s" == 304 ]]; then
    ok "V9  GET / with If-None-Match: 304"
  else
    bad "V9  GET / with If-None-Match: got $s, want 304"
  fi
else
  bad "V9  GET / returned no ETag"
fi

# V10 — GET /healthz -> 200, and prints the commit.
b=$(body /healthz)
commit=$(grep -oE '"commit":"[^"]*"' <<<"$b" | cut -d'"' -f4 || true)
if [[ "$(status /healthz)" == 200 && -n "$commit" ]]; then
  ok "V10 /healthz: 200, commit=$commit"
else
  bad "V10 /healthz: expected 200 with a commit field"
fi

# V11 — CF cache-status, non-localhost only.
if [[ "$HOST" == *127.0.0.1* || "$HOST" == *localhost* || "$HOST" == *"[::1]"* ]]; then
  skip "V11 cf-cache-status: localhost host, nothing in front"
else
  sw=$(headers /sw.js | grep 'cf-cache-status:' | awk '{print $2}' | head -1 || true)
  curl -sS -o /dev/null "$HOST$asset" || true
  as=$(headers "$asset" | grep 'cf-cache-status:' | awk '{print $2}' | head -1 || true)
  if [[ "$sw" == bypass || "$sw" == dynamic ]] && [[ "$as" == hit ]]; then
    ok "V11 cf-cache-status: sw.js=$sw, asset=$as"
  else
    bad "V11 cf-cache-status: sw.js=$sw (want BYPASS/DYNAMIC), asset=$as (want HIT on 2nd request)"
  fi
fi

echo
echo "automated: $pass passed, $fail failed"
echo
cat <<'EOF'
remaining human checklist (see docs/m6-polish-design.md §7):
  M-1  Lighthouse PWA audit on the tunnel host (installable, offline start_url 200,
       no Cache-Control warning on sw.js)
  M-2  deploy twice; installed client picks up the new SW on the second launch;
       /healthz commit changes
  M-4  view source on the tunnel host: Rocket Loader has not rewritten the inline
       boot script
  M-5  physical Android: install, airplane mode, kill from recents, relaunch ->
       capture field offline; share a link; type two items; reconnect; all three
       land on desktop
  M-6  share into a running instance -> reused, not cold-started
  M-7  capture latency: 60fps screen record, tap -> caret, budget < 500 ms
  M-10 two devices complete the same recurring instance offline -> two flagged
       instances, one tap resolves
  M-11 app left open across local midnight -> a deferred item surfaces, no reload
  M-12 gtdd backup on the live deployment while capturing from the phone; the
       output file opens and contains the item captured just before it
  M-13 restore drill: restore a backup, relaunch a device that synced past it,
       confirm the reset re-pull AND that the device's post-snapshot rows
       reappear on the server
EOF

# Lighthouse: only if it is already available. Never a package.json dependency.
if command -v lighthouse >/dev/null 2>&1 || npx --no-install lighthouse --version >/dev/null 2>&1; then
  echo
  echo "running lighthouse (PWA categories)…"
  npx --yes lighthouse "$HOST" --only-categories=pwa --quiet --chrome-flags="--headless" || true
else
  echo
  echo "lighthouse not installed — run it by hand for M-1:"
  echo "  npx --yes lighthouse $HOST --view --only-categories=pwa,performance"
fi

exit $((fail > 0 ? 1 : 0))
