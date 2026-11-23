// The TypeScript side of the sixth Go<->TypeScript port pair. The textFixture
// table below is transcribed IDENTICALLY from internal/domain/validate_test.go.
// Change a row on both sides or on neither. Every exotic code point is a
// backslash-u escape, never a pasted character (E19).
import { describe, expect, it, vi } from 'vitest'
import {
  GO_SPACE,
  boundOptionalText,
  captureText,
  checkContextName,
  checkDelegatedTo,
  checkItemText,
  checkProjectText,
  countRunes,
  ellipsize,
  requireText,
  stripNul,
  trimSpace,
  truncateRunes,
  withinRunes,
} from './validate'

const NEL = '\u0085'
const BOM = '\uFEFF'
const ELLIPSIS = '\u2026'
const NUL = '\u0000'

// The 25 members of Go's unicode.IsSpace, in the same order as goSpaceRunes.
const GO_SPACE_MEMBERS = [0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000]
const GO_SPACE_ALL = GO_SPACE_MEMBERS.map((c) => String.fromCodePoint(c)).join('')

type Field = 'title' | 'context' | 'delegated' | 'note' | 'projectNote'
interface TextCase {
  name: string
  field: Field
  raw: string
  accept: boolean
  stored: string
  refusedBy?: 'domain' | 'storage'
}

const textFixture: TextCase[] = [
  { name: 'plainTitle', field: 'title', raw: 'Buy milk', accept: true, stored: 'Buy milk' },
  { name: 'titleAsciiEdges', field: 'title', raw: '  Buy milk\t\n', accept: true, stored: 'Buy milk' },
  { name: 'titleNbspEdges', field: 'title', raw: '\u00A0Buy milk\u00A0', accept: true, stored: 'Buy milk' },
  { name: 'titleIdeographicSpaceEdges', field: 'title', raw: '\u3000Buy milk\u3000', accept: true, stored: 'Buy milk' },
  { name: 'titleLineSeparatorEdge', field: 'title', raw: 'Buy milk\u2028', accept: true, stored: 'Buy milk' },
  { name: 'titleNextLineEdgeIsTrimmed', field: 'title', raw: 'Buy milk\u0085', accept: true, stored: 'Buy milk' },
  { name: 'titleBomEdgeIsNotTrimmed', field: 'title', raw: 'Buy milk\uFEFF', accept: true, stored: 'Buy milk\uFEFF' },
  { name: 'titleZeroWidthSpaceEdgeIsNotTrimmed', field: 'title', raw: 'Buy milk\u200B', accept: true, stored: 'Buy milk\u200B' },
  { name: 'titleMongolianVowelSepEdgeIsNotTrimmed', field: 'title', raw: 'Buy milk\u180E', accept: true, stored: 'Buy milk\u180E' },
  { name: 'titleInteriorWhitespaceIsUntouched', field: 'title', raw: 'Buy\n\n  milk', accept: true, stored: 'Buy\n\n  milk' },
  { name: 'blankTitleSpacesOnly', field: 'title', raw: '   ', accept: false, stored: '' },
  { name: 'blankTitleEveryGoSpaceCodePoint', field: 'title', raw: GO_SPACE_ALL, accept: false, stored: '' },
  { name: 'blankTitleNextLineOnly', field: 'title', raw: '\u0085', accept: false, stored: '' },
  { name: 'bomOnlyTitleIsNotBlank', field: 'title', raw: '\uFEFF', accept: true, stored: '\uFEFF' },
  { name: 'titleAt500Ascii', field: 'title', raw: 'a'.repeat(500), accept: true, stored: 'a'.repeat(500) },
  { name: 'titleAt501Ascii', field: 'title', raw: 'a'.repeat(501), accept: false, stored: '' },
  { name: 'titleAt500Astral', field: 'title', raw: '\u{1F600}'.repeat(500), accept: true, stored: '\u{1F600}'.repeat(500) },
  { name: 'titleAt501Astral', field: 'title', raw: '\u{1F600}'.repeat(501), accept: false, stored: '' },
  { name: 'titleAt500PlusBomIsTooLong', field: 'title', raw: 'a'.repeat(500) + '\uFEFF', accept: false, stored: '' },
  { name: 'titleAt500PlusNextLineFits', field: 'title', raw: 'a'.repeat(500) + '\u0085', accept: true, stored: 'a'.repeat(500) },
  { name: 'titleAt500WithAsciiPaddingFits', field: 'title', raw: '\u0020' + 'a'.repeat(500) + '\u0020', accept: true, stored: 'a'.repeat(500) },
  { name: 'contextNameAt100', field: 'context', raw: 'c'.repeat(100), accept: true, stored: 'c'.repeat(100) },
  { name: 'contextNameAt101', field: 'context', raw: 'c'.repeat(101), accept: false, stored: '' },
  { name: 'contextNameAt100PlusBom', field: 'context', raw: 'c'.repeat(100) + '\uFEFF', accept: false, stored: '' },
  { name: 'contextNameNextLineOnlyIsBlank', field: 'context', raw: '\u0085', accept: false, stored: '' },
  { name: 'delegatedEmptyIsAllowed', field: 'delegated', raw: '', accept: true, stored: '' },
  { name: 'delegatedBlankBecomesEmpty', field: 'delegated', raw: '   ', accept: true, stored: '' },
  { name: 'delegatedTrailingSpaceIsStoredTrimmed', field: 'delegated', raw: 'Alex ', accept: true, stored: 'Alex' },
  { name: 'delegatedAt200', field: 'delegated', raw: 'd'.repeat(200), accept: true, stored: 'd'.repeat(200) },
  { name: 'delegatedAt201', field: 'delegated', raw: 'd'.repeat(201), accept: false, stored: '' },
  { name: 'delegatedAt200PlusBom', field: 'delegated', raw: 'd'.repeat(200) + '\uFEFF', accept: false, stored: '' },
  { name: 'delegatedAt200PlusNextLine', field: 'delegated', raw: 'd'.repeat(200) + '\u0085', accept: true, stored: 'd'.repeat(200) },
  { name: 'noteIsNotTrimmed', field: 'note', raw: '  hi  ', accept: true, stored: '  hi  ' },
  { name: 'noteAt100000', field: 'note', raw: 'n'.repeat(100000), accept: true, stored: 'n'.repeat(100000) },
  { name: 'noteAt100001', field: 'note', raw: 'n'.repeat(100001), accept: false, stored: '' },
  { name: 'noteEmptyIsAllowed', field: 'note', raw: '', accept: true, stored: '' },
  { name: 'titleWithALeadingNulIsStripped', field: 'title', raw: NUL + 'Buy milk', accept: true, stored: 'Buy milk' },
  { name: 'nulOnlyTitleIsBlank', field: 'title', raw: NUL, accept: false, stored: '', refusedBy: 'storage' },
  { name: 'titleAt500PlusNulFits', field: 'title', raw: 'a'.repeat(500) + NUL, accept: true, stored: 'a'.repeat(500) },
  { name: 'contextNameWithAnInteriorNulIsStripped', field: 'context', raw: 'ho' + NUL + 'me', accept: true, stored: 'home' },
  { name: 'projectNoteIsNotTrimmed', field: 'projectNote', raw: '  plan  ', accept: true, stored: '  plan  ' },
  { name: 'projectNoteAt100000', field: 'projectNote', raw: 'p'.repeat(100000), accept: true, stored: 'p'.repeat(100000) },
  { name: 'projectNoteAt100001', field: 'projectNote', raw: 'p'.repeat(100001), accept: false, stored: '' },
]

// checkField routes a fixture row to the matching check* entry point and returns
// the canonical value it would store (or throws).
function checkField(f: Field, v: string): string {
  switch (f) {
    case 'title':
      return checkItemText({ title: v }).title as string
    case 'context':
      return checkContextName(v)
    case 'delegated':
      return checkDelegatedTo(v)
    case 'note':
      return checkItemText({ note: v }).note as string
    case 'projectNote':
      return checkProjectText({ note: v }).note as string
  }
}

describe('domain/validate port', () => {
  it('goSpaceSetHasExactlyTwentyFiveMembers', () => {
    expect(GO_SPACE.size).toBe(25)
    expect([...GO_SPACE].sort((a, b) => a - b)).toEqual(
      [...GO_SPACE_MEMBERS].sort((a, b) => a - b),
    )
    expect(GO_SPACE.has(0xfeff)).toBe(false)
    expect(GO_SPACE.has(0x200b)).toBe(false)
    expect(GO_SPACE.has(0x180e)).toBe(false)
    expect(GO_SPACE.has(0x85)).toBe(true)
  })

  it('trimSpaceStripsNextLineButNotBom', () => {
    expect(trimSpace('abc' + NEL)).toBe('abc')
    expect(trimSpace('abc' + BOM)).toBe('abc' + BOM)
  })

  it('trimSpaceDivergesFromStringTrimOnExactlyTwoCodePoints', () => {
    const candidates = [...GO_SPACE_MEMBERS, 0xfeff, 0x200b, 0x180e]
    expect(candidates.length).toBe(28)
    const diverge: number[] = []
    for (const cp of candidates) {
      const s = 'abc' + String.fromCodePoint(cp)
      if (trimSpace(s) !== s.trim()) diverge.push(cp)
    }
    expect(diverge.sort((a, b) => a - b)).toEqual([0x85, 0xfeff])
  })

  it('trimSpaceTouchesOnlyTheEdges', () => {
    expect(trimSpace('  a' + '\u00A0' + 'b  ')).toBe('a' + '\u00A0' + 'b')
  })

  it('countRunesCountsCodePointsNotUtf16Units', () => {
    const s = '\u{1F600}'.repeat(3)
    expect(countRunes(s)).toBe(3)
    expect(s.length).toBe(6)
  })

  it('textFixtureClientAgrees', () => {
    expect(textFixture.length).toBe(43)
    for (const tc of textFixture) {
      if (tc.accept) {
        // Feed `raw`, assert `stored`: the port's claim is raw -> stored, not
        // that the canonical value is a fixed point (which a plain .trim()
        // would also satisfy).
        expect(checkField(tc.field, tc.raw), tc.name).toBe(tc.stored)
      } else {
        expect(() => checkField(tc.field, tc.raw), tc.name).toThrow()
      }
    }
  })

  it('checksReturnTheValueToStore', () => {
    expect(checkContextName('  home  ')).toBe('home')
    expect(checkDelegatedTo('Alex ')).toBe('Alex')
  })

  it('ellipsizeAtTheBoundaryIsIdentity', () => {
    const s = 'a'.repeat(500)
    const out = ellipsize(s, 500)
    expect(out).toBe(s)
    expect(out.endsWith(ELLIPSIS)).toBe(false)
  })

  it('ellipsizeOneOverKeepsExactlyMaxScalars', () => {
    const out = ellipsize('a'.repeat(501), 500)
    expect(countRunes(out)).toBe(500)
    expect(out).toBe('a'.repeat(499) + ELLIPSIS)
  })

  it('ellipsizeNeverSplitsASurrogatePair', () => {
    const out = ellipsize('\u{1F600}'.repeat(600), 500)
    expect(countRunes(out)).toBe(500)
    const rt = new TextDecoder().decode(new TextEncoder().encode(out))
    expect(rt).toBe(out)
    expect([...out].slice(-1)[0]).toBe(ELLIPSIS)
  })

  it('truncateRunesHasNoEllipsis', () => {
    const out = truncateRunes('a'.repeat(600), 500)
    expect(out).toBe('a'.repeat(500))
    expect(out.includes(ELLIPSIS)).toBe(false)
  })

  it('captureTextReturnsTheOverflow', () => {
    const { value, overflow } = captureText('title', 'a'.repeat(600), 500)
    expect(countRunes(value)).toBe(500)
    expect([...value].slice(-1)[0]).toBe(ELLIPSIS)
    expect(overflow).toBe('a'.repeat(600))
  })

  it('captureTextReturnsNoOverflowWhenItFits', () => {
    expect(captureText('title', 'hi', 500)).toEqual({ value: 'hi', overflow: '' })
  })

  it('captureTextThrowsOnlyOnBlank', () => {
    expect(() => captureText('title', '', 500)).toThrow()
    expect(() => captureText('title', '   ', 500)).toThrow()
    expect(() => captureText('title', NEL, 500)).toThrow()
    expect(() => captureText('title', NUL, 500)).toThrow()
    // nothing else throws
    expect(() => captureText('title', 'ok', 500)).not.toThrow()
    expect(() => captureText('title', 'a'.repeat(5000), 500)).not.toThrow()
    expect(() => captureText('title', '\u{1F600}'.repeat(5000), 500)).not.toThrow()
    expect(() => captureText('title', 'x' + BOM, 500)).not.toThrow()
  })

  it('boundOptionalTextDoesNotTrim', () => {
    expect(boundOptionalText('note', '  hi  ')).toBe('  hi  ')
  })

  it('withinRunesUsesTheCheapPathForNormalValues', () => {
    const spy = vi.spyOn(Array, 'from')
    try {
      expect(withinRunes('short title', 500)).toBe(true)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('errorMessagesMatchTheGoShape', () => {
    expect(() => checkContextName('c'.repeat(101))).toThrow(
      'name must be at most 100 characters',
    )
    expect(() => checkContextName('')).toThrow('name is required')
  })

  it('stripNulRemovesEveryNulAndNothingElse', () => {
    expect(stripNul('a' + NUL + 'b' + NUL)).toBe('ab')
    const plain = 'ab'
    expect(stripNul(plain)).toBe(plain)
    const nbsp = 'a\u00A0'
    expect(stripNul(nbsp)).toBe(nbsp)
  })

  it('trimSpaceDoesNotStripNul', () => {
    expect(trimSpace(NUL)).toBe(NUL)
  })

  it('requireTextStripsNulBeforeTrimming', () => {
    expect(requireText('title', '  ' + NUL + ' Buy milk  ', 500)).toBe('Buy milk')
  })
})
