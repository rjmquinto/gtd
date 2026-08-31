# internal/domain

## Purpose
The GTD rules and entities: `Item`, `Project`, `Context`, `ItemContext`, the item
status state machine, ID generation, the hybrid logical clock, and input
validation. This is the part worth unit-testing hard — everything here is pure
and deterministic.

## Ownership
- `item.go`, `project.go`, `context.go`, `item_context.go` — the entity structs
  and their status enums (`Status`, `ProjectStatus`) with `Valid()`.
- `transitions.go` — `(Status).CanTransitionTo(Status) bool`, the whole state
  machine.
- `validate.go` — `ValidateItem`, `ValidateProject`, `ValidateContext`.
- `ids.go` — `NewID() string` (UUIDv7).
- `hlc.go` — the `HLC` type and its fixed-width string codec, `NewNodeID`, and
  `Clock` (the process-owned hybrid logical clock the store stamps from).
- `errors.go` — the sentinels `ErrValidation`, `ErrInvalidTransition`,
  `ErrNotFound`, `ErrMalformedHLC` (wraps `ErrValidation`), and `ErrClockDrift`
  (standalone — a protocol condition, never a per-request 422).
- Not owned: persistence (`../store`), HTTP and status-code mapping (`../api`),
  clock construction and seeding (`../store` builds the process `Clock`).

## Local Contracts
- **No database and no HTTP imports.** This package may import only the stdlib
  and `github.com/google/uuid`. Anything that needs `database/sql`,
  `net/http`, or `../store` belongs in a caller, not here. This is a hard rule
  from the root DOX.
- Entity structs carry the four sync columns — `Id`, `CreatedAt`, `UpdatedAt`,
  `DeletedAt *string`, `ServerSeq` — but this package never assigns
  `ServerSeq` or `UpdatedAt`; the store does, inside a transaction.
- `Status` values: `inbox`, `next_action`, `waiting_for`, `someday`,
  `reference`, `done`, `trash`. `project` is **not** an item status — a project
  is its own entity, and an item joins one via `Item.ProjectID`.
- State machine, exactly:
  - `s -> s` is always allowed (no-op patch).
  - any active state (`inbox`, `next_action`, `waiting_for`, `someday`,
    `reference`) -> any other active state, or -> `done`.
  - any state -> `trash`.
  - `trash -> inbox` only (restore). `trash` -> anything else is rejected.
  - `done -> next_action` only (reopen). `done` -> anything else is rejected.
  - A transition involving an unrecognised status is always rejected.
- `ProjectStatus` (`active`, `someday`, `done`, `dropped`) has **no** transition
  machine — any value may move to any other.
- Validation: title/name required after `strings.TrimSpace`; title max 500
  runes, context name max 100 runes, free text (note, outcome) max 100k runes.
  Every failure wraps `ErrValidation` so callers use `errors.Is`.
- `NewID` returns a UUIDv7 string: time-ordered, so IDs generated in sequence
  sort lexically in creation order and an offline client can mint its own.
  Deterministic collision resolution in sync ("lower id wins") relies on this.
- **HLC** (`hlc.go`) is the ordering token on every synced row's `updated_at`.
  Its string form is `<12 hex physical ms>-<4 hex logical>-<16 hex node id>`,
  uppercase, always `HLCLen` (34) bytes. Fields are fixed-width and uppercase
  hex sorts under byte comparison, so **a byte-wise string comparison of two HLC
  strings is exactly field-wise comparison of (Physical, Logical, Node)** — the
  same rule in Go, TypeScript, and SQL, with no parsing. The node id is *inside*
  the string, so last-writer-wins is one string compare and ties break by node
  id for free; two byte-identical HLCs are the same event, which is what makes a
  re-pushed sync batch a provable no-op.
- `Clock` is stateful and process-owned; `../store` constructs it (`store.Open`),
  seeds it from the max HLC already on disk, and threads it to every stamping
  site. `Now()` issues a local (send) event; `Update(remote)` folds in a
  received HLC (Lamport-style: take the max physical, bump logical). A remote
  more than `maxDrift` (default 10 min) ahead of the wall clock is rejected with
  `ErrClockDrift` and `last` is **not** advanced — poisoning the clock with a
  far-future value is exactly the attack the guard prevents. Modest skew (a
  device a few minutes fast) is accepted and ordered correctly; that is the
  whole point of an HLC.
- `server_seq` remains the **only** sync cursor. `updated_at` may now be
  string-compared for LWW and clock seeding — and nothing else. Never `ORDER BY`
  it.
- The M1 RFC3339 `Now()` and `clock.go` are **deleted**. An M1-era database
  cannot be carried into M2 (its `updated_at` strings outsort every HLC); it
  must be discarded — see `../store/DOX.md`.

## Verification
- `go test ./internal/domain/` — table-driven, no database, no fixtures.
- The state machine is covered by the full 7x7 matrix, not sampled transitions.
- HLC coverage: a shared golden-vector table (also used by the TypeScript port in
  `web/`), lexical order == causal order across mixed `Now()`/`Update()` runs,
  the drift-reject-does-not-advance guarantee, and the node-id tiebreak.
- `go list -deps` must show no `database/sql`, `net/http`, or `internal/store`
  in this package's imports (`crypto/rand` and `time` are expected).

## Feature Map
- **GTD state machine** — which item status changes are legal. Start:
  `transitions.go`. Files: `item.go`.
- **Entity model** — the item / project / context / item_context structs and
  their sync columns. Start: `item.go`. Files: `project.go`, `context.go`,
  `item_context.go`.
- **Validation** — trim-and-bound checks shared by every write path. Start:
  `validate.go`. Files: `errors.go`.
- **Hybrid logical clock** — the fixed-width, lexically sortable `updated_at`
  token, its codec, and the send/receive/drift-guard rules. Start: `hlc.go`.
- **ID generation** — client-mintable, time-ordered UUIDv7. Start: `ids.go`.

## Child DOX Index
- (none)
