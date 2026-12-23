// Links and tags (M31, M39). A block's text links to pages with [[Title]].
// Titles match ignoring case and extra spaces, and every title has a
// deterministic page id, so two offline devices writing on the same new page
// converge on one row. A #tag or #[[Multi word tag]] is no page (M39): it
// only groups blocks, exists while some live block carries it, and is matched
// by the same key (tagKeys); the search screen filters by it.

import { sha256Hex } from './sha256'
import { isISODate, MAX_TITLE_RUNES, DAILY_PREFIX } from './validate'

export type Token =
  | { type: 'text'; text: string; start: number; end: number }
  | { type: 'link'; title: string; raw: string; start: number; end: number }
  | { type: 'tag'; title: string; raw: string; start: number; end: number }

// normalizeTitle trims and collapses whitespace; titleKey also lowercases.
export function normalizeTitle(t: string): string {
  return t.replace(/\s+/g, ' ').trim()
}

export function titleKey(t: string): string {
  return normalizeTitle(t).toLowerCase()
}

export const validTitle = (t: string): boolean => {
  const n = [...normalizeTitle(t)].length
  return n >= 1 && n <= MAX_TITLE_RUNES
}

// bracketSafe: a title a link can carry and wrapping cannot break — no "[[" or
// "]]" inside and no bracket at either end ("foo]" → "[[foo]]]" parses as
// "foo"). mentionMatcher and a rename (M33) both need it.
export function bracketSafe(t: string): boolean {
  const n = normalizeTitle(t)
  return !n.includes('[[') && !n.includes(']]') && !n.startsWith('[') && !n.endsWith(']')
}

// pageIdFor: daily-YYYY-MM-DD for an ISO date (so [[2026-11-24]] is that
// day's note), otherwise t- + the first 32 hex characters of SHA-256 of the
// title key.
export function pageIdFor(title: string): string {
  const n = normalizeTitle(title)
  if (isISODate(n)) return `${DAILY_PREFIX}${n}`
  return `t-${sha256Hex(titleKey(n)).slice(0, 32)}`
}

// A tag word: letters, digits and _ - / (so #reading-list and #2026/q4 work).
const TAG_WORD = /^[\p{L}\p{N}_\-/]+/u
// bareTag: whether a tag name can be written as "#name" — all tag-word
// characters. Any other ("C++", "Q&A", "a b") needs "#[[name]]".
export const bareTag = (name: string): boolean => TAG_WORD.exec(name)?.[0] === name

// tagWordEnd: where the run of tag-word characters starting at i ends, by
// code point (a letter outside the BMP, "𠮷", is two UTF-16 units).
export function tagWordEnd(text: string, i: number): number {
  return i + /^[\p{L}\p{N}_\-/]*/u.exec(text.slice(i))![0].length
}

// Where a #tag may begin: the text's start, whitespace, or an opening bracket.
const TAG_BEFORE = /[\s([{]/

// parseLinks splits text into plain text, links and tags. Malformed syntax —
// [[]], an unclosed [[, a lone #, a URL's #fragment — stays plain text.
export function parseLinks(text: string): Token[] {
  const out: Token[] = []
  let plain = 0
  const flush = (end: number) => {
    if (end > plain) out.push({ type: 'text', text: text.slice(plain, end), start: plain, end })
  }
  let i = 0
  while (i < text.length) {
    if (text.startsWith('[[', i)) {
      const close = text.indexOf(']]', i + 2)
      const inner = close === -1 ? '' : text.slice(i + 2, close)
      if (close !== -1 && !inner.includes('\n') && !inner.includes('[[') && validTitle(inner)) {
        flush(i)
        out.push({ type: 'link', title: normalizeTitle(inner), raw: text.slice(i, close + 2), start: i, end: close + 2 })
        i = plain = close + 2
        continue
      }
    } else if (text[i] === '#' && (i === 0 || TAG_BEFORE.test(text[i - 1]))) {
      if (text.startsWith('[[', i + 1)) {
        const close = text.indexOf(']]', i + 3)
        const inner = close === -1 ? '' : text.slice(i + 3, close)
        if (close !== -1 && !inner.includes('\n') && !inner.includes('[[') && validTitle(inner)) {
          flush(i)
          out.push({ type: 'tag', title: normalizeTitle(inner), raw: text.slice(i, close + 2), start: i, end: close + 2 })
          i = plain = close + 2
          continue
        }
      } else {
        const m = TAG_WORD.exec(text.slice(i + 1))
        if (m && validTitle(m[0])) {
          flush(i)
          const end = i + 1 + m[0].length
          out.push({ type: 'tag', title: m[0], raw: text.slice(i, end), start: i, end })
          i = plain = end
          continue
        }
      }
    }
    i++
  }
  flush(text.length)
  return out
}

// linkedTitles: the page titles a text links to ([[links]] only — a tag is
// no page, M39), in order.
export function linkedTitles(text: string): string[] {
  return parseLinks(text).flatMap((t) => (t.type === 'link' ? [t.title] : []))
}

// refKeys: the title keys a text links to ([[links]] only), once each — the
// client-only `refs` index on blocks (M32).
export function refKeys(text: string): string[] {
  return [...new Set(linkedTitles(text).map(titleKey))]
}

// tagKeys (M39): the keys of the tags a text carries (#tag, #[[Multi
// word]]), once each — the client-only `tags` index on blocks. A key is
// compared only (case and spacing ignored), never hashed into an id.
export function tagKeys(text: string): string[] {
  return [...new Set(parseLinks(text).flatMap((t) => (t.type === 'tag' ? [titleKey(t.title)] : [])))]
}

// urlSpans: the URL-like runs in a text — the whitespace-free run around each
// "://" or "www." — which are never mentions: linking a word inside one would
// break the address. Linear: each run is widened once, then skipped.
function urlSpans(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  const mark = /:\/\/|www\./gi
  for (let m = mark.exec(text); m !== null; m = mark.exec(text)) {
    let start = m.index
    while (start > 0 && !/\s/.test(text[start - 1])) start--
    let end = m.index + m[0].length
    while (end < text.length && !/\s/.test(text[end])) end++
    out.push({ start, end })
    mark.lastIndex = end
  }
  return out
}

// mentionMatcher (M32): findMentions for one title, with the pattern built
// once — what a scan over every block uses. A text the pattern misses is
// rejected before it is parsed for links.
export function mentionMatcher(title: string): (text: string) => [number, number][] {
  const norm = normalizeTitle(title)
  const words = norm.split(' ').filter((w) => w !== '')
  // A title links cannot carry (over the length bound), or one with "[[",
  // "]]" or a bracket at either end, would wrap into dead or different
  // brackets ("foo]" → "[[foo]]]").
  if (!validTitle(norm) || words.length === 0 || !bracketSafe(norm)) {
    return () => []
  }
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Not touching a letter, digit, "_" or bracket (or a "#" before), and not
  // joined to a word by ".", "/", ":", "@" or "-" (a domain, a path, an
  // address, a hyphenated word).
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}_\\[#]|[\\p{L}\\p{N}_][./:@-])${words.map(esc).join('[^\\S\\n]+')}(?![\\p{L}\\p{N}_\\]]|[./:@-][\\p{L}\\p{N}_])`,
    'giu',
  )
  return (text) => {
    const found = [...text.matchAll(re)]
    if (found.length === 0) return []
    const taken: { start: number; end: number }[] = parseLinks(text).filter((t) => t.type !== 'text')
    taken.push(...urlSpans(text))
    const out: [number, number][] = []
    for (const m of found) {
      const start = m.index!
      const end = start + m[0].length
      if (!taken.some((t) => start < t.end && end > t.start)) out.push([start, end])
    }
    return out
  }
}

// findMentions (M32): where a text mentions a title as plain text — the whole
// phrase, ignoring case, any run of spaces or tabs between its words, not
// inside a link, tag or URL, not touching a letter, digit or bracket (so
// "Deeper" is no mention of "Deep", and wrapping one never makes "[[["), and
// not joined to a word by ".", "/", ":", "@" or "-" ("github.com",
// "x.com/2026-11-24", "deep-sea").
export function findMentions(text: string, title: string): [number, number][] {
  return mentionMatcher(title)(text)
}

// linkMentions wraps each mention of a title in [[…]], keeping the text as
// typed: the link's title matches the page ignoring case and spacing.
export function linkMentions(text: string, title: string): string {
  let out = text
  for (const [start, end] of findMentions(text, title).reverse()) {
    out = `${out.slice(0, start)}[[${out.slice(start, end)}]]${out.slice(end)}`
  }
  return out
}

// retitleLinks (M33): the text with every [[link]] whose title has the key
// oldKey pointed at newTitle instead ([[old]] → [[New]]). Tags are no links
// (M39) and stay as typed, like everything else, byte for byte.
export function retitleLinks(text: string, oldKey: string, newTitle: string): string {
  const title = normalizeTitle(newTitle)
  let out = ''
  for (const t of parseLinks(text)) {
    if (t.type === 'text') out += t.text
    else if (t.type === 'link' && titleKey(t.title) === oldKey) out += `[[${title}]]`
    else out += t.raw
  }
  return out
}

// openLinkAt: when the caret sits inside an unclosed "[[…" or a "#tag" being
// typed, the query typed so far and where it starts — what autocomplete needs.
// "#[[" is a tag only where parseLinks starts one (the text's start,
// whitespace or an opening bracket before the "#"); "todo:#[[x" is a link.
// Inside a finished tag (M39) — text left before the "]]" that closes this
// "#[[…", or a tag-word character right after the caret in a "#word" — it
// returns null, so Enter and Tab split or indent rather than replace the tag.
// At the end of either (right before the "]]", which typing "[[" inserts at
// once, or at the end of the word) it opens as usual.
export function openLinkAt(text: string, caret: number): { kind: 'link' | 'tag'; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const open = before.lastIndexOf('[[')
  if (open !== -1) {
    const between = before.slice(open + 2)
    if (!between.includes(']]') && !between.includes('\n')) {
      const tagged = open > 0 && before[open - 1] === '#' && (open === 1 || TAG_BEFORE.test(before[open - 2]))
      if (tagged && text.indexOf(']]', caret) > caret && closedAfter(text, caret)) return null
      return { kind: tagged ? 'tag' : 'link', query: between, start: open + 2 }
    }
  }
  const m = /(^|[\s([{])#([\p{L}\p{N}_\-/]*)$/u.exec(before)
  if (m) {
    if (tagWordEnd(text, caret) > caret) return null
    return { kind: 'tag', query: m[2], start: caret - m[2].length }
  }
  return null
}

// closedAfter: a "]]" after the caret closes the link it is in — before any
// newline and any later "[[" (which would start another link).
function closedAfter(text: string, caret: number): boolean {
  const close = text.indexOf(']]', caret)
  if (close === -1) return false
  const nl = text.indexOf('\n', caret)
  const reopen = text.indexOf('[[', caret)
  return (nl === -1 || close < nl) && (reopen === -1 || close < reopen)
}
