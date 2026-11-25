import { parseLinks } from '../domain/links'
import { navigate, pagePath } from '../nav'

// BlockView: a block's text as read, not edited — each [[link]] and #tag is a
// link to its page. The brackets stay in the text (shown faintly), so what is
// displayed is exactly what is stored.
export function BlockView({ text }: { text: string }) {
  if (text === '') return <span className="text-gray-300">&#8203;</span>
  return (
    <>
      {parseLinks(text).map((t) => {
        if (t.type === 'text') return <span key={t.start}>{t.text}</span>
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
