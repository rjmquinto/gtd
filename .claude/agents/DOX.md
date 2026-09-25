# .claude/agents

## Purpose
Project-scoped subagent definitions. These pin a model and a role so planning
runs on Opus and implementation on Sonnet regardless of the driving session's
model. Committed, shared project truth — like the DOX tree itself.

## Ownership
Owns the agent markdown files here. Does not own harness config elsewhere
(`.claude/settings.json`, hooks) or the root shim files (`AGENTS.md`,
`CLAUDE.md`).

## Local Contracts
- One file per agent, `<name>.md`, with YAML frontmatter: `name`, `description`,
  `model`, `tools`.
- `gtd-architect` — `model: opus`. Design, test strategy (named test-case list),
  test review, and the DOX closeout. `Edit`/`Write` are restricted by its prompt
  to `**/DOX.md` and notes — it must not write `.go`, `.ts`, `.sql`, or test
  files.
- `gtd-implementer` — `model: sonnet`. Builds approved designs and writes the
  tests from the architect's list. Must not edit any `DOX.md`; hands the
  architect a change summary instead.
- The per-milestone loop (architect design → **user review gate** → implementer
  build+tests → architect test review → implementer fix → architect DOX closeout)
  is defined in the plan at
  `~/.claude/plans/for-this-repository-i-m-dapper-volcano.md`. The user review gate
  after the architect's design + test-case list is mandatory (see root DOX.md
  "Milestone review gate"); the rest of the loop runs unsupervised.
- Tool scoping by path is not enforceable in frontmatter; it lives in each
  agent's prompt. Tighten with a `PreToolUse` hook if that proves insufficient.
- **An agent must collect every background task it started before it ends its
  turn.** An orphaned `npm ci`, `vitest` or `tsc` keeps running into the next
  turn and collides with whatever starts next: two concurrent `npm ci` runs
  leave a half-installed `node_modules`, which then fails as `tsc: not found`
  or a vitest worker crash — failures that look like defects in the code and
  are not (see `../../web/DOX.md`, Verification). Either wait for the task and
  read its result, or do not start it. Waiting a stray process out beats
  killing it: a killed `npm ci` leaves the same broken tree behind.

## Verification
- None automated. Sanity check: frontmatter parses, `model` and `tools` are
  valid, and the role text matches the plan.

## Feature Map
_None — these are configuration, not application code._

## Child DOX Index
- (none)
