// Link and tag autocomplete data (M31, M39): which titles to offer for a
// query — page titles inside [[…]], existing tags after a #.

import { useLiveQuery } from 'dexie-react-hooks'
import { linkTitles, tagCounts, withTextTags, type TagCount } from '../db/queries'
import { titleKey } from '../domain/links'

export const MAX_SUGGESTIONS = 8

export interface Suggestion {
  title: string
  isNew: boolean
}

// suggestionsFor: titles matching the typed query — an exact (key) match first,
// so Enter on a fully typed title takes that title, then prefix matches, then
// substring — up to 8, plus a new row ("New page: …", or "New tag: …" for a
// tag) when nothing matches exactly, so Enter can always keep what was typed
// (and close an unclosed [[ or #[[).
export function suggestionsFor(all: string[], query: string): Suggestion[] {
  const q = titleKey(query)
  const exact = all.filter((t) => titleKey(t) === q)
  const prefix = all.filter((t) => titleKey(t) !== q && titleKey(t).startsWith(q))
  const inner = all.filter((t) => !titleKey(t).startsWith(q) && titleKey(t).includes(q))
  const out: Suggestion[] = [...exact, ...prefix, ...inner].slice(0, MAX_SUGGESTIONS).map((title) => ({ title, isNew: false }))
  if (q !== '' && !all.some((t) => titleKey(t) === q)) out.push({ title: query.trim(), isNew: true })
  return out
}

// useSuggestions reads the titles (or, for a tag, the existing tags) only
// while a list is open. useLiveQuery keeps its last result until a new query
// emits, so the result carries its kind and one of the other kind counts as
// nothing yet: moving the caret from "[[…" to "#…" never offers pages as
// tags, nor tags inside "[[".
//
// For a tag, editing says which block is being edited and its text as the
// editor holds it minus the tag being typed: that block's stored row is left
// out of the counts (it may hold the half-typed tag, saved 300 ms after a
// pause, which would then be offered first as an "existing" tag) and its
// other tags are counted from the editor's text instead.
export function useSuggestions(
  query: string | null,
  kind: 'link' | 'tag' = 'link',
  editing?: { blockId: string; rest: string },
): Suggestion[] {
  const open = query !== null
  const blockId = editing?.blockId
  const got = useLiveQuery(
    async (): Promise<{ kind: 'link'; titles: string[] } | { kind: 'tag'; tags: TagCount[] }> =>
      kind === 'tag' ? { kind, tags: open ? await tagCounts(blockId) : [] } : { kind, titles: open ? await linkTitles() : [] },
    [open, kind, blockId],
  )
  if (query === null || !got || got.kind !== kind) return []
  if (got.kind === 'link') return suggestionsFor(got.titles, query)
  // A zero-use #inbox is a Search chip only: offering it here would turn a
  // typed "#in" into "#inbox" in a fresh database.
  const tags = (editing ? withTextTags(got.tags, editing.rest) : got.tags).filter((t) => t.count > 0)
  return suggestionsFor(
    tags.map((t) => t.name),
    query,
  )
}
