# M9 — Validation parity between client and server (design + test plan)

Status: **design, awaiting the review gate.** Branch `m9-validation-parity`, off
`main` at `3c8feba` (v1.2.0); ships as `VERSION` 1.3.0.

**The finding, up front: M9 is client-only — the fourth in a row (M4, M5, M7,
M8).** No Go production file, no SQL migration, no `internal/domain` rule change,
no wire-format change, no Dexie `db.version()` bump, no `queries.ts` line, no
server endpoint, no new keyboard verb. What changes is the Go-to-TypeScript port
count: **five pairs becomes six.**

`internal/domain/validate.go` and the ad-hoc guards in `web/src/db/mutate.ts`
are the same rule implemented twice with **no shared fixture**. The repo already
has a name for that hazard — the five port pairs are fixture-shared *by
contract* precisely so they cannot drift. `validate` is the same relationship
and was simply never put on the list. M9 puts it there.

---

## 1. The failure mode, precisely

`POST /api/sync` runs `validateChange` (`internal/store/sync_apply.go:570-610`)
over every incoming row, which calls `domain.ValidateItem`,
`ValidateItemDetail`, `ValidateItemDates`, `ValidateProject` and
`ValidateContext`. A row that fails comes back `rejected` with reason
`invalid`, and the client's handler (`web/src/sync/loop.ts:220-222`) is:

```ts
case 'invalid':
  await bumpAttempts(rej.kind, rej.id, 'invalid')
  break
```

It bumps the attempt counter and **never clears the outbox entry**. `invalid` is
a *deterministic* rejection — the same row is rejected identically forever — so
the entry is re-pushed every cycle for the life of the install. The pending
count never returns to zero, which is the one signal the user has that it is
safe to close the laptop.

**Correction to the record.** `web/DOX.md` says an over-long row "wedges the
ENTIRE outbox". That is not true of `invalid`, which is per-row. The
whole-batch wedge belongs to the non-finite `sort_key` hazard: JSON cannot
encode `NaN`/`Inf`, so the request body itself is malformed and the whole batch
400s, which the loop treats as a generic retry. Two different mechanisms,
currently conflated in the docs. The DOX closeout separates them.

**And it is worse than a stuck row: it is a lost tombstone.**
`applier.one` runs `validateChange` *before* it looks at `deleted_at`, and
`validateChange` has no tombstone exemption. So a row whose title the server
rejects **cannot be deleted** — the tombstone push is rejected `invalid` too,
the deletion never reaches the server, and no other device ever sees it. The
only recovery is to edit the title to something valid (which re-stamps and
pushes cleanly) and *then* delete it.

That interaction is also the reason **not** to "fix" this by exempting
tombstones from validation server-side: M8 made un-tombstoning load-bearing, so
an exempted tombstone would store an invalid row that a later `undoDelete`
resurrects into a state the server would reject on the next push. The rot would
move, not go away. The client is the side that must not create the row.

---

## 2. The audit

### 2.1 W5 as recorded is wrong — the astral half can be struck

`web/DOX.md` and `internal/domain/DOX.md` both record the risk as astral
characters: that `Array.from().length` and `utf8.RuneCountInString` have never
been proven to agree above the BMP. **Measured, they agree exactly:**

| value | client `Array.from(s).length` | server `utf8.RuneCountInString(s)` |
| --- | --- | --- |
| `"\u{1F600}\u{1F600}\u{1F600}"` | 3 | 3 |

`Array.from` iterates a string by code point, which is exactly what
`RuneCountInString` counts. (`.length` would have said 6 — but the client does
not use `.length`.) That half of W5 is closed by measurement, not by code.

### 2.2 The real divergence is the trim, and it is exactly two code points

Both sides trim before the required/length checks, and `String.prototype.trim()`
and Go's `strings.TrimSpace` use different whitespace sets. Measured across the
28 plausible candidates, **exactly two disagree**:

| code point | JS `trim()` strips | Go `TrimSpace` strips |
| --- | --- | --- |
| U+0009-U+000D, U+0020, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 | yes | yes |
| **U+0085** (NEL) | **no** | **yes** |
| **U+FEFF** (BOM / ZWNBSP) | **yes** | **no** |
| U+200B (ZWSP), U+180E | no | no |

ECMAScript's `trim` set is WhiteSpace + LineTerminator, which includes U+FEFF
and excludes U+0085. Go's is `unicode.IsSpace`, which is the reverse — U+FEFF is
not `White_Space` in Unicode, U+0085 is.

**Both disagreements are dangerous, one per check.** This is the point the draft
missed, and it decides the shape of the fix:

- **Length check.** Go trims *more* (U+0085), so the server counts *fewer* runes
  and is the more permissive side — safe. JS trims *more* (U+FEFF), so the
  **client** counts fewer and is more permissive — **unsafe**: `"a" x 500 +
  U+FEFF` is 500 to the client and **501** to the server.
- **Required check.** The polarity inverts. JS keeping U+0085 means a title of
  a single U+0085 is non-empty to the client and **empty** to the server —
  **unsafe**: rejected `invalid`, forever. JS stripping U+FEFF means a title of
  a single U+FEFF is empty to the client and non-empty to the server — client
  stricter, safe.

There is therefore **no one-sided fudge that works.** A superset trim (strip
everything either side strips) is safe for the required check and unsafe for the
length check; an intersection trim is safe for length and unsafe for required.
**The only safe rule is to replicate Go's set exactly.** That is what forces a
real port rather than a defensive hack.

### 2.3 `setDelegatedTo` validates one value and stores another

`mutate.ts:485-486`:

```ts
checkDelegatedTo(to)                                                 // checks to.trim()
await applyLocal([{ kind: 'item', id, set: { delegated_to: to } }])  // stores to
```

Every other text write stores what it validated (`captureItem` stores
`title.trim()`, `createContext`/`renameContext` store `name.trim()`).
`delegated_to` is the odd one out, and that is the mechanism by which a BOM
survives onto the wire even once the counting is correct. `updateItemDetail`
(:496) has the identical bug; `delegateItem` (:544-546) does not, because the
call site happens to pass `who.trim()`.

### 2.4 The bigger hole: almost nothing is bounded, and nothing is required

The draft found the missing title-length check. The audit is wider — here is
every `mutate.ts` write path that puts server-validated text on the wire:

| entry point | field(s) | trims? | length-bounded? | non-empty-checked? |
| --- | --- | --- | --- | --- |
| `captureItem` | item `title` | JS `.trim()` | **no** | **no** |
| `captureShared` | item `title`, `note` | in `routes.ts` | yes (`routes.ts`) | in `routes.ts`, JS `.trim()` |
| `updateItemText` | item `title`, `note` | **no** | **no** | **no** |
| `addProjectAction` | item `title` | **no** | **no** | **no** |
| `clarifyToProject` | project `title`, `outcome`; item `title` | **no** | **no** | **no** |
| `clarifyDecompose` | project/item `title`, `firstAction` | **no** | **no** | **no** |
| `createProject` / `updateProject` | project `title`, `outcome` | **no** | **no** | **no** |
| `createContext` / `renameContext` | context `name` | JS `.trim()` | **no** | **no** |
| `setDelegatedTo` / `updateItemDetail` / `delegateItem` | `delegated_to` | validates trimmed, **stores raw** (first two) | yes (200) | n/a |
| `mutate` (generic) | anything | no | no | no |

Two consequences, both far more reachable than the BOM case that opened the
milestone:

1. **Paste a 600-character paragraph into the capture field.** It is written
   locally, pushed, rejected `invalid`, and stuck. No exotic Unicode required.
2. **Clear the title in Clarify's Edit panel and press Save.**
   `Clarify.tsx:138` calls `updateItemText(id, { title: editTitle, note:
   editNote })` with no guard at all. The mirror row's title becomes `""`, the
   row renders blank, and the server rejects it forever. This is the most
   reachable defect in the milestone and the draft missed it entirely.

The non-empty check matters as much as the bound and is *completely absent* from
the write path. The ad-hoc `if (!t) return` guards live in eight different UI
components and all use JS `.trim()`, so a lone U+0085 passes every one of them.

### 2.5 What is already correct, and stays out of scope

- **Dates and recurrence.** `setItemDates`, `setRecurrence` and
  `clarifyToNextAction` call the ported `parseDate` / `parseDateTime` /
  `parseRule` and **throw before opening a transaction**. That is exactly the
  pattern M9 extends to text; nothing to change.
- **`sort_key`.** `finiteKey()` guards every computed key and `renumberProject`
  is the escape hatch. Correct, and a different failure mode (batch 400).
- **`checkOptionalText` does not trim** — `note` and `outcome` are pure length
  bounds at 100 000 runes on both sides. The client must therefore **not** trim
  them either: trimming would change what is stored relative to what the server
  would have stored, for no parity benefit.
- **Status values** are guarded by the ported `canTransitionTo` plus literal
  status strings; `Status.Valid()` cannot fail from the client.
- **`applyRemote.ts`** writes the mirror from the server. It must **not** be
  validated: a server row is authoritative even if a future rule would reject
  it, and rejecting it locally would silently diverge the mirror.

---

## 3. Decisions

### 3.1 The client moves. `internal/domain` gains zero production lines.

The server's rule is already baked into every stored row and every wire message;
changing it would re-validate existing data against a new definition, and would
mean hand-rolling a custom trim in Go — more new code on the side with no bug.
The invariant we need is one-directional anyway:

> **The client must never accept what the server will reject.**

The reverse (client stricter than server) is at worst a spurious UI error, never
a stuck row and never a lost tombstone. Every test in §7 is written against that
asymmetry: rows the client accepts must be provably acceptable to the server;
rows the client rejects carry no obligation.

### 3.2 A sixth port pair: `web/src/domain/validate.ts` and `internal/domain/validate.go`

§2.2 proves no cheaper structure exists — neither a superset nor an intersection
trim is safe in both directions, so the client must carry Go's `unicode.IsSpace`
set verbatim. Once it carries it, it is a port, and a port in this repo means a
shared fixture asserted on both sides. So it goes in the table as the sixth
pair, on the same terms as the other five.

Two deliberate choices about its shape:

- **One file, named for its Go original.** The draft proposed
  `web/src/domain/text.ts`. Overruled: every existing pair is a 1:1 file pair
  named after the Go file (`hlc.ts`, `transitions.ts`, `actions.ts`, `dates.ts`,
  `recurrence.ts`). A `text.ts` would be a sixth file that is not a sixth pair.
- **The Go side gets a test that pins the set against the language itself.**
  The TS side hard-codes 25 code points; if a future Go release picks up a
  Unicode update that changes `unicode.IsSpace`, the port would drift silently
  and no existing test would notice. `TestGoSpaceSetIsExactlyUnicodeIsSpace`
  scans all of U+0000-U+10FFFF and asserts membership equals the same 25-element
  literal the TypeScript file uses. That test is the thing that makes this port
  durable, and it is Go-side only because only Go can ask the question.

### 3.3 Validation returns the value to store

`checkDelegatedTo` is `(to: string) => void` today, which is what allowed
§2.3. Every check in `validate.ts` instead **returns the canonical value**, so a
caller physically cannot store something other than what was validated:

```ts
export function checkContextName(name: string): string   // returns the trimmed name
```

"Store what you validated" stops being a convention and becomes a type.

### 3.4 Capture truncates. Field edits throw. Blank always throws.

Three rules, chosen by what the *call site* can no longer recover, not by taste.

**Capture paths truncate — they must, mechanically.** `Capture.tsx:43` is
`void captureItem(t); setTitle('')`: the field is cleared **synchronously,
before the promise settles**. A throw there does not surface an error, it
deletes the user's text. `AddAction.tsx:20-21` and `ContextManager.tsx:26` have
the same shape. Making capture throw would require every such site to await and
restore, and awaiting on the capture path is what the latency budget forbids.
Throwing on capture would lose a thought, which is the one failure this product
exists to prevent.

**Field edits throw.** `updateItemText`, `updateProject`, `createContext`,
`renameContext`, `setDelegatedTo`, `updateItemDetail`, `delegateItem`. The user
is looking at the field with the text still in it; an error they can act on
beats silently rewriting what they can see. `ActionRow.tsx`'s waiting-for panel
and `InlineDateEditor.tsx` already establish the pattern
(`try { await ... } catch (e) { setError(...) }` plus an inline `role="alert"`),
and the new throwing sites adopt it.

**Blank throws everywhere, capture included.** A value that is whitespace by the
server's definition contains no thought, so refusing it loses nothing — and it
closes the lone-U+0085 hole that every UI guard has today. Belt and braces: the
UI guards switch from `.trim()` to the canonical `isBlank()`, so the throw is
practically unreachable, and `mutate.ts` throws anyway so it can never again
depend on caller discipline.

### 3.5 Truncation is visible, and it costs zero UI code

Q: does silent truncation need a signal? Yes — and the only affordable one is in
the string itself. A banner or toast would mean new state in `Capture.tsx`,
which is on the 500 ms path and may gain nothing.

**Truncation keeps the first `max - 1` scalars and appends U+2026 (the ellipsis
character), for a total of exactly `max` scalars.** The ellipsis is the signal,
it is inside the bound, it survives sync, and it needs no component change. The
full original text goes into the row's free-text field, so the signal points at
something.

Consequence, called out so it is not a surprise: the share path already
truncates to 500 and its test `TestShareTitleCountsRunesNotBytes` asserts
`f.title.endsWith('\u{1F600}')`. Unifying the implementations changes that to
`endsWith(U+2026)`. That is an intentional behaviour change with a named test
update, not a regression.

### 3.6 Overflow goes to the row's own free-text field

Nothing typed is lost — the invariant `routes.ts` already holds for shares,
generalised:

| truncated field | overflow lands in |
| --- | --- |
| item `title` (`captureItem`, `addProjectAction`, decompose item children, `clarifyToProject`'s first action) | that item's `note` |
| project `title` (`createProject`, `clarifyToProject`, decompose project children) | that project's `outcome` |

If the target field already has content, the overflow is appended after a blank
line. The target is then itself bounded to 100 000 scalars — which is the one
place M9 admits a bounded loss: text beyond 100 000 scalars cannot be preserved
anywhere, and truncating is strictly better than a permanently stuck row.

Overflowing a project title into `outcome` is a slight abuse of that field. It
is still the right call: a >500-scalar project title means the user pasted a
paragraph, and preserving the paragraph somewhere they can see and edit beats
dropping its tail.

### 3.7 `writeOp` gets the last-line assertion

Entry-point checks are policy (trim, truncate, overflow, throw). They can be
forgotten by a future entry point — which is exactly how we got here. So the
**one local write path** also becomes the one local validation point:
`writeOp` — already the sole `clock.now()` site, sole `upsertOutboxEntry` site
and the choke point pinned by `everyMutationGoesThroughWriteOp` — gains
`assertStorable(kind, set)` at the top, before any Dexie write.

It **asserts, it does not repair**: it checks only the fields *present* in
`op.set` (ops are partial patches), and it throws if a present text field is not
already canonical. Passing a value that has not been trimmed is a bug in the
entry point and fails loudly in test. Because `applyLocal` wraps its ops in one
transaction, a throw aborts the whole transaction — the all-or-nothing property
of the multi-entity clarify writes is preserved.

`captureShared` calls `writeOp` directly and gets the guard for free.

**Cost on the capture path:** `assertStorable` must be O(edges), not O(n).
`trimSpace` walks in from both ends and never allocates; the rune count is only
computed when `s.length > max` (UTF-16 length is always at least the scalar
count, so the cheap check is conclusive for every normal value). No `Array.from`
runs for a typed title.

**One consequence to handle:** the recurrence mint copies
`title: cur.title // VERBATIM` from the completing row. On a legacy row with an
invalid title the assertion would turn a completion into a thrown error. The
mint therefore passes the title through `ellipsize(cur.title, MAX_TITLE_LEN)` —
an identity for every valid row, and self-healing for a legacy one.

### 3.8 The generic `mutate()` stays unvalidated

`mutate(kind, input)` is the documented general entry for tests and callers that
already hold a full field set; validating it would break the tests that
deliberately construct raw rows. It is safe because no UI component calls it —
and M9 pins that with a source scan (`genericMutateIsNotReachableFromTheUi`)
rather than leaving it to habit. It still passes through `writeOp`, so §3.7's
assertion applies to it anyway.

### 3.9 The `invalid` branch in `loop.ts` is deliberately **not** changed

With the client fixed, `invalid` becomes an impossible-by-construction state.
A permanently visible, never-clearing pending count is the correct alarm for an
impossible state: it says "something is wrong" loudly. Changing it to drop the
entry would convert a loud bug into a silent permanent divergence between mirror
and server, which is worse. Marking the entry `blocked`, excluding it from the
batch and surfacing a count in `SyncStatus` is the right eventual answer — it
needs a new outbox state, a `queries.ts` change and a UI surface, and it is its
own milestone. Build it if the real deployment ever shows one.

### 3.10 Unicode normalisation (NFC/NFD) stays cut

Neither side normalises. `String.prototype.normalize('NFC')` **changes the
scalar count**, so adding it on one side would *be* this bug in a new form. It
would also change the stored bytes, which under per-entity LWW means two devices
could store byte-different, visually identical strings and flap between them —
the exact hazard the canonical-only recurrence parser exists to prevent. If it
is ever wanted it is its own milestone, on both sides, with a shared fixture.

---

## 4. `web/src/domain/validate.ts` — new, pure, about 110 lines

No Dexie, no React, no `Date`, no `fetch`, no npm dependency, no `Intl.Segmenter`
(a grapheme-aware count would re-introduce a client/server divergence — the
exact bug this milestone fixes). Splitting an emoji ZWJ sequence at the 499th
scalar is **correct and intended**, because the server counts scalars too.

```ts
// Bounds — must equal the consts in internal/domain/validate.go.
export const MAX_TITLE_LEN = 500
export const MAX_TEXT_LEN = 100_000
export const MAX_CONTEXT_LEN = 100
export const MAX_DELEGATED_LEN = 200

// The exact code-point set of Go's unicode.IsSpace, as an explicit frozen set —
// 25 members, written as escapes, never as a regex and never as a literal
// character (a literal U+0085 or U+2028 in a source file is exactly the class of
// invisible byte the root DOX's .gitattributes rule exists to contain).
export const GO_SPACE: ReadonlySet<number>

export function trimSpace(s: string): string        // edge walk, no allocation
export function isBlank(s: string): boolean         // trimSpace(s) === ''
export function countRunes(s: string): number       // Array.from(s).length
export function withinRunes(s: string, max: number): boolean  // s.length <= max fast path
export function truncateRunes(s: string, max: number): string // hard cut, no ellipsis
export function ellipsize(s: string, max: number): string     // (max-1) runes + U+2026

// The checks, mirroring validate.go one-for-one. Each RETURNS the value to
// store (§3.3) or throws Error with the same message shape Go produces:
//   "<field> is required" / "<field> must be at most <n> characters"
export function requireText(field: string, v: string, max: number): string
export function boundOptionalText(field: string, v: string): string   // no trim
export function checkItemText(t: { title?: string; note?: string }):
  { title?: string; note?: string }
export function checkProjectText(p: { title?: string; outcome?: string }):
  { title?: string; outcome?: string }
export function checkContextName(name: string): string
export function checkDelegatedTo(to: string): string   // empty allowed

// The capture-path counterpart: never throws except on a blank value. The
// caller decides where `overflow` lands, so this file stays free of entity
// knowledge.
export function captureText(field: string, raw: string, max: number):
  { value: string; overflow: string }
```

`captureText` contract: `trimSpace` the input; throw if blank; if it is within
`max`, return `{ value, overflow: '' }`; otherwise return
`{ value: ellipsize(trimmed, max), overflow: trimmed }`.

---

## 5. File-by-file

| File | Change |
| --- | --- |
| `web/src/domain/validate.ts` | **new** (§4). The sixth port's TypeScript side |
| `web/src/db/mutate.ts` | delete the local `checkDelegatedTo` and `MAX_DELEGATED_LEN`; import from `../domain/validate`. `assertStorable` inside `writeOp` (§3.7). Capture paths call `captureText` and route overflow (§3.6). Edit paths call the `check*` family and store the returned value (§3.3) |
| `web/src/routes.ts` | delete the local `truncateScalars`; use `ellipsize` / `truncateRunes` from `../domain/validate`. `sharedItemFields` returns `null` when the title is blank **by the canonical rule** |
| `web/src/ui/clarify/Clarify.tsx` | `submitEdit` wrapped in try/catch with an inline `role="alert"`; the editor stays open on failure |
| `web/src/ui/project/ProjectDetail.tsx` | the title and outcome `onBlur` handlers catch and surface instead of `void`-ing a rejecting promise |
| `web/src/ui/more/ContextManager.tsx` | `setName('')` moves **after** the await; create and rename both catch and surface |
| `web/src/ui/clarify/OrganizePanel.tsx` | `createAndSelect` catches and surfaces |
| `web/src/ui/project/ProjectList.tsx` | `add` catches and surfaces |
| the UI blank-guards | `if (!t) return` becomes `if (isBlank(raw)) return`, using the canonical trim |
| `internal/domain/validate.go` | **zero production lines.** Test-only: the shared fixture and the Unicode scan |
| `internal/api/sync_convergence_test.go` | test-only: the server-side pins (§7.6) |
| `VERSION` | 1.3.0 |
| DOX chain | §8 |

**Server: nothing.** No Go production file, no migration, no wire change, no
Dexie `db.version()` bump, no `queries.ts` line, no new index, no new endpoint.

### 5.1 Capture-latency budget

`Capture.tsx` and `App.tsx` gain **no import**. `mutate.ts` gains one static
import of `../domain/validate` — it already statically imports
`../domain/dates` and `../domain/recurrence`, both far larger, so the entry
chunk grows by a set literal and a handful of small pure functions. The existing
`recurrenceNotOnTheCapturePath`, `screensAreLazyLoaded`,
`captureFirstCommitIsUnchanged` and `statusBadgeIsNotOnTheCapturePath`
assertions are all source scans of `App.tsx`/`Capture.tsx` and are unaffected.
§7.8 adds an explicit budget assertion on `validate.ts` itself so it cannot grow
into something that does not belong on that path.

---

## 6. Edge cases, named

| # | Case | Required behaviour |
| --- | --- | --- |
| E1 | A pre-M9 row whose title the server rejects is **deleted** | The tombstone is itself rejected `invalid` — `validateChange` runs before `deleted_at` is looked at. The deletion never reaches the server. Recovery is edit-then-delete. M9 does not change this; it prevents the row |
| E2 | The recurrence mint copies `title: cur.title // VERBATIM` | It must pass through `ellipsize(cur.title, MAX_TITLE_LEN)` — identity for every valid row, self-healing for a legacy one. Without this, completing a legacy row would throw from `writeOp` |
| E3 | A patch touching only `status` on a row with a bad title | The loop pushes the **whole mirror row**, so the bad title poisons every later push of that row whatever field was edited. This is why prevention, not per-field repair, is the fix |
| E4 | Truncation at the boundary | Exactly `max` scalars in: untouched, **no ellipsis**, no overflow. `max + 1` in: first `max - 1` scalars plus U+2026, total exactly `max` |
| E5 | Truncation across an astral character | Cuts an `Array.from` array, so a surrogate pair is never split. A grapheme cluster (emoji ZWJ sequence, combining mark) **may** be split — intended, because the server counts scalars too. Do not reach for `Intl.Segmenter` |
| E6 | Overflow into a field that already has content | Appended after a blank line, then the result is bounded with `truncateRunes(..., MAX_TEXT_LEN)` |
| E7 | Overflow longer than 100 000 scalars | Truncated. The only loss M9 accepts, and it beats a permanently stuck row |
| E8 | `delegated_to` empty | Legal and stays legal — you wait for parts as well as people. A whitespace-only value canonicalises to the empty string, also legal |
| E9 | `note` / `outcome` | **Never trimmed**, on either side. Bound only. Trimming would change what the client stores relative to what the server would have stored, for no parity benefit |
| E10 | A blank-by-canonical value reaching a capture entry point | The UI guard (`isBlank`) returns early, so it normally never arrives. `captureText` throws anyway — defence in depth, and it loses nothing because the value is whitespace |
| E11 | A share whose only content is a lone U+0085 | `readRoute`'s `.trim()` blank check passes it, and `collapseWhitespace`'s `/\s+/` does not match U+0085, so it reaches the wire today. `sharedItemFields` must return `null` under the canonical rule |
| E12 | `collapseWhitespace` | Keep it. Its `/\s+/` is a *presentation* rule that turns a multi-line share into a one-line title; the canonical trim runs after it. Do not "simplify" the two into one |
| E13 | `assertStorable` placement | At the top of `writeOp`, before any Dexie write, so a bad op aborts the whole `applyLocal` transaction. A multi-entity clarify write stays all-or-nothing |
| E14 | `applyRemote.ts` | **Not** validated. A server row is authoritative even if a future client rule would reject it; validating it would silently diverge the mirror |
| E15 | Two devices edit the same title offline | Unchanged per-entity LWW. M9 adds no sync semantics and no new tie-break |
| E16 | Existing mirror rows | Never rewritten. No migration, no repair sweep, no startup scan |
| E17 | `updateItemText({ note })` on a legacy bad-title row | Succeeds locally (the guard checks only fields present in `set`) and the push still fails. Documented; the repair is to fix the title |
| E18 | Two context names differing only by a trailing U+FEFF | Distinct names on both sides, so the server's duplicate-name resolution does not fire. Unchanged behaviour, recorded so it is not mistaken for a new bug |
| E19 | The 25-member space set and both fixtures | Written as `\u` escapes, **never** as literal characters. A literal U+0085 or U+2028 in a source file is exactly the invisible-byte class the root DOX's `.gitattributes` rule exists to contain. This design doc follows the same rule: every exotic code point below is named `U+XXXX`, never pasted |
| E20 | The ellipsis itself | U+2026 is BMP, so it is one UTF-16 unit and one scalar. It cannot interact with the `s.length <= max` fast path |

---

## 7. Test-case list

The implementer writes these. Every name below is the test's name. Every exotic
code point is named `U+XXXX` and **must be written as an escape** in the code.

### 7.1 The shared fixture — `textFixture`

One table, transcribed **identically** into `internal/domain/validate_test.go`
and `web/src/domain/validate.test.ts`. Change a row on both sides or on neither.

Columns: `name`, `field` (`title` = required/500, `context` = required/100,
`delegated` = optional/200, `note` = optional/100 000), `raw`, `accept`,
`stored` (the canonical value the client must store when it accepts).

| # | name | field | raw | accept | stored |
| --- | --- | --- | --- | --- | --- |
| 1 | `plainTitle` | title | `"Buy milk"` | yes | `"Buy milk"` |
| 2 | `titleAsciiEdges` | title | `"  Buy milk\t\n"` | yes | `"Buy milk"` |
| 3 | `titleNbspEdges` | title | U+00A0 + `"Buy milk"` + U+00A0 | yes | `"Buy milk"` |
| 4 | `titleIdeographicSpaceEdges` | title | U+3000 + `"Buy milk"` + U+3000 | yes | `"Buy milk"` |
| 5 | `titleLineSeparatorEdge` | title | `"Buy milk"` + U+2028 | yes | `"Buy milk"` |
| 6 | `titleNextLineEdgeIsTrimmed` | title | `"Buy milk"` + U+0085 | yes | `"Buy milk"` |
| 7 | `titleBomEdgeIsNotTrimmed` | title | `"Buy milk"` + U+FEFF | yes | `"Buy milk"` + U+FEFF |
| 8 | `titleZeroWidthSpaceEdgeIsNotTrimmed` | title | `"Buy milk"` + U+200B | yes | `"Buy milk"` + U+200B |
| 9 | `titleMongolianVowelSepEdgeIsNotTrimmed` | title | `"Buy milk"` + U+180E | yes | `"Buy milk"` + U+180E |
| 10 | `titleInteriorWhitespaceIsUntouched` | title | `"Buy\n\n  milk"` | yes | `"Buy\n\n  milk"` |
| 11 | `blankTitleSpacesOnly` | title | `"   "` | no | — |
| 12 | `blankTitleEveryGoSpaceCodePoint` | title | all 25 members of `GO_SPACE`, concatenated | no | — |
| 13 | `blankTitleNextLineOnly` | title | U+0085 alone | **no** | — |
| 14 | `bomOnlyTitleIsNotBlank` | title | U+FEFF alone | **yes** | U+FEFF |
| 15 | `titleAt500Ascii` | title | `"a"` x 500 | yes | same |
| 16 | `titleAt501Ascii` | title | `"a"` x 501 | no | — |
| 17 | `titleAt500Astral` | title | U+1F600 x 500 | yes | same |
| 18 | `titleAt501Astral` | title | U+1F600 x 501 | no | — |
| 19 | `titleAt500PlusBomIsTooLong` | title | `"a"` x 500 + U+FEFF | **no** | — |
| 20 | `titleAt500PlusNextLineFits` | title | `"a"` x 500 + U+0085 | **yes** | `"a"` x 500 |
| 21 | `titleAt500WithAsciiPaddingFits` | title | `" "` + `"a"` x 500 + `" "` | yes | `"a"` x 500 |
| 22 | `contextNameAt100` | context | `"c"` x 100 | yes | same |
| 23 | `contextNameAt101` | context | `"c"` x 101 | no | — |
| 24 | `contextNameAt100PlusBom` | context | `"c"` x 100 + U+FEFF | **no** | — |
| 25 | `contextNameNextLineOnlyIsBlank` | context | U+0085 alone | **no** | — |
| 26 | `delegatedEmptyIsAllowed` | delegated | `""` | yes | `""` |
| 27 | `delegatedBlankBecomesEmpty` | delegated | `"   "` | yes | `""` |
| 28 | `delegatedTrailingSpaceIsStoredTrimmed` | delegated | `"Alex "` | yes | `"Alex"` |
| 29 | `delegatedAt200` | delegated | `"d"` x 200 | yes | same |
| 30 | `delegatedAt201` | delegated | `"d"` x 201 | no | — |
| 31 | `delegatedAt200PlusBom` | delegated | `"d"` x 200 + U+FEFF | **no** | — |
| 32 | `delegatedAt200PlusNextLine` | delegated | `"d"` x 200 + U+0085 | **yes** | `"d"` x 200 |
| 33 | `noteIsNotTrimmed` | note | `"  hi  "` | yes | `"  hi  "` |
| 34 | `noteAt100000` | note | `"n"` x 100 000 | yes | same |
| 35 | `noteAt100001` | note | `"n"` x 100 001 | no | — |
| 36 | `noteEmptyIsAllowed` | note | `""` | yes | `""` |

Rows 6, 7, 13, 14, 19, 20, 24, 31 and 32 are the whole milestone: every one of
them changes client behaviour, and 13, 19, 24 and 31 are the four values that
reach the wire today and stick there forever.

### 7.2 Go domain (`internal/domain/validate_test.go`) — the port's Go side

**Zero production lines change in `internal/domain`. A new or edited non-test
file under `internal/domain/` in this milestone is a signal the design drifted.**

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestGoSpaceSetIsExactlyUnicodeIsSpace` | Scan every rune from U+0000 to U+10FFFF | `unicode.IsSpace(r)` is true for exactly the 25 code points in the fixture's literal set and false for every other rune. **This is the guard that keeps the TypeScript port honest across a Go or Unicode upgrade** |
| `TestTrimSpaceStripsNextLineButNotBom` | `strings.TrimSpace` on `"abc"` + U+0085 and on `"abc"` + U+FEFF | 3 runes and **4** runes. Pins the two divergent code points as server behaviour |
| `TestTextFixtureServerAgrees` | Every row of `textFixture` | `accept` rows: the matching `Validate*` on the **`stored`** value returns nil. Non-`accept` rows: the matching `Validate*` on `raw` returns a non-nil error satisfying `errors.Is(err, ErrValidation)`. Proves exact parity, not merely the one-directional invariant |
| `TestRuneCountAgreesOnAstralScalars` | `utf8.RuneCountInString` on U+1F600 x 3 and x 500 | 3 and 500. Closes the astral half of W5 in the Go suite |
| `TestValidateItemDetailStillAllowsEmptyDelegatedTo` | `ValidateItemDetail("", 1.0)` | nil. Regression: an empty `delegated_to` must stay legal |

### 7.3 Frontend unit — the port's TypeScript side (`web/src/domain/validate.test.ts`, new)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `goSpaceSetHasExactlyTwentyFiveMembers` | `GO_SPACE` | Size 25, equal member-for-member to the literal list; **does not** contain U+FEFF, U+200B or U+180E; **does** contain U+0085 |
| `trimSpaceStripsNextLineButNotBom` | `trimSpace('abc' + U+0085)`, `trimSpace('abc' + U+FEFF)` | `'abc'` and `'abc' + U+FEFF`. The mirror of the Go case |
| `trimSpaceDivergesFromStringTrimOnExactlyTwoCodePoints` | For each of the 28 candidates, compare `trimSpace('abc' + cp)` with `('abc' + cp).trim()` | They differ for exactly U+0085 and U+FEFF, and agree for the other 26 |
| `trimSpaceTouchesOnlyTheEdges` | `trimSpace('  a' + U+00A0 + 'b  ')` | `'a' + U+00A0 + 'b'` — the interior NBSP survives |
| `countRunesCountsCodePointsNotUtf16Units` | `countRunes(U+1F600 x 3)` | 3, while `.length` is 6 |
| `textFixtureClientAgrees` | Every row of `textFixture` through the matching `check*` | `accept` rows return exactly `stored`; non-`accept` rows throw. The same table as `TestTextFixtureServerAgrees` |
| `checksReturnTheValueToStore` | `checkContextName('  home  ')`, `checkDelegatedTo('Alex ')` | `'home'`, `'Alex'` — a return value, not `void` (§3.3) |
| `ellipsizeAtTheBoundaryIsIdentity` | `ellipsize('a'.repeat(500), 500)` | Unchanged; the last scalar is **not** U+2026 |
| `ellipsizeOneOverKeepsExactlyMaxScalars` | `ellipsize('a'.repeat(501), 500)` | 500 scalars: 499 `'a'` then U+2026 |
| `ellipsizeNeverSplitsASurrogatePair` | `ellipsize(U+1F600 x 600, 500)` | 500 scalars; a `TextEncoder`/`TextDecoder` round trip is byte-identical (no lone surrogate); the last scalar is U+2026 |
| `truncateRunesHasNoEllipsis` | `truncateRunes('a'.repeat(600), 500)` | 500 `'a'`, no U+2026 — the note/outcome bound must not inject a marker into free text |
| `captureTextReturnsTheOverflow` | `captureText('title', 'a'.repeat(600), 500)` | `value` is 500 scalars ending U+2026; `overflow` is the **full 600-character** trimmed original |
| `captureTextReturnsNoOverflowWhenItFits` | `captureText('title', 'hi', 500)` | `{ value: 'hi', overflow: '' }` |
| `captureTextThrowsOnlyOnBlank` | `''`, `'   '`, and U+0085 alone | All three throw; **no other input to this function throws** |
| `boundOptionalTextDoesNotTrim` | `boundOptionalText('note', '  hi  ')` | `'  hi  '` verbatim |
| `withinRunesUsesTheCheapPathForNormalValues` | Spy on `Array.from`; call `withinRunes('short title', 500)` | Returns true and `Array.from` is **not** called |
| `errorMessagesMatchTheGoShape` | `checkContextName('c'.repeat(101))`, `checkContextName('')` | Messages contain `name must be at most 100 characters` and `name is required` |

### 7.4 Frontend unit — the write path (`web/src/db/mutate.test.ts`)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `captureTruncatesAnOverlongTitleInsteadOfThrowing` | `captureItem('a'.repeat(600))` | Resolves with an id; **one** item row; `countRunes(title)` is 500; the last scalar is U+2026 |
| `captureOverflowGoesIntoTheNote` | Same | `note` holds the **full 600-character** original; `countRunes(note)` is 600 |
| `captureAtExactlyFiveHundredIsUntouched` | `captureItem('a'.repeat(500))` | Title is the 500 `'a'`s with no U+2026; `note` is `''` |
| `captureTruncatesByScalarNotByUtf16Unit` | `captureItem(U+1F600 x 600)` | 500 scalars, no lone surrogate (`TextEncoder`/`TextDecoder` round trip identical), last scalar U+2026 |
| `captureStoresTheCanonicallyTrimmedTitle` | `captureItem('Buy milk' + U+0085)` | Stored title is `'Buy milk'` — **not** the U+0085-suffixed value JS `.trim()` would have left |
| `captureKeepsATrailingBom` | `captureItem('Buy milk' + U+FEFF)` | Stored title keeps the U+FEFF verbatim — the client must not be more aggressive than the server |
| `captureRejectsAWhitespaceOnlyTitle` | `captureItem(U+0085 alone)` and `captureItem('   ')` | Both reject; **zero** item rows, **zero** outbox entries, `meta.hlc` unchanged |
| `captureBomOnlyTitleIsAccepted` | `captureItem(U+FEFF alone)` | Resolves; one row titled U+FEFF; one outbox entry. Parity with the server, which accepts it |
| `addProjectActionTruncatesTheSameWay` | `addProjectAction(P, 'a'.repeat(600))` | Title 500 scalars ending U+2026; `note` holds the full original; `sort_key` still finite and appended after the incumbent |
| `decomposeItemChildrenTruncateTheSameWay` | `clarifyDecompose(src, [{ kind:'item', title:'a'.repeat(600) }])` | Child title 500 scalars; child `note` holds the full original; still **one** `db.transaction` call (spy) and one outbox entry per row |
| `decomposeProjectChildOverflowsIntoOutcome` | `clarifyDecompose(src, [{ kind:'project', title:'a'.repeat(600) }])` | Project title 500 scalars; project `outcome` holds the full original |
| `clarifyToProjectOverflowsTitleIntoOutcomeAndActionIntoNote` | `clarifyToProject(src, { title:'a'.repeat(600), outcome:'why', firstAction:'b'.repeat(600) })` | Project title 500 scalars; `outcome` is `'why'`, a blank line, then the full 600 `'a'`s. Action title 500 scalars; action `note` the full 600 `'b'`s. **One** transaction; the source trashed |
| `createProjectTruncatesTitleIntoOutcome` | `createProject({ title:'a'.repeat(600) })` | Title 500 scalars; `outcome` the full original |
| `overflowIntoAFieldWithContentIsSeparatedByABlankLine` | `createProject({ title:'a'.repeat(600), outcome:'ship it' })` | `outcome` starts `'ship it'`, then `'\n\n'`, then the full title |
| `overflowIsItselfBoundedAtOneHundredThousand` | `captureItem('a'.repeat(120_000))` | Title 500 scalars; `countRunes(note)` is exactly 100 000; resolves, one row |
| `setDelegatedToStoresTheTrimmedValue` | `setDelegatedTo(X, 'Alex ')` | Mirror row **and** outbox payload both carry `'Alex'`; no trailing space anywhere |
| `setDelegatedToStripsANextLineButKeepsABom` | `setDelegatedTo(X, 'Alex' + U+0085)`, then `setDelegatedTo(X, 'Alex' + U+FEFF)` | `'Alex'`, then `'Alex'` + U+FEFF |
| `setDelegatedToRejectsAValueTheServerWouldReject` | `setDelegatedTo(X, 'd'.repeat(200) + U+FEFF)` | Rejects; **zero** rows written, **zero** outbox entries; X's `updated_at` unmoved |
| `setDelegatedToAcceptsExactlyTwoHundred` | `setDelegatedTo(X, 'd'.repeat(200))` | Accepted, stored verbatim |
| `updateItemDetailStoresTheTrimmedValue` | `updateItemDetail(X, { delegatedTo: 'Alex ' })` | `'Alex'` — the second site of the §2.3 bug |
| `delegateItemStoresTheTrimmedValue` | `delegateItem(X, ' Alex ')` | Status `waiting_for` and `delegated_to === 'Alex'` in **one** transaction, one outbox entry |
| `updateItemTextRejectsAnEmptiedTitle` | Item X titled `'keep me'`; `updateItemText(X, { title: '   ' })` | Rejects; X's title and `updated_at` **unchanged**; zero new outbox entries. The §2.4 Clarify bug |
| `updateItemTextRejectsAWhitespaceOnlyTitleByTheCanonicalRule` | `updateItemText(X, { title: U+0085 alone })` | Rejects — the value JS `.trim()` would have let through |
| `updateItemTextRejectsAnOverlongTitleInsteadOfTruncating` | `updateItemText(X, { title: 'a'.repeat(501) })` | Rejects; row unchanged. Edits throw, they do not silently rewrite (§3.4) |
| `updateItemTextStoresTheTrimmedTitleAndTheVerbatimNote` | `updateItemText(X, { title: '  hi  ', note: '  body  ' })` | Title `'hi'`, note `'  body  '` (E9) |
| `updateItemTextAllowsANoteOnlyPatch` | `updateItemText(X, { note: 'n' })` | Succeeds; title untouched; the guard checks only fields present in `set` (E17) |
| `updateProjectRejectsAnOverlongTitle` | `updateProject(P, { title: 'a'.repeat(501) })` | Rejects; project unchanged |
| `updateProjectStatusOnlyPatchIsUnaffected` | `updateProject(P, { status: 'done' })` | Succeeds — no text field present, no check |
| `createContextRejectsAnOverlongName` | `createContext('c'.repeat(101))` | Rejects; zero context rows, zero outbox entries |
| `createContextRejectsANameOnlyOverlongBecauseOfABom` | `createContext('c'.repeat(100) + U+FEFF)` | Rejects — 101 by the server's count |
| `contextNameAtExactlyOneHundredIsAccepted` | `createContext('c'.repeat(100))` | Accepted, stored verbatim |
| `renameContextRejectsAnOverlongName` | `renameContext(C, 'c'.repeat(101))` | Rejects; C's name and `updated_at` unchanged |
| `renameContextStoresTheCanonicallyTrimmedName` | `renameContext(C, ' home' + U+0085)` | `'home'` |
| `writeOpRejectsANonCanonicalTitle` | `applyLocal([{ kind:'item', id, set:{ title:'  raw  ', status:'inbox' } }])` called directly | Throws from `assertStorable`; **zero** rows, **zero** outbox entries, `meta.hlc` unchanged. The §3.7 last line |
| `writeOpAssertionAbortsTheWholeTransaction` | An `applyLocal` of three ops where the **third** carries a bad title | No row from **any** of the three ops exists; outbox empty; `meta.hlc` unchanged (E13) |
| `writeOpIgnoresFieldsNotPresentInSet` | `applyLocal([{ kind:'item', id: X, set:{ status:'done' } }])` where X already stores an over-long title | Succeeds — partial-patch semantics preserved |
| `recurrenceMintEllipsizesALegacyTitle` | Seed via `db.items.add` a recurring item whose stored title is 600 scalars, then `setItemStatus(id,'done')` | Completion succeeds; the minted instance's title is 500 scalars ending U+2026; the **source row's** title is untouched (E2, E16) |
| `recurrenceMintIsIdentityForAValidTitle` | Normal recurring item | Minted title byte-identical to the source's |
| `everyMutationGoesThroughWriteOp` | **Existing test, must still pass unchanged** | `clock.now()` x1, `key: 'hlc'` x2, `upsertOutboxEntry(` x1, `ensureClock(` x2. `assertStorable` adds no HLC, outbox or transaction site |
| `everyDateMutationGoesThroughWriteOp` | **Existing test, must still pass unchanged** | The same three counts |
| `genericMutateIsNotReachableFromTheUi` | Source scan of every file under `web/src/ui/` | None imports the bare `mutate` export from `../db/mutate` (§3.8) |
| `applyRemoteIsNotValidated` | Source scan of `web/src/db/applyRemote.ts` | Imports nothing from `../domain/validate` and calls no `check*` (E14) |

### 7.5 Frontend unit — the share path (`web/src/routes.test.ts`)

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestShareTitleTruncatedTo500Runes` | **Existing test**, 1200 `'a'`s | Still exactly 500 scalars; the note still contains the full text. Assertions unchanged |
| `TestShareTitleCountsRunesNotBytes` | **Existing test, one assertion updated**, 600 astral scalars | 500 scalars, no lone surrogate — but the last scalar is now U+2026, **not** U+1F600. §3.5's intentional change; do not delete the case |
| `TestShareNoteTruncatedTo100kRunes` | **Existing test, assertion tightened**, 120 000 `'b'`s | `countRunes(f.note)` is **exactly** 100 000 (was `toBeLessThanOrEqual`) |
| `shareRejectsATitleBlankByTheCanonicalRule` | `sharedItemFields({ title: U+0085 alone, text:'', url:'' })` | Returns `null` — nothing is written (E11) |
| `shareStillWritesWhenOnlyAUrlIsPresent` | url only, no title, no text | Non-null; the URL appears in both title and note. Regression against over-applying the blank rule |
| `shareUsesTheSharedTruncateImplementation` | Source scan of `routes.ts` | No local `truncateScalars`; zero occurrences of `Array.from`; it imports from `./domain/validate` |
| `shareTitleCollapseStillRuns` | `sharedItemFields({ text:'line one\nline two' })` | `'line one line two'` — E12, `collapseWhitespace` survives the refactor |

### 7.6 Go API — the server-side pins (`internal/api/sync_convergence_test.go`)

Test-only. These prove the premise of the milestone: what the server actually
does with the values the client sends today.

Harness addition: `fakeClient` records the last push's rejections —
`func (c *fakeClient) rejectionFor(kind, id string) string`, returning the reason
or `""`. `Push` already parses them; it just discards them.

| Name | Scenario / starting state | Expected |
| --- | --- | --- |
| `TestSyncAcceptsATitleAtTheBoundary` | Client pushes an item titled 500 `'a'`s | `applied`; the feed returns it; outbox empty |
| `TestSyncAcceptsFiveHundredAstralScalars` | Item titled U+1F600 x 500 | `applied` — closes the astral half of W5 end to end |
| `TestSyncRejectsAnOverlongTitleAsInvalid` | Item titled 501 `'a'`s | `invalid`; the outbox **still holds the entry** after `Push`; a second `Push` rejects it identically. The permanent-retry failure mode, pinned |
| `TestSyncRejectsABomPaddedTitleAtFiveHundred` | Item titled 500 `'a'`s + U+FEFF | `invalid`. Proves the server does **not** strip U+FEFF — the premise of §2.2 |
| `TestSyncAcceptsANextLinePaddedTitleAtFiveHundred` | Item titled 500 `'a'`s + U+0085 | `applied`. Proves the server **does** strip U+0085, so the client accepting it is correct |
| `TestSyncRejectsANextLineOnlyTitleAsInvalid` | Item titled U+0085 alone | `invalid` — the required-check divergence, end to end |
| `TestSyncAcceptsABomOnlyTitle` | Item titled U+FEFF alone | `applied`. The client must not be stricter than this |
| `TestSyncRejectsAnOverlongDelegatedTo` | Item with `delegated_to` of 200 `'d'`s + U+FEFF, then the same with 200 `'d'`s alone | `invalid`, then `applied` |
| `TestSyncRejectsAnOverlongContextName` | Context named 100 `'c'`s + U+FEFF, then 100 `'c'`s alone | `invalid`, then `applied` |
| `TestSyncRejectsATombstoneForAnInvalidRow` | A pushes an item titled 501 `'a'`s (rejected `invalid`), then deletes it and pushes again. B syncs | The tombstone is **also** `invalid`; A's outbox still holds it; B's mirror has **no** row for that id — neither live nor tombstoned. **The lost-tombstone case for this milestone** (E1) |
| `TestRepairingTheTitleUnblocksTheTombstone` | Continue from that state: A edits the title to `'ok'` and pushes, then deletes and pushes. B syncs | Both pushes `applied`; A's outbox empties; B's mirror holds the row **tombstoned**. Pins the documented recovery |
| `TestConvergeTwoDevicesEditTheSameTitleWithDifferentWhitespace` | X synced on both. Offline: A writes the canonicalised `'Report'` at the later HLC; B writes `'Report'` + U+FEFF at the earlier HLC. Both sync | Both mirrors byte-identical with title `'Report'`; both outboxes empty; no other row re-stamped. **Mandatory sync-convergence case** — canonicalisation must not disturb LWW |

### 7.7 Frontend component — the error surfaces

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `clarifyEditShowsAnErrorAndKeepsTheEditorOpen` | `ui/clarify/Clarify.test.tsx` | Open Edit, clear the title, press Save | A `role="alert"` appears; the editor is still on screen; the input still holds what the user typed; the mirror row's title is **unchanged** |
| `clarifyEditSavesAValidTitleAndCloses` | same | Edit to `'new title'`, Save | No alert; the editor closes; mirror title `'new title'`. Regression against over-throwing |
| `contextManagerShowsAnErrorAndKeepsTheTypedName` | `ui/more/ContextManager.test.tsx` | Type 101 characters, press Add | A `role="alert"` appears; the input **still holds the 101 characters** (the `setName('')` move); zero context rows |
| `contextManagerRenameShowsAnErrorAndDoesNotWrite` | same | Rename an existing context to 101 characters and blur | Alert shown; the context's name and `updated_at` unchanged |
| `contextManagerCreatesAValidNameAndClearsTheField` | same | Type `'@errands'`, Add | Row created; field cleared; no alert. Regression |
| `projectDetailTitleBlurShowsAnErrorNotAnUnhandledRejection` | `ui/project/ProjectDetail.test.tsx` | Set the title input to 501 characters and blur | A `role="alert"` appears; the project row is unchanged; the test fails on any unhandled rejection |
| `organizePanelCreateContextShowsAnError` | `ui/clarify/Clarify.test.tsx` | Type a 101-character context in the type-ahead and create it | Alert shown; no context row; the existing selection unchanged |
| `captureAcceptsAnOverlongPasteWithoutAnError` | `web/src/App.test.tsx`, beside the other capture cases | Paste 600 characters into Capture, submit | The field clears; **no alert**; exactly one item row whose title is 500 scalars and whose note holds the full paste. The capture path never throws (§3.4) |

### 7.8 Regressions that must keep passing, unchanged

`everyMutationGoesThroughWriteOp`, `everyDateMutationGoesThroughWriteOp`,
`screensAreLazyLoaded`, `recurrenceNotOnTheCapturePath`,
`captureFirstCommitIsUnchanged`, `statusBadgeIsNotOnTheCapturePath`,
`syncStatusRendersExactlyOncePerScreen`, the whole M8 undo suite (`undoDelete`,
`undoComplete`, `undoClarify`), the M7 delegate/park suite, all five existing
port-pair fixtures, `TestTransitionMatrixUnchanged` and
`TestDatesPackageDoesNotImportTime`.

Plus one new budget assertion, in `web/src/App.test.tsx` beside the other
capture-path scans:

| Name | Scenario | Expected |
| --- | --- | --- |
| `validateIsSmallEnoughForTheCapturePath` | Source scan of `web/src/domain/validate.ts` | Fewer than 150 non-blank lines; **zero** `import` statements; no `Intl.`, no `normalize(`, no `RegExp`; the space set is built once at module scope, not per call |

### 7.9 Manual / not automated

- `make verify HOST=<origin>` — V1-V12 unchanged; no new curl check, because no
  endpoint changed.
- **M-7 capture latency** on the phone, unchanged: the entry chunk grew by one
  small pure module, and the capture path materialises no array for a typed
  title.
- One-off, by hand, once: paste a 600-character paragraph into the capture field
  on the phone; confirm the item appears immediately, the title is elided with a
  trailing ellipsis, the note holds the full paragraph, and the pending count
  returns to **zero** after the next sync.

---

## 8. Docs and build chores

DOX closeout (the architect runs it once `make test` is green):

- **`web/DOX.md`** — strike the astral half of W5; replace it with the
  two-code-point trim divergence and the one-directional invariant; add the sixth
  row to the port table; separate the per-row `invalid` stall from the
  whole-batch `sort_key` wedge, which the doc currently conflates; record the
  capture-truncates / edits-throw / blank-always-throws rule, the overflow
  targets, and `assertStorable` as `writeOp`'s last line.
- **`internal/domain/DOX.md`** — rewrite the validation paragraph: astral
  agreement is proven, the real divergence is the trim, the TypeScript port is
  `web/src/domain/validate.ts`; change "Five files here are ported" to six in
  both the Verification section and the Feature Map's Validation entry; delete
  the "Known untested boundary" sentence.
- **`web/src/ui/DOX.md`** — a `mutate.ts` call that can throw must be awaited
  inside a `try`/`catch` and surfaced in a `role="alert"`; a `void`-ed mutation
  that can throw is a bug.
- **root `DOX.md`** — five pairs becomes six in the "GTD domain model" feature
  entry and in the M5 status paragraph; a new M9 status paragraph.
- **`internal/store/DOX.md` / `internal/api/DOX.md`** — check only. If either
  implies tombstones bypass validation, correct it; otherwise leave unchanged and
  report that.

Build chores: `make build-web`, then `git add web/dist`. `VERSION` becomes
**1.3.0** — new client-side behaviour (truncation and new throws where there
were none).

---

## 9. What the implementer must not do

- Do not touch any non-test file under `internal/domain/`, `internal/store/` or
  `internal/api/`. If a Go production file needs to change, the design is wrong —
  stop and say so.
- Do not add a migration, a `db.version()` bump, a `queries.ts` line, an index or
  an endpoint.
- Do not make the capture path throw on length, and do not make it `await`
  anything it does not await today.
- Do not add `Intl.Segmenter`, `String.prototype.normalize`, or a regex for the
  whitespace set, and do not build the set at call time.
- Do not put a literal invisible character (U+0085, U+00A0, U+2028, U+FEFF and
  the rest) in any source or test file. Escapes only (E19).
- Do not change the `invalid` branch of `web/src/sync/loop.ts` (§3.9).
- Do not add a repair sweep, a startup scan or a migration over existing mirror
  rows (E16).
- Do not delete `TestShareTitleCountsRunesNotBytes`; update its one assertion.

---

## 10. Explicitly cut (not deferred by accident)

- **Changing the server's trim to match ECMAScript.** It would re-validate every
  stored row against a new rule, means hand-rolling a trim in Go, and buys
  nothing (§3.1).
- **Exempting tombstones from server-side validation.** M8's un-tombstoning
  would then resurrect a row the server rejects on the next push. The rot moves,
  it does not go away (§1).
- **Unicode normalisation (NFC/NFD).** Adding it on one side *is* this bug
  (§3.10).
- **A `blocked` outbox state and an outbox-health surface.** The right eventual
  answer to a stuck `invalid` row, and its own milestone (§3.9).
- **A repair sweep over existing rows.** No known instance, and a sweep that
  rewrites rows at fresh HLCs is more dangerous than the bug. The recovery is
  edit-then-delete, pinned by `TestRepairingTheTitleUnblocksTheTombstone`.
- **Validating the generic `mutate()` entry point.** Pinned by a source scan
  instead (§3.8).
- **Client-side enforcement of `ValidateItemDates`' "rrule requires series_id and
  occurrence_date".** `setRecurrence` always writes all three, so the rule is
  unreachable from the client. Recorded, not built.
- **A toast, banner or undo affordance for truncation.** The ellipsis plus the
  overflow note is the signal; a banner would put state on the capture path
  (§3.5).

---

## 11. Amendment A1 — the table CHECK is a third stall mechanism

Written after implementation, against a green gate with one failing Go case
(`TestSyncAcceptsANextLinePaddedTitleAtFiveHundred`). Sections 1-10 stand as
approved; this section amends them on exactly the points named below. E19
applies here too: every exotic code point is named `U+XXXX` and must be written
as an escape in code, never pasted.

### 11.1 Ruling

**In scope for M9, and it costs the client-only property.** The fix is about 20
production lines in `internal/store/sync_apply.go`. Section 9's "do not touch a
Go production file" is amended for this one function; `internal/domain` still
gains **zero** production lines, and the milestone stays free of a migration, a
wire change, a `db.version()` bump, a `queries.ts` line and an endpoint.

It is in scope because it is not a new feature — it is a defect against a
contract this repo already wrote down. `internal/store/sync_apply.go`, in the
doc comment above `validateChange`:

> returns a non-empty detail string when the row's values are not storable —
> **independent of the table CHECK constraints, which must never be the thing
> that catches a bad row.**

`internal/store/DOX.md` repeats it ("a CHECK constraint must never be what
catches these"). `validateChange` is documented to be a **superset** of the
table CHECKs. It is not one. And M9 is the milestone whose entire subject is
"the outbox must be able to drain": shipping it while a plain trailing ASCII
space can wedge the outbox would make section 3.9's "`invalid` is impossible by
construction" false in the loudest possible way.

### 11.2 The mechanism — section 1's enumeration was incomplete

Section 1 names two stall mechanisms. There are **three**:

| # | Mechanism | Blast radius | What the client sees |
| --- | --- | --- | --- |
| 1 | Per-row `invalid` from `validateChange` | that one outbox entry, forever | `rejected: invalid`, HTTP 200 |
| 2 | Whole-batch **400** — a non-finite `sort_key` cannot be JSON-encoded, so the request body itself is malformed | the whole push, forever | generic retry with backoff |
| 3 | Whole-batch **500** — a real SQLite constraint failure inside `Apply`'s single transaction | the whole push **and every other row in it**, forever | generic retry with backoff |

Mechanism 3 is the worst of the three and the only one reachable with plain
ASCII. `Apply` runs one transaction for the whole batch and `internal/api/sync.go`
maps its error to 500, so **no** row in that batch lands — the rows that were
fine are rolled back along with the bad one, and the loop re-sends the identical
batch forever. This is not "one stuck row"; it is a dead outbox.

Its general form is *any* real constraint failure inside `Apply`. Today that
means the three `length(...) BETWEEN` CHECKs and the two partial unique indexes.
The unique indexes are covered by the collision resolvers. The CHECKs were
covered by nothing.

**The two triggers:**

- **Trailing whitespace at the bound.** SQLite's `length()` counts the
  **untrimmed** value; `checkRequiredText` trims first. A title of 500 scalars
  plus any trailing character in Go's space set — `U+0085`, or a plain
  `U+0020` — is 500 to the validator and 501 to the CHECK. Reachable today:
  pre-M9 `updateItemText` does no trim at all, so editing a title to 500
  characters with a trailing space in Clarify's edit panel is enough.
- **An embedded NUL.** SQLite's `length(X)` returns "the number of characters in
  X **prior to the first NUL character**". A title of a single `U+0000` is one
  rune and non-blank to `strings.TrimSpace` (NUL is not `unicode.IsSpace`), so
  `validateChange` passes it — and `length()` is 0, so `BETWEEN 1 AND 500`
  fails. **This trigger survives M9's client fix as designed**: `GO_SPACE` does
  not contain `U+0000`, so `trimSpace` keeps it, `isBlank` is false, and the
  post-M9 client would happily create and push it. Section 11.5 closes it.

Both triggers apply identically to `projects.title` (500) and `contexts.name`
(100).

### 11.3 The fix: `validateChange` bounds the value **as stored**

Chosen over the two alternatives; both of those lose outright.

- **Trim `title`/`name` on the sync store path** (matching REST). Rejected. The
  sync path stores a client row **verbatim** on purpose: per-entity LWW compares
  HLCs, but the *value* every device converges on must be the value that was
  pushed. Trimming server-side means the pusher's mirror and the server's row
  differ byte-for-byte at the same `updated_at` until that device happens to
  pull again, while every other device sees the trimmed form immediately — a
  silent, invisible-character-only divergence with no rejection anywhere to
  point at it. It also puts `applyRemote` (E14: a server row is authoritative
  and is never re-validated) in the position of writing back over a row the user
  just typed. And it closes neither the NUL trigger nor the general class.
- **Relax the CHECK via a migration.** Rejected twice over. SQLite cannot
  `ALTER` a CHECK, so this means the table-rebuild recipe on `items` — which
  `internal/store/DOX.md` forbids in terms ("Never rebuild a synced table in a
  migration": with `foreign_keys=ON`, `DROP TABLE items` cascade-**deletes**
  every `item_contexts` row, hard, no tombstones, invisible to every other
  device forever). And `length(trim(title))` would not even be a fix: SQLite's
  one-argument `trim()` strips `U+0020` **only** — not `U+0085`, not `U+00A0`,
  not `U+3000` — so it would introduce a third whitespace definition, in the one
  place no Go or TypeScript test can see it.
- **Bound the untrimmed length in `validateChange`.** Chosen. It restores the
  documented invariant instead of weakening it, needs no migration, mutates no
  user data, changes no wire format, and is the only one of the three that
  closes the NUL trigger and the general class.

**The tradeoff, plainly:** this does not make the offending row succeed. It
converts a whole-batch **500** into the per-row **`invalid`** the protocol
already documents — mechanism 3 collapses into mechanism 1. A pre-M9 row with a
padded 500-scalar title is still permanently stuck, with the same recovery as E1
(edit the title, then delete). What changes is that the other rows in the outbox
now drain past it. That is the right trade: M9's job is to stop the client from
*creating* such a row (section 3.1); the server's job is to fail it in a way
that is contained and legible.

**Signatures** — `internal/store/sync_apply.go`, unexported, package `store`:

```go
// sqliteTextLen mirrors SQLite's length(X) for a TEXT value: the number of
// characters before the first NUL. This is not a domain rule -- it is the exact
// arithmetic of the CHECK constraints in migrations/00002_domain.sql, and it
// lives here, next to the SQL, for that reason.
func sqliteTextLen(s string) int

// storableText returns a non-empty detail when v would violate the
// `length(col) BETWEEN 1 AND max` CHECK on a required text column.
func storableText(field, v string, max int) string
```

Wired into `validateChange`, each call placed **immediately after** the
corresponding domain validator so the domain's message still wins for ordinary
failures:

| kind | call |
| --- | --- |
| `KindItem` | `storableText("title", c.Item.Title, 500)` |
| `KindProject` | `storableText("title", c.Project.Title, 500)` |
| `KindContext` | `storableText("name", c.Context.Name, 100)` |

Detail strings: `title is not storable: 501 characters as stored (max 500)` and
`title is not storable: 0 characters as stored (min 1)`. The rejection reason
stays `invalid` — no new wire value.

Four properties the implementer must preserve:

- **Tombstones are checked too.** `storableText` sits inside `validateChange`,
  which already runs before `deleted_at` is looked at. That is correct and
  deliberate: the `INSERT`/`UPDATE` writes the `title` column for a tombstone as
  well, so an exempted tombstone is the same 500. E1 and section 10's "do not
  exempt tombstones from validation" are unchanged.
- **The bound is on the raw value, never on a trimmed copy.** `storableText`
  must not call `TrimSpace`. Its whole job is to see exactly what SQLite sees.
- **`internal/domain` gains nothing.** A SQLite `length()` rule in the DB-free
  package would be a category error; `internal/domain` may not learn what a
  CHECK constraint is.
- **No third copy of the bounds.** Use the two call sites above; do not add new
  500/100 constants to `store`.

### 11.4 The rest of the schema, audited

| Constraint | Go gate | Verdict |
| --- | --- | --- |
| `items.title` / `projects.title` `length BETWEEN 1 AND 500` | `checkRequiredText` (trims first) | **Defective — this is the bug.** Fixed by 11.3 |
| `contexts.name` `length BETWEEN 1 AND 100` | `checkRequiredText` | **Same defect.** Fixed by 11.3 |
| `items.status IN (7 values)` | `Status.Valid()` | **Agree today**, member for member. Untested — pinned by `TestStatusCheckMatchesDomainValid` (11.6) |
| `projects.status IN (4 values)` | `ProjectStatus.Valid()` | **Agree today**, member for member. Same pin |
| `item_contexts` | — | **No CHECK.** Non-empty `item_id`/`context_id` is checked, FKs go through `checkParents`, and the partial unique pair index is handled by the collision resolver. Nothing to do |
| `account.id CHECK (id = 1)` | — | Server-local table, not synced, unreachable from `Apply`. Out of scope |
| `sort_key REAL NOT NULL` | `ValidateItemDetail` | Correct. The non-finite case is mechanism 2, not 3 |
| `note` / `outcome` / `delegated_to` | `checkOptionalText` / `ValidateItemDetail` | **No CHECK, by design.** No untrimmed/trimmed gap can exist because neither side trims (E9). Nothing to do — and do **not** add a CHECK to these |
| M5 date columns (`00004`) | `ValidateItemDates` | **No CHECK, by design.** Correct as is |

One case is deliberately left open: the **REST** path can still 500 on a
NUL-only title (`internal/api/items.go` trims, and trimming does not remove a
NUL). It costs one request, wedges nothing, and is unreachable from the PWA,
which never uses REST. Not worth three handler edits in this milestone. If it is
ever wanted, lift `storableText` rather than writing a second copy.

### 11.5 Client amendment: NUL is not text

Section 11.2's second trigger survives the client as built, so
`web/src/domain/validate.ts` gains one step. This amends sections 4 and 3.4.

```ts
export function stripNul(s: string): string   // removes every U+0000
```

Applied at the **head** of the canonical pipeline for **required** text only —
`requireText`, `checkContextName`, `captureText`, i.e. exactly the three columns
that carry a CHECK. It runs **before** `trimSpace`, so a `U+0000` surrounded by
spaces canonicalises to the empty string and is blank by the canonical rule.

- **Not** applied to `boundOptionalText` (`note`, `outcome`): those columns carry
  no CHECK, and E9's "never trimmed, bound only" stands.
- **Capture strips, it does not throw** (section 3.4 is unchanged): a NUL is an
  invisible control byte, so removing it loses no thought, and the capture path
  may not throw on anything but a blank value.
- Fast path: when `indexOf` reports no `U+0000`, return the input unchanged. No
  allocation for a normal title, so section 5.1's capture-latency budget is
  unaffected. The section 7.8 budget assertion (fewer than 150 non-blank lines)
  has room — the file is 124 today.
- Written with `indexOf` plus `split`/`join`, **not** a regex: section 7.8's
  budget assertion forbids `RegExp` in this file.
- This is the same class of move as `trimSpace`: the client *cleans* a value
  into one the server will store, which is the safe direction of section 3.1's
  one-directional invariant.

Root-DOX resonance, worth naming: a stray NUL byte in `web/src/sync/loop.ts` is
the exact incident `.gitattributes` exists to contain. E19 bans literal
invisible characters in *source*; this bans them in *data*, on the one path
where SQLite chokes on them.

### 11.6 Test-case changes

#### The failing case: retargeted, not dropped

`TestSyncAcceptsANextLinePaddedTitleAtFiveHundred` (section 7.6) asserted
`applied` on the premise that the server strips `U+0085` in the required check.
That premise is still true *below* the bound and now false *at* it, because the
storable check bites first. **Replace the one case with two**, so neither half
of the premise goes unpinned:

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestSyncRejectsANextLinePaddedTitleAtFiveHundredAsInvalid` | Item titled 500 `'a'` + `U+0085` | HTTP **200**; `rejectionFor("item","X") == "invalid"`; **not** a 500; the outbox still holds the entry. Replaces the old case at the bound |
| `TestSyncAcceptsANextLinePaddedTitleBelowTheBoundary` | Item titled `"Buy milk"` + `U+0085` | `applied`; and the row the feed returns carries the title **byte-identical to what was pushed**, `U+0085` included. Keeps the original intent — the server's required/length check does strip `U+0085`, so the client accepting it is correct — and additionally pins that the server does **not** silently trim on store, which is 11.3's rejected option |

The implementer's observation is accepted as far as it goes:
`TestSyncRejectsANextLineOnlyTitleAsInvalid` does cover the *required*-check
half. It does not cover the *length*-check half, and it does not cover the
no-silent-mutation property. That is why the case is retargeted rather than
deleted.

#### New — `internal/api/sync_convergence_test.go` (section 7.6)

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestSyncRejectsAPlainTrailingSpaceTitleAtFiveHundred` | Item titled 500 `'a'` + `U+0020` (a plain ASCII space) | HTTP **200**, `invalid`. **Mandatory case**: the trigger reachable with no exotic Unicode at all, and the one that returned 500 before the fix |
| `TestAnUnstorableRowDoesNotWedgeTheWholeBatch` | **One** push carrying three items: A (`"one"`), B (500 `'a'` + `U+0020`), C (`"three"`) | HTTP 200. A and C are `applied` and appear in a second client's feed; only B is `invalid`; A's outbox holds **exactly one** entry (B) afterwards. This is the whole point of the fix — mechanism 3 collapsing into mechanism 1 |
| `TestSyncRejectsANulOnlyTitleAsInvalid` | Item titled `U+0000` alone | HTTP 200, `invalid`. Before the fix this is a 500: `length()` sees 0, `TrimSpace` does not |
| `TestSyncRejectsATitleWhoseNulHidesItsLength` | Item titled `"a"` + `U+0000` + 600 `'b'` | HTTP 200, `invalid`. The two gates compose: `length()` sees 1 and would allow it, the domain rune count sees 602 and refuses. Neither gate alone is sufficient |
| `TestSyncAcceptsATitleAtTheBoundary` | **Existing case, must still pass unchanged** | 500 `'a'` is still `applied`. The fix must not move the accepted bound down |

#### New — `internal/store` (`sync_apply_test.go`)

| Name | Scenario | Expected |
| --- | --- | --- |
| `TestNoRowThatValidateChangePassesCanFailATableCheck` | Table-driven over the boundary shapes: 499 / 500 / 501 scalars raw; 500 plus each of `U+0020`, `U+0085`, `U+00A0`, `U+3000`, `U+FEFF`; a lone `U+0000`; a NUL-hidden 602; and the same shapes for `projects.title` at 500 and `contexts.name` at 100 | For every row, `Apply` returns a **nil error** (never a constraint failure), and the row comes back either `applied` or rejected `invalid`. **This is the durable guard**: it states the `internal/store/DOX.md` invariant as an executable property, so a future CHECK or a future validator change cannot silently re-open mechanism 3 |
| `TestStatusCheckMatchesDomainValid` | Read the `items.status` and `projects.status` CHECK expressions out of `sqlite_master` on a migrated temp DB and extract the quoted literals | The item set is exactly the 7 values for which `domain.Status.Valid()` is true; the project set exactly the 4 for which `ProjectStatus.Valid()` is true. Closes the second half of 11.4's audit durably |
| `TestSqliteTextLenMatchesSqliteLength` | `"abc"`, `""`, `U+1F600` x 3, `"a"` + `U+0000` + `"bcd"`, `U+0000` alone, `"a"` + `U+00A0` | `sqliteTextLen(s)` equals `SELECT length(?)` against a real temp SQLite database for every case. The helper must be checked against the engine, not against an assumption about it |

#### Amended — the section 7.1 fixture and section 7.2

Four rows are **added** to `textFixture` (both transcriptions), and the table
gains a fifth column, `refusedBy` (`domain` / `storage` / `-`), because the
server now has two gates and the fixture must say which one refuses a row:

| # | name | field | raw | accept | stored | refusedBy |
| --- | --- | --- | --- | --- | --- | --- |
| 37 | `titleWithALeadingNulIsStripped` | title | `U+0000` + `"Buy milk"` | yes | `"Buy milk"` | `-` |
| 38 | `nulOnlyTitleIsBlank` | title | `U+0000` alone | **no** | — | **`storage`** |
| 39 | `titleAt500PlusNulFits` | title | `"a"` x 500 + `U+0000` | yes | `"a"` x 500 | `-` |
| 40 | `contextNameWithAnInteriorNulIsStripped` | context | `"ho"` + `U+0000` + `"me"` | yes | `"home"` | `-` |

All 36 existing rows carry `refusedBy: domain` (the non-accept rows) or `-`, and
**no existing row's `accept` or `stored` value changes**. In particular row 20
`titleAt500PlusNextLineFits` stays `accept: yes, stored: 500 'a'`, because the
fixture's accept assertion is about the **canonical** value, which is storable.
The client-side test (`textFixtureClientAgrees`) ignores the new column: a
non-accept row throws either way.

`TestTextFixtureServerAgrees` (section 7.2) is amended in one branch:

- `accept` rows — unchanged: the matching `Validate*` on **`stored`** returns nil.
- `refusedBy == "domain"` — unchanged: `Validate*` on `raw` returns a non-nil
  error satisfying `errors.Is(err, ErrValidation)`.
- `refusedBy == "storage"` — **new branch**: assert `Validate*` on `raw` returns
  **nil**, with a failure message naming the storage gate and the case that pins
  the row (`TestSyncRejectsANulOnlyTitleAsInvalid`). Asserting the nil is the
  point: it documents the gap between the two gates instead of hiding it.

#### New — frontend (sections 7.3 and 7.4)

| Name | File | Scenario | Expected |
| --- | --- | --- | --- |
| `stripNulRemovesEveryNulAndNothingElse` | `domain/validate.test.ts` | `stripNul("a" + U+0000 + "b" + U+0000)`, `stripNul("ab")`, `stripNul("a" + U+00A0)` | `"ab"`; the other two returned **unchanged and identity-equal** to the input (the fast path allocated nothing) |
| `trimSpaceDoesNotStripNul` | same | `trimSpace(U+0000)` | `U+0000` — NUL is not in `GO_SPACE`, so the strip must be its own step and must not be smuggled into the trim |
| `requireTextStripsNulBeforeTrimming` | same | `requireText('title', "  " + U+0000 + " Buy milk  ", 500)` | `"Buy milk"` — order matters: strip, then trim |
| `captureTextThrowsOnlyOnBlank` | same | **Existing case, one input added**: `''`, `'   '`, `U+0085` alone, and **`U+0000` alone** | All four throw; no input that canonicalises to a non-empty value throws |
| `captureStripsANulFromTheTitle` | `db/mutate.test.ts` | `captureItem("Buy" + U+0000 + " milk")` | Resolves; stored title is `"Buy milk"`; exactly one item row and one outbox entry; **no throw** — the capture path still never throws on non-blank input |
| `updateItemTextRejectsANulOnlyTitle` | same | `updateItemText(X, { title: U+0000 })` | Rejects; X's title and `updated_at` unchanged; zero new outbox entries |
| `validateIsSmallEnoughForTheCapturePath` | `App.test.tsx` | **Existing section 7.8 budget scan, must still pass** | Fewer than 150 non-blank lines, zero `import` statements, no `Intl.`, no `normalize(`, no `RegExp` |

### 11.7 DOX delta (adds to section 8)

- **`internal/store/DOX.md`** — was "check only"; it now **changes**. Under
  "Sync engine", record that `validateChange` bounds required text **as stored**
  (SQLite `length()` semantics: untrimmed, NUL-truncated) in addition to the
  trimmed domain check, and that this is what makes the existing "a CHECK
  constraint must never be what catches a bad row" claim true rather than
  aspirational. Add `sqliteTextLen` / `storableText` to the `sync_apply.go`
  ownership bullet.
- **`web/DOX.md`** — section 8 already calls for separating the per-row
  `invalid` stall from the whole-batch wedge. Amend that: there are **three**
  mechanisms (11.2's table), and the whole-batch one is a 500 from a constraint
  failure as well as a 400 from a malformed body. Record `stripNul` as the head
  of the canonical pipeline for required text.
- **`internal/domain/DOX.md`** — add one sentence: `checkRequiredText` trims
  before counting, so it is **not** by itself sufficient to satisfy the storage
  CHECK; the storage-shape gate lives in `../store`, deliberately, so this
  package stays free of SQL facts.
- **`internal/api/DOX.md`** — still check-only, plus record 11.4's one open REST
  NUL case if that doc enumerates REST validation behaviour.
- **root `DOX.md`** — the M9 status paragraph must **not** say "client-only". It
  says: client-side validation parity plus one server-side fix — the sync gate
  now bounds required text as SQLite stores it, closing the last path by which a
  single bad row could roll back an entire push.

### 11.8 Scope flag

**This takes M9 past the client-only scope the user approved.** The approved
plan (section 9) said that a needed Go production change means the design is
wrong; the design was wrong on this one bounded point, and the implementer was
right to stop rather than weaken the assertion. The change is about 20 lines in
one function in `internal/store/sync_apply.go`, plus the NUL step in
`web/src/domain/validate.ts`. Still zero production lines in `internal/domain`,
zero migrations, zero wire-format changes, zero new endpoints.

The alternative, if the user prefers to hold the line: leave the server as it
is, retarget the failing case to assert the **500** as a known defect, and carry
mechanism 3 into M10. Not recommended — it ships the milestone whose subject is
"the outbox must drain" with a live, ASCII-reachable way to stop it draining, on
installs that already exist and will not pick up the new service worker.
