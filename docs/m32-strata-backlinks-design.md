# M32: Strata linked references and unlinked mentions (v1.26.0)

## Why
After M31 a page could be linked to but could not show what linked to it.
M32 lists, under every page, the blocks elsewhere that link to it, and the
blocks that mention its title without linking it, with a one-tap way to link
them. It's client-only: no Go, wire or server change.

## User decisions (2026-11-30)
- **References are read-only.** Each shows the referencing block and its
  children as rendered text under a breadcrumb; links inside work, and a tap
  opens the block zoomed (`/b/<id>`), where it is edited.
- **Unlinked mentions are included**, in a section closed by default, with a
  **Link** button per block.
- **Daily notes:** references show on the day's page (`/p/2026-11-30`, the
  day heading's link), not in the daily stream.

## Design
- **A `refs` index** (Dexie version 2): each block mirror row carries the
  title keys its text links to, indexed multi-entry, so a page's references
  are one lookup — a scan of every block would rerun on every keystroke
  anywhere. Like `live`, it is client-only: one `derive()` sets both on every
  write into the mirror, and `toWireRow` strips both before a push. The
  version 2 upgrade fills it for existing rows. M33's rename will reuse it.
- **`linkedReferences`** matches the key of the title asked for and of the
  page's stored title, skips the page's own blocks, and groups by source
  page — the most recently edited first, outline order within — with a match
  nested in another shown only inside it.
- **`unlinkedMentions`** scans every live block, only while its section is
  open: the whole phrase, case and spacing ignored, outside links and tags,
  not touching a letter, digit, `_` or bracket (so "Deeper" is not "Deep",
  and wrapping never makes `[[[`). At most the 100 most recently edited.
- **Link** wraps every mention in the block in `[[…]]` as typed — the link's
  key still resolves to the page — as one undoable edit, and is disabled
  when the result would pass the 20 000-character bound.

## Fixes after review
- **A match under a collapsed match** was left out as nested, but a
  collapsed block's children are hidden, so it showed nowhere. Now a match is
  nested only where it would be drawn; otherwise it is an entry of its own.
  The "Linked references (n)" count includes nested matches.
- **Mentions inside URLs** (`https://github.com/foo` for a page "github")
  were offered for linking, and Link broke the address. URL-like runs
  (`://`, `www.`) are skipped, and so is a match joined to a word by `.`,
  `/`, `:` or `@`.
- **Link** re-checks the block's text inside its write transaction
  (`applyLocal`'s `precondition`), so a pull that landed meanwhile is not
  overwritten.
- **The mention scan** builds each title's pattern once and parses links
  only in blocks the pattern hits.
- **Each row's bullet is its link** to `/b/<id>`; the text is no longer a
  link wrapping other links (a tap on it still opens the block).

### Round 2
- **URL spans in linear time:** the URL-skipping pattern was quadratic on a
  long run with no whitespace (base64, a data URI); now each `://` or `www.`
  is widened to whitespace once.
- **An upgrade from another tab:** Strata's first Dexie version bump. Dexie
  4 closes the old connection and reopens it at the newer version, so the old
  tab keeps working, but its older code writes blocks without (or with stale)
  `refs`. Every open now re-derives them, and a tab whose database was
  upgraded under it shows a reload notice.
- **Mentions** skip hyphenated words ("deep-sea") and titles with a bracket
  at either end, and leave out blocks that already link the page.
- **A drag that selects text** in a reference row no longer opens the block.
- **`derive`** treats a non-string text as empty instead of throwing.

## Next
M33: rename, delete and All pages.
