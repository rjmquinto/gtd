# internal/domain

## Purpose
The GTD rules and entities: `Item`, `Project`, `Context`, the item status state
machine, ID generation, the ordering clock, and input validation. This is the
part worth unit-testing hard — everything here is pure and deterministic.

## Ownership
- `item.go`, `project.go`, `context.go` — the entity structs and their status
  enums (`Status`, `ProjectStatus`) with `Valid()`.
- `transitions.go` — `(Status).CanTransitionTo(Status) bool`, the whole state
  machine.
- `validate.go` — `ValidateItem`, `ValidateProject`, `ValidateContext`.
- `ids.go` — `NewID() string` (UUIDv7).
- `clock.go` — `Now() string`, the ordering token.
- `errors.go` — the sentinels `ErrValidation`, `ErrInvalidTransition`,
  `ErrNotFound`, which every layer above maps to HTTP status codes.
- Not owned: persistence (`../store`), HTTP and status-code mapping (`../api`).

## Local Contracts
- **No database and no HTTP imports.** This package may import only the stdlib
  and `github.com/google/uuid`. Anything that needs `database/sql`,
  `net/http`, or `../store` belongs in a caller, not here. This is a hard rule
  from the root DOX.
- Entity structs carry the four sync columns — `Id`, `CreatedAt`, `UpdatedAt`,
  `DeletedAt *string`, `ServerSeq` — but this package never assigns
  `ServerSeq`; the store does, inside a transaction.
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
- `Now()` returns an RFC3339Nano UTC string and is a placeholder for the M2
  hybrid logical clock. Callers must treat it as an **opaque ordering token**.
  It is **not** lexically sortable: `time.Format` omits the fractional part
  entirely when it is zero, so `...:00Z` string-sorts *after* `...:00.5Z`.
  Never string-compare or `ORDER BY` a value from `Now()` as a cursor — that is
  `server_seq`'s job. **The M2 HLC replacement must emit a fixed-width,
  zero-padded string so it is genuinely lexically sortable**, at which point
  this caveat is deleted.

## Verification
- `go test ./internal/domain/` — table-driven, no database, no fixtures.
- The state machine is covered by the full 7x7 matrix, not sampled transitions.
- `go list -deps` must show no `database/sql`, `net/http`, or `internal/store`
  in this package's imports.

## Feature Map
- **GTD state machine** — which item status changes are legal. Start:
  `transitions.go`. Files: `item.go`.
- **Entity model** — the item / project / context structs and their sync
  columns. Start: `item.go`. Files: `project.go`, `context.go`.
- **Validation** — trim-and-bound checks shared by every write path. Start:
  `validate.go`. Files: `errors.go`.
- **ID and clock** — UUIDv7 IDs and the ordering token the HLC replaces. Start:
  `ids.go`. Files: `clock.go`.

## Child DOX Index
- (none)
