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
  setWhen,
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
import { isTyping } from '../keys'
import { clearDraft, readDraft } from './draft'
import { TaskHeading } from '../item/TaskHeading'

type Level = 'l1' | 'l2' | 'delegate' | 'organize' | 'project' | 'decompose'

// Clarify processes the inbox one item at a time. The queue is derived from
// Dexie minus a session-only skip set; only queue[0] is ever shown. Each
// decision calls the matching mutate.ts function, pushes an UndoEntry and
// advances (the liveQuery drops the re-statused item, so queue[0] becomes the
// next).
export function Clarify() {
  const today = useToday()
  const [skip, setSkip] = useState<ReadonlySet<string>>(() => new Set())
  const queue = useClarifyQueue(skip, today)
  const loaded = queue !== undefined
  const current: ItemRow | undefined = queue?.[0]
  const curId = current?.id ?? null

  const [level, setLevel] = useState<Level>('l1')
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null)
  const [orgBranch, setOrgBranch] = useState<'n' | 'w'>('n')
  const [who, setWho] = useState('')
  const [draftChildren, setDraftChildren] = useState<DecomposeChild[]>([])
  const [editTitle, setEditTitle] = useState('')
  const [editNote, setEditNote] = useState('')
  const [editError, setEditError] = useState('')
  const [projTitle, setProjTitle] = useState('')
  const [projOutcome, setProjOutcome] = useState('')
  const [projFirst, setProjFirst] = useState('')

  const skipRef = useRef(skip)
  skipRef.current = skip

  // Reset to level 1 whenever the current item changes (a decision advanced the
  // queue, or another device clarified the item out from under us) — including
  // re-seeding the L1 title/note fields from the new head. Keyed on `curId`
  // ONLY: `current` itself gets a new object identity on every Dexie write that
  // touches the row (e.g. a background sync), and re-running this on every such
  // write would clobber text the user is mid-typing. Re-seed on identity
  // change, not content change.
  useEffect(() => {
    setLevel('l1')
    setDraftChildren([])
    setEditTitle(current?.title ?? '')
    setEditNote(current?.note ?? '')
    setEditError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId])

  // The queue emptying is not a screen of its own. Inbox is the only source of
  // truth for "anything left to clarify" — it already shows "Nothing to
  // process" and a disabled "Process inbox" button — so bounce back to it
  // rather than rendering a Clarify-local message that goes stale the moment
  // the page reloads (it would show the greyed-out Inbox regardless, since the
  // queue is derived fresh on every mount). `replace` so the empty moment
  // never becomes its own back-button stop. Gated on `loaded`: the liveQuery's
  // first render is ALSO curId === null, before it has ever run — without the
  // gate, a fresh mount with items still in flight would redirect away before
  // they ever appear.
  useEffect(() => {
    if (loaded && curId === null) navigate('/inbox', { replace: true })
  }, [loaded, curId])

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

  // Do-it-now is a completion: if the item was recurring, clarifyDoNow minted
  // the next instance. `spawned` is EVERY row the mint created — the minted
  // instance AND its re-minted context links — so undo tombstones all of them,
  // not just the item. It is [] when the soft guard suppressed the mint, so undo
  // then tombstones nothing this action did not create.
  const doNowDecision = useCallback(
    async (item: ItemRow) => {
      const { spawned } = await clarifyDoNow(item.id)
      setUndoEntry(makeEntry(item, spawned))
    },
    [makeEntry],
  )

  const doUndo = useCallback(async () => {
    setUndoEntry((entry) => {
      if (entry) void undoClarify(entry)
      return null
    })
  }, [])

  // flushEdit commits the L1 title/note fields if they differ from the row —
  // called before every L1 verb, mouse or keyboard, so "type a correction then
  // pick an option" just works with no separate Save step. updateItemText
  // throws on a blank or over-long title (§3.4); on failure the text stays in
  // the fields, the error surfaces inline, and the caller must NOT proceed
  // with whatever verb triggered the flush — silently discarding what the user
  // can see, or silently rewriting the row with a title they never confirmed,
  // are both worse than making them look at the error.
  const flushEdit = useCallback(async (): Promise<boolean> => {
    if (!current) return true
    if (editTitle === current.title && editNote === current.note) return true
    try {
      await updateItemText(current.id, { title: editTitle, note: editNote })
      setEditError('')
      return true
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [current, editTitle, editNote])

  async function commitOrganize(item: ItemRow, sel: OrganizeSelection) {
    if (orgBranch === 'n') {
      await clarifyToNextAction(item.id, {
        contextIds: sel.contextIds,
        projectId: sel.projectId,
        deferDate: sel.deferDate,
        when: sel.when,
      })
    } else {
      await clarifyDelegate(item.id, who)
      for (const ctx of sel.contextIds) await linkContext(item.id, ctx)
      if (sel.projectId) await attachToProject(item.id, sel.projectId)
      if (sel.deferDate !== undefined) {
        await setItemDates(item.id, { deferDate: sel.deferDate })
      }
      if (sel.when && sel.when.kind !== 'none') {
        await setWhen(item.id, sel.when)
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
  // (below) and by the full-width verb rows (ClarifyItem, for touch). Every L1
  // verb that moves off the item flushes the title/note fields FIRST and bails
  // if the flush failed — see flushEdit. 'u'/Escape (undo) deliberately does
  // NOT flush: it undoes a PRIOR decision, unrelated to whatever the user may
  // be mid-typing on the current item, and by the time Escape reaches this
  // handler the fields are already unfocused (isTyping suppresses it otherwise)
  // — an edit never flushed this way was never committed, same as pressing no
  // key at all.
  async function handleVerb(key: string) {
    if (!current) return
    if (level === 'l1') {
      switch (key) {
        case 'a':
          if (!(await flushEdit())) return
          setLevel('l2')
          break
        case 's':
          if (!(await flushEdit())) return
          await decideSingle(current, () => clarifyToSomeday(current.id))
          break
        case 'r':
          if (!(await flushEdit())) return
          await decideSingle(current, () => clarifyToReference(current.id))
          break
        case 't':
          if (!(await flushEdit())) return
          await decideSingle(current, () => clarifyToTrash(current.id))
          break
        case 'k':
          if (!(await flushEdit())) return
          setSkip((s) => new Set(s).add(current.id))
          break
        case 'u':
        case 'Escape':
          void doUndo()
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
      if (isTyping(document.activeElement) || !current) return
      if (level !== 'l1' && level !== 'l2') return
      const l1Keys = ['a', 's', 'r', 't', 'k', 'u', 'Escape']
      const l2Keys = ['d', 'w', 'n', 'p', 'x', 'Backspace', 'Escape']
      const known = level === 'l1' ? l1Keys : l2Keys
      if (!known.includes(e.key)) return
      // preventDefault so a key that opens an input panel is not also typed
      // into that panel's now-focused field.
      e.preventDefault()
      void handleVerb(e.key)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  // Nothing to render here — the effect above is already sending us to /inbox.
  if (!current) return null

  return (
    <section className="space-y-4">
      <h1 className="sr-only">Clarify</h1>

      {(level === 'l1' || level === 'l2') && (
        <ClarifyItem
          item={current}
          level={level}
          canUndo={undoEntry !== null}
          onVerb={(key) => void handleVerb(key)}
          editTitle={editTitle}
          editNote={editNote}
          editError={editError}
          onEditTitle={setEditTitle}
          onEditNote={setEditNote}
        />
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
          <TaskHeading title={current.title} />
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
          item={current}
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
          aria-label="Project"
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
    </section>
  )
}
