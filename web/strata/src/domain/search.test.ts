import { describe, expect, it } from 'vitest'
import { fold, matchText, MAX_TERMS, parseQuery } from './search'

const q = (s: string) => parseQuery(s)
// hl: the highlighted pieces of text, for readable assertions.
const hl = (text: string, query: string) => matchText(text, q(query))?.map(([s, e]) => text.slice(s, e)) ?? null

describe('fold', () => {
  it('maps an accented letter back to itself', () => {
    const f = fold('Café!')
    expect(f.folded).toBe('cafe!')
    expect(f.map).toEqual([0, 1, 2, 3, 4])
    expect(f.ends).toEqual([1, 2, 3, 4, 5])
  })

  it('drops a combining mark and widens the letter before it', () => {
    const f = fold('café x')
    expect(f.folded).toBe('cafe x')
    expect(f.map).toEqual([0, 1, 2, 3, 5, 6])
    expect(f.ends).toEqual([1, 2, 3, 5, 6, 7])
  })

  it('folds ß to ss, both units pointing at the one ß', () => {
    const f = fold('Straße')
    expect(f.folded).toBe('strasse')
    expect(f.map).toEqual([0, 1, 2, 3, 4, 4, 5])
    expect(f.ends).toEqual([1, 2, 3, 4, 5, 5, 6])
  })

  it('folds İ to i, and keeps astral characters whole', () => {
    const f = fold('İz😀a')
    expect(f.folded).toBe('iz😀a')
    expect(f.map).toEqual([0, 1, 2, 2, 4])
    expect(f.ends).toEqual([1, 2, 4, 4, 5])
  })
})

describe('parseQuery', () => {
  it('splits words, groups a quoted phrase and folds', () => {
    expect(q('  Deep  "Neural   Nets" café ')).toEqual([
      { text: 'deep', phrase: false },
      { text: 'neural nets', phrase: true },
      { text: 'cafe', phrase: false },
    ])
  })

  it('an unclosed quote runs to the end; empty terms are dropped', () => {
    expect(q('a "" "b c')).toEqual([
      { text: 'a', phrase: false },
      { text: 'b c', phrase: true },
    ])
    expect(q('x"y z"')).toEqual([
      { text: 'x', phrase: false },
      { text: 'y z', phrase: true },
    ])
    expect(q('   ')).toEqual([])
  })

  it(`keeps at most ${MAX_TERMS} terms`, () => {
    expect(q('a b c d e f g h i j k l')).toHaveLength(MAX_TERMS)
  })
})

describe('matchText', () => {
  it('a word matches at a word start, as a prefix', () => {
    expect(hl('Learning is fun', 'learn')).toEqual(['Learn'])
    expect(matchText('relearn it', q('learn'))).toBeNull()
    expect(hl('re-learn it', 'learn')).toEqual(['learn'])
  })

  it('needs every term, in any order', () => {
    expect(hl('fun with deep nets', 'nets deep')).toEqual(['deep', 'nets'])
    expect(matchText('fun with deep nets', q('nets deep cats'))).toBeNull()
    expect(matchText('anything', [])).toBeNull()
  })

  it('a phrase matches as typed, any run of whitespace standing for a space', () => {
    expect(hl('read neural  \n nets today', '"neural nets"')).toEqual(['neural  \n nets'])
    expect(matchText('nets neural', q('"neural nets"'))).toBeNull()
    expect(matchText('unneural nets', q('"neural nets"'))).toBeNull()
  })

  it('a term in a script written without spaces may start anywhere', () => {
    expect(hl('我喜欢深度学习', '深度')).toEqual(['深度'])
    expect(hl('きょうはカタカナ', 'カタカナ')).toEqual(['カタカナ'])
    expect(matchText('relearn', q('learn'))).toBeNull()
  })

  it('a word right after such a script starts a word', () => {
    expect(hl('新しいPythonで書く', 'python')).toEqual(['Python'])
    expect(hl('第3章', '3')).toEqual(['3'])
    expect(matchText('abcPython', q('python'))).toBeNull()
  })

  it('a mark is part of a word: no word starts after a vowel sign', () => {
    expect(matchText('किताब', q('ताब'))).toBeNull()
    expect(hl('किताब', 'कि')).toEqual(['कि'])
  })

  it('letters with a stroke or a ligature fold by table, offsets kept', () => {
    expect(hl('in Łódź today', 'lodz')).toEqual(['Łódź'])
    expect(hl('Øresund, Đakovo, Ħamrun, Iıi', 'oresund dakovo hamrun iii')).toEqual(['Øresund', 'Đakovo', 'Ħamrun', 'Iıi'])
    expect(hl('the Æsir', 'aesir')).toEqual(['Æsir'])
    expect(hl('an Œuvre', 'oeuvre')).toEqual(['Œuvre'])
    const f = fold('æb')
    expect(f.folded).toBe('aeb')
    expect(f.map).toEqual([0, 0, 1])
    expect(f.ends).toEqual([1, 1, 2])
  })

  it('final sigma folds like sigma', () => {
    expect(hl('ο λόγος', 'ΛΌΓΟΣ')).toEqual(['λόγος'])
    expect(fold('ς').folded).toBe('σ')
  })

  it('keeps vowel signs: only accents are folded away', () => {
    expect(matchText('किताब', q('कताब'))).toBeNull()
    expect(hl('किताब पढ़ो', 'किताब')).toEqual(['किताब'])
    expect(matchText('ภาษาไทย', q('ภาษา'))).not.toBeNull()
    expect(hl('שָׁלוֹם', 'שלום')).toEqual(['שָׁלוֹם'])
  })

  it('finds text inside links and tags', () => {
    expect(hl('see [[Deep Learning]]', 'deep')).toEqual(['Deep'])
    expect(hl('a #deep tag', 'deep')).toEqual(['deep'])
    expect(hl('a #deep tag', '#deep')).toEqual(['#deep'])
  })

  it('ignores case and accents, highlighting the original text', () => {
    expect(hl('Ünïcode CAFÉ', 'unicode cafe')).toEqual(['Ünïcode', 'CAFÉ'])
    expect(hl('die Straße hier', 'strasse')).toEqual(['Straße'])
    expect(hl('café au lait', 'cafe')).toEqual(['café'])
  })

  it('highlights every occurrence, merged and sorted', () => {
    expect(matchText('deep deeper deepest', q('deep deeper'))).toEqual([
      [0, 4],
      [5, 11],
      [12, 16],
    ])
    expect(matchText('ab abc', q('ab abc'))).toEqual([
      [0, 2],
      [3, 6],
    ])
  })
})
