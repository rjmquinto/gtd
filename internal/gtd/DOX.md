# internal/gtd

## Purpose
The gtd backend: everything `cmd/gtdd` serves that is specific to GTD — its
domain rules, its SQLite store and sync engine, its HTTP API, and the notes
hand-off.

## Ownership
Grouping folder for gtd's backend packages; each has its own child doc. Code
here may import `../platform/` (hlc, ids, auth). Nothing in `../platform/`
may import this folder. A future app keeps its backend in its own
`internal/<app>/`, never inside this one.

## Child DOX Index
- domain/ — GTD entities, the status state machine, the derived
  single-next-action rule, civil dates, the two recurrence grammars, and
  validation (including the one-directional rule ⇒ anchor rule that makes a
  one-off legal, and the deliberately cross-field-free occurrence-length bound
  that makes an end time safe under whole-row LWW). No DB or HTTP imports.
- store/ — SQLite: pragmas, goose migrations (including the one
  data-changing, irreversible migration, `00005`, and the purely additive
  `00006` whose lack of a CHECK is what keeps its Down possible), the
  per-entity query layer, the `server_seq` counter, the tombstone/cascade
  rules, the sync engine (change feed, merge-apply, and the storage-shape gate
  that keeps a CHECK constraint from ever being what catches a bad row), and
  the unsynced notes hand-off ledger.
- api/ — HTTP surface: the REST endpoints, auth middleware and handlers, error
  shape, embedded-PWA serving (cache rules, ETags, SPA fallback), and the poke
  to the notes exporter.
- notes/ — the notes hand-off (M26): each live reference written as a
  Markdown page into the inbox folder (`GTD_NOTES_INBOX`; since M37
  Strata's drop folder on the `handoff` volume), then tombstoned; its
  four no-loss invariants. The only server code that writes files outside the
  database.
