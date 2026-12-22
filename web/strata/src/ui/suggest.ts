// Link and tag autocomplete data (M31, M39): which titles to offer for a
// query — page titles inside [[…]], existing tags after a #.

import { useLiveQuery } from 'dexie-react-hooks'
import { linkTitles, tagNames } from '../db/queries'
import { titleKey } from '../domain/links'

export const MAX_SUGGESTIONS = 8

export interface Suggestion {
  title: string
  isNew: boolean
}

// suggestionsFor: titles matching the typed query — an exact (key) match first,
// so Enter on a fully typed title takes that title, then prefix matches, then
// substring — up to 8, plus "New page: …" when nothing matches exactly and
// offerNew holds (pages; a tag is created by typing it, M39).
export function suggestionsFor(all: string[], query: string, offerNew = true): Suggestion[] {
  const q = titleKey(query)
  const exact = all.filter((t) => titleKey(t) === q)
  const prefix = all.filter((t) => titleKey(t) !== q && titleKey(t).startsWith(q))
  const inner = all.filter((t) => !titleKey(t).startsWith(q) && titleKey(t).includes(q))
  const out: Suggestion[] = [...exact, ...prefix, ...inner].slice(0, MAX_SUGGESTIONS).map((title) => ({ title, isNew: false }))
  if (offerNew && q !== '' && !all.some((t) => titleKey(t) === q)) out.push({ title: query.trim(), isNew: true })
  return out
}

// useSuggestions reads the titles (or, for a tag, the existing tags) only
// while a list is open. useLiveQuery keeps its last result until a new query
// emits, so the result carries its kind and one of the other kind counts as
// nothing yet: moving the caret from "[[…" to "#…" never offers pages as
// tags, nor tags inside "[[".
export function useSuggestions(query: string | null, kind: 'link' | 'tag' = 'link'): Suggestion[] {
  const open = query !== null
  const got = useLiveQuery(
    async () => ({ kind, titles: !open ? [] : kind === 'tag' ? await tagNames() : await linkTitles() }),
    [open, kind],
  )
  if (query === null || !got || got.kind !== kind) return []
  return suggestionsFor(got.titles, query, kind === 'link')
}
