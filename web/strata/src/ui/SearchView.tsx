import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { MAX_RESULTS, search, type PageHit, type SearchResult } from '../db/queries'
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
// References: a tap opens the block at /b/<id>. The query lives in the URL;
// typing replaces the history entry, so Back leaves search in one step and
// returns to it, with the query, from a result.
export function SearchView({ q }: { q: string }) {
  const [value, setValue] = useState(q)
  const [debounced, setDebounced] = useState(q)
  // written: the query this screen last put in the URL, so a change it did
  // not make (Back between two searches) is told apart and shown.
  const written = useRef(q)
  const box = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (q === written.current) return
    written.current = q
    setValue(q)
    setDebounced(q)
  }, [q])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [value])

  // The URL follows the debounced query, not every keystroke: WebKit refuses
  // more than 100 history calls in 30 s (holding Backspace).
  useEffect(() => {
    if (debounced === written.current) return
    written.current = debounced
    navigate(searchPath(debounced), { replace: true })
  }, [debounced])

  // flush: put the box's query in ?q= now, not after the debounce — before a
  // click in the results opens one, before any other navigation leaves the
  // screen (the header's links) and when the page is hidden (a reload), so
  // Back returns to what was typed.
  const valueRef = useRef(value)
  valueRef.current = value
  const flush = useCallback(() => {
    if (readRoute().kind !== 'search' || valueRef.current === written.current) return
    written.current = valueRef.current
    navigate(searchPath(valueRef.current), { replace: true })
  }, [])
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

  // The scan reads every block, so it runs only for a query with terms.
  const active = parseQuery(debounced).length > 0
  // The words past MAX_TERMS are ignored: say so rather than drop them silently.
  const capped = queryTerms(debounced).length > MAX_TERMS
  const result = useLiveQuery(() => (active ? search(debounced) : Promise.resolve(null)), [debounced, active])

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
      <div
        ref={results}
        className="space-y-6"
        // Opening a result within the debounce: first put the box's query in
        // ?q=, so Back returns to what was typed, not an older query.
        onClickCapture={flush}
      >
        {!active ? (
          <p className="text-sm text-gray-500">Type to search pages and notes</p>
        ) : result && result.q === debounced ? (
          // Until the new query's scan is done, show nothing rather than the
          // last query's results (a stale "Nothing matches" or "New page").
          <Results result={result} />
        ) : null}
      </div>
    </main>
  )
}

function Results({ result }: { result: SearchResult }) {
  const { q, title } = result
  // Not a title with an inner quote (the query had a phrase in it), nor a
  // date — ISO or a daily heading's friendly name: that day is a daily note.
  const offerNew =
    !result.exact &&
    validTitle(title) &&
    bracketSafe(title) &&
    !title.includes('"') &&
    !isISODate(title) &&
    parseFriendlyDay(title) === null
  const none = result.pages.length === 0 && result.total === 0
  return (
    <>
      {none && <p className="text-sm text-gray-500">Nothing matches &ldquo;{q.trim()}&rdquo;.</p>}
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
