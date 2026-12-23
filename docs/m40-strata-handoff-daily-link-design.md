# M40: The GTD hand-off links each reference from its day's journal (v1.38.0)

## Why
Since M37 the hand-off writes each GTD reference as its own page,
`YYYY-MM-DD <title>`, whose first block is `#inbox · captured …`. Nothing
on the daily notes pointed at it. The user wants the day's journal to carry
one block holding only the link, e.g. `[[2026-12-23 New Note]]`, so the
reference shows in the daily stream, and its page gets a linked reference
back to the day.

## User decisions (2026-12-23)
- **Which day:** the capture date, the date in the page title. A reference
  captured on the 20th and handed off on the 23rd lands on the 20th.
- **Where:** appended as the last top-level block of that day.
- **Which references:** new hand-offs only, no backfill.

## Design
Server-side only (`internal/strata/handoff`, `internal/strata/importsb`):
no client, wire or schema change.

- **One transaction.** `importFile` calls `linkFromDaily` after
  `importsb.WritePage` and before the meta row, in the same `store.Update`.
  A failure leaves none of the three; the "already imported" retry returns
  before it, so a crash or a resend never links twice.
- **The day page** is `daily-YYYY-MM-DD` (`export.PageIDFor`). Missing: it
  is written, titled with the date, as the client stores a page with its
  first block. Tombstoned: revived with its `created_at`, and the blocks
  still live at its id are kept (they are the day's journal). Live: its row
  is not touched.
- **The block** is `[[<final title>]]`, ` (n)` suffix included, a new UUIDv7
  id and HLCs from the store's clock (already past every stored HLC).
- **The key** is `KeyAfter(max(top-level keys, "V"))`. `KeyAfter` is a Go
  port of the client's `between(a, null)` append branch. The floor `"V"` is
  the key of an empty day's client placeholder, so a block someone types on
  an empty day during a pass still sorts before the link instead of tying.
  Nested keys don't count.
- **No duplicate:** a top-level block already exactly `[[<title>]]` (a file
  re-imported after its page was deleted, which frees and reuses the title)
  gets no second one.
- **Never fails the import for the link alone:** a capture date that is not
  an ISO date (impossible after `parseFile`) or a key past 64 characters
  skips the link with a warning.
- **Fixture:** `importsb/testdata/keyafter_fixture.json` holds `[in, out]`
  pairs produced by the client's `between`; Go
  (`TestKeyAfterMatchesTheClientFixture`) and `domain.test.ts`
  (`appendMatchesTheGoKeyAfterFixture`) assert it.

## Tests (`handoff_test.go`)
- An empty day: the daily page is created, titled with the date, holding one
  link keyed above `"V"`.
- An existing day: the link is the last top-level block (keys above and
  below `"V"`); a nested block's larger key doesn't move it; the existing
  blocks and the page row are untouched.
- The capture day, not the import day.
- A duplicate title links `[[… (2)]]`.
- A crash between commit and move, and a resend: one link.
- A deleted page re-imported: still one link.
- A tombstoned day revived with its `created_at` and its live block.
- A failed link write rolls back the page and the meta row; the next pass
  writes all three once.
