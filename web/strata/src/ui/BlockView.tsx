import { parseLinks, titleKey } from '../domain/links'
import { navigate, pagePath, plainClick, searchPath } from '../nav'

// BlockView: a block's text as read, not edited — each [[link]] is a link to
// its page, each #tag (M39) a link to search filtered by that tag. The brackets stay in the text (shown faintly), so what is
// displayed is exactly what is stored. `marks` (M32) highlights ranges of the
// text, such as unlinked mentions; a range may cover a link's text and
// brackets too (M34, search matches).
export function BlockView({ text, marks = [] }: { text: string; marks?: [number, number][] }) {
  if (text === '') return <span className="text-gray-300">&#8203;</span>
  return (
    <>
      {parseLinks(text).map((t) => {
        if (t.type === 'text') return <span key={t.start}>{marked(t.text, t.start, marks)}</span>
        const open = t.type === 'link' ? '[[' : t.raw.startsWith('#[[') ? '#[[' : '#'
        const close = t.raw.endsWith(']]') ? ']]' : ''
        const inner = t.raw.slice(open.length, t.raw.length - close.length)
        // A tag's # is part of the link; [[ and ]] sit outside it.
        const shown = open === '#' ? t.raw.slice(0, t.raw.length - close.length) : inner
        const shownAt = open === '#' ? t.start : t.start + open.length
        const to = t.type === 'tag' ? searchPath('', [titleKey(t.title)]) : pagePath(t.title)
        return (
          <span key={t.start}>
            {open !== '#' && <span className="text-gray-300">{marked(open, t.start, marks)}</span>}
            <a
              href={to}
              data-link-title={t.type === 'link' ? t.title : undefined}
              data-tag={t.type === 'tag' ? titleKey(t.title) : undefined}
              className={t.type === 'tag' ? 'text-sky-700 hover:underline' : 'text-blue-700 hover:underline'}
              onClick={(e) => {
                // Never the view's own click (which starts editing).
                e.stopPropagation()
                // A modified click (new tab or window) is the browser's.
                if (!plainClick(e)) return
                e.preventDefault()
                navigate(to)
              }}
            >
              {marked(shown, shownAt, marks)}
            </a>
            {close && <span className="text-gray-300">{marked(close, t.end - close.length, marks)}</span>}
          </span>
        )
      })}
    </>
  )
}

// marked splits a piece of the text, which starts at offset, at the marks
// that overlap it, each clipped to the piece.
function marked(text: string, offset: number, marks: [number, number][]) {
  const end = offset + text.length
  const inside = marks
    .filter(([s, e]) => s < end && e > offset)
    .map(([s, e]): [number, number] => [Math.max(s, offset), Math.min(e, end)])
    .sort((a, b) => a[0] - b[0])
    // Overlapping or touching marks ("Foo" and "Foo Bar") become one, so no
    // text is drawn twice.
    .reduce<[number, number][]>((acc, [s, e]) => {
      const last = acc[acc.length - 1]
      if (last && s <= last[1]) last[1] = Math.max(last[1], e)
      else acc.push([s, e])
      return acc
    }, [])
  if (inside.length === 0) return text
  const out: (string | JSX.Element)[] = []
  let at = 0
  for (const [s, e] of inside) {
    out.push(text.slice(at, s - offset))
    out.push(
      <mark key={s} className="rounded bg-yellow-100 px-0.5 text-inherit">
        {text.slice(s - offset, e - offset)}
      </mark>,
    )
    at = e - offset
  }
  out.push(text.slice(at))
  return out
}

