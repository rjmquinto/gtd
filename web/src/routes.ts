// Pure route parsing and the share-payload -> item mapping. No DOM writes, no
// Dexie. `readRoute` reads `window.location` by default but takes an override so
// it is trivially testable.

export interface SharePayload {
  title: string
  text: string
  url: string
}

export type EngageList = 'next' | 'waiting' | 'someday' | 'scheduled'

export interface EngageFilters {
  list: EngageList // default 'next'
  contextIds: string[] // OR within; [] = all
}

export type Route =
  | { kind: 'app' }
  | { kind: 'capture' }
  | { kind: 'share'; payload: SharePayload }
  | { kind: 'inbox' }
  | { kind: 'clarify' }
  | { kind: 'engage'; filters: EngageFilters }
  | { kind: 'projects' }
  | { kind: 'project'; id: string }
  | { kind: 'more' }

const ENGAGE_LISTS: readonly EngageList[] = [
  'next',
  'waiting',
  'someday',
  'scheduled',
]

// parseEngageFilters reads /engage's ?list= and ?ctx= query params. It is pure
// and never throws: an unknown list falls back to 'next', missing/garbage ctx to
// []. Legacy params (?time=, ?energy=, ?est=) are simply ignored.
export function parseEngageFilters(search: string): EngageFilters {
  const q = new URLSearchParams(search)
  const rawList = q.get('list') ?? ''
  const list = (ENGAGE_LISTS as readonly string[]).includes(rawList)
    ? (rawList as EngageList)
    : 'next'
  const contextIds = (q.get('ctx') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return { list, contextIds }
}

// engageSearch is the inverse of parseEngageFilters — the search string
// navigate() uses to reflect a filter change into the URL.
export function engageSearch(f: EngageFilters): string {
  const q = new URLSearchParams()
  q.set('list', f.list)
  if (f.contextIds.length > 0) q.set('ctx', f.contextIds.join(','))
  return '?' + q.toString()
}

export function readRoute(
  loc: Pick<Location, 'pathname' | 'search'> = window.location,
): Route {
  if (loc.pathname === '/capture') return { kind: 'capture' }
  if (loc.pathname === '/inbox') return { kind: 'inbox' }
  if (loc.pathname === '/clarify') return { kind: 'clarify' }
  if (loc.pathname === '/engage') {
    return { kind: 'engage', filters: parseEngageFilters(loc.search) }
  }
  if (loc.pathname === '/projects') return { kind: 'projects' }
  if (loc.pathname.startsWith('/projects/')) {
    const id = loc.pathname.slice('/projects/'.length)
    return id ? { kind: 'project', id } : { kind: 'projects' }
  }
  if (loc.pathname === '/more') return { kind: 'more' }
  if (loc.pathname === '/share') {
    const q = new URLSearchParams(loc.search)
    const payload: SharePayload = {
      title: q.get('title') ?? '',
      text: q.get('text') ?? '',
      url: q.get('url') ?? '',
    }
    // A stray navigation to /share must not create an empty item.
    if (
      payload.title.trim() === '' &&
      payload.text.trim() === '' &&
      payload.url.trim() === ''
    ) {
      return { kind: 'capture' }
    }
    return { kind: 'share', payload }
  }
  return { kind: 'app' }
}

export interface SharedItemFields {
  title: string
  note: string
  sourceKey: string
}

const URL_RE = /https?:\/\/\S+/

// truncateScalars cuts to `max` Unicode scalar values, never UTF-16 code units —
// `String.prototype.slice` would split an astral character into a lone surrogate,
// and the server's UTF-8 rune count would then disagree with ours.
function truncateScalars(s: string, max: number): string {
  const arr = Array.from(s)
  return arr.length > max ? arr.slice(0, max).join('') : s
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

// sharedItemFields maps a Web Share Target payload to an inbox item. Returns null
// when every param is blank after trimming.
export function sharedItemFields(p: SharePayload): SharedItemFields | null {
  const rawTitle = p.title.trim()
  const rawText = p.text.trim()
  const rawUrl = p.url.trim()
  if (rawTitle === '' && rawText === '' && rawUrl === '') return null

  let url = rawUrl
  let body = rawText
  if (url === '') {
    const m = rawText.match(URL_RE)
    if (m) {
      const at = m.index ?? 0
      url = m[0]
      body = (rawText.slice(0, at) + rawText.slice(at + m[0].length)).trim()
    }
  }

  const titleSource = rawTitle || body || url || 'Shared'
  const title = truncateScalars(collapseWhitespace(titleSource), 500)

  const noteParts: string[] = []
  if (url !== '') noteParts.push(url) // invariant: a found URL is always in the note
  if (rawText !== '' && rawText !== title) noteParts.push(p.text)
  const note = truncateScalars(noteParts.join('\n').trim(), 100_000)

  const sourceKey = [p.title, p.text, p.url].join(' ')
  return { title, note, sourceKey }
}
