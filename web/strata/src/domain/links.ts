// Links and tags (M31). A block's text links to pages with [[Title]], #tag or
// #[[Multi word tag]]; a tag is simply a link to a page. Titles match ignoring
// case and extra spaces, and every title has a deterministic page id, so two
// offline devices writing on the same new page converge on one row.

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

const validTitle = (t: string): boolean => {
  const n = [...normalizeTitle(t)].length
  return n >= 1 && n <= MAX_TITLE_RUNES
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

// linkedTitles: the titles a text links to (links and tags), in order.
export function linkedTitles(text: string): string[] {
  return parseLinks(text).flatMap((t) => (t.type === 'text' ? [] : [t.title]))
}

// refKeys: the title keys a text links to (links and tags), once each — the
// client-only `refs` index on blocks (M32).
export function refKeys(text: string): string[] {
  return [...new Set(linkedTitles(text).map(titleKey))]
}

// openLinkAt: when the caret sits inside an unclosed "[[…" or a "#tag" being
// typed, the query typed so far and where it starts — what autocomplete needs.
export function openLinkAt(text: string, caret: number): { kind: 'link' | 'tag'; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const open = before.lastIndexOf('[[')
  if (open !== -1) {
    const between = before.slice(open + 2)
    if (!between.includes(']]') && !between.includes('\n')) {
      const tagged = open > 0 && before[open - 1] === '#'
      return { kind: tagged ? 'tag' : 'link', query: between, start: open + 2 }
    }
  }
  const m = /(^|[\s([{])#([\p{L}\p{N}_\-/]*)$/u.exec(before)
  if (m) return { kind: 'tag', query: m[2], start: caret - m[2].length }
  return null
}
