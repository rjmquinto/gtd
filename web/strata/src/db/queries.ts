// The read path for screens: always inside useLiveQuery, never a raw Dexie
// query in a component.

import { db, type BlockRow, type PageRow } from './schema'
import { DAILY_PREFIX } from '../domain/validate'
import { linkedTitles, mentionMatcher, normalizeTitle, pageIdFor, parseLinks, tagKeys, titleKey } from '../domain/links'
import { buildTree, type TreeNode } from '../domain/tree'
import { friendlyDay } from '../domain/dates'
import { compile, fold, parseQuery, type Term } from '../domain/search'

// pageBlocks: a page's live blocks (unordered; buildTree orders them).
export function pageBlocks(pageId: string): Promise<BlockRow[]> {
  return db.blocks.where('[live+page_id]').equals([1, pageId]).toArray()
}

// dailyDays: today, then every other day that has a live daily page with at
// least one live block, newest first (a day "ahead" of this device's clock,
// written from another time zone, is kept rather than hidden).
export async function dailyDays(today: string): Promise<string[]> {
  const pages = await db.pages.where('live').equals(1).toArray()
  const days: string[] = []
  for (const p of pages) {
    if (!p.id.startsWith(DAILY_PREFIX)) continue
    const day = p.id.slice(DAILY_PREFIX.length)
    if (day === today) continue
    const n = await db.blocks.where('[live+page_id]').equals([1, p.id]).count()
    if (n > 0) days.push(day)
  }
  days.sort((a, b) => (a < b ? 1 : -1))
  return [today, ...days]
}

// liveBlock: one block, or null when missing or tombstoned (undefined from
// useLiveQuery means "still loading", so the three states stay distinct).
export async function liveBlock(id: string): Promise<BlockRow | null> {
  const b = await db.blocks.get(id)
  return b && b.live === 1 ? b : null
}

export async function livePage(id: string): Promise<PageRow | null> {
  const p = await db.pages.get(id)
  return p && p.live === 1 ? p : null
}

// --- links and pages (M31) ----------------------------------------------

export interface VirtualPage {
  id: string
  title: string
  virtual: true
}

// pageForTitle: the page a title opens. The live row at its deterministic id;
// else any live page whose title has the same key (a page renamed later),
// oldest first; else a virtual page — linked, not yet written in.
export async function pageForTitle(title: string): Promise<PageRow | VirtualPage> {
  const id = pageIdFor(title)
  const row = await db.pages.get(id)
  if (row && row.live === 1) return row
  const key = titleKey(title)
  const match = (await db.pages.where('live').equals(1).toArray())
    .filter((p) => titleKey(p.title) === key)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1))[0]
  return match ?? { id, title: normalizeTitle(title), virtual: true }
}

// linkTitles: every title [[ autocomplete can offer — live pages, and titles
// linked from live blocks but not yet written in — one per key, keeping the
// earliest-written casing (pages first, then links in block order). Tags are
// no pages (M39) and are not among them.
export async function linkTitles(): Promise<string[]> {
  const pages = (await db.pages.where('live').equals(1).toArray()).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
  const blocks = (await db.blocks.where('live').equals(1).toArray()).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
  const seen = new Map<string, string>()
  for (const p of pages) if (!seen.has(titleKey(p.title))) seen.set(titleKey(p.title), p.title)
  for (const b of blocks) for (const t of linkedTitles(b.text)) if (!seen.has(titleKey(t))) seen.set(titleKey(t), t)
  return [...seen.values()]
}

// --- references (M32) ---------------------------------------------------

export interface RefEntry {
  block: BlockRow
  children: TreeNode<BlockRow>[]
  trail: { id: string; text: string }[] // ancestors, outermost first
}

export interface RefGroup {
  pageId: string
  title: string // the source page's stored title
  entries: RefEntry[]
  hits: number // the matching blocks shown, nested ones included
}

// groupRefs turns matching blocks into groups by source page — the page with
// the most recently edited match first — each in outline order. With nest, a
// match inside another match is shown only within it (as one of its
// children) — unless a collapsed block on the way hides it there, in which
// case it is an entry of its own. A block whose page row is missing or
// tombstoned is left out (M35), as All pages and the export leave it out;
// callers drop such hits first (onLivePages), so their totals agree.
export async function groupRefs(hits: BlockRow[], nest: boolean): Promise<RefGroup[]> {
  const byPage = new Map<string, { ids: Set<string>; latest: string }>()
  for (const b of hits) {
    const g = byPage.get(b.page_id) ?? { ids: new Set<string>(), latest: '' }
    g.ids.add(b.id)
    if (b.updated_at > g.latest) g.latest = b.updated_at
    byPage.set(b.page_id, g)
  }
  const order = [...byPage.entries()].sort((a, b) => (a[1].latest > b[1].latest ? -1 : a[1].latest < b[1].latest ? 1 : a[0] < b[0] ? -1 : 1))
  const groups: RefGroup[] = []
  for (const [pageId, { ids }] of order) {
    const page = await db.pages.get(pageId)
    if (!page || page.live !== 1) continue
    const entries: RefEntry[] = []
    let found = 0
    // shown: the node is drawn inside an entry already (its parent is drawn
    // and not collapsed), the way ui/References' RefRow draws children.
    const walk = (nodes: TreeNode<BlockRow>[], trail: { id: string; text: string }[], shown: boolean) => {
      for (const n of nodes) {
        const hit = ids.has(n.block.id)
        if (hit) found++
        if (hit && !shown) entries.push({ block: n.block, children: nest ? n.children : [], trail })
        const drawn = nest && (shown || hit)
        const open = drawn && !(n.block.collapsed === 1 && n.children.length > 0)
        walk(n.children, [...trail, { id: n.block.id, text: n.block.text }], open)
      }
    }
    walk(buildTree(pageId, await pageBlocks(pageId)), [], false)
    if (entries.length > 0) groups.push({ pageId, title: page.title, entries, hits: found })
  }
  return groups
}

// onLivePages keeps the blocks whose page row is live (M35): a block left on a
// deleted or never-written page is not shown under an "Untitled page".
async function onLivePages(blocks: BlockRow[]): Promise<BlockRow[]> {
  const live = new Set(await db.pages.where('live').equals(1).primaryKeys())
  return blocks.filter((b) => live.has(b.page_id))
}

const keysOf = (page: { title: string }, asked: string): string[] => [...new Set([titleKey(asked), titleKey(page.title)])]

// linkedReferences: the live blocks on other pages that link to this page —
// by the title asked for or the page's stored title — grouped by page.
export async function linkedReferences(page: { id: string; title: string }, asked: string): Promise<RefGroup[]> {
  const hits = (await db.blocks.where('refs').anyOf(keysOf(page, asked)).distinct().toArray()).filter(
    (b) => b.live === 1 && b.page_id !== page.id,
  )
  return groupRefs(await onLivePages(hits), true)
}

export const MAX_MENTIONS = 100

// mentionTitles: the titles whose plain mentions count — the one asked for
// and the page's stored one, once per key.
export function mentionTitles(page: { title: string }, asked: string): string[] {
  return [...new Map([asked, page.title].map((t) => [titleKey(t), normalizeTitle(t)])).values()]
}

// unlinkedMentions: live blocks on other pages that mention the page's title
// as plain text (domain/links mentionMatcher, built once per title), the
// most recently edited MAX_MENTIONS of them, grouped by page. It scans every
// block, so the UI runs it only while its section is open; a block the
// pattern misses is never parsed for links.
export async function unlinkedMentions(
  page: { id: string; title: string },
  asked: string,
): Promise<{ groups: RefGroup[]; total: number }> {
  const matchers = mentionTitles(page, asked).map(mentionMatcher)
  const keys = keysOf(page, asked)
  // A block that already links the page is a linked reference, not a mention.
  const hits = (await onLivePages(await db.blocks.where('live').equals(1).toArray()))
    .filter(
      (b) =>
        b.page_id !== page.id && !(b.refs ?? []).some((k) => keys.includes(k)) && matchers.some((m) => m(b.text).length > 0),
    )
    .sort((a, b) => (a.updated_at > b.updated_at ? -1 : a.updated_at < b.updated_at ? 1 : 0))
  return { groups: await groupRefs(hits.slice(0, MAX_MENTIONS), false), total: hits.length }
}


// --- All pages (M33) ----------------------------------------------------

export interface PageSummary {
  id: string
  title: string
  blocks: number // its live blocks
  refs: number // live blocks on other pages that link to it
  edited: string // the newest updated_at (an HLC) of the page and its blocks
}

// allPages: every live page that is not a daily note, unsorted. It reads
// every live block once and counts in memory, so a screen runs it only while
// it is open (the cost model of unlinkedMentions).
export async function allPages(): Promise<PageSummary[]> {
  const livePages = await db.pages.where('live').equals(1).toArray()
  // Every live page, daily ones too: a block on any other page is no
  // reference (M35), as under the page's Linked references.
  const live = new Set(livePages.map((p) => p.id))
  const pages = livePages.filter((p) => !p.id.startsWith(DAILY_PREFIX))
  const out = new Map<string, PageSummary>(
    pages.map((p) => [p.id, { id: p.id, title: p.title, blocks: 0, refs: 0, edited: p.updated_at }]),
  )
  const byKey = new Map<string, PageSummary[]>()
  for (const s of out.values()) byKey.set(titleKey(s.title), [...(byKey.get(titleKey(s.title)) ?? []), s])
  for (const b of await db.blocks.where('live').equals(1).toArray()) {
    const own = out.get(b.page_id)
    if (own) {
      own.blocks++
      if (b.updated_at > own.edited) own.edited = b.updated_at
    }
    if (!live.has(b.page_id)) continue
    const linked = new Set<PageSummary>()
    for (const k of b.refs ?? []) for (const s of byKey.get(k) ?? []) if (s.id !== b.page_id) linked.add(s)
    for (const s of linked) s.refs++
  }
  return [...out.values()]
}

export type PageSort = 'edited' | 'title' | 'refs'

// pageList: the summaries whose title holds filter (case ignored), sorted —
// last edited first, by title A–Z, or most referenced first. Ties go by title.
export function pageList(pages: PageSummary[], filter: string, sort: PageSort): PageSummary[] {
  const q = normalizeTitle(filter).toLowerCase()
  const byTitle = (a: PageSummary, b: PageSummary) => {
    const x = a.title.toLowerCase()
    const y = b.title.toLowerCase()
    return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  }
  const cmp =
    sort === 'title'
      ? byTitle
      : sort === 'refs'
        ? (a: PageSummary, b: PageSummary) => b.refs - a.refs || byTitle(a, b)
        : (a: PageSummary, b: PageSummary) => (a.edited > b.edited ? -1 : a.edited < b.edited ? 1 : byTitle(a, b))
  return pages.filter((p) => p.title.toLowerCase().includes(q)).sort(cmp)
}


// --- search (M34) -------------------------------------------------------

export const MAX_RESULTS = 100
export const MAX_PAGE_RESULTS = 20

export interface PageHit {
  id: string
  title: string
  day: string | null // a daily page's ISO date
  titleMarks: [number, number][] // in title
  dayMarks: [number, number][] // in friendlyDay(day)
}

export interface SearchResult {
  q: string // the query these results are for
  tags: string[] // the tag keys these results are for (M39), as asked
  title: string // the query as a page title: the quotes at its ends and a surrounding [[ ]] dropped
  pages: PageHit[]
  groups: RefGroup[]
  marks: Record<string, [number, number][]> // block id → ranges in its text
  total: number // every matching block; groups hold the newest MAX_RESULTS
  pageTotal: number // every matching page; pages holds the first MAX_PAGE_RESULTS
  exact: boolean // a live page's title (or a daily page's friendly name) has title's key
}

const newestFirst = (a: string, b: string) => (a > b ? -1 : a < b ? 1 : 0)

// search (M34): live pages whose title matches q (a daily page by its ISO
// date or its friendly name) — an exact key match first, then the most
// recently edited, at most MAX_PAGE_RESULTS — and live blocks whose text
// matches, the newest edited MAX_RESULTS of them grouped by page. It reads
// every live block (the allPages / unlinkedMentions cost model), so the
// search screen runs it only while open with a non-empty query.
//
// With tags (M39, keys) it lists only blocks whose own text carries every
// one of them — read through the `tags` index on the first — and, with
// words too, also matches them; no pages are listed then (the filter is
// about blocks).
export async function search(q: string, tags: string[] = []): Promise<SearchResult> {
  const terms = parseQuery(q)
  // The query as a title: the quotes at its ends dropped (an inner one
  // stays, and the screen offers no such title) and a surrounding [[ ]]
  // dropped. A tag is no page (M39): "#deep" names no page "deep".
  const bare = normalizeTitle(normalizeTitle(q).replace(/^"/, '').replace(/"$/, ''))
  const wrapped = /^\[\[(.*)\]\]$/.exec(bare)
  const title = normalizeTitle(wrapped ? wrapped[1] : bare)
  const keys = [...new Set(tags.map(titleKey).filter((k) => k !== ''))]
  const empty: SearchResult = { q, tags, title, pages: [], groups: [], marks: {}, total: 0, pageTotal: 0, exact: false }
  if (keys.length > 0) return { ...empty, ...(await searchTagged(terms, keys)) }
  if (terms.length === 0) return empty
  const { match } = compile(terms)
  const key = titleKey(title)
  const pages = await db.pages.where('live').equals(1).toArray()
  const isKey = (p: PageRow) =>
    titleKey(p.title) === key || (p.id.startsWith(DAILY_PREFIX) && titleKey(friendlyDay(p.id.slice(DAILY_PREFIX.length))) === key)
  const exact = pages.some(isKey)
  const edited = new Map(pages.map((p) => [p.id, p.updated_at]))
  const hits: BlockRow[] = []
  const marks: Record<string, [number, number][]> = {}
  for (const b of await db.blocks.where('live').equals(1).toArray()) {
    const e = edited.get(b.page_id)
    // A block on a deleted or never-written page is not a result (M35).
    if (e === undefined) continue
    if (b.updated_at > e) edited.set(b.page_id, b.updated_at)
    const m = match(b.text)
    if (m) {
      hits.push(b)
      marks[b.id] = m
    }
  }
  const pageHits: (PageHit & { exact: boolean; edited: string })[] = []
  for (const p of pages) {
    const day = p.id.startsWith(DAILY_PREFIX) ? p.id.slice(DAILY_PREFIX.length) : null
    const titleMarks = match(p.title)
    const dayMarks = day ? match(friendlyDay(day)) : null
    // A page the query names exactly ("[[Deep Learning]]") is listed even
    // when its raw terms do not match the title.
    if (!titleMarks && !dayMarks && !isKey(p)) continue
    pageHits.push({
      id: p.id,
      title: p.title,
      day,
      titleMarks: titleMarks ?? [],
      dayMarks: dayMarks ?? [],
      exact: isKey(p),
      edited: edited.get(p.id)!,
    })
  }
  pageHits.sort((a, b) => Number(b.exact) - Number(a.exact) || newestFirst(a.edited, b.edited) || (a.id < b.id ? -1 : 1))
  const blocks = await shownBlocks(hits, marks)
  return {
    ...empty,
    ...blocks,
    pages: pageHits.slice(0, MAX_PAGE_RESULTS).map(({ id, title, day, titleMarks, dayMarks }) => ({ id, title, day, titleMarks, dayMarks })),
    pageTotal: pageHits.length,
    exact,
  }
}

// searchTagged: the blocks for a tag filter (M39) — live, on a live page,
// carrying every key, and matching the terms when there are any. The index
// only narrows the candidates; the text decides, as in tagCounts, so a row a
// tab running older code left with stale `tags` does not make the two
// disagree. One residual is accepted: a block such a tab newly tagged can be
// missing from the index, so from the filter while the chip counts it, until
// the next heal.
async function searchTagged(terms: Term[], keys: string[]): Promise<Pick<SearchResult, 'groups' | 'marks' | 'total'>> {
  const match = terms.length > 0 ? compile(terms).match : null
  const tagged = (await db.blocks.where('tags').equals(keys[0]).toArray()).filter(
    (b) => {
      if (b.live !== 1) return false
      const own = tagKeys(b.text)
      return keys.every((k) => own.includes(k))
    },
  )
  const hits: BlockRow[] = []
  const marks: Record<string, [number, number][]> = {}
  for (const b of await onLivePages(tagged)) {
    const m = match ? match(b.text) : []
    if (!m) continue
    hits.push(b)
    marks[b.id] = m
  }
  // As under References: a block's children show under it (they match only
  // by their own text), and a match inside another is shown within it.
  return shownBlocks(hits, marks, true)
}

// shownBlocks: the newest MAX_RESULTS hits grouped by page (groupRefs), their
// marks, and the total.
async function shownBlocks(
  hits: BlockRow[],
  marks: Record<string, [number, number][]>,
  nest = false,
): Promise<Pick<SearchResult, 'groups' | 'marks' | 'total'>> {
  hits.sort((a, b) => newestFirst(a.updated_at, b.updated_at) || (a.id < b.id ? -1 : 1))
  const shown = hits.slice(0, MAX_RESULTS)
  return {
    groups: await groupRefs(shown, nest),
    marks: Object.fromEntries(shown.map((b) => [b.id, marks[b.id]])),
    total: hits.length,
  }
}

// --- tags (M39) ---------------------------------------------------------

// INBOX_TAG: the tag the GTD hand-off puts on every reference it imports; the
// tag filter always lists it first.
export const INBOX_TAG = 'inbox'

export interface TagCount {
  key: string // titleKey of the tag
  name: string // as typed in the most recently edited block carrying it
  count: number // live blocks on live pages carrying it
}

// tagCounts: every tag a live block on a live page carries, with how many
// blocks carry it — #inbox first, always (even when nothing carries it),
// then the most used, ties A–Z. One scan of live blocks (the search cost
// model), so the search screen runs it only while open; a block whose
// `tags` index is empty is never parsed. skip leaves one block out: the one
// being edited, whose tags autocomplete takes from the editor (withTextTags).
export async function tagCounts(skip?: string): Promise<TagCount[]> {
  const tags = new Map<string, TagCount & { at: string }>()
  for (const b of await onLivePages(await db.blocks.where('live').equals(1).toArray())) {
    if (b.id === skip || (b.tags ?? []).length === 0) continue
    const names = new Map<string, string>()
    for (const t of parseLinks(b.text)) {
      if (t.type === 'tag' && !names.has(titleKey(t.title))) names.set(titleKey(t.title), t.title)
    }
    for (const [key, name] of names) {
      const c = tags.get(key)
      if (!c) tags.set(key, { key, name, count: 1, at: b.updated_at })
      else {
        c.count++
        if (b.updated_at > c.at) Object.assign(c, { name, at: b.updated_at })
      }
    }
  }
  return orderTags([...tags.values()].map(({ key, name, count }) => ({ key, name, count })))
}

// orderTags: #inbox first (added with 0 uses when missing), then the most
// used, ties by key A–Z.
function orderTags(tags: TagCount[]): TagCount[] {
  const inbox = tags.find((t) => t.key === INBOX_TAG) ?? { key: INBOX_TAG, name: INBOX_TAG, count: 0 }
  const rest = tags.filter((t) => t.key !== INBOX_TAG).sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return [inbox, ...rest]
}

// withTextTags: counts (from tagCounts(skip)) plus the tags in text — the
// skipped block's text as the editor holds it, minus the tag being typed —
// reordered. A tag already counted keeps its name.
export function withTextTags(counts: TagCount[], text: string): TagCount[] {
  const out = new Map(counts.map((t) => [t.key, { ...t }]))
  const seen = new Set<string>()
  for (const t of parseLinks(text)) {
    if (t.type !== 'tag') continue
    const key = titleKey(t.title)
    if (seen.has(key)) continue
    seen.add(key)
    const c = out.get(key)
    if (c) c.count++
    else out.set(key, { key, name: t.title, count: 1 })
  }
  return orderTags([...out.values()])
}

// --- finding a tag (M41) ------------------------------------------------

// MAX_TAG_MATCHES: how many tags the search box's # list and the Tags
// section show.
export const MAX_TAG_MATCHES = 8

export interface TagMatch extends TagCount {
  marks: [number, number][] // in name, for a highlight
}

export interface TagMatches {
  tags: TagMatch[] // at most MAX_TAG_MATCHES
  total: number // every match
}

// matchTags (M41): the tags (orderTags order, as tagCounts gives them) a
// query finds, picked ones left out; case and accents ignored, as search.
// - 'name' mode: q is one partial name, typed after # (or #[[) in the box.
//   An exact name first, then names starting with it, then names holding
//   it; empty, every tag. A zero-use #inbox is included: it is a chip.
// - 'words' mode: q is the box's query; every term must start a word of
//   the name, as in search. An exact name, then one the match starts, then
//   the rest.
// Ties keep the order given.
export function matchTags(tags: TagCount[], q: string, picked: string[], mode: 'name' | 'words'): TagMatches {
  const ranked: { t: TagMatch; rank: number }[] = []
  if (mode === 'name') {
    const want = fold(q).folded.replace(/\s+/g, ' ').trim()
    for (const t of tags) {
      if (picked.includes(t.key)) continue
      const f = fold(t.name)
      const name = f.folded
      const at = name.indexOf(want)
      if (at < 0) continue
      const marks: [number, number][] = want === '' ? [] : [[f.map[at], f.ends[at + want.length - 1]]]
      ranked.push({ t: { ...t, marks }, rank: name === want ? 0 : at === 0 ? 1 : 2 })
    }
  } else {
    const terms = parseQuery(q)
    if (terms.length === 0) return { tags: [], total: 0 }
    const m = compile(terms)
    const whole = terms.map((x) => x.text).join(' ')
    for (const t of tags) {
      if (picked.includes(t.key)) continue
      const marks = m.match(t.name)
      if (marks === null) continue
      const rank = fold(t.name).folded.replace(/\s+/g, ' ') === whole ? 0 : marks[0][0] === 0 ? 1 : 2
      ranked.push({ t: { ...t, marks }, rank })
    }
  }
  // Array.prototype.sort is stable: ties keep orderTags' order.
  ranked.sort((a, b) => a.rank - b.rank)
  return { tags: ranked.slice(0, MAX_TAG_MATCHES).map((r) => r.t), total: ranked.length }
}
