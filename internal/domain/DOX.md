# internal/domain

## Purpose
The GTD rules and entities: `Item`, `Project`, `Context`, `ItemContext`, the item
status state machine, the derived single-next-action rule, ID generation, the
hybrid logical clock, and input validation. This is the part worth unit-testing
hard — everything here is pure and deterministic.

## Ownership
- `item.go`, `project.go`, `context.go`, `item_context.go` — the entity structs
  and their status enums (`Status`, `ProjectStatus`) with `Valid()`.
- `transitions.go` — `(Status).CanTransitionTo(Status) bool`, the whole state
  machine.
- `actions.go` — `ActionLess`, `LeadingNextAction`, `IsStalled`: the derived
  "single next action per project" and "stalled project" rules.
- `validate.go` — `ValidateItem`, `ValidateProject`, `ValidateContext`,
  `ValidateItemDetail`.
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
- `Item` also carries the M4 fields `DelegatedTo string`, `SortKey float64` and
  `SourceItemID *string`; `Project` carries `SourceItemID *string`. There is no
  energy or time-available field and none is wanted — see `../store/DOX.md`.
  `SourceItemID` is a **soft provenance breadcrumb**, not a foreign key: it
  records which inbox item a clarify decomposition spawned this row from, may
  point at a row that does not exist, and nothing may reject a write because of
  it.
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
- **The single next action is derived, never stored** (`actions.go`). A
  project's next action is the live `next_action` item with the lowest
  `(SortKey, CreatedAt, Id)` under `ActionLess`; `LeadingNextAction` returns `""`
  when there is none, and `IsStalled` reports that case for an **active**
  project only. `ActionLess` must stay a **total** order — `Id` is a unique
  UUIDv7, so it always breaks the final tie. This is why two devices that
  promote different actions offline converge with no repair write: the leader is
  a `min()` over a set, so every party computes the same answer. Promotion
  writes one row's `SortKey`; the incumbent is never touched.
- Validation: title/name required after `strings.TrimSpace`; title max 500
  runes, context name max 100 runes, free text (note, outcome) max 100k runes,
  `delegated_to` max 200 runes (empty allowed). `ValidateItemDetail` additionally
  rejects a **non-finite `SortKey`** (`NaN`, `±Inf`): a NaN makes `ActionLess`
  non-total and the derived next action nondeterministic across devices. Every
  failure wraps `ErrValidation` so callers use `errors.Is`.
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
- The state machine is covered by the full 7x7 matrix, not sampled transitions,
  and `TestTransitionMatrixUnchanged` re-asserts the same 49 cells as a guard
  that a later milestone does not quietly loosen it. `done -> inbox` must stay
  rejected — the clarify undo path deliberately takes two hops through
  `next_action` rather than widening the machine for one UI affordance.
- `actions.go` coverage: `ActionLess` proved irreflexive and antisymmetric over
  the whole fixture, with **two different shuffles sorting to the identical
  sequence**; all three tiers of the tiebreak exercised (distinct keys; equal
  keys with different `CreatedAt`; equal keys *and* `CreatedAt` with different
  `Id`); `LeadingNextAction` skipping tombstones and non-`next_action` rows;
  `IsStalled` false for every non-active project status.
- HLC coverage: a shared golden-vector table (also used by the TypeScript port in
  `web/`), lexical order == causal order across mixed `Now()`/`Update()` runs,
  the drift-reject-does-not-advance guarantee, and the node-id tiebreak.
- **Three files here are ported to TypeScript and must not drift**: `hlc.go` ->
  `web/src/sync/hlc.ts`, `transitions.go` -> `web/src/domain/transitions.ts`,
  `actions.go` -> `web/src/domain/actions.ts`. Each port asserts the **same
  fixture table** as the Go test (the HLC golden vectors, the 7x7 matrix, the
  action-order fixture and its expected sequence). Change a fixture on both
  sides or on neither.
- `go list -deps` must show no `database/sql`, `net/http`, or `internal/store`
  in this package's imports (`crypto/rand`, `time` and `math` are expected —
  `math` arrived with `ValidateItemDetail`'s finiteness guard).

## Feature Map
- **GTD state machine** — which item status changes are legal. Start:
  `transitions.go`. Files: `item.go`. Ported to `../../web/src/domain/transitions.ts`.
- **Derived single next action** — a project's one next action and its stalled
  flag, computed as a `min()` over a total order rather than stored, so
  concurrent offline promotions converge with no repair write. Start:
  `actions.go`. Files: `item.go`, `project.go`. Ported to
  `../../web/src/domain/actions.ts`.
- **Entity model** — the item / project / context / item_context structs and
  their sync columns, plus the M4 detail fields (`DelegatedTo`, `SortKey`,
  `SourceItemID`). Start: `item.go`. Files: `project.go`, `context.go`,
  `item_context.go`.
- **Validation** — trim-and-bound checks shared by every write path, including
  the `delegated_to` bound and the finite-`SortKey` guard. Start: `validate.go`.
  Files: `errors.go`.
- **Hybrid logical clock** — the fixed-width, lexically sortable `updated_at`
  token, its codec, and the send/receive/drift-guard rules. Start: `hlc.go`.
- **ID generation** — client-mintable, time-ordered UUIDv7. Start: `ids.go`.

## Child DOX Index
- (none)
