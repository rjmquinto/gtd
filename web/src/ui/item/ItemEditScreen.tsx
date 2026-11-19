// ItemEditScreen — the full-screen task editor (M18), at /engage/item/<id>.
// Opened by tapping an Engage row's title; it replaces the Engage screen, so
// none of the list's keys (j/k/Enter/a/1–9) are mounted while it shows.
//
// Every field is staged. The check button (top right) saves them all in ONE
// write through mutate.saveItem, then returns to the list; it is disabled while
// nothing differs from what was loaded. The back arrow (top left) returns
// without saving, and asks first when something would be discarded. Every
// other way of leaving — Android's back gesture, the tab bar, a g-chord, a
// reload — is caught by nav.useLeaveGuard and asks the same question.
//
// Seeds are taken ONCE, at mount (the E9 precedent): a pull that lands while
// the screen is open must not clobber what the user is typing. Save writes
// only the fields that differ from their seed, so a field the user never
// touched keeps whatever the live row holds by then. Dirty is a comparison,
// never a "touched" flag — editing a field back to its seed makes the screen
// clean again.
//
// The task's project is shown read-only (M25): moving a task between projects
// is not this screen's job. What IS editable is the project's description —
// shared by every task in the project, so one task can leave notes (say, the
// measurements) for the next. It is staged and seeded like every other field,
// and saveItem writes it as a project op in the same transaction.
//
// No autoFocus (the phone's soft keyboard must not open on arrival) and no
// <form> (Enter in the context filter must not submit).

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { ItemRow, ProjectRow } from '../../db/schema'
import { contextsForItems, liveItem, liveProject } from '../../db/queries'
import { saveItem, type ItemSave, type WhenValue } from '../../db/mutate'
import type { EngageFilters } from '../../routes'
import { useLeaveGuard } from '../../nav'
import { isTyping } from '../keys'
import { useToday } from '../dates/useToday'
import { DateField } from '../dates/DateFields'
import { WhenFields } from '../dates/WhenFields'
import { sameWhen, seededWhen } from '../dates/whenSeed'
import { deferError } from '../dates/deferChoice'
import { ContextPicker } from './ContextPicker'
import { DiscardDialog } from './DiscardDialog'
import { LISTS, isEditable, leaveEditor, type EditableStatus } from './editable'

interface ItemEditScreenProps {
  id: string
  filters: EngageFilters
}

export function ItemEditScreen({ id, filters }: ItemEditScreenProps) {
  // The item and its live project load together, so the Editor mounts — and
  // takes its seeds — only once both are known.
  const loaded = useLiveQuery(async () => {
    const item = await liveItem(id)
    const project = item?.project_id ? await liveProject(item.project_id) : null
    return { item, project }
  }, [id])
  if (loaded === undefined) return null
  const { item, project } = loaded
  if (!isEditable(item)) return <Gone onBack={() => leaveEditor(filters)} />
  return <Editor key={id} item={item} project={project} filters={filters} />
}

// Gone is shared with M21's TaskToProjectScreen, which names its own header.
export function Gone({ onBack, title }: { onBack: () => void; title?: string }) {
  return (
    <section className="space-y-4">
      <Header onBack={onBack} title={title} />
      <p role="status" className="text-sm text-gray-600">
        This task was changed elsewhere and can’t be edited here.
      </p>
    </section>
  )
}

function Header({
  onBack,
  onSave,
  canSave,
  title = 'Edit task',
}: {
  onBack: () => void
  onSave?: () => void
  canSave?: boolean
  title?: string
}) {
  return (
    <div className="sticky top-0 z-20 -mx-4 flex items-center justify-between border-b bg-white px-2 py-1">
      <button
        type="button"
        aria-label="Back to list"
        className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center rounded text-blue-600"
        onClick={onBack}
      >
        <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5V20" />
        </svg>
      </button>
      <h1 className="text-base font-semibold">{title}</h1>
      {onSave ? (
        <button
          type="button"
          aria-label="Save"
          disabled={!canSave}
          aria-disabled={!canSave}
          className={
            'flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center rounded ' +
            (canSave ? 'text-green-600' : 'cursor-not-allowed text-gray-300')
          }
          onClick={onSave}
        >
          <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 12.5 5 5L20 6" />
          </svg>
        </button>
      ) : (
        <span className="min-w-[2.75rem]" />
      )}
    </div>
  )
}

function Editor({
  item,
  project,
  filters,
}: {
  item: ItemRow & { status: EditableStatus }
  project: ProjectRow | null
  filters: EngageFilters
}) {
  const today = useToday()

  // Seeds — ONCE, at mount.
  const [seed] = useState(() => ({
    title: item.title,
    note: item.note,
    status: item.status,
    delegatedTo: item.delegated_to,
    projectNote: project?.note ?? '',
    deferDate: item.defer_date,
    when: seededWhen(item),
  }))

  const [title, setTitle] = useState(seed.title)
  const [note, setNote] = useState(seed.note)
  const [status, setStatus] = useState<EditableStatus>(seed.status)
  const [delegatedTo, setDelegatedTo] = useState(seed.delegatedTo)
  const [projectNote, setProjectNote] = useState(seed.projectNote)
  const [deferDate, setDeferDate] = useState<string | null>(seed.deferDate)
  const [when, setWhen] = useState<WhenValue>(seed.when)
  // Per-context intent, as InlineItemEditor: true = touched on, false = touched
  // off. An id absent from the map follows the LIVE truth.
  const [touched, setTouched] = useState<Map<string, boolean>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<(() => void) | null>(null)

  const liveLinked = useLiveQuery(
    () => contextsForItems([item.id]).then((m) => m.get(item.id) ?? []),
    [item.id],
    [],
  )
  const liveLinkedIds = new Set(liveLinked.map((c) => c.id))
  const selected = new Set<string>(liveLinkedIds)
  for (const [cid, on] of touched) {
    if (on) selected.add(cid)
    else selected.delete(cid)
  }
  const add: string[] = []
  const remove: string[] = []
  for (const [cid, on] of touched) {
    if (on && !liveLinkedIds.has(cid)) add.push(cid)
    if (!on && liveLinkedIds.has(cid)) remove.push(cid)
  }

  const delegateChanged = status === 'waiting_for' && delegatedTo !== seed.delegatedTo
  const whenChanged = !sameWhen(when, seed.when)
  const dirty =
    title !== seed.title ||
    note !== seed.note ||
    status !== seed.status ||
    delegateChanged ||
    (project !== null && projectNote !== seed.projectNote) ||
    deferDate !== seed.deferDate ||
    whenChanged ||
    add.length > 0 ||
    remove.length > 0

  const release = useLeaveGuard(dirty, (proceed) => setConfirm(() => proceed))

  function back() {
    if (dirty) {
      setConfirm(() => () => {
        release()
        leaveEditor(filters)
      })
    } else {
      leaveEditor(filters)
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || confirm !== null) return
      if (isTyping(document.activeElement)) return
      e.preventDefault()
      back()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  function toggle(cid: string) {
    const current = touched.has(cid) ? touched.get(cid)! : liveLinkedIds.has(cid)
    setTouched((prev) => {
      const next = new Map(prev)
      next.set(cid, !current)
      return next
    })
  }

  async function save() {
    if (!dirty) return
    const err = deferError(deferDate, seed.deferDate, today)
    if (err) {
      setError(err)
      return
    }
    const s: ItemSave = {}
    if (title !== seed.title) s.title = title
    if (note !== seed.note) s.note = note
    if (status !== seed.status) s.status = status
    if (delegateChanged) s.delegatedTo = delegatedTo
    if (project !== null && projectNote !== seed.projectNote) s.projectNote = projectNote
    if (deferDate !== seed.deferDate) s.deferDate = deferDate
    if (whenChanged) s.when = when
    if (add.length > 0 || remove.length > 0) s.contexts = { add, remove }
    try {
      await saveItem(item.id, s)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    }
    release()
    leaveEditor(filters)
  }

  return (
    <section role="group" className="space-y-4" aria-label={`Editing ${seed.title}`}>
      <Header onBack={back} onSave={() => void save()} canSave={dirty} />

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}

      <label className="block space-y-1">
        <span className="text-xs text-gray-500">Title</span>
        <input
          className="w-full rounded border px-2 py-2 text-base"
          value={title}
          onChange={(e) => {
            setError(null)
            setTitle(e.target.value)
          }}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-xs text-gray-500">Note</span>
        <textarea
          className="w-full rounded border px-2 py-1 text-base"
          rows={4}
          value={note}
          onChange={(e) => {
            setError(null)
            setNote(e.target.value)
          }}
        />
      </label>

      <div className="space-y-1">
        <span className="text-xs text-gray-500">Project</span>
        <p className="text-base" data-testid="edit-project">
          {project ? project.title : 'No project'}
        </p>
        {project && (
          <div className="space-y-1">
            <textarea
              aria-label="Project description"
              className="w-full rounded border px-2 py-1 text-base"
              rows={4}
              placeholder="Description…"
              value={projectNote}
              onChange={(e) => {
                setError(null)
                setProjectNote(e.target.value)
              }}
            />
            <span className="text-xs text-gray-500">
              Shared by every task in this project.
            </span>
          </div>
        )}
      </div>

      <div className="space-y-1">
        <span id="edit-list-label" className="text-xs text-gray-500">
          List
        </span>
        <div
          role="radiogroup"
          aria-labelledby="edit-list-label"
          className="flex overflow-hidden rounded border"
        >
          {LISTS.map(([value, label]) => (
            <label
              key={value}
              className={
                'flex min-h-[2.75rem] flex-1 cursor-pointer items-center justify-center text-sm ' +
                (status === value ? 'bg-black text-white' : 'bg-white')
              }
            >
              <input
                type="radio"
                name="edit-list"
                className="sr-only"
                value={value}
                checked={status === value}
                onChange={() => {
                  setError(null)
                  setStatus(value)
                }}
              />
              {label}
            </label>
          ))}
        </div>
        {when.kind !== 'none' && status !== 'waiting_for' && (
          <p className="text-xs text-gray-500">
            It has a date, so it shows under Scheduled.
          </p>
        )}
      </div>

      {status === 'waiting_for' && (
        <label className="block space-y-1">
          <span className="text-xs text-gray-500">Waiting for</span>
          <input
            className="w-full rounded border px-2 py-2 text-base"
            value={delegatedTo}
            onChange={(e) => {
              setError(null)
              setDelegatedTo(e.target.value)
            }}
          />
        </label>
      )}

      <ContextPicker
        inputId={`edit-contexts-${item.id}`}
        selected={selected}
        onToggle={toggle}
        onCreated={(cid) => toggle(cid)}
      />

      <DateField
        label="Defer until"
        inputId={`edit-defer-${item.id}`}
        value={deferDate}
        today={today}
        onChange={(v) => {
          setError(null)
          setDeferDate(v)
        }}
      />

      <div className="space-y-1">
        <span className="text-xs text-gray-500">When</span>
        <WhenFields
          value={seed.when}
          today={today}
          onChange={(v) => {
            setError(null)
            setWhen(v)
          }}
        />
      </div>

      {confirm && (
        <DiscardDialog
          onKeep={() => setConfirm(null)}
          onDiscard={() => {
            const go = confirm
            setConfirm(null)
            go()
          }}
        />
      )}
    </section>
  )
}
