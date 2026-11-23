// The sixth Go<->TypeScript port pair: the TypeScript side of
// internal/domain/validate.go. Pure — no imports, no Dexie, no React, no Date,
// no fetch, no grapheme segmenter, no Unicode normalisation, no regular
// expression. A grapheme-aware count would re-introduce the client/server
// divergence this milestone exists to remove: the server counts Unicode
// scalars, and so must we.
//
// The invariant every check upholds: the client must never accept what the
// server will reject. The reverse (client stricter than server) is at worst a
// spurious UI error, never a stuck row and never a lost tombstone.

// Bounds — must equal the consts in internal/domain/validate.go.
export const MAX_TITLE_LEN = 500
export const MAX_TEXT_LEN = 100_000
export const MAX_CONTEXT_LEN = 100
export const MAX_DELEGATED_LEN = 200

// The exact code-point set of Go's unicode.IsSpace, as numeric code points —
// never a regex, never a literal whitespace character in the source. 25 members:
// U+0009..U+000D, U+0020, U+0085 (NEL), U+00A0 (NBSP), U+1680, U+2000..U+200A,
// U+2028, U+2029, U+202F, U+205F, U+3000. U+FEFF is deliberately NOT here (it is
// not White_Space in Unicode); U+0085 deliberately IS (ECMAScript's trim() omits
// it). Those two disagreements are the whole milestone. Built once, at module
// scope, never per call.
export const GO_SPACE: ReadonlySet<number> = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029,
  0x202f, 0x205f, 0x3000,
])

const ELLIPSIS = '\u2026'

// trimSpace is Go's strings.TrimSpace: an edge walk over GO_SPACE that never
// allocates for a value with no leading or trailing space. Every whitespace code
// point is in the BMP, so a UTF-16 unit walk is exact.
export function trimSpace(s: string): string {
  let start = 0
  let end = s.length
  while (start < end && GO_SPACE.has(s.charCodeAt(start))) start++
  while (end > start && GO_SPACE.has(s.charCodeAt(end - 1))) end--
  return start === 0 && end === s.length ? s : s.slice(start, end)
}

export function isBlank(s: string): boolean {
  return trimSpace(s) === ''
}

// stripNul removes every U+0000. SQLite's length() truncates at the first NUL,
// so a NUL in a CHECK-bounded required-text column reports a wrong length and
// fails the constraint even for an otherwise-valid value — a whole-batch 500.
// Required text only (title / name); note and outcome carry no CHECK (E9).
// indexOf + split/join, never a regex. Fast path allocates nothing.
export function stripNul(s: string): string {
  return s.indexOf('\u0000') === -1 ? s : s.split('\u0000').join('')
}

// countRunes counts Unicode scalar values, matching Go's
// utf8.RuneCountInString. Array.from iterates a string by code point.
export function countRunes(s: string): number {
  return Array.from(s).length
}

// withinRunes is countRunes(s) <= max with a conclusive cheap path: a string's
// UTF-16 length is always >= its scalar count, so s.length <= max settles every
// normal value without materialising an array.
export function withinRunes(s: string, max: number): boolean {
  return s.length <= max || countRunes(s) <= max
}

// truncateRunes is a hard cut to `max` scalars with no marker — the note/outcome
// bound must not inject an ellipsis into free text.
export function truncateRunes(s: string, max: number): string {
  if (s.length <= max) return s
  const arr = Array.from(s)
  return arr.length <= max ? s : arr.slice(0, max).join('')
}

// ellipsize keeps the first (max - 1) scalars and appends U+2026, for a total of
// exactly `max`. Identity for a value already within `max`; U+2026 is one BMP
// scalar so it cannot interact with the s.length fast path.
export function ellipsize(s: string, max: number): string {
  if (withinRunes(s, max)) return s
  return truncateRunes(s, max - 1) + ELLIPSIS
}

function tooLong(field: string, max: number): Error {
  return new Error(`${field} must be at most ${max} characters`)
}

// requireText mirrors validate.go's checkRequiredText: trim, reject blank,
// reject over `max` scalars. Returns the trimmed value to store.
export function requireText(field: string, v: string, max: number): string {
  const t = trimSpace(stripNul(v))
  if (t === '') throw new Error(`${field} is required`)
  if (!withinRunes(t, max)) throw tooLong(field, max)
  return t
}

// boundOptionalText mirrors validate.go's checkOptionalText: a pure length bound
// at MAX_TEXT_LEN, NEVER trimmed. Returns the value unchanged.
export function boundOptionalText(field: string, v: string): string {
  if (!withinRunes(v, MAX_TEXT_LEN)) throw tooLong(field, MAX_TEXT_LEN)
  return v
}

export function checkItemText(t: { title?: string; note?: string }): {
  title?: string
  note?: string
} {
  const out: { title?: string; note?: string } = {}
  if (t.title !== undefined) out.title = requireText('title', t.title, MAX_TITLE_LEN)
  if (t.note !== undefined) out.note = boundOptionalText('note', t.note)
  return out
}

export function checkProjectText(p: { title?: string; outcome?: string; note?: string }): {
  title?: string
  outcome?: string
  note?: string
} {
  const out: { title?: string; outcome?: string; note?: string } = {}
  if (p.title !== undefined) out.title = requireText('title', p.title, MAX_TITLE_LEN)
  if (p.outcome !== undefined) out.outcome = boundOptionalText('outcome', p.outcome)
  if (p.note !== undefined) out.note = boundOptionalText('note', p.note)
  return out
}

export function checkContextName(name: string): string {
  return requireText('name', name, MAX_CONTEXT_LEN)
}

// checkDelegatedTo mirrors validate.go's ValidateItemDetail delegated_to bound:
// trim, bound at 200 scalars, empty allowed. Returns the trimmed value.
export function checkDelegatedTo(to: string): string {
  const t = trimSpace(to)
  if (!withinRunes(t, MAX_DELEGATED_LEN)) throw tooLong('delegated_to', MAX_DELEGATED_LEN)
  return t
}

// captureText is the capture-path counterpart: it never throws except on a blank
// value. The caller decides where `overflow` lands, so this file stays free of
// entity knowledge.
export function captureText(
  field: string,
  raw: string,
  max: number,
): { value: string; overflow: string } {
  const trimmed = trimSpace(stripNul(raw))
  if (trimmed === '') throw new Error(`${field} is required`)
  if (withinRunes(trimmed, max)) return { value: trimmed, overflow: '' }
  return { value: ellipsize(trimmed, max), overflow: trimmed }
}
