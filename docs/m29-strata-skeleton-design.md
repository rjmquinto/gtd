# M29: Strata walking skeleton (v1.23.0)

## Why
Strata is the user's self-hosted, Roam-style outliner (own name and look),
the sibling app to gtd that will replace SilverBullet. M27 gave the repo its
sibling layout and M28 a shared login; M29 puts the riskiest infrastructure
in place — server, data model, sync, login, an offline installable client,
deployment — so every later milestone is screens on top.

## What shipped
- **Shared code first:** gtd's PWA file server → `platform/webstatic`, and the
  backup subcommand → `platform/backupcli` (a `Spec` of sources). Both moved
  unchanged; gtd's tests pass as before.
- **Server:** `cmd/stratad`, `internal/strata/{store,api}`.
  - Two synced kinds, pages and blocks, with whole-row LWW by HLC.
  - No CHECK and no foreign key; validation is per row against a fixture the
    client shares.
  - gtd's sync wire shape.
  - Login is GTD's: authhttp over the shared `auth.db`. stratad never creates
    an account.
- **Client:** `web/strata`, its own npm project with gtd's exact
  dependencies.
  - The sync stack is copied from gtd (`hlc.ts` byte-identical, pinned).
  - A base-62 fractional sort key, and a tree repaired for display only.
  - Daily notes with flat blocks.
- **Deploy:** one image with both binaries, a `strata` compose service on
  `strata-data` + `auth`, both web projects in the Makefile and CI.

## Decisions
- **A daily page is an ordinary page with a deterministic id:** id
  `daily-YYYY-MM-DD`, title the ISO date (the user's choice; it's what M31's
  links will type). Two offline devices write the same row instead of two
  pages.
- **No stored tree repair:** orphans and cycles are drawn at the top level.
- **Sort keys:** appends step a digit (one character per ~61 appends);
  between-inserts halve the gap.

## Found while building
- **The empty day's placeholder created a block per keystroke.** It was a
  separate editor that saved on every change until the real block appeared,
  so a fast typist got five blocks for "Hello". Fix: the first block's id is
  minted up front, and the placeholder and the block render in one list under
  one key. React keeps one editor, and its saves run in order.
- **Appending halved the key range**, so a page hit the 64-character bound
  after ~380 blocks. Appends now step a digit.

## Next
M30 outliner editing (indent/outdent, split/merge, move, collapse, zoom,
multi-line paste, undo).
