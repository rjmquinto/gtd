import { parseLinks } from '../domain/links'
import { navigate, pagePath } from '../nav'

// BlockView: a block's text as read, not edited — each [[link]] and #tag is a
// link to its page. The brackets stay in the text (shown faintly), so what is
// displayed is exactly what is stored. `marks` (M32) highlights ranges of plain
// text, such as unlinked mentions.
export function BlockView({ text, marks = [] }: { text: string; marks?: [number, number][] }) {
  if (text === '') return <span className="text-gray-300">&#8203;</span>
  return (
    <>
      {parseLinks(text).map((t) => {
        if (t.type === 'text') return <span key={t.start}>{marked(t.text, t.start, marks)}</span>
        const open = t.type === 'link' ? '[[' : t.raw.startsWith('#[[') ? '#[[' : '#'
        const close = t.raw.endsWith(']]') ? ']]' : ''
        const inner = t.raw.slice(open.length, t.raw.length - close.length)
        return (
          <span key={t.start}>
            {open !== '#' && <span className="text-gray-300">{open}</span>}
            <a
              href={pagePath(t.title)}
              data-link-title={t.title}
              className={t.type === 'tag' ? 'text-sky-700 hover:underline' : 'text-blue-700 hover:underline'}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                navigate(pagePath(t.title))
              }}
            >
              {open === '#' ? '#' : ''}
              {inner}
            </a>
            {close && <span className="text-gray-300">{close}</span>}
          </span>
        )
      })}
    </>
  )
}

// marked splits a plain-text token at the marks that fall inside it.
function marked(text: string, offset: number, marks: [number, number][]) {
  const inside = marks.filter(([s, e]) => s >= offset && e <= offset + text.length).sort((a, b) => a[0] - b[0])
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

