// Link and tag autocomplete data (M31): which titles to offer for a query.

import { useLiveQuery } from 'dexie-react-hooks'
import { linkTitles } from '../db/queries'
import { titleKey } from '../domain/links'

export const MAX_SUGGESTIONS = 8

export interface Suggestion {
  title: string
  isNew: boolean
}

// suggestionsFor: titles matching the typed query — an exact (key) match first,
// so Enter on a fully typed title takes that title, then prefix matches, then
// substring — up to 8, plus "New page: …" when nothing matches exactly.
export function suggestionsFor(all: string[], query: string): Suggestion[] {
  const q = titleKey(query)
  const exact = all.filter((t) => titleKey(t) === q)
  const prefix = all.filter((t) => titleKey(t) !== q && titleKey(t).startsWith(q))
  const inner = all.filter((t) => !titleKey(t).startsWith(q) && titleKey(t).includes(q))
  const out: Suggestion[] = [...exact, ...prefix, ...inner].slice(0, MAX_SUGGESTIONS).map((title) => ({ title, isNew: false }))
  if (q !== '' && !all.some((t) => titleKey(t) === q)) out.push({ title: query.trim(), isNew: true })
  return out
}

// useSuggestions reads the titles only while a list is open.
export function useSuggestions(query: string | null): Suggestion[] {
  const all = useLiveQuery(() => (query === null ? Promise.resolve([] as string[]) : linkTitles()), [query === null], [])
  return query === null ? [] : suggestionsFor(all, query)
}

