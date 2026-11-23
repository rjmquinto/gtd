import { useEffect, useRef, useState } from 'react'
import { clarifyDecompose, type DecomposeChild } from '../../db/mutate'
import { TaskHeading } from '../item/TaskHeading'
import { clearDraft, writeDraft } from './draft'

interface DecomposeProps {
  sourceId: string
  title: string
  initialChildren: DecomposeChild[]
  onCommitted: (spawnedIds: string[]) => void
  onCancel: () => void
}

type ChildType = 'n' | 'w' | 's' | 'r' | 'p'

const TYPE_LABEL: Record<ChildType, string> = {
  n: 'Next action',
  w: 'Waiting for',
  s: 'Someday',
  r: 'Reference',
  p: 'Project',
}

const STATUS_FOR: Record<Exclude<ChildType, 'p'>, string> = {
  n: 'next_action',
  w: 'waiting_for',
  s: 'someday',
  r: 'reference',
}

function describe(c: DecomposeChild): string {
  if (c.kind === 'project') {
    return c.firstAction && c.firstAction.trim() !== ''
      ? `Project: ${c.title} → ${c.firstAction}`
      : `Project: ${c.title} (stalled)`
  }
  const t = (Object.entries(STATUS_FOR).find(([, v]) => v === c.status)?.[0] ??
    'n') as ChildType
  return `${TYPE_LABEL[t]}: ${c.title}`
}

// Decompose: the staging list lives in React state. A 500 ms debounced write to
// meta.clarify_draft (NOT a mutation) survives a tab eviction. "Done splitting"
// -> clarifyDecompose in one commit tx, then the draft is cleared.
export function Decompose({
  sourceId,
  title: sourceTitle,
  initialChildren,
  onCommitted,
  onCancel,
}: DecomposeProps) {
  const [children, setChildren] = useState<DecomposeChild[]>(initialChildren)
  const [type, setType] = useState<ChildType>('n')
  const [title, setTitle] = useState('')
  const [firstAction, setFirstAction] = useState('')
  const [busy, setBusy] = useState(false)
  const firstWrite = useRef(true)

  // Debounced draft persistence. Skips the very first render (restoring a draft
  // must not immediately rewrite it with a fresh timestamp for no reason — it is
  // harmless, but the debounce is the contract).
  useEffect(() => {
    if (firstWrite.current) {
      firstWrite.current = false
      return
    }
    const t = setTimeout(() => {
      void writeDraft(sourceId, children)
    }, 500)
    return () => clearTimeout(t)
  }, [sourceId, children])

  function addChild() {
    const t = title.trim()
    if (!t) return
    const child: DecomposeChild =
      type === 'p'
        ? {
            kind: 'project',
            title: t,
            firstAction: firstAction.trim() || undefined,
          }
        : { kind: 'item', title: t, status: STATUS_FOR[type] }
    setChildren((c) => [...c, child])
    setTitle('')
    setFirstAction('')
  }

  async function done() {
    if (busy || children.length === 0) return
    setBusy(true)
    try {
      const spawned = await clarifyDecompose(sourceId, children)
      await clearDraft()
      onCommitted(spawned)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded border p-3" aria-label="Decompose">
      <TaskHeading title={sourceTitle} />
      <p className="text-sm font-medium">Split into pieces</p>

      <ul className="divide-y text-sm">
        {children.map((c, i) => (
          <li key={i} className="py-1">
            {describe(c)}
          </li>
        ))}
        {children.length === 0 && (
          <li className="py-1 text-gray-500">No pieces yet.</li>
        )}
      </ul>

      <div className="space-y-2">
        <select
          aria-label="Piece type"
          className="w-full rounded border px-2 py-1 text-base"
          value={type}
          onChange={(e) => setType(e.target.value as ChildType)}
        >
          {(Object.keys(TYPE_LABEL) as ChildType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
        <input
          aria-label="Piece title"
          className="w-full rounded border px-2 py-1 text-base"
          placeholder="Title…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addChild()
            }
          }}
        />
        {type === 'p' && (
          <input
            aria-label="First action"
            className="w-full rounded border px-2 py-1 text-base"
            placeholder="First action (optional)…"
            value={firstAction}
            onChange={(e) => setFirstAction(e.target.value)}
          />
        )}
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={addChild}
        >
          Add piece
        </button>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          className="rounded bg-black px-3 py-2 text-sm text-white disabled:opacity-40"
          disabled={busy || children.length === 0}
          onClick={() => void done()}
        >
          Done splitting
        </button>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={onCancel}
        >
          Back
        </button>
      </div>
    </div>
  )
}
