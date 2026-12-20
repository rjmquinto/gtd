import { useCallback, useEffect, useRef, useState } from 'react'
import { navigate, useLeaveGuard } from '../../nav'
import { inboxQueue } from '../../db/queries'
import { db } from '../../db/schema'
import type { ItemRow } from '../../db/schema'
import type { Kind } from '../../sync/types'
import {
  attachToProject,
  clarifyDelegate,
  clarifyDoNow,
  clarifyToNextAction,
  createProject,
  clarifyToReference,
  clarifyToSomeday,
  clarifyToTrash,
  linkContext,
  setItemDates,
  setWhen,
  undoClarify,
  updateItemText,
  type DecomposeChild,
  type ProjectDraft,
  type UndoEntry,
} from '../../db/mutate'
import { NewProjectForm } from '../project/NewProjectForm'
import { DiscardDialog } from '../item/DiscardDialog'
import { ClarifyItem } from './ClarifyItem'
import { ClarifyText } from './ClarifyText'
import { Decompose } from './Decompose'
import { OrganizePanel, type OrganizeSelection } from './OrganizePanel'
import { useClarifyQueue } from './useClarifyQueue'
import { useToday } from '../dates/useToday'
import { isTyping } from '../keys'
import { clearDraft, readDraft } from './draft'
import { useHandoffUndo } from './useHandoffUndo'
import { syncSoon } from '../../sync/loop'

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
  const [undoEntry, setUndoState] = useState<UndoEntry | null>(null)
  // undoRef is the entry as of the latest decision, set together with the
  // state: a `u` pressed after a decision but before the re-render must undo
  // that decision, not the one before it.
  const undoRef = useRef<UndoEntry | null>(null)
  const setUndoEntry = useCallback((e: UndoEntry | null) => {
    undoRef.current = e
    setUndoState(e)
  }, [])
  const [orgBranch, setOrgBranch] = useState<'n' | 'w'>('n')
  const [who, setWho] = useState('')
  const [draftChildren, setDraftChildren] = useState<DecomposeChild[]>([])
  const [editTitle, setEditTitle] = useState('')
  const [editNote, setEditNote] = useState('')
  const [editError, setEditError] = useState('')
  // The Project step's seed (M20): set by `p` from the flushed title and
  // note, then owned by NewProjectForm until it creates or goes Back.
  const [projSeed, setProjSeed] = useState<ProjectDraft | null>(null)
  // Whether the Project step's draft differs from its seed (M22). While it
  // does, Back, a tab switch, a g-chord or a reload asks first — the M21
  // door's leave guard and DiscardDialog. An untouched step leaves at once.
  const [projDirty, setProjDirty] = useState(false)
  const [projConfirm, setProjConfirm] = useState<(() => void) | null>(null)
  const releaseProj = useLeaveGuard(level === 'project' && projDirty, (proceed) =>
    setProjConfirm(() => proceed),
  )
  const onProjDirty = useCallback((d: boolean) => setProjDirty(d), [])
  useEffect(() => {
    if (level !== 'project') {
      setProjDirty(false)
      setProjConfirm(null)
    }
  }, [level])

  const skipRef = useRef(skip)
  skipRef.current = skip

  // What the title/note fields were last seeded with or flushed as. flushEdit
  // compares against this and not the live row: the row stores a trimmed title,
  // and a sync can change it, and neither of those is an edit by the user.
  const textSeed = useRef({ title: '', note: '' })

  // Reset to level 1 whenever the current item changes (a decision advanced the
  // queue, or another device clarified the item out from under us) — including
  // re-seeding the title/note fields from the new head. Keyed on `curId`
  // ONLY: `current` itself gets a new object identity on every Dexie write that
  // touches the row (e.g. a background sync), and re-running this on every such
  // write would clobber text the user is mid-typing. Re-seed on identity
  // change, not content change.
  useEffect(() => {
    setLevel('l1')
    setDraftChildren([])
    textSeed.current = { title: current?.title ?? '', note: current?.note ?? '' }
    setEditTitle(textSeed.current.title)
    setEditNote(textSeed.current.note)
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

  // referenceIds: the items this decision files as `reference`. gtdd hands
  // those off to Strata, so their Undo expires (useHandoffUndo); [] for every
  // other decision, whose Undo never expires.
  const makeEntry = useCallback(
    (
      item: ItemRow,
      spawnedIds: { kind: Kind; id: string }[] = [],
      referenceIds: string[] = [],
    ): UndoEntry => ({
      sourceId: item.id,
      priorStatus: item.status,
      priorCompletedAt: item.completed_at ?? null,
      spawnedIds,
      referenceIds,
    }),
    [],
  )

  const decideSingle = useCallback(
    async (item: ItemRow, run: () => Promise<void>, referenceIds: string[] = []) => {
      const entry = makeEntry(item, [], referenceIds)
      await run()
      setUndoEntry(entry)
    },
    [makeEntry, setUndoEntry],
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
    [makeEntry, setUndoEntry],
  )

  // A filed reference's Undo expires once it is handed off (useHandoffUndo).
  // doUndo re-checks at the moment it is pressed, and an expired Undo writes
  // nothing. An Undo that un-files a reference syncs at once (syncSoon: right
  // after the cycle already running, if any) rather than after scheduleSync's
  // debounce, so it reaches gtdd inside the window's margin.
  const handoff = useHandoffUndo(undoEntry)
  const { expiredNow } = handoff
  const doUndo = useCallback(() => {
    const entry = undoRef.current
    if (!entry || expiredNow(entry)) return
    setUndoEntry(null)
    void undoClarify(entry).then(() => {
      if (entry.referenceIds.length > 0) void syncSoon()
    })
  }, [expiredNow, setUndoEntry])

  // flushEdit commits the title/note fields if the user changed them — called
  // before every verb that moves forward, mouse or keyboard, so "type a
  // correction then pick an option" just works on any step, with no separate
  // Save. Only the changed field is written. updateItemText throws on a blank or
  // over-long title (§3.4); on failure the text stays in the fields, the error
  // surfaces inline, and the caller must NOT proceed with whatever verb triggered
  // the flush — silently discarding what the user can see, or silently rewriting
  // the row with a title they never confirmed, are both worse than making them
  // look at the error. Going Back never flushes: the text stays in the fields,
  // and the next forward verb commits it.
  const flushEdit = useCallback(async (): Promise<boolean> => {
    if (!current) return true
    const patch: { title?: string; note?: string } = {}
    if (editTitle !== textSeed.current.title) patch.title = editTitle
    if (editNote !== textSeed.current.note) patch.note = editNote
    try {
      await updateItemText(current.id, patch)
      textSeed.current = { title: editTitle, note: editNote }
      setEditError('')
      return true
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [current, editTitle, editNote])

  async function commitOrganize(item: ItemRow, sel: OrganizeSelection) {
    if (!(await flushEdit())) return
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
    if (!(await flushEdit())) return
    if (orgBranch === 'n') {
      await clarifyToNextAction(item.id)
    } else {
      await clarifyDelegate(item.id, who)
    }
    setUndoEntry(makeEntry(item))
  }

  // Organize's Back undoes the step that led to it, so the delegate branch
  // returns to Who? with the name still filled in.
  function backFromOrganize() {
    setLevel(orgBranch === 'w' ? 'delegate' : 'l2')
  }

  async function continueDelegate() {
    if (!(await flushEdit())) return
    setOrgBranch('w')
    setLevel('organize')
  }

  // M20: the inbox item becomes the project — its title seeds the title and
  // the outcome, its note seeds the project's description, and the next
  // action is left for the user to write (blank = a stalled project).
  async function submitProject(item: ItemRow, d: ProjectDraft) {
    const { spawned } = await createProject(d, { sourceItemId: item.id })
    releaseProj()
    setUndoEntry(makeEntry(item, spawned))
  }

  async function onDecomposeCommitted(item: ItemRow, spawnedIds: string[]) {
    const projRows = await db.projects.bulkGet(spawnedIds)
    const itemRows = await db.items.bulkGet(spawnedIds)
    setUndoEntry(
      makeEntry(
        item,
        spawnedIds.map((id, i) => ({
          kind: (projRows[i] ? 'project' : 'item') as Kind,
          id,
        })),
        spawnedIds.filter((_, i) => itemRows[i]?.status === 'reference'),
      ),
    )
  }

  // handleVerb is the single decision table, driven identically by the keyboard
  // (below) and by the full-width verb rows (ClarifyItem, for touch). Every verb
  // that moves forward flushes the title/note fields FIRST and bails if the
  // flush failed — see flushEdit. 'u'/Escape (undo) deliberately does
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
          await decideSingle(current, () => clarifyToReference(current.id), [current.id])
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
          doUndo()
          break
      }
    } else if (level === 'l2') {
      switch (key) {
        case 'd':
          if (!(await flushEdit())) return
          await doNowDecision(current)
          break
        case 'w':
          if (!(await flushEdit())) return
          setWho('')
          setLevel('delegate')
          break
        case 'n':
          if (!(await flushEdit())) return
          setOrgBranch('n')
          setLevel('organize')
          break
        case 'p':
          if (!(await flushEdit())) return
          // The fields, not `current`: this closure's row predates the flush.
          setProjSeed({
            title: editTitle.trim(),
            outcome: editTitle.trim(),
            note: editNote,
            actions: [{ title: '', status: 'next_action' }],
          })
          setLevel('project')
          break
        case 'x':
          if (!(await flushEdit())) return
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
    <section className="flex min-h-[70vh] flex-col space-y-4">
      <h1 className="sr-only">Clarify</h1>

      {/* Not on project or decompose: both trash this item, so an edit here
          would land on a discarded row. */}
      {level !== 'project' && level !== 'decompose' && (
        <ClarifyText
          title={editTitle}
          note={editNote}
          error={editError}
          onTitle={setEditTitle}
          onNote={setEditNote}
        />
      )}

      {(level === 'l1' || level === 'l2') && undoEntry !== null && handoff.expired && (
        <p role="status" className="text-sm text-gray-600">
          Undo expired — it may already be in Strata.
        </p>
      )}

      {(level === 'l1' || level === 'l2') && (
        <ClarifyItem
          level={level}
          canUndo={undoEntry !== null && !handoff.expired}
          onVerb={(key) => void handleVerb(key)}
        />
      )}

      {level === 'delegate' && (
        <form
          className="space-y-2 rounded border p-3"
          aria-label="Delegate"
          onSubmit={(e) => {
            e.preventDefault()
            void continueDelegate()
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
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded bg-black px-3 py-2 text-sm text-white"
            >
              Continue
            </button>
            <button
              type="button"
              className="min-h-[44px] rounded border px-3 py-2 text-sm"
              onClick={() => setLevel('l2')}
            >
              Back
            </button>
          </div>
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
          onBack={backFromOrganize}
        />
      )}

      {level === 'project' && projSeed && (
        <NewProjectForm
          initial={projSeed}
          today={today}
          autoFocus="action"
          dirtyFrom="initial"
          onDirty={onProjDirty}
          onCreate={(d) => submitProject(current, d)}
          onBack={() => {
            if (projDirty) {
              setProjConfirm(() => () => {
                releaseProj()
                setLevel('l2')
              })
            } else {
              setLevel('l2')
            }
          }}
        />
      )}

      {level === 'project' && projConfirm && (
        <DiscardDialog
          onKeep={() => setProjConfirm(null)}
          onDiscard={() => {
            const go = projConfirm
            setProjConfirm(null)
            go()
          }}
        />
      )}

      {level === 'decompose' && (
        <Decompose
          sourceId={current.id}
          title={current.title}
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
