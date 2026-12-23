import type { Suggestion } from './suggest'

// LinkSuggest: the list under a block while a link (page titles) or a tag
// (existing tags, M39) is being typed.
// Rows act on pointer-down with the default prevented, so the textarea keeps
// focus and the phone keyboard stays up.
export function LinkSuggest({
  items,
  kind = 'link',
  selected,
  onPick,
}: {
  items: Suggestion[]
  kind?: 'link' | 'tag'
  selected: number
  onPick: (s: Suggestion) => void
}) {
  if (items.length === 0) return null
  return (
    <ul role="listbox" aria-label={kind === 'tag' ? 'Tag suggestions' : 'Link suggestions'} className="mt-1 max-w-md overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
      {items.map((s, i) => (
        <li
          key={`${s.isNew ? 'new' : 'page'}:${s.title}`}
          role="option"
          aria-selected={i === selected}
          className={`flex min-h-[2.75rem] cursor-pointer items-center px-3 text-sm ${i === selected ? 'bg-gray-100' : ''}`}
          onPointerDown={(e) => {
            e.preventDefault()
            onPick(s)
          }}
        >
          {s.isNew ? (
            <span>
              <span className="text-gray-500">{kind === 'tag' ? 'New tag: ' : 'New page: '}</span>
              {s.title}
            </span>
          ) : kind === 'tag' ? (
            `#${s.title}`
          ) : (
            s.title
          )}
        </li>
      ))}
    </ul>
  )
}
