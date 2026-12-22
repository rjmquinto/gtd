import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { linkedReferences, MAX_MENTIONS, mentionTitles, unlinkedMentions, type RefEntry, type RefGroup } from '../db/queries'
import { linkMentionsInBlock } from '../db/mutate'
import type { BlockRow } from '../db/schema'
import type { TreeNode } from '../domain/tree'
import { friendlyDay } from '../domain/dates'
import { findMentions, linkMentions } from '../domain/links'
import { DAILY_PREFIX, MAX_TEXT_RUNES } from '../domain/validate'
import { blockPath, navigate, pagePath, plainClick } from '../nav'
import { BlockView } from './BlockView'

type Page = { id: string; title: string }

// References (M32): under a page, the blocks elsewhere that link to it, and —
// once opened — those that only mention its title. Both are read-only: the
// bullet (or a tap on the text) opens the block zoomed in, where it is
// edited; a link inside follows the link.
export function References({ page, asked }: { page: Page; asked: string }) {
  const groups = useLiveQuery(() => linkedReferences(page, asked), [page.id, page.title, asked])
  const count = groups?.reduce((n, g) => n + g.hits, 0) ?? 0
  return (
    <div className="space-y-6 pt-4">
      {count > 0 && (
        <section aria-label="Linked references" className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            Linked references <span className="font-normal">({count})</span>
          </h2>
          {groups!.map((g) => (
            <Group key={g.pageId} group={g} />
          ))}
        </section>
      )}
      <Mentions page={page} asked={asked} />
    </div>
  )
}

function Mentions({ page, asked }: { page: Page; asked: string }) {
  const [open, setOpen] = useState(false)
  // The scan reads every block, so it runs only while the section is open.
  const found = useLiveQuery(
    () => (open ? unlinkedMentions(page, asked) : Promise.resolve(null)),
    [open, page.id, page.title, asked],
  )
  const titles = mentionTitles(page, asked)
  return (
    <section aria-label="Unlinked mentions" className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 text-sm font-semibold uppercase tracking-wide text-gray-500 hover:text-gray-700"
      >
        <svg viewBox="0 0 12 12" className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">
          <path d="M4 2 L8 6 L4 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Unlinked mentions
        {found && <span className="font-normal">({found.total})</span>}
      </button>
      {found && found.total === 0 && <p className="text-sm text-gray-500">No unlinked mentions.</p>}
      {found?.groups.map((g) => <Group key={g.pageId} group={g} linkTitles={titles} />)}
      {found && found.total > MAX_MENTIONS && (
        <p className="text-sm text-gray-500">
          Showing the {MAX_MENTIONS} most recently edited of {found.total}.
        </p>
      )}
    </section>
  )
}

type Marks = Record<string, [number, number][]>

// Group: one source page's entries under its title, which opens the page.
// Search (M34) shows its matches the same way, with `marks` (block id →
// ranges) highlighted.
export function Group({ group, linkTitles, marks }: { group: RefGroup; linkTitles?: string[]; marks?: Marks }) {
  const day = group.pageId.startsWith(DAILY_PREFIX) ? group.pageId.slice(DAILY_PREFIX.length) : null
  // groupRefs gives only live pages (M35), so there is always a title.
  const title = group.title
  const heading = day ? friendlyDay(day) : title
  return (
    <div className="space-y-1 rounded-lg border border-gray-200 p-3">
      <h3 className="font-semibold">
        <a
          href={pagePath(title)}
          className="hover:underline"
          onClick={(e) => {
            // A modified click (new tab or window) is the browser's.
            if (!plainClick(e)) return
            e.preventDefault()
            navigate(pagePath(title))
          }}
        >
          {heading}
        </a>
      </h3>
      <ul className="space-y-2">
        {group.entries.map((e) => (
          <Entry key={e.block.id} entry={e} linkTitles={linkTitles} marks={marks} />
        ))}
      </ul>
    </div>
  )
}

export function Entry({ entry, linkTitles, marks }: { entry: RefEntry; linkTitles?: string[]; marks?: Marks }) {
  const { block, children, trail } = entry
  const linked = linkTitles ? linkTitles.reduce(linkMentions, block.text) : null
  const tooLong = linked !== null && [...linked].length > MAX_TEXT_RUNES
  return (
    <li>
      {trail.length > 0 && (
        <nav aria-label="Where it is" className="flex flex-wrap items-center gap-1 text-xs text-gray-500">
          {trail.map((t, i) => (
            <span key={t.id} className="flex items-center gap-1">
              {i > 0 && <span aria-hidden="true">›</span>}
              <button type="button" className="max-w-[12rem] truncate hover:underline" onClick={() => navigate(blockPath(t.id))}>
                {t.text.trim() || 'untitled'}
              </button>
            </span>
          ))}
        </nav>
      )}
      <div className="flex items-start gap-2">
        <ul className="min-w-0 flex-1">
          <RefRow
            node={{ block, children }}
            marks={linkTitles ? linkTitles.flatMap((t) => findMentions(block.text, t)) : marks?.[block.id]}
            childMarks={linkTitles ? undefined : marks}
          />
        </ul>
        {linkTitles && (
          <button
            type="button"
            disabled={tooLong}
            title={tooLong ? 'Linking would make this block too long' : undefined}
            aria-label={`Link mention in ${label(block)}`}
            onClick={() => linkMentionsInBlock(block.id, linkTitles).catch((err) => console.error('link mention failed', err))}
            className="mt-1 shrink-0 rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100 disabled:opacity-40"
          >
            Link
          </button>
        )}
      </div>
    </li>
  )
}

const label = (b: BlockRow): string => b.text.trim().slice(0, 40) || 'an empty block'

// RefRow: a block and its children as read — a collapsed block's children
// stay hidden behind a ringed bullet. The bullet is the one link to the block
// (/b/<id>); the text stays plain content, so the links inside it are reached
// on their own. A tap on the text outside a link opens the block too.
// childMarks (M39) highlights the children too: a tag filter's match nested
// in another match is drawn inside it.
export function RefRow({ node, marks, childMarks }: { node: TreeNode<BlockRow>; marks?: [number, number][]; childMarks?: Marks }) {
  const b = node.block
  const collapsed = b.collapsed === 1 && node.children.length > 0
  return (
    <li>
      <div className="flex items-start gap-1">
        <a
          href={blockPath(b.id)}
          aria-label={`Open ${label(b)}`}
          data-ref-id={b.id}
          onClick={(e) => {
            if (!plainClick(e)) return
            e.preventDefault()
            navigate(blockPath(b.id))
          }}
          className="relative mt-1.5 flex h-6 w-4 shrink-0 items-center justify-center rounded outline-none hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-blue-300 before:absolute before:-inset-2.5 before:content-['']"
        >
          <span
            className={`block h-1.5 w-1.5 rounded-full bg-gray-500 ${collapsed ? 'ring-4 ring-gray-300' : ''}`}
            aria-hidden="true"
          />
        </a>
        <div
          className="min-w-0 flex-1 cursor-pointer whitespace-pre-wrap break-words py-1 leading-relaxed"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('a')) return
            // Shift extends a selection; no tab can open from plain text.
            if (!plainClick(e)) return
            // A drag that selected text is a copy, not a tap.
            if (window.getSelection()?.isCollapsed === false) return
            navigate(blockPath(b.id))
          }}
        >
          <BlockView text={b.text} marks={marks} />
        </div>
      </div>
      {node.children.length > 0 && !collapsed && (
        <ul className="ml-5 border-l border-gray-200 pl-1">
          {node.children.map((c) => (
            <RefRow key={c.block.id} node={c} marks={childMarks?.[c.block.id]} childMarks={childMarks} />
          ))}
        </ul>
      )}
    </li>
  )
}
