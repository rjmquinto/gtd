import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { pageBlocks } from '../db/queries'
import {
  indentBlock,
  mergeDownBlock,
  mergeUpBlock,
  moveBlock,
  outdentBlock,
  pasteIntoBlock,
  redo,
  saveBlock,
  setBlockCollapsed,
  splitBlock,
  undo,
  uuidv7,
  type Scope,
} from '../db/mutate'
import { buildTree, type TreeNode } from '../domain/tree'
import { visibleBlocks, type Focus, type OBlock } from '../domain/outline'
import type { BlockRow } from '../db/schema'
import { blockPath, navigate } from '../nav'
import { BlockEditor } from './BlockEditor'
import { useEditing, type Command } from './editing'

// Outline renders one scope — a page, or the children of a zoomed-in block —
// as a nested list, and runs every editor command against it.
export function Outline({ scope, allowEmpty, label }: { scope: Scope; allowEmpty: boolean; label: string }) {
  const { requestFocus } = useEditing()
  // The id the scope's first block will have when it is empty. Minted up
  // front, so the placeholder and the block it becomes share one key and one
  // editor: the caret and the typed text survive the row being created.
  const [firstId] = useState(() => uuidv7())
  const blocks = useLiveQuery(() => pageBlocks(scope.pageId), [scope.pageId], undefined)
  if (blocks === undefined) return null

  const roots = buildTree(scope.pageId, blocks)
  const find = (list: TreeNode<BlockRow>[]): TreeNode<BlockRow>[] | null => {
    for (const n of list) {
      if (n.block.id === scope.rootId) return n.children
      const hit = find(n.children)
      if (hit) return hit
    }
    return null
  }
  const nodes = scope.rootId ? (find(roots) ?? []) : roots

  const go = (f: Focus | null) => {
    if (f) requestFocus(f.id, f.caret)
  }

  const run = async (id: string, cmd: Command, caret: number) => {
    const root = scope.rootId
    switch (cmd.type) {
      case 'split':
        return go(await splitBlock(id, caret, root))
      case 'indent':
        return go(await indentBlock(id, caret, root))
      case 'outdent':
        return go(await outdentBlock(id, caret, root))
      case 'mergeUp':
        return go(await mergeUpBlock(id, root))
      case 'mergeDown':
        return go(await mergeDownBlock(id, root))
      case 'moveUp':
        return go(await moveBlock(id, -1, caret, root))
      case 'moveDown':
        return go(await moveBlock(id, 1, caret, root))
      case 'collapse':
        return go(await setBlockCollapsed(id, 1, caret, root))
      case 'expand':
        return go(await setBlockCollapsed(id, 0, caret, root))
      case 'paste':
        return go(await pasteIntoBlock(id, caret, cmd.text, root))
      case 'undo':
      case 'redo': {
        const target = cmd.type === 'undo' ? await undo() : await redo()
        if (target) requestFocus(target, Infinity)
        return
      }
      case 'up':
      case 'down': {
        const fresh = await pageBlocks(scope.pageId)
        const order = visibleBlocks({ pageId: scope.pageId, blocks: fresh as OBlock[], rootId: root, newId: uuidv7 })
        const k = order.findIndex((b) => b.id === id)
        const next = cmd.type === 'up' ? order[k - 1] : order[k + 1]
        if (k < 0 || !next) return
        if (cmd.type === 'up') {
          const lastLine = next.text.lastIndexOf('\n') + 1
          requestFocus(next.id, Math.min(lastLine + cmd.column, next.text.length))
        } else {
          const firstEnd = next.text.indexOf('\n')
          requestFocus(next.id, Math.min(cmd.column, firstEnd === -1 ? next.text.length : firstEnd))
        }
        return
      }
    }
  }

  const save = (id: string) => (text: string) => saveBlock(scope, id, text)

  // An empty scope shows one placeholder row, keyed by the id its block will
  // have — rendered by the same Row component as a real block, in the same
  // list, so React keeps one editor when the row is created.
  const shown: { node: TreeNode<BlockRow>; virtual: boolean }[] =
    nodes.length > 0
      ? nodes.map((node) => ({ node, virtual: false }))
      : allowEmpty
        ? [{ node: { block: placeholder(firstId, scope), children: [] }, virtual: true }]
        : []
  if (shown.length === 0) return null

  return (
    <ul className="space-y-0.5" aria-label={label}>
      {shown.map(({ node, virtual }, i) => (
        <Row
          key={node.block.id}
          node={node}
          virtual={virtual}
          path={[i + 1]}
          label={label}
          scopeKey={scope.rootId ?? scope.pageId}
          save={save}
          run={run}
        />
      ))}
    </ul>
  )
}

function placeholder(id: string, scope: Scope): BlockRow {
  return {
    id,
    page_id: scope.pageId,
    parent_id: scope.rootId,
    sort_key: 'V',
    text: '',
    collapsed: 0,
    created_at: '',
    updated_at: '',
    deleted_at: null,
    server_seq: 0,
    live: 1,
    refs: [],
    tags: [],
  }
}

function Row({
  node,
  virtual = false,
  path,
  label,
  scopeKey,
  save,
  run,
}: {
  node: TreeNode<BlockRow>
  virtual?: boolean
  path: number[]
  label: string
  scopeKey: string
  save: (id: string) => (text: string) => Promise<void>
  run: (id: string, cmd: Command, caret: number) => Promise<void>
}) {
  const b = node.block
  const hasKids = node.children.length > 0
  const collapsed = b.collapsed === 1 && hasKids
  const name = b.text.trim() ? b.text.trim().slice(0, 40) : `note ${path.join('.')}`
  return (
    <li>
      <div className="flex items-start gap-1">
        {hasKids ? (
          <button
            type="button"
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${name}`}
            aria-expanded={!collapsed}
            onClick={() => void setBlockCollapsed(b.id, collapsed ? 0 : 1)}
            className="relative mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-gray-400 hover:text-gray-700 before:absolute before:-inset-2.5 before:content-['']"
          >
            <svg viewBox="0 0 12 12" className={`h-3 w-3 transition-transform ${collapsed ? '' : 'rotate-90'}`} aria-hidden="true">
              <path d="M4 2 L8 6 L4 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          <span className="w-6 shrink-0" aria-hidden="true" />
        )}
        <Bullet id={virtual ? null : b.id} collapsed={collapsed} label={name} />
        <BlockEditor
          id={b.id}
          virtual={virtual}
          text={b.text}
          label={virtual ? `First note of ${label}` : `Note ${path.join('.')} of ${label}`}
          scope={scopeKey}
          onSave={save(b.id)}
          onCommand={(cmd, caret) => run(b.id, cmd, caret)}
        />
      </div>
      {hasKids && !collapsed && (
        <ul className="ml-7 space-y-0.5 border-l border-gray-200 pl-1">
          {node.children.map((c, i) => (
            <Row key={c.block.id} node={c} path={[...path, i + 1]} label={label} scopeKey={scopeKey} save={save} run={run} />
          ))}
        </ul>
      )}
    </li>
  )
}

// Bullet: zooms into the block. A collapsed block's bullet wears a ring, so
// hidden children show at a glance.
function Bullet({ id, collapsed, label }: { id: string | null; collapsed: boolean; label: string }) {
  const dot = (
    <span
      className={`block h-1.5 w-1.5 rounded-full bg-gray-500 ${collapsed ? 'ring-4 ring-gray-300' : ''}`}
      aria-hidden="true"
    />
  )
  if (id === null) {
    return <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center">{dot}</span>
  }
  return (
    <button
      type="button"
      aria-label={`Zoom into ${label}`}
      onClick={() => navigate(blockPath(id))}
      className="relative mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-gray-100 before:absolute before:-inset-2.5 before:content-['']"
    >
      {dot}
    </button>
  )
}
