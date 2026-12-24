// The # token in the search box (M41), pure.

export interface HashToken {
  start: number // where the # is
  end: number // past the token (a closing ]] included)
  name: string // the partial tag name: after # or #[[, before any ]]
}

// hashToken (M41): the # token the caret ends — "#wor", or "#[[Big Pr" for a
// tag with spaces — starting the text or after whitespace. With the caret
// inside a #[[, the token runs to its closing "]]" (so a pick cuts the whole
// tag), or, with none, to the end of the word the caret is in; the name is
// what comes before the caret. Null when the caret is inside a plain word or
// no such token is there. A #[[ with a later "#…" word before the caret
// gives way to that word.
export function hashToken(text: string, caret: number): HashToken | null {
  const ends = (at: number) => at >= text.length || /\s/.test(text[at])
  const opens = (at: number) => at === 0 || /\s/.test(text[at - 1])
  // #[[…: the last one wholly before the caret, with no ]] between. (A
  // negative fromIndex would clamp to 0 and find one after the caret.)
  const b = caret < 3 ? -1 : text.lastIndexOf('#[[', caret - 3)
  // A later #word (a # after whitespace) is a token of its own and wins: an
  // abandoned "#[[a b" does not swallow the "#er" typed after it.
  if (b >= 0 && opens(b) && !/\s#/.test(text.slice(b + 3, caret))) {
    const inner = text.slice(b + 3, caret)
    const close = inner.indexOf(']]')
    if (close < 0 && !inner.includes('[')) {
      const shut = text.indexOf(']]', caret)
      const open = text.indexOf('[', caret)
      if (shut >= 0 && (open < 0 || open >= shut)) return ends(shut + 2) ? { start: b, end: shut + 2, name: inner } : null
      let end = caret
      while (end < text.length && !/\s/.test(text[end])) end++
      return { start: b, end, name: inner }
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
  // A tag word holds no brackets: "#b]]" is the end of a #[[…]], no token.
  if (word.includes(']')) return null
  return { start, end: caret, name: word.slice(1) }
}
