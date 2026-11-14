// NewProjectForm — the one new-project form (M20), shared by Clarify's
// Project step and the Projects tab's full-screen /projects/new. It edits a
// ProjectDraft: the project's title, outcome and description, plus its first
// action — a title, Next or Waiting (with who), contexts, a description, a
// When and a defer. The action is OPTIONAL: left blank, the project is
// created stalled. See docs/m20-new-project-form-design.md.
//
// The outcome FOLLOWS the title until the user types in the outcome, then it
// is theirs. A draft whose outcome already differs from its title (a future
// template) starts detached.
//
// `role="group"`, not a `<form>`: ContextPicker's filter input would submit a
// real form on Enter (the AddTask / InlineItemEditor precedent). Enter in the
// project title, the outcome or the action title creates; Enter anywhere
// else does what that control does.
//
// The draft carries an ordered `actions` list for project templates; this
// form edits actions[0] only. The write (mutate.createProject) already takes
// the whole list.

import { useEffect, useRef, useState } from 'react'
import type { NewTask, ProjectDraft, WhenValue } from '../../db/mutate'
import { isBlank } from '../../domain/validate'
import { ContextPicker } from '../item/ContextPicker'
import { DateField } from '../dates/DateFields'
import { WhenFields } from '../dates/WhenFields'
import { deferError } from '../dates/deferChoice'
import { sameWhen } from '../dates/whenSeed'

type ActionStatus = 'next_action' | 'waiting_for'

const KINDS: [ActionStatus, string][] = [
  ['next_action', 'Next'],
  ['waiting_for', 'Waiting'],
]

interface NewProjectFormProps {
  initial: ProjectDraft
  today: string
  onCreate: (d: ProjectDraft) => Promise<void>
  onBack: () => void
  // Which field takes the focus on mount: Clarify arrives with the title and
  // outcome already filled, so it focuses the action; /projects/new focuses
  // the title when it is empty.
  autoFocus?: 'title' | 'action'
  // Reports whether the draft is dirty — the hosting screen's leave guard.
  onDirty?: (dirty: boolean) => void
  // What "dirty" is measured against. 'empty' (the default, /projects/new):
  // anything typed, so a carried title counts. 'initial' (M21, an Engage task
  // made a project): anything that differs from `initial`, because the seed
  // is the task as it already is and leaving it untouched discards nothing.
  dirtyFrom?: 'empty' | 'initial'
}

function firstAction(d: ProjectDraft): NewTask {
  return d.actions[0] ?? { title: '', status: 'next_action' }
}

export function NewProjectForm({
  initial,
  today,
  onCreate,
  onBack,
  autoFocus,
  onDirty,
  dirtyFrom = 'empty',
}: NewProjectFormProps) {
  const seedAction = firstAction(initial)
  const [title, setTitle] = useState(initial.title)
  const [outcome, setOutcome] = useState(initial.outcome)
  const [outcomeOwn, setOutcomeOwn] = useState(initial.outcome !== initial.title)
  const [note, setNote] = useState(initial.note)
  const [actTitle, setActTitle] = useState(seedAction.title)
  const [status, setStatus] = useState<ActionStatus>(
    seedAction.status === 'waiting_for' ? 'waiting_for' : 'next_action',
  )
  const [who, setWho] = useState(seedAction.delegatedTo ?? '')
  const [ctx, setCtx] = useState<string[]>(seedAction.contextIds ?? [])
  const [actNote, setActNote] = useState(seedAction.note ?? '')
  const [when, setWhen] = useState<WhenValue>(seedAction.when ?? { kind: 'none' })
  const [defer, setDefer] = useState<string | null>(seedAction.deferDate ?? null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const titleRef = useRef<HTMLInputElement>(null)
  const actionRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus === 'action') actionRef.current?.focus()
    else if (autoFocus === 'title') titleRef.current?.focus()
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const seedCtx = seedAction.contextIds ?? []
  const dirty =
    dirtyFrom === 'initial'
      ? title !== initial.title ||
        outcome !== initial.outcome ||
        note !== initial.note ||
        actTitle !== seedAction.title ||
        actNote !== (seedAction.note ?? '') ||
        status !== (seedAction.status === 'waiting_for' ? 'waiting_for' : 'next_action') ||
        who !== (seedAction.delegatedTo ?? '') ||
        ctx.length !== seedCtx.length ||
        ctx.some((c) => !seedCtx.includes(c)) ||
        !sameWhen(when, seedAction.when ?? { kind: 'none' }) ||
        defer !== (seedAction.deferDate ?? null)
      : !isBlank(title) ||
        !isBlank(outcome) ||
        !isBlank(note) ||
        !isBlank(actTitle) ||
        !isBlank(actNote) ||
        !isBlank(who) ||
        ctx.length > 0 ||
        when.kind !== 'none' ||
        defer !== null
  useEffect(() => {
    onDirty?.(dirty)
  }, [dirty, onDirty])

  function changeTitle(v: string): void {
    setError(null)
    setTitle(v)
    if (!outcomeOwn) setOutcome(v)
  }

  function toggleCtx(id: string): void {
    setCtx((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  }

  async function create(): Promise<void> {
    if (busy) return
    if (isBlank(title)) {
      setError('Give the project a title.')
      return
    }
    const err = deferError(defer, null, today)
    if (err) {
      setError(err)
      return
    }
    const action: NewTask = {
      title: actTitle,
      status,
      contextIds: ctx,
      note: actNote,
    }
    if (status === 'waiting_for') action.delegatedTo = who
    if (when.kind !== 'none') action.when = when
    if (defer !== null) action.deferDate = defer
    setBusy(true)
    try {
      await onCreate({ title, outcome, note, actions: [action] })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function enterCreates(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void create()
    }
  }

  return (
    <div role="group" aria-label="Project" className="space-y-3 rounded border p-3">
      <div className="space-y-1">
        <span aria-hidden="true" className="text-xs text-gray-500">Title</span>
        <input
          ref={titleRef}
          aria-label="Project title"
          className="w-full rounded border px-2 py-2 text-base"
          value={title}
          onChange={(e) => changeTitle(e.target.value)}
          onKeyDown={enterCreates}
        />
      </div>

      <div className="space-y-1">
        <span aria-hidden="true" className="text-xs text-gray-500">Outcome</span>
        <input
          aria-label="Outcome"
          className="w-full rounded border px-2 py-2 text-base"
          placeholder="What does done look like?"
          value={outcome}
          onChange={(e) => {
            setError(null)
            setOutcomeOwn(true)
            setOutcome(e.target.value)
          }}
          onKeyDown={enterCreates}
        />
      </div>

      <div className="space-y-1">
        <span aria-hidden="true" className="text-xs text-gray-500">Description</span>
        <textarea
          aria-label="Project description"
          className="w-full rounded border px-2 py-1 text-base"
          placeholder="Notes for planning the next actions…"
          rows={3}
          value={note}
          onChange={(e) => {
            setError(null)
            setNote(e.target.value)
          }}
        />
      </div>

      <fieldset className="space-y-3 border-t pt-3">
        <legend className="text-sm font-medium">Next action (optional)</legend>

        <input
          ref={actionRef}
          aria-label="Next action"
          className="w-full rounded border px-2 py-2 text-base"
          placeholder="The very next physical step…"
          value={actTitle}
          onChange={(e) => {
            setError(null)
            setActTitle(e.target.value)
          }}
          onKeyDown={enterCreates}
        />

        <div
          role="radiogroup"
          aria-label="Next action kind"
          className="flex overflow-hidden rounded border"
        >
          {KINDS.map(([value, label]) => (
            <label
              key={value}
              className={
                'flex min-h-[2.75rem] flex-1 cursor-pointer items-center justify-center text-sm ' +
                (status === value ? 'bg-black text-white' : 'bg-white')
              }
            >
              <input
                type="radio"
                name="new-project-action-kind"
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

        {status === 'waiting_for' && (
          <label className="block space-y-1">
            <span className="text-xs text-gray-500">Waiting for who?</span>
            <input
              aria-label="Waiting for who"
              className="w-full rounded border px-2 py-2 text-base"
              value={who}
              onChange={(e) => {
                setError(null)
                setWho(e.target.value)
              }}
            />
          </label>
        )}

        <ContextPicker
          inputId="new-project-contexts"
          selected={new Set(ctx)}
          onToggle={toggleCtx}
          onCreated={(id) => setCtx((cur) => (cur.includes(id) ? cur : [...cur, id]))}
        />

        <button
          type="button"
          aria-expanded={more}
          className="min-h-[2.75rem] text-sm underline"
          onClick={() => setMore((v) => !v)}
        >
          Description and dates
        </button>

        {more && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs text-gray-500">Action description</span>
              <textarea
                aria-label="Next action description"
                className="w-full rounded border px-2 py-1 text-base"
                rows={2}
                value={actNote}
                onChange={(e) => {
                  setError(null)
                  setActNote(e.target.value)
                }}
              />
            </label>
            <div className="space-y-1">
              <span className="text-xs text-gray-500">When</span>
              <WhenFields
                value={when}
                today={today}
                onChange={(v) => {
                  setError(null)
                  setWhen(v)
                }}
              />
            </div>
            <DateField
              label="Defer until"
              inputId="new-project-defer"
              value={defer}
              today={today}
              onChange={(v) => {
                setError(null)
                setDefer(v)
              }}
            />
          </div>
        )}
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          className="min-h-[44px] rounded bg-black px-3 py-2 text-sm text-white disabled:opacity-40"
          disabled={busy}
          onClick={() => void create()}
        >
          Create project
        </button>
        <button
          type="button"
          className="min-h-[44px] rounded border px-3 py-2 text-sm"
          onClick={onBack}
        >
          Back
        </button>
      </div>
    </div>
  )
}
