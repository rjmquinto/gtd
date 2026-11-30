import { useLiveQuery } from 'dexie-react-hooks'
import { liveBlock, livePage, pageBlocks } from '../db/queries'
import { redo, saveBlock, undo } from '../db/mutate'
import { useEditing } from './editing'
import { friendlyDay } from '../domain/dates'
import { DAILY_PREFIX } from '../domain/validate'
import { blockPath, navigate } from '../nav'
import { BlockEditor } from './BlockEditor'
import { Outline } from './Outline'

// ZoomView: one block as the page — its text as an editable heading, its
// children as the outline, and a breadcrumb (the page, then each ancestor)
// back up. Enter in the heading goes to the first child.
export function ZoomView({ id }: { id: string }) {
  const { requestFocus } = useEditing()
  const data = useLiveQuery(async () => {
    const block = await liveBlock(id)
    if (!block) return { block: null }
    const page = await livePage(block.page_id)
    const blocks = await pageBlocks(block.page_id)
    const byId = new Map(blocks.map((b) => [b.id, b]))
    const trail: { id: string; text: string }[] = []
    const seen = new Set([id])
    for (let p = block.parent_id; p && byId.has(p) && !seen.has(p); p = byId.get(p)!.parent_id) {
      seen.add(p)
      trail.unshift({ id: p, text: byId.get(p)!.text })
    }
    return { block, page, trail }
  }, [id])

  if (data === undefined) return null
  if (!data.block) {
    return (
      <main className="space-y-3">
        <p role="status" className="text-gray-600">
          This block was deleted.
        </p>
        <button type="button" className="text-blue-700 underline" onClick={() => navigate('/')}>
          Back to daily notes
        </button>
      </main>
    )
  }
  const { block, page, trail } = data
  const pageTitle = page
    ? page.id.startsWith(DAILY_PREFIX)
      ? friendlyDay(page.title)
      : page.title
    : 'Untitled page'
  const label = block.text.trim().slice(0, 40) || 'this block'
  return (
    <main className="space-y-3">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-gray-500">
        <button type="button" className="hover:underline" onClick={() => navigate('/')}>
          {pageTitle}
        </button>
        {trail.map((t) => (
          <span key={t.id} className="flex items-center gap-1">
            <span aria-hidden="true">›</span>
            <button type="button" className="max-w-[12rem] truncate hover:underline" onClick={() => navigate(blockPath(t.id))}>
              {t.text.trim() || 'untitled'}
            </button>
          </span>
        ))}
      </nav>
      <BlockEditor
        key={block.id}
        id={block.id}
        text={block.text}
        label="Zoomed block"
        className="text-xl font-semibold"
        outlinePaste={false}
        onSave={(text) => saveBlock({ pageId: block.page_id, rootId: null }, block.id, text)}
        onCommand={async (cmd) => {
          // The heading edits one block's text: undo and redo work as anywhere
          // (review finding: they were swallowed here), a paste goes in as
          // text, and Enter or ↓ moves into the outline below.
          if (cmd.type === 'undo' || cmd.type === 'redo') {
            const target = cmd.type === 'undo' ? await undo() : await redo()
            if (target) requestFocus(target, Infinity)
            return
          }
          if (cmd.type !== 'split' && cmd.type !== 'down') return
          // The first child: a textarea when it is the empty placeholder,
          // otherwise its view, which a click switches to editing.
          const first = document.querySelector<HTMLElement>(`[data-scope="${CSS.escape(block.id)}"]`)
          if (first?.tagName === 'TEXTAREA') first.focus()
          else first?.click()
        }}
      />
      <Outline scope={{ pageId: block.page_id, rootId: block.id }} allowEmpty label={label} />
    </main>
  )
}
