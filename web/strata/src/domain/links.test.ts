import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bareTag, findMentions, linkMentions, linkedTitles, normalizeTitle, openLinkAt, pageIdFor, parseLinks, refKeys, retitleLinks, tagKeys, tagWordEnd, titleKey } from './links'
import { sha256Hex } from './sha256'

const kinds = (s: string) => parseLinks(s).map((t) => (t.type === 'text' ? `text:${t.text}` : `${t.type}:${t.title}`))

describe('links', () => {
  it('parsesLinksTagsAndBracketedTags', () => {
    expect(kinds('See [[Deep Learning]] and #papers, #[[prior art]]!')).toEqual([
      'text:See ',
      'link:Deep Learning',
      'text: and ',
      'tag:papers',
      'text:, ',
      'tag:prior art',
      'text:!',
    ])
    expect(kinds('#start (#inner) [#x]')).toEqual(['tag:start', 'text: (', 'tag:inner', 'text:) [', 'tag:x', 'text:]'])
    expect(linkedTitles('[[ A  b ]] #c-d/e')).toEqual(['A b'])
    // Offsets let an editor map a token back to the text.
    const t = parseLinks('x [[Y]]')[1]
    expect([t.start, t.end]).toEqual([2, 7])
  })

  it('malformedSyntaxStaysPlainText', () => {
    for (const s of ['[[]]', '[[  ]]', 'open [[never closed', 'a # b', '#', '[[a\nb]]', '[[a [[b]]']) {
      expect(parseLinks(s).filter((t) => t.type !== 'text').map((t) => (t as { title: string }).title)).toEqual(
        s === '[[a [[b]]' ? ['b'] : [],
      )
    }
    expect(kinds('[[' + 'x'.repeat(501) + ']]')).toEqual(['text:[[' + 'x'.repeat(501) + ']]'])
  })

  it('urlFragmentIsNotATag', () => {
    expect(kinds('https://example.com/page#section')).toEqual(['text:https://example.com/page#section'])
    expect(kinds('a#b')).toEqual(['text:a#b'])
  })

  it('normalizeAndTitleKeyIgnoreCaseAndSpacing', () => {
    expect(normalizeTitle('  Deep \t Learning ')).toBe('Deep Learning')
    expect(titleKey('Deep  LEARNING')).toBe(titleKey('deep learning'))
  })

  it('pageIdForIsDeterministicAndCaseInsensitive', () => {
    const id = pageIdFor('Deep Learning')
    expect(id).toMatch(/^t-[0-9a-f]{32}$/)
    expect(pageIdFor(' deep   learning')).toBe(id)
    expect(pageIdFor('Deep Learnings')).not.toBe(id)
  })

  it('isoDateTitleMapsToTheDailyPage', () => {
    expect(pageIdFor('2026-11-24')).toBe('daily-2026-11-24')
    expect(pageIdFor('2026-02-30')).toMatch(/^t-/) // not a real date: an ordinary page
  })

  it('sha256MatchesStandardVectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
    expect(sha256Hex('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3')
    expect(sha256Hex('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c') // UTF-8, from sha256sum
  })

  it('refKeysListLinksOnlyAndTagKeysListTagsOnly', () => {
    const text = '[[Deep Learning]] and [[deep  learning]], #Errand #[[Prior Art]] #errand x#no #[[ prior  art ]]'
    // A tag is no page (M39): refs hold [[links]] only, tags the rest.
    expect(refKeys(text)).toEqual(['deep learning'])
    expect(tagKeys(text)).toEqual(['errand', 'prior art'])
    expect(refKeys('plain [[ ]] text')).toEqual([])
    expect(tagKeys('a#b url.com/x#frag # [[inbox]]')).toEqual([])
    expect(tagKeys('#2026/q4 (#Read-Later)')).toEqual(['2026/q4', 'read-later'])
  })

  it('findMentions matches the whole phrase, ignoring case and spacing, outside links', () => {
    const text = 'deep  learning, Deep Learning! [[Deep Learning]] #deep Deeper deep\nlearning (deep learning)'
    const found = findMentions(text, 'Deep Learning').map(([s, e]) => text.slice(s, e))
    expect(found).toEqual(['deep  learning', 'Deep Learning', 'deep learning'])
    expect(findMentions('a #Deep tag and xdeep and deep_x and [deep]', 'deep')).toEqual([])
    expect(findMentions('Node.js and node.jsx', 'Node.js').length).toBe(1)
    expect(findMentions('anything', '  ')).toEqual([])
  })

  it('findMentions skips URLs, domains, paths and addresses', () => {
    const text = 'see https://github.com/foo, www.github.io, github.com, me@github, a/github and github itself'
    expect(findMentions(text, 'github').map(([s, e]) => text.slice(s, e) + '@' + s)).toEqual([`github@${text.lastIndexOf('github')}`])
    expect(linkMentions('see https://github.com/foo', 'github')).toBe('see https://github.com/foo')
    expect(linkMentions('https://x.com/2026-11-24/ and x.com/2026-11-24', '2026-11-24')).toBe(
      'https://x.com/2026-11-24/ and x.com/2026-11-24',
    )
    // Punctuation that only ends the phrase still counts.
    expect(linkMentions('on 2026-11-24. Then github: done', '2026-11-24')).toBe('on [[2026-11-24]]. Then github: done')
    expect(linkMentions('github: done (github/)', 'github')).toBe('[[github]]: done ([[github]]/)')
  })

  it('findMentions stays linear on a long run with no whitespace', () => {
    const blob = 'x'.repeat(60000)
    const t0 = performance.now()
    expect(findMentions(`deep learning ${blob}`, 'Deep Learning')).toEqual([[0, 13]])
    expect(findMentions(`deep learning ${'a://'.repeat(15000)} ${blob}www.`, 'Deep Learning')).toEqual([[0, 13]])
    // A loose bound, so a slow or shared core never flakes it: the linear scan
    // takes milliseconds, the quadratic one (~10^9 steps here) many seconds.
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('findMentions skips hyphenated words and titles that would wrap into other brackets', () => {
    expect(linkMentions('notes on deep-sea vents, sea-deep, deep - sea', 'deep')).toBe('notes on deep-sea vents, sea-deep, [[deep]] - sea')
    expect(findMentions('see foo] here', 'foo]')).toEqual([])
    expect(findMentions('see [foo here', '[foo')).toEqual([])
    const long = 'w'.repeat(501)
    expect(findMentions(`see ${long} here`, long)).toEqual([])
  })

  it('linkMentions wraps each mention as typed', () => {
    expect(linkMentions('deep learning and Deep  Learning, [[deep learning]]', 'Deep Learning')).toBe(
      '[[deep learning]] and [[Deep  Learning]], [[deep learning]]',
    )
    expect(linkMentions('nothing here', 'Deep Learning')).toBe('nothing here')
  })

  it('openLinkAt finds an unclosed link or a tag being typed', () => {
    expect(openLinkAt('see [[Dee', 9)).toEqual({ kind: 'link', query: 'Dee', start: 6 })
    expect(openLinkAt('see [[Dee]]', 9)).toEqual({ kind: 'link', query: 'Dee', start: 6 })
    expect(openLinkAt('see [[Deep]] now', 16)).toBeNull()
    expect(openLinkAt('tag #pap', 8)).toEqual({ kind: 'tag', query: 'pap', start: 5 })
    expect(openLinkAt('#[[two wo', 9)).toEqual({ kind: 'tag', query: 'two wo', start: 3 })
    expect(openLinkAt('url.com#x', 9)).toBeNull()
  })

  it('openLinkAt opens no tag list inside a finished tag, and reads "#[[" as parseLinks does (M39)', () => {
    // Inside a closed #[[…]] with text left before the ]]: no list.
    expect(openLinkAt('plan #[[Deep Work]]', 'plan #[[Deep'.length)).toBeNull()
    expect(openLinkAt('plan #[[Deep Work]]', 'plan #[['.length)).toBeNull()
    // Right before the ]] (where typing "[[" leaves the caret): it opens.
    expect(openLinkAt('#[[Deep]]', 7)).toEqual({ kind: 'tag', query: 'Deep', start: 3 })
    // A ]] past a newline or a later [[ is another link's: still unclosed.
    expect(openLinkAt('#[[Dee x\n]]', 6)).toEqual({ kind: 'tag', query: 'Dee', start: 3 })
    expect(openLinkAt('#[[Dee [[y]]', 6)).toEqual({ kind: 'tag', query: 'Dee', start: 3 })
    // Inside a #word (a tag-word character after the caret): no list; at its end it opens.
    expect(openLinkAt('call #work', 'call #wo'.length)).toBeNull()
    expect(openLinkAt('call #work now', 'call #work'.length)).toEqual({ kind: 'tag', query: 'work', start: 6 })
    // "#[[" glued to a word is no tag (parseLinks agrees): a page link.
    expect(openLinkAt('todo:#[[Deep', 12)).toEqual({ kind: 'link', query: 'Deep', start: 8 })
    expect(parseLinks('todo:#[[Deep]]').map((t) => t.type)).toEqual(['text', 'link'])
    expect(openLinkAt('(#[[Deep', 8)).toEqual({ kind: 'tag', query: 'Deep', start: 4 })
    // A letter outside the BMP is a tag-word character too.
    expect(openLinkAt('#𠮷野家', 1)).toBeNull()
    expect(openLinkAt('#𠮷野家 x', 5)).toEqual({ kind: 'tag', query: '𠮷野家', start: 1 }) // 𠮷 is two units
    expect(openLinkAt('#a𝒜', 2)).toBeNull()
    expect(tagWordEnd('#𠮷野家 x', 1)).toBe(5)
    // Links are unchanged: the list opens inside a closed [[…]].
    expect(openLinkAt('see [[Deep Work]]', 'see [[Deep'.length)).toEqual({ kind: 'link', query: 'Deep', start: 6 })
  })

  it('bareTagTellsWhichNamesNeedBrackets', () => {
    expect(['inbox', 'reading-list', '2026/q4', 'déjà_vu'].every(bareTag)).toBe(true)
    expect(['C++', 'Q&A', 'foo.bar', 'a b', ''].some(bareTag)).toBe(false)
  })

  it('retitleLinksRewritesLinksToTheOldKeyOnlyAndLeavesTags', () => {
    const k = 'deep learning'
    // Tags are no links (M39): #[[Deep learning]] stays as typed.
    expect(retitleLinks('see [[deep  Learning]], #[[Deep learning]] and [[Other]]', k, 'Neural Nets')).toBe(
      'see [[Neural Nets]], #[[Deep learning]] and [[Other]]',
    )
    expect(retitleLinks('#ml and (#ML) #mlx [[ml]]', 'ml', 'machine-learning')).toBe('#ml and (#ML) #mlx [[machine-learning]]')
    // The new title is stored normalized; text outside links is kept as is.
    expect(retitleLinks('a  [[x]]\n#x b', 'x', '  Y  z ')).toBe('a  [[Y z]]\n#x b')
    // Malformed syntax and URL fragments are not links.
    expect(retitleLinks('[[x] url.com#x [[]]', 'x', 'Y')).toBe('[[x] url.com#x [[]]')
    // The result parses back to the new title; the tags keep the old key.
    const out = retitleLinks('[[x]] #x #[[x]]', 'x', 'New Title')
    expect(refKeys(out)).toEqual(['new title'])
    expect(tagKeys(out)).toEqual(['x'])
  })
})

describe('the Go export agrees', () => {
  it('linksMatchTheGoExportFixture', () => {
    // internal/strata/export/links.go is a Go copy of parseLinks, titleKey and
    // pageIdFor, used to rewrite links on export; both assert this table.
    const fx = JSON.parse(readFileSync('../../internal/strata/export/testdata/links_fixture.json', 'utf8')) as {
      parse: { text: string; tokens: { type: string; title: string; raw: string }[] }[]
      keys: { title: string; key: string; id: string }[]
    }
    expect(fx.parse.length).toBeGreaterThan(10)
    for (const c of fx.parse) {
      const got = parseLinks(c.text).flatMap((t) => (t.type === 'text' ? [] : [{ type: t.type, title: t.title, raw: t.raw }]))
      expect({ text: c.text, tokens: got }).toEqual({ text: c.text, tokens: c.tokens })
    }
    for (const k of fx.keys) {
      expect({ title: k.title, key: titleKey(k.title), id: pageIdFor(k.title) }).toEqual(k)
    }
  })
})
