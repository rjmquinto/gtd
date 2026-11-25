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
  yet written, one per key, prefix matches first, plus "New page: …".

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

## Next
M32: linked references (backlinks) and unlinked mentions on every page.
