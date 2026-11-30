# M31: Strata links, tags and pages (v1.25.0)

## Why
After M30, Strata was an outliner of daily notes whose notes couldn't point
at each other. M31 adds `[[links]]` and `#tags` (a tag is a page), a page
for every title, and autocomplete while linking. It's client-only: no Go,
wire, migration or Dexie-version change.

## User decisions
- **Case- and spacing-insensitive titles.** `[[Deep Learning]]` and
  `[[deep  learning]]` are one page, which keeps its first casing.
- **A linked page is stored when written in.** A link opens its page at once,
  and the row is written with the page's first block, so a half-typed link
  leaves nothing behind.

## Design
- **Deterministic page ids** (`pageIdFor`): `daily-YYYY-MM-DD` for an ISO
  date, otherwise `t-` + 32 hex of SHA-256 of the title key. Two offline
  devices writing on one new page converge on one row, as daily notes already
  did, and `[[2026-11-24]]` *is* that day's note. SHA-256 is a small pure
  implementation, because `crypto.subtle` is missing on plain-HTTP origins
  (such as the LAN test instance).
- **`pageForTitle`** takes the row at the deterministic id, else a key match
  (pages M33 will rename), else a virtual page.
- **Display and edit modes**, as in Roam: an unfocused block renders its text
  exactly (brackets shown faintly), with links and tags as links; a tap,
  Enter, or a focus request switches it to the textarea.
- **Autocomplete** draws on live pages plus titles that are linked but not
  yet written, one per key, an exact match first, then prefix matches, plus
  "New page: …".

## Found while building
- A lint error (an invisible zero-width character typed into a test helper)
  slipped into a commit because the check's output went through `tail`,
  which hid its exit code. It was fixed before the push; from now on the gate
  checks each command's own exit status.

## Review fixes for M30 (PR #43), shipped with M31
A review of PR #43 found nine issues, all adopted here:
- **undo** restored whole rows, reverting text another device had changed;
  it now restores only the fields the edit wrote;
- **typing into a placeholder** whose block undo had removed was silently
  dropped; `saveBlock` now re-creates a tombstoned row;
- **Enter in an empty placeholder** inserted a newline and created a block;
- **the zoom heading** swallowed undo, redo and paste;
- **↑/↓ left a wrapped paragraph** from any visual line; a hidden mirror now
  finds the first and last visual lines;
- **a large paste into a non-empty block** could exceed the bound and be
  rejected whole;
- **a stale focus request** replayed when its block remounted;
- **a malformed `/b/` escape** blanked the app;
- **`insertBlockAfter` and `deleteBlock`** had no caller left but tests, and
  are removed.

Each has a regression test (`ui/review.test.tsx`, plus `db` and `domain`
cases), and the focus one was checked to fail without its fix.

## Review fixes for M31 (PR #44)
A review of PR #44 found six issues, all adopted:
- **Enter/Tab after a typed `#tag`** re-picked the same title and never
  split or indented; a pick now closes the list, and a pick that would change
  nothing lets the key through;
- **a pick inside an unclosed `[[`** replaced text up to a later link's
  `]]`; only a `]]` before any further `[[` is now this link's;
- **`/p/` URLs with a dot** (`Node.js`, `Dr. Smith`, `2301.00001`) were a
  404 on reload, because `webstatic` treats a dotted miss as a missing file;
  Strata now passes `webstatic.WithRoutes("/p/", "/b/")`, and gtd is
  unchanged. Encoding the dot would not help: Go decodes `%2E` before routing;
- **Enter on a focused link** opened the editor instead of following it;
- **a one-line paste ending in a newline** could still pass the bound
  (pre-existing);
- **a tap** always put the caret at the end; it now lands where the tap did.

Regression tests: `ui/links.test.tsx` ("links review fixes"),
`domain/outline.test.ts`, `webstatic_test.go` and Strata's api test; each was
checked to fail without its fix.

A second review of PR #44 found two issues from those fixes, both adopted:
- **after a pick (or Esc) the list stayed closed** for that link until blur,
  even while editing it; a text edit now reopens it;
- **Enter after a tag typed in another case** (`#Errand` for a page
  `errand`) rewrote the case before a second Enter split; a plain tag that
  matches the title ignoring case now counts as no change.

A third review found that a title typed in full was not offered first: with an
older "Deep Learning Book", Enter after `[[Deep Learning` took the longer
title, and `#errand` became `#errands` when that tag was older. An exact key
match is now ranked before other prefix matches.

## Next
M32: linked references (backlinks) and unlinked mentions on every page —
see `docs/m32-strata-backlinks-design.md`.
