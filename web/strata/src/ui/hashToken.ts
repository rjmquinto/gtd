// The # token in the search box (M41), pure.

export interface HashToken {
  start: number // where the # is
  end: number // past the token (a closing ]] included)
  name: string // the partial tag name: after # or #[[, before any ]]
}

// hashToken (M41): the # token the caret ends — "#wor", or "#[[Big Pr" for a
// tag with spaces (a "]]" right after the caret is part of it) — starting
// the text or after whitespace. Null when the caret is inside a word or no
// such token ends there.
export function hashToken(text: string, caret: number): HashToken | null {
  const ends = (at: number) => at >= text.length || /\s/.test(text[at])
  const opens = (at: number) => at === 0 || /\s/.test(text[at - 1])
  // #[[…: the last one before the caret, with no ]] between.
  const b = text.lastIndexOf('#[[', caret - 3)
  if (b >= 0 && opens(b)) {
    const inner = text.slice(b + 3, caret)
    const close = inner.indexOf(']]')
    if (close < 0 && !inner.includes('[')) {
      const end = text.startsWith(']]', caret) ? caret + 2 : caret
      if (ends(end)) return { start: b, end, name: inner }
    } else if (close === inner.length - 2 && !inner.slice(0, close).includes('[') && ends(caret)) {
      return { start: b, end: caret, name: inner.slice(0, close) }
    }
  }
  if (!ends(caret)) return null
  let start = caret
  while (start > 0 && !/\s/.test(text[start - 1])) start--
  const word = text.slice(start, caret)
  if (!word.startsWith('#')) return null
  // "#[" is a #[[ being typed.
  if (word.startsWith('#[')) return /^#\[\[?$/.test(word) ? { start, end: caret, name: '' } : null
  return { start, end: caret, name: word.slice(1) }
}
