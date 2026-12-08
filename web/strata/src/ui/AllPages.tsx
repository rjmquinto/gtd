import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { allPages, pageList, type PageSort, type PageSummary } from '../db/queries'
import { localToday } from '../domain/dates'
import { parseHLC } from '../sync/hlc'
import { navigate, pagePath } from '../nav'

const SORTS: { value: PageSort; label: string }[] = [
  { value: 'edited', label: 'Last edited' },
  { value: 'title', label: 'Title' },
  { value: 'refs', label: 'References' },
]

// editedDay: the local day of an HLC, or '' if it is not one.
function editedDay(hlc: string): string {
  try {
    return localToday(parseHLC(hlc).time())
  } catch {
    return ''
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// AllPages (M33): every written page that is not a daily note, at /pages —
// filtered by title, sorted by last edit (default), title or references.
// allPages reads every block, and runs only while this screen is open.
export function AllPages() {
  const pages = useLiveQuery(() => allPages(), [])
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<PageSort>('edited')
  if (pages === undefined) return null
  const shown = pageList(pages, filter, sort)
  return (
    <main className="space-y-4">
      <h1 className="text-2xl font-semibold">All pages</h1>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by title"
          aria-label="Filter pages"
          className="min-h-[2.75rem] min-w-0 flex-1 rounded border border-gray-300 px-3"
        />
        <label className="flex items-center gap-1 text-sm text-gray-600">
          Sort by
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as PageSort)}
            className="min-h-[2.75rem] rounded border border-gray-300 px-2"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {pages.length === 0 ? (
        <p className="text-sm text-gray-500">
          No pages yet. Link one from a note with [[Title]] or #tag, open it, and write on it.
        </p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-gray-500">No pages match &ldquo;{filter.trim()}&rdquo;.</p>
      ) : (
        <ul aria-label="Pages" className="divide-y divide-gray-100">
          {shown.map((p) => (
            <Row key={p.id} page={p} />
          ))}
        </ul>
      )}
    </main>
  )
}

function Row({ page }: { page: PageSummary }) {
  const day = editedDay(page.edited)
  return (
    <li>
      <a
        href={pagePath(page.title)}
        onClick={(e) => {
          e.preventDefault()
          navigate(pagePath(page.title))
        }}
        className="flex min-h-[2.75rem] flex-col justify-center py-2 hover:bg-gray-50"
      >
        <span className="font-medium text-blue-700">{page.title}</span>
        <span className="text-xs text-gray-500">
          {plural(page.blocks, 'block')} · {plural(page.refs, 'reference')}
          {day && ` · edited ${day}`}
        </span>
      </a>
    </li>
  )
}
