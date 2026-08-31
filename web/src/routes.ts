// Pure route parsing and the share-payload -> item mapping. No DOM writes, no
// Dexie. `readRoute` reads `window.location` by default but takes an override so
// it is trivially testable.

export interface SharePayload {
  title: string
  text: string
  url: string
}

export type Route =
  | { kind: 'app' }
  | { kind: 'capture' }
  | { kind: 'share'; payload: SharePayload }

export function readRoute(
  loc: Pick<Location, 'pathname' | 'search'> = window.location,
): Route {
  if (loc.pathname === '/capture') return { kind: 'capture' }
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
