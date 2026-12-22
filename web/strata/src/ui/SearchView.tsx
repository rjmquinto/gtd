import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { MAX_RESULTS, search, tagCounts, type PageHit, type SearchResult, type TagCount } from '../db/queries'
import { friendlyDay, parseFriendlyDay } from '../domain/dates'
import { bracketSafe, validTitle } from '../domain/links'
import { MAX_TERMS, parseQuery, queryTerms } from '../domain/search'
import { isISODate } from '../domain/validate'
import { cameFromHistory, FOCUS_SEARCH, navigate, onBeforeNavigate, readRoute, pagePath, plainClick, searchPath } from '../nav'
import { Group } from './References'

const DEBOUNCE_MS = 150

// SearchView (M34): /search?q=… — every word must start a word in a page
// title or a block, in any order, case and accents ignored; a "quoted phrase"
// must appear as typed. Matching pages first ("New page: …" when no title is
// the query), then the matching blocks grouped by page, read-only as under
// References: a tap opens the block at /b/<id>. A row of tag chips (M39)
// above the results narrows them to blocks carrying every picked tag. The
// query and the picked tags live in the URL; typing and picking replace the
// history entry, so Back leaves search in one step and returns to it, with
// the query and the tags, from a result.
export function SearchView({ q, tags }: { q: string; tags: string[] }) {
  const [value, setValue] = useState(q)
  const [debounced, setDebounced] = useState(q)
  const [picked, setPicked] = useState(tags)
  // written / writtenTags: the query and tags this screen last put in the
  // URL, so a change it did not make (Back between two searches) is told
  // apart and shown.
  const written = useRef(q)
  const tagsKey = tags.join('\n')
  const writtenTags = useRef(tagsKey)
  const box = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (q === written.current) return
    written.current = q
    setValue(q)
    setDebounced(q)
  }, [q])

  useEffect(() => {
    if (tagsKey === writtenTags.current) return
    writtenTags.current = tagsKey
    setPicked(tagsKey === '' ? [] : tagsKey.split('\n'))
  }, [tagsKey])

  const pickedRef = useRef(picked)
  pickedRef.current = picked
  const write = useCallback((query: string, keys: string[]) => {
    written.current = query
    writtenTags.current = keys.join('\n')
    navigate(searchPath(query, keys), { replace: true })
  }, [])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [value])

  // The URL follows the debounced query, not every keystroke: WebKit refuses
  // more than 100 history calls in 30 s (holding Backspace).
  useEffect(() => {
    if (debounced === written.current) return
    write(debounced, pickedRef.current)
  }, [debounced, write])

  // flush: put the box's query in ?q= now, not after the debounce — before a
  // click in the results opens one, before any other navigation leaves the
  // screen (the header's links) and when the page is hidden (a reload), so
  // Back returns to what was typed.
  const valueRef = useRef(value)
  valueRef.current = value
  const flush = useCallback(() => {
    if (readRoute().kind !== 'search') return
    if (valueRef.current === written.current && pickedRef.current.join('\n') === writtenTags.current) return
    write(valueRef.current, pickedRef.current)
  }, [write])

  // setTags: pick or drop tags (M39). The URL follows at once, with the
  // box's current query.
  const setTags = useCallback(
    (keys: string[]) => {
      pickedRef.current = keys
      setPicked(keys)
      write(valueRef.current, keys)
    },
    [write],
  )
  useEffect(() => {
    const off = onBeforeNavigate(flush)
    window.addEventListener('pagehide', flush)
    return () => {
      off()
      window.removeEventListener('pagehide', flush)
    }
  }, [flush])

  useEffect(() => {
    // Not when Back (or forward) returned here: on a phone the keyboard would
    // cover the results the user came back to.
    if (!cameFromHistory()) box.current?.focus()
    const focus = () => {
      box.current?.focus()
      box.current?.select()
    }
    window.addEventListener(FOCUS_SEARCH, focus)
    return () => window.removeEventListener(FOCUS_SEARCH, focus)
  }, [])

  // The scan reads every block, so it runs only for a query with terms or
  // picked tags.
  const pickedKey = picked.join('\n')
  const active = parseQuery(debounced).length > 0 || picked.length > 0
  // The words past MAX_TERMS are ignored: say so rather than drop them silently.
  const capped = queryTerms(debounced).length > MAX_TERMS
  const result = useLiveQuery(
    () => (active ? search(debounced, picked) : Promise.resolve(null)),
    [debounced, active, pickedKey],
  )
  // The tags to offer: one scan of live blocks, only while this screen is open.
  const counts = useLiveQuery(tagCounts, [])

  return (
    <main className="space-y-4">
      <input
        ref={box}
        type="search"
        value={value}
        onChange={(e) => {
          const v = e.target.value
          setValue(v)
        }}
        onKeyDown={(e) => {
          // While an IME is composing, ↓ picks among its candidates.
          if (e.key !== 'ArrowDown' || e.nativeEvent.isComposing) return
          const first = results.current?.querySelector<HTMLElement>('a[href], button')
          if (!first) return
          e.preventDefault()
          first.focus()
        }}
        placeholder="Search pages and notes"
        aria-label="Search notes"
        autoComplete="off"
        className="min-h-[2.75rem] w-full rounded border border-gray-300 px-3"
      />
      {capped && <p className="text-sm text-gray-500">Only the first {MAX_TERMS} words are searched.</p>}
      {counts && <TagChips counts={counts} picked={picked} onChange={setTags} />}
      <div
        ref={results}
        className="space-y-6"
        // Opening a result within the debounce: first put the box's query in
        // ?q=, so Back returns to what was typed, not an older query.
        onClickCapture={flush}
      >
        {!active ? (
          <p className="text-sm text-gray-500">Type to search pages and notes</p>
        ) : result && result.q === debounced && result.tags.join('\n') === pickedKey ? (
          // Until the new query's scan is done, show nothing rather than the
          // last query's results (a stale "Nothing matches" or "New page").
          <Results result={result} names={counts ?? []} onClearTags={() => setTags([])} />
        ) : null}
      </div>
    </main>
  )
}

const MAX_CHIPS = 12

// tagLabel: a picked key's name as typed (the tag list's), else the key.
const tagLabel = (key: string, names: TagCount[]) => `#${names.find((t) => t.key === key)?.name ?? key}`

// TagChips (M39): the picked tags first (each with ✕), then the others —
// #inbox first, then the most used — the first MAX_CHIPS of them unless
// "More tags" is open. A chip is a 44 px toggle.
function TagChips({ counts, picked, onChange }: { counts: TagCount[]; picked: string[]; onChange: (keys: string[]) => void }) {
  const [more, setMore] = useState(false)
  const rest = counts.filter((t) => !picked.includes(t.key))
  const shown = more ? rest : rest.slice(0, MAX_CHIPS)
  const chip = 'min-h-[2.75rem] rounded-full border px-3 text-sm'
  return (
    <div role="group" aria-label="Filter by tag" className="flex flex-wrap gap-2">
      {picked.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed="true"
          aria-label={`${tagLabel(key, counts)}, remove filter`}
          onClick={() => onChange(picked.filter((k) => k !== key))}
          className={`${chip} border-sky-600 bg-sky-50 font-medium text-sky-800`}
        >
          {tagLabel(key, counts)} <span aria-hidden="true">✕</span>
        </button>
      ))}
      {shown.map((t) => (
        <button
          key={t.key}
          type="button"
          aria-pressed="false"
          onClick={() => onChange([...picked, t.key])}
          className={`${chip} border-gray-300 text-sky-700 hover:bg-gray-50`}
        >
          #{t.name} <span className="text-xs text-gray-500">{t.count}</span>
        </button>
      ))}
      {rest.length > MAX_CHIPS && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`${chip} border-transparent text-gray-600 underline`}>
          {more ? 'Fewer tags' : `More tags (${rest.length - MAX_CHIPS})`}
        </button>
      )}
    </div>
  )
}

function Results({ result, names, onClearTags }: { result: SearchResult; names: TagCount[]; onClearTags: () => void }) {
  const { q, title } = result
  const tagged = result.tags.length > 0
  // Not a title with an inner quote (the query had a phrase in it), nor a
  // date — ISO or a daily heading's friendly name: that day is a daily note —
  // nor one starting with "#", which reads as a tag (M39). Never while
  // filtering by tag: the filter is about blocks.
  const offerNew =
    !tagged &&
    !result.exact &&
    validTitle(title) &&
    bracketSafe(title) &&
    !title.includes('"') &&
    !title.startsWith('#') &&
    !isISODate(title) &&
    parseFriendlyDay(title) === null
  const none = result.pages.length === 0 && result.total === 0
  const words = q.trim()
  return (
    <>
      {none && !tagged && <p className="text-sm text-gray-500">Nothing matches &ldquo;{words}&rdquo;.</p>}
      {none && tagged && (
        <div className="space-y-2">
          <p className="text-sm text-gray-500">
            No blocks tagged {result.tags.map((k) => tagLabel(k, names)).join(' and ')}
            {parseQuery(q).length > 0 && <> match &ldquo;{words}&rdquo;</>}.
          </p>
          <button type="button" onClick={onClearTags} className="min-h-[2.75rem] rounded border border-gray-300 px-3 text-sm hover:bg-gray-50">
            Clear tags
          </button>
        </div>
      )}
      {(result.pages.length > 0 || offerNew) && (
        <section aria-label="Pages" className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Pages</h2>
          <ul className="divide-y divide-gray-100">
            {offerNew && (
              <li>
                <RowLink to={pagePath(title)}>
                  <span className="text-gray-600">New page: </span>
                  <span className="font-medium text-blue-700">{title}</span>
                </RowLink>
              </li>
            )}
            {result.pages.map((p) => (
              <PageRow key={p.id} page={p} />
            ))}
          </ul>
          {result.pageTotal > result.pages.length && (
            <p className="text-sm text-gray-500">
              Showing the first {result.pages.length} of {result.pageTotal} pages.
            </p>
          )}
        </section>
      )}
      {result.total > 0 && (
        <section aria-label="Blocks" className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            Blocks <span className="font-normal">({result.total})</span>
          </h2>
          {result.groups.map((g) => (
            <Group key={g.pageId} group={g} marks={result.marks} />
          ))}
          {result.total > MAX_RESULTS && (
            <p className="text-sm text-gray-500">
              Showing the {MAX_RESULTS} most recently edited of {result.total}.
            </p>
          )}
        </section>
      )}
    </>
  )
}

function RowLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={to}
      onClick={(e) => {
        // A modified click (new tab or window) is the browser's.
        if (!plainClick(e)) return
        e.preventDefault()
        navigate(to)
      }}
      className="flex min-h-[2.75rem] flex-col justify-center py-2 hover:bg-gray-50"
    >
      {children}
    </a>
  )
}

// PageRow: a matching page; a daily note by its friendly name, its ISO date
// beside it (either may be what matched).
function PageRow({ page }: { page: PageHit }) {
  return (
    <li>
      <RowLink to={pagePath(page.title)}>
        {page.day ? (
          <span>
            <span className="font-medium text-blue-700">
              <Highlighted text={friendlyDay(page.day)} marks={page.dayMarks} />
            </span>{' '}
            <span className="text-xs text-gray-500">
              <Highlighted text={page.title} marks={page.titleMarks} />
            </span>
          </span>
        ) : (
          <span className="font-medium text-blue-700">
            <Highlighted text={page.title} marks={page.titleMarks} />
          </span>
        )}
      </RowLink>
    </li>
  )
}

function Highlighted({ text, marks }: { text: string; marks: [number, number][] }) {
  const out: (string | JSX.Element)[] = []
  let at = 0
  for (const [s, e] of marks) {
    out.push(text.slice(at, s))
    out.push(
      <mark key={s} className="rounded bg-yellow-100 px-0.5 text-inherit">
        {text.slice(s, e)}
      </mark>,
    )
    at = e
  }
  out.push(text.slice(at))
  return <>{out}</>
}
