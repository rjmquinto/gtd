import { useCallback, useEffect, useRef, useState } from 'react'
import { navigate } from '../../nav'
import { inboxQueue } from '../../db/queries'
import { db } from '../../db/schema'
import type { ItemRow } from '../../db/schema'
import type { Kind } from '../../sync/types'
import {
  attachToProject,
  clarifyDelegate,
  clarifyDoNow,
  clarifyToNextAction,
  clarifyToProject,
  clarifyToReference,
  clarifyToSomeday,
  clarifyToTrash,
  linkContext,
  setItemDates,
  setRecurrence,
  undoClarify,
  updateItemText,
  type DecomposeChild,
  type UndoEntry,
} from '../../db/mutate'
import { ClarifyItem } from './ClarifyItem'
import { Decompose } from './Decompose'
import { OrganizePanel, type OrganizeSelection } from './OrganizePanel'
import { useClarifyQueue } from './useClarifyQueue'
import { useToday } from '../dates/useToday'
import { clearDraft, readDraft } from './draft'

type Level =
  | 'l1'
  | 'l2'
  | 'edit'
  | 'delegate'
  | 'organize'
  | 'project'
  | 'decompose'
  | 'help'

function isTyping(): boolean {
  const el = document.activeElement
  return (
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  )
}

// Clarify processes the inbox one item at a time. The queue is derived from
// Dexie minus a session-only skip set; only queue[0] is ever shown. Each
// decision calls the matching mutate.ts function, pushes an UndoEntry and
// advances (the liveQuery drops the re-statused item, so queue[0] becomes the
// next).
export function Clarify() {
  const today = useToday()
  const [skip, setSkip] = useState<ReadonlySet<string>>(() => new Set())
  const queue = useClarifyQueue(skip, today)
  const current: ItemRow | undefined = queue[0]
  const curId = current?.id ?? null

  const [level, setLevel] = useState<Level>('l1')
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null)
  const [orgBranch, setOrgBranch] = useState<'n' | 'w'>('n')
  const [who, setWho] = useState('')
  const [draftChildren, setDraftChildren] = useState<DecomposeChild[]>([])
  const [editTitle, setEditTitle] = useState('')
  const [editNote, setEditNote] = useState('')
  const [projTitle, setProjTitle] = useState('')
  const [projOutcome, setProjOutcome] = useState('')
  const [projFirst, setProjFirst] = useState('')

  const skipRef = useRef(skip)
  skipRef.current = skip

  // Reset to level 1 whenever the current item changes (a decision advanced the
  // queue, or another device clarified the item out from under us).
  useEffect(() => {
    setLevel('l1')
    setDraftChildren([])
  }, [curId])

  // Restore the decompose draft only if its source is still a live inbox item
  // AND is the current head; discard it if the source is gone.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const d = await readDraft()
      if (cancelled || !d) return
      const q = await inboxQueue(today)
      if (cancelled) return
      const src = q.find((it) => it.id === d.source_id)
      const head = q.filter((it) => !skipRef.current.has(it.id))[0]
      if (src && head && head.id === d.source_id) {
        setDraftChildren(d.children)
        setLevel('decompose')
      } else if (!src) {
        await clearDraft()
      }
    })()
    return () => {
      cancelled = true
    }
  }, [curId, today])

  const makeEntry = useCallback(
    (item: ItemRow, spawnedIds: { kind: Kind; id: string }[] = []): UndoEntry => ({
      sourceId: item.id,
      priorStatus: item.status,
      priorCompletedAt: item.completed_at ?? null,
      spawnedIds,
    }),
    [],
  )

  const decideSingle = useCallback(
    async (item: ItemRow, run: () => Promise<void>) => {
      const entry = makeEntry(item)
      await run()
      setUndoEntry(entry)
    },
    [makeEntry],
  )

  // Do-it-now is a completion: if the item was recurring, setItemStatus minted
  // the next instance, and undo must tombstone it. If the soft guard suppressed
  // the mint, mintedId is null and undo tombstones nothing this action did not
  // create.
  const doNowDecision = useCallback(
    async (item: ItemRow) => {
      const { mintedId } = await clarifyDoNow(item.id)
      setUndoEntry(
        makeEntry(item, mintedId ? [{ kind: 'item', id: mintedId }] : []),
      )
    },
    [makeEntry],
  )

  const doUndo = useCallback(async () => {
    setUndoEntry((entry) => {
      if (entry) void undoClarify(entry)
      return null
    })
  }, [])

  async function submitEdit() {
    if (!current) return
    await updateItemText(current.id, { title: editTitle, note: editNote })
    setLevel('l1')
  }

  async function commitOrganize(item: ItemRow, sel: OrganizeSelection) {
    if (orgBranch === 'n') {
      await clarifyToNextAction(item.id, {
        contextIds: sel.contextIds,
        projectId: sel.projectId,
        deferDate: sel.deferDate,
        dueDate: sel.dueDate,
        recurrence: sel.recurrence,
      })
    } else {
      await clarifyDelegate(item.id, who)
      for (const ctx of sel.contextIds) await linkContext(item.id, ctx)
      if (sel.projectId) await attachToProject(item.id, sel.projectId)
      if (sel.deferDate !== null || sel.dueDate !== null) {
        await setItemDates(item.id, {
          deferDate: sel.deferDate,
          dueDate: sel.dueDate,
        })
      }
      if (sel.recurrence) {
        await setRecurrence(item.id, sel.recurrence)
      }
    }
    setUndoEntry(makeEntry(item))
  }

  async function skipOrganize(item: ItemRow) {
    if (orgBranch === 'n') {
      await clarifyToNextAction(item.id)
    } else {
      await clarifyDelegate(item.id, who)
    }
    setUndoEntry(makeEntry(item))
  }

  async function submitProject(item: ItemRow) {
    const { projectId, actionId } = await clarifyToProject(item.id, {
      title: projTitle.trim() || item.title,
      outcome: projOutcome.trim(),
      firstAction: projFirst.trim() || item.title,
    })
    setUndoEntry(
      makeEntry(item, [
        { kind: 'project', id: projectId },
        { kind: 'item', id: actionId },
      ]),
    )
  }

  async function onDecomposeCommitted(item: ItemRow, spawnedIds: string[]) {
    const projRows = await db.projects.bulkGet(spawnedIds)
    setUndoEntry(
      makeEntry(
        item,
        spawnedIds.map((id, i) => ({
          kind: (projRows[i] ? 'project' : 'item') as Kind,
          id,
        })),
      ),
    )
  }

  // handleVerb is the single decision table, driven identically by the keyboard
  // (below) and by the full-width verb rows (ClarifyItem, for touch).
  function handleVerb(key: string) {
    if (!current) return
    if (level === 'l1') {
      switch (key) {
        case 'a':
          setLevel('l2')
          break
        case 's':
          void decideSingle(current, () => clarifyToSomeday(current.id))
          break
        case 'r':
          void decideSingle(current, () => clarifyToReference(current.id))
          break
        case 't':
          void decideSingle(current, () => clarifyToTrash(current.id))
          break
        case 'e':
          setEditTitle(current.title)
          setEditNote(current.note)
          setLevel('edit')
          break
        case 'k':
          setSkip((s) => new Set(s).add(current.id))
          break
        case 'u':
        case 'Escape':
          void doUndo()
          break
        case '?':
          setLevel('help')
          break
      }
    } else if (level === 'l2') {
      switch (key) {
        case 'd':
          void doNowDecision(current)
          break
        case 'w':
          setWho('')
          setLevel('delegate')
          break
        case 'n':
          setOrgBranch('n')
          setLevel('organize')
          break
        case 'p':
          setProjTitle(current.title)
          setProjOutcome('')
          setProjFirst(current.title)
          setLevel('project')
          break
        case 'x':
          setDraftChildren([])
          setLevel('decompose')
          break
        case 'Backspace':
        case 'Escape':
          setLevel('l1')
          break
      }
    }
  }

  // The one document keydown handler. Disabled whenever an input/textarea is
  // focused; the sub-panels (edit, delegate, organize, project, decompose) own
  // their own keys.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping() || !current) return
      if (level === 'help') {
        setLevel('l1')
        return
      }
      if (level !== 'l1' && level !== 'l2') return
      const l1Keys = ['a', 's', 'r', 't', 'e', 'k', 'u', 'Escape', '?']
      const l2Keys = ['d', 'w', 'n', 'p', 'x', 'Backspace', 'Escape']
      const known = level === 'l1' ? l1Keys : l2Keys
      if (!known.includes(e.key)) return
      // preventDefault so a key that opens an input panel is not also typed
      // into that panel's now-focused field.
      e.preventDefault()
      handleVerb(e.key)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (!current) {
    return (
      <section className="space-y-4">
        <h1 className="text-lg font-semibold">Inbox zero</h1>
        <p className="text-sm text-gray-600">Nothing left to clarify.</p>
        <button
          type="button"
          className="rounded bg-black px-4 py-2 text-white"
          onClick={() => navigate('/engage')}
        >
          Go to Engage
        </button>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <h1 className="sr-only">Clarify</h1>

      {(level === 'l1' || level === 'l2') && (
        <ClarifyItem
          item={current}
          level={level}
          canUndo={undoEntry !== null}
          onVerb={handleVerb}
        />
      )}

      {level === 'edit' && (
        <div className="space-y-2 rounded border p-3" aria-label="Edit">
          <input
            aria-label="Edit title"
            className="w-full rounded border px-2 py-1 text-base"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
          />
          <textarea
            aria-label="Edit note"
            className="w-full rounded border px-2 py-1 text-base"
            value={editNote}
            onChange={(e) => setEditNote(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded bg-black px-3 py-2 text-sm text-white"
              onClick={() => void submitEdit()}
            >
              Save
            </button>
            <button
              type="button"
              className="rounded border px-3 py-2 text-sm"
              onClick={() => setLevel('l1')}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {level === 'delegate' && (
        <form
          className="space-y-2 rounded border p-3"
          aria-label="Delegate"
          onSubmit={(e) => {
            e.preventDefault()
            setOrgBranch('w')
            setLevel('organize')
          }}
        >
          <label className="text-sm" htmlFor="delegate-who">
            Who?
          </label>
          <input
            id="delegate-who"
            aria-label="Who"
            className="w-full rounded border px-2 py-1 text-base"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className="rounded bg-black px-3 py-2 text-sm text-white"
          >
            Continue
          </button>
        </form>
      )}

      {level === 'organize' && (
        <OrganizePanel
          today={today}
          onCommit={(sel) => {
            void commitOrganize(current, sel)
          }}
          onSkip={() => {
            void skipOrganize(current)
          }}
        />
      )}

      {level === 'project' && (
        <form
          className="space-y-2 rounded border p-3"
          aria-label="Make a project"
          onSubmit={(e) => {
            e.preventDefault()
            void submitProject(current)
          }}
        >
          <input
            aria-label="Project title"
            className="w-full rounded border px-2 py-1 text-base"
            value={projTitle}
            onChange={(e) => setProjTitle(e.target.value)}
          />
          <input
            aria-label="Outcome"
            className="w-full rounded border px-2 py-1 text-base"
            placeholder="Outcome (optional)"
            value={projOutcome}
            onChange={(e) => setProjOutcome(e.target.value)}
          />
          <input
            aria-label="First next action"
            className="w-full rounded border px-2 py-1 text-base"
            value={projFirst}
            onChange={(e) => setProjFirst(e.target.value)}
          />
          <button
            type="submit"
            className="rounded bg-black px-3 py-2 text-sm text-white"
          >
            Create project
          </button>
        </form>
      )}

      {level === 'decompose' && (
        <Decompose
          sourceId={current.id}
          initialChildren={draftChildren}
          onCommitted={(ids) => {
            void onDecomposeCommitted(current, ids)
          }}
          onCancel={() => setLevel('l2')}
        />
      )}

      {level === 'help' && (
        <div className="rounded border p-3 text-sm" aria-label="Key help">
          <p className="font-medium">Keys</p>
          <p>a actionable · s someday · r reference · t trash · e edit · k skip · u undo</p>
          <p>d do now · w delegate · n next action · p project · x decompose</p>
          <button
            type="button"
            className="mt-2 rounded border px-3 py-2"
            onClick={() => setLevel('l1')}
          >
            Close
          </button>
        </div>
      )}
    </section>
  )
}
