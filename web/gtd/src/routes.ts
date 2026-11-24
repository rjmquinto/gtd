// Pure route parsing and the share-payload -> item mapping. No DOM writes, no
// Dexie. `readRoute` reads `window.location` by default but takes an override so
// it is trivially testable.

import {
  MAX_TEXT_LEN,
  MAX_TITLE_LEN,
  ellipsize,
  isBlank,
  truncateRunes,
} from './domain/validate'

export interface SharePayload {
  title: string
  text: string
  url: string
}

export type EngageList = 'next' | 'waiting' | 'someday' | 'scheduled'

export interface EngageFilters {
  list: EngageList // default 'scheduled' (1.6.1; was 'next' in M12)
  contextIds: string[] // OR within; [] = all
  untagged: boolean // M13: the "None" chip. OR-combined with contextIds.
}

export type Route =
  | { kind: 'app' }
  | { kind: 'capture' }
  | { kind: 'share'; payload: SharePayload }
  | { kind: 'inbox' }
  | { kind: 'clarify' }
  | { kind: 'engage'; filters: EngageFilters }
  // M18: the full-screen task editor. It carries the list filters it was opened
  // from so that leaving lands on the same tab.
  | { kind: 'engageItem'; id: string; filters: EngageFilters }
  // M21: an Engage task made a project — Clarify's Project step for a task
  // that is already organised. Carries the filters for the same reason.
  | { kind: 'engageToProject'; id: string; filters: EngageFilters }
  | { kind: 'projects' }
  // M20: the full-screen new-project form; `title` is carried from the
  // Projects tab's input (?title=).
  | { kind: 'newProject'; title: string }
  | { kind: 'project'; id: string }
  | { kind: 'more' }
  // M23: project templates, reached from More. /templates lists them,
  // /templates/new and /templates/<id> open the editor.
  | { kind: 'templates' }
  | { kind: 'newTemplate' }
  | { kind: 'template'; id: string }

const ENGAGE_LISTS: readonly EngageList[] = [
  'next',
  'waiting',
  'someday',
  'scheduled',
]

// parseEngageFilters reads /engage's ?list= and ?ctx= query params. It is pure
// and never throws: an unknown list falls back to 'scheduled', missing/garbage ctx to
// []. Legacy params (?time=, ?energy=, ?est=) are simply ignored.
export function parseEngageFilters(search: string): EngageFilters {
  const q = new URLSearchParams(search)
  const rawList = q.get('list') ?? ''
  const list = (ENGAGE_LISTS as readonly string[]).includes(rawList)
    ? (rawList as EngageList)
    : 'scheduled'
  const contextIds = (q.get('ctx') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const untagged = q.get('untagged') === '1'
  return { list, contextIds, untagged }
}

// engageSearch is the inverse of parseEngageFilters — the search string
// navigate() uses to reflect a filter change into the URL.
export function engageSearch(f: EngageFilters): string {
  const q = new URLSearchParams()
  q.set('list', f.list)
  if (f.contextIds.length > 0) q.set('ctx', f.contextIds.join(','))
  if (f.untagged) q.set('untagged', '1')
  return '?' + q.toString()
}

// engageItemPath is the editor's URL for one item, keeping the list filters.
export function engageItemPath(id: string, f: EngageFilters): string {
  return '/engage/item/' + encodeURIComponent(id) + engageSearch(f)
}

// engageProjectPath is the make-it-a-project step's URL for one task (M21).
export function engageProjectPath(id: string, f: EngageFilters): string {
  return '/engage/project/' + encodeURIComponent(id) + engageSearch(f)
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
  if (loc.pathname.startsWith('/engage/project/')) {
    const id = decodeURIComponent(loc.pathname.slice('/engage/project/'.length))
    const filters = parseEngageFilters(loc.search)
    return id ? { kind: 'engageToProject', id, filters } : { kind: 'engage', filters }
  }
  if (loc.pathname.startsWith('/engage/item/')) {
    const id = decodeURIComponent(loc.pathname.slice('/engage/item/'.length))
    const filters = parseEngageFilters(loc.search)
    return id ? { kind: 'engageItem', id, filters } : { kind: 'engage', filters }
  }
  if (loc.pathname === '/projects') return { kind: 'projects' }
  // Matched before the id branch: `new` is never a project id (ids are UUIDv7).
  if (loc.pathname === '/projects/new') {
    return { kind: 'newProject', title: new URLSearchParams(loc.search).get('title') ?? '' }
  }
  if (loc.pathname.startsWith('/projects/')) {
    const id = loc.pathname.slice('/projects/'.length)
    return id ? { kind: 'project', id } : { kind: 'projects' }
  }
  if (loc.pathname === '/more') return { kind: 'more' }
  if (loc.pathname === '/templates') return { kind: 'templates' }
  // Matched before the id branch: `new` is never a template id (UUIDv7).
  if (loc.pathname === '/templates/new') return { kind: 'newTemplate' }
  if (loc.pathname.startsWith('/templates/')) {
    const id = decodeURIComponent(loc.pathname.slice('/templates/'.length))
    return id ? { kind: 'template', id } : { kind: 'templates' }
  }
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

  const titleSource = collapseWhitespace(rawTitle || body || url || 'Shared')
  // Blank by the canonical (Go unicode.IsSpace) rule -> write nothing (E11). A
  // lone U+0085 reaches the wire today: readRoute's JS .trim() passes it and
  // collapseWhitespace's \s does not match it.
  if (isBlank(titleSource)) return null
  const title = ellipsize(titleSource, MAX_TITLE_LEN)

  const noteParts: string[] = []
  if (url !== '') noteParts.push(url) // invariant: a found URL is always in the note
  if (rawText !== '' && rawText !== title) noteParts.push(p.text)
  const note = truncateRunes(noteParts.join('\n').trim(), MAX_TEXT_LEN)

  const sourceKey = [p.title, p.text, p.url].join(' ')
  return { title, note, sourceKey }
}
