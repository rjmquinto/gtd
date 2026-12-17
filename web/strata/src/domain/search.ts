// Search matching (M34), pure. A query is words and "quoted phrases"; a text
// matches when every term is found at a word start, in any order, ignoring
// case and accents. Matches come back as ranges of the ORIGINAL text, so a
// highlight lands on what is shown even when folding changes the length.

export interface Term {
  text: string // folded; a phrase's whitespace collapsed to single spaces
  phrase: boolean
}

export interface Folded {
  folded: string
  map: number[] // map[k]: where, in the source, the character behind folded[k] starts
  ends: number[] // ends[k]: where it ends (combining marks dropped after it included)
}

export const MAX_TERMS = 10

// The accents folding drops: combining diacritics (Latin, Greek, Cyrillic
// …), Hebrew points and Arabic harakat. Other marks — Indic and Thai vowel
// signs — are part of the word ("कताब" is not "किताब") and stay.
const MARK = /\p{M}/gu
const ACCENTS: [number, number][] = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
  [0x0591, 0x05c7],
  [0x064b, 0x065f],
  [0x0670, 0x0670],
]
const dropAccent = (m: string): string => {
  const c = m.codePointAt(0)!
  return ACCENTS.some(([lo, hi]) => c >= lo && c <= hi) ? '' : m
}
const ASCII = /^\p{ASCII}*$/u

// Letters with a stroke or a ligature have no decomposition to strip, so
// they fold by table ("lodz" finds "Łódź"); ß (and ẞ) fold to "ss", the way
// full case folding does, so "strasse" finds "Straße". Keys are lowercase.
const LETTERS: Record<string, string> = {
  ß: 'ss',
  ł: 'l',
  ŀ: 'l',
  ø: 'o',
  đ: 'd',
  ħ: 'h',
  ı: 'i',
  æ: 'ae',
  œ: 'oe',
}

// foldChar: one code point lowercased, accents stripped.
function foldChar(c: string): string {
  if (c < '\x80') return c.toLowerCase()
  const l = c.toLowerCase()
  if (LETTERS[l] !== undefined) return LETTERS[l]
  // Final sigma: per code point, Σ lowercases to σ, so ς must fold to it too.
  if (l === 'ς') return 'σ'
  return l.normalize('NFD').replace(MARK, dropAccent).normalize('NFC')
}

// foldString: fold without the offset map — the cheap test every block gets.
function foldString(text: string): string {
  if (ASCII.test(text)) return text.toLowerCase()
  let out = ''
  for (const c of text) out += foldChar(c)
  return out
}

// fold lowercases and strips accents code point by code point, recording for
// every folded UTF-16 unit the source character it came from. A character
// that folds to nothing (a combining mark) widens the one before it.
export function fold(text: string): Folded {
  const map: number[] = []
  const ends: number[] = []
  let folded = ''
  let at = 0
  for (const c of text) {
    const f = foldChar(c)
    const end = at + c.length
    if (f === '') {
      if (ends.length > 0) {
        // Widen every unit of the previous character.
        const start = map[map.length - 1]
        for (let k = ends.length - 1; k >= 0 && map[k] === start; k--) ends[k] = end
      }
    } else {
      for (let k = 0; k < f.length; k++) {
        map.push(at)
        ends.push(end)
      }
      folded += f
    }
    at = end
  }
  return { folded, map, ends }
}

// parseQuery splits a query into terms: words on whitespace, "…" a phrase (an
// unclosed quote runs to the end). Folded; empty ones dropped; at most
// MAX_TERMS (queryTerms counts them all, for the screen's note).
export function parseQuery(q: string): Term[] {
  return queryTerms(q).slice(0, MAX_TERMS)
}

// queryTerms is parseQuery without the cap.
export function queryTerms(q: string): Term[] {
  const out: Term[] = []
  const add = (raw: string, phrase: boolean) => {
    const text = foldString(raw).replace(/\s+/g, ' ').trim()
    if (text !== '') out.push({ text, phrase })
  }
  let i = 0
  while (i < q.length) {
    if (q[i] === '"') {
      const close = q.indexOf('"', i + 1)
      const end = close < 0 ? q.length : close
      add(q.slice(i + 1, end), true)
      i = end + 1
      continue
    }
    if (/\s/.test(q[i])) {
      i++
      continue
    }
    let j = i
    while (j < q.length && q[j] !== '"' && !/\s/.test(q[j])) j++
    add(q.slice(i, j), false)
    i = j
  }
  return out
}

// Marks count as part of a word: after a kept vowel sign ("कि") no word starts.
const WORDISH = /[\p{L}\p{M}\p{N}]$/u
const STARTS_WORDISH = /^[\p{L}\p{M}\p{N}]/u
// Scripts written without spaces between words: a term in one may start
// anywhere ("深度" in "我喜欢深度学习").
const NO_SPACES =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

// atWordStart: nothing letter- or digit-like directly before pos — or a
// character of a script written without spaces, which ends a word of its own
// ("Python" in "新しいPythonで", "3" in "第3章").
function atWordStart(s: string, pos: number): boolean {
  if (pos === 0) return true
  const before = s.slice(Math.max(0, pos - 2), pos)
  if (!WORDISH.test(before)) return true
  // The last code point of before (one astral character, or one BMP one).
  const last = before.length === 2 && before.codePointAt(0)! > 0xffff ? before : before.slice(-1)
  return NO_SPACES.test(last)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface Matcher {
  terms: Term[]
  match: (text: string) => [number, number][] | null
}

// compile builds a matcher for terms once (a search runs it on every block).
export function compile(terms: Term[]): Matcher {
  const res = terms.map((t) => ({
    // A phrase's space matches any run of whitespace; a word is literal.
    re: new RegExp(t.phrase ? t.text.split(' ').map(escape).join('\\s+') : escape(t.text), 'gu'),
    // A term that starts with a letter or digit must start a word; one that
    // starts with punctuation ("#deep", "[[deep") or in a script written
    // without spaces may start anywhere.
    wordStart: STARTS_WORDISH.test(t.text) && !NO_SPACES.test(t.text),
    // The cheap pre-test: a word must appear as-is; a phrase's first word must.
    probe: t.phrase ? t.text.split(' ')[0] : t.text,
  }))
  const find = (s: string, r: (typeof res)[number]): [number, number][] => {
    const out: [number, number][] = []
    r.re.lastIndex = 0
    for (let m = r.re.exec(s); m !== null; m = r.re.exec(s)) {
      if (!r.wordStart || atWordStart(s, m.index)) out.push([m.index, m.index + m[0].length])
      // Step one code point, so an occurrence overlapping this one is found.
      r.re.lastIndex = m.index + (s.codePointAt(m.index)! > 0xffff ? 2 : 1)
    }
    return out
  }
  const match = (text: string): [number, number][] | null => {
    if (res.length === 0) return null
    const s = foldString(text)
    for (const r of res) if (!s.includes(r.probe)) return null
    const found: [number, number][] = []
    for (const r of res) {
      const hits = find(s, r)
      if (hits.length === 0) return null
      found.push(...hits)
    }
    const f = fold(text)
    // The pre-test ran on the same folding, so f.folded === s.
    return merge(found.map(([a, b]) => [f.map[a], f.ends[b - 1]]))
  }
  return { terms, match }
}

// matchText: the highlight ranges of every occurrence of every term, merged
// and sorted — or null when a term is missing (or there are none).
export function matchText(text: string, terms: Term[]): [number, number][] | null {
  return compile(terms).match(text)
}

function merge(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: [number, number][] = []
  for (const [s, e] of sorted) {
    const last = out[out.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}
