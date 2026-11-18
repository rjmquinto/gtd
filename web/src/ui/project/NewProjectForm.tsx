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
// The draft carries an ordered `actions` list. actions[0] is the first action,
// with every field above; actions[1…] are the OTHER ACTIONS (M22) — titles
// only, all next_action, typed one per line under the first. Enter in "Add
// another action…" appends a line and keeps the focus; Enter there while it is
// EMPTY creates; a multi-line paste adds one action per non-blank line. Text
// still in that field at Create is kept as the last action. The write
// (mutate.createProject) takes the whole list and skips blank titles. See
// docs/m22-project-actions-design.md.
//
// Start from template (M23): when any template exists, a row of choices sits
// at the top. Picking one REPLACES the actions — its first action becomes the
// first action, the rest become other actions carrying their kind, who and
// contexts — and copies its outcome (when it has one) and its description
// (under the project's own, so Clarify's inbox note is kept). The title stays:
// a template is a kind of project, not a particular one; only an empty title
// takes the template's name. If the actions were changed since the last
// choice, picking asks "Replace the actions you typed?" first. None restores
// the seed. See docs/m23-project-templates-design.md.

import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { NewTask, ProjectDraft, WhenValue } from '../../db/mutate'
import { liveContexts, liveTemplates } from '../../db/queries'
import type { ProjectTemplateRow } from '../../db/schema'
import { isBlank } from '../../domain/validate'
import { mergeNote, templateTasks } from '../templates/applyTemplate'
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

// One listed other action. `key` is a stable render key, never the index, so
// removing a row cannot shift another row's value or focus.
interface OtherRow {
  key: number
  title: string
  // Set only on a row a template filled in (M23); a typed row is a plain
  // next action, as in M22.
  status?: ActionStatus
  who?: string
  ctx?: string[]
}

function toOther(key: number, a: NewTask): OtherRow {
  const row: OtherRow = { key, title: a.title }
  if (a.status === 'waiting_for') {
    row.status = 'waiting_for'
    row.who = a.delegatedTo ?? ''
  }
  if (a.contextIds && a.contextIds.length > 0) row.ctx = a.contextIds
  return row
}

// Filled records a template choice's header-field writes: `title`/`outcome`
// are what it wrote (null = left alone), `note` the note it produced, and the
// prev* fields what each held before.
interface Filled {
  title: string | null
  prevTitle: string
  outcome: string | null
  prevOutcome: string
  prevOwn: boolean
  note: string
  prevNote: string
}

// actionsKey fingerprints everything a template choice replaces, so the form
// can tell whether the user changed the actions since the last choice.
function actionsKey(v: {
  actTitle: string
  status: ActionStatus
  who: string
  ctx: string[]
  actNote: string
  when: WhenValue
  defer: string | null
  others: OtherRow[]
  pending: string
}): string {
  return JSON.stringify([
    v.actTitle,
    v.status,
    v.who,
    v.ctx,
    v.actNote,
    v.when,
    v.defer,
    v.others.map((o) => [o.title, o.status ?? '', o.who ?? '', o.ctx ?? []]),
    v.pending,
  ])
}

// splitLines turns pasted text into one title per non-blank line.
function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/).filter((l) => !isBlank(l))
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
  const nextKey = useRef(0)
  const [others, setOthers] = useState<OtherRow[]>(() =>
    initial.actions.slice(1).map((a) => toOther(nextKey.current++, a)),
  )
  const [pending, setPending] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // M23: the template choice. `applied` is the chosen template's id (null =
  // None); `replaceAsk` holds a choice waiting on "Replace the actions you
  // typed?"; `baseKey` is actionsKey as the last choice (or the seed) left it.
  const templates = useLiveQuery(() => liveTemplates(), [], undefined)
  const contexts = useLiveQuery(() => liveContexts(), [], undefined)
  const [applied, setApplied] = useState<string | null>(null)
  const [replaceAsk, setReplaceAsk] = useState<ProjectTemplateRow | null | undefined>(undefined)
  const [seedOthersRows] = useState(others)
  // What the current template filled into the header fields, and what each
  // held before, so a later choice can undo exactly that (and nothing typed).
  const filled = useRef<Filled | null>(null)
  const baseKey = useRef(
    actionsKey({
      actTitle: seedAction.title,
      status: seedAction.status === 'waiting_for' ? 'waiting_for' : 'next_action',
      who: seedAction.delegatedTo ?? '',
      ctx: seedAction.contextIds ?? [],
      actNote: seedAction.note ?? '',
      when: seedAction.when ?? { kind: 'none' },
      defer: seedAction.deferDate ?? null,
      others: seedOthersRows,
      pending: '',
    }),
  )

  const titleRef = useRef<HTMLInputElement>(null)
  const actionRef = useRef<HTMLInputElement>(null)
  const addOtherRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus === 'action') actionRef.current?.focus()
    else if (autoFocus === 'title') titleRef.current?.focus()
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const seedCtx = seedAction.contextIds ?? []
  const seedOthers = initial.actions.slice(1).map((a) => a.title)
  const othersDirty =
    !isBlank(pending) ||
    (dirtyFrom === 'initial'
      ? others.length !== seedOthers.length || others.some((o, i) => o.title !== seedOthers[i])
      : others.some((o) => !isBlank(o.title)))
  const dirty =
    othersDirty ||
    (dirtyFrom === 'initial'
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
        defer !== null)
  useEffect(() => {
    onDirty?.(dirty)
  }, [dirty, onDirty])

  // setActions writes the first action and the other actions, and records the
  // result as the new baseline for "did the user change the actions?".
  function setActions(first: NewTask, rest: OtherRow[]): void {
    const st: ActionStatus = first.status === 'waiting_for' ? 'waiting_for' : 'next_action'
    const v = {
      actTitle: first.title,
      status: st,
      who: first.delegatedTo ?? '',
      ctx: first.contextIds ?? [],
      actNote: first.note ?? '',
      when: first.when ?? ({ kind: 'none' } as WhenValue),
      defer: first.deferDate ?? null,
      others: rest,
      pending: '',
    }
    setActTitle(v.actTitle)
    setStatus(v.status)
    setWho(v.who)
    setCtx(v.ctx)
    setActNote(v.actNote)
    setWhen(v.when)
    setDefer(v.defer)
    setOthers(v.others)
    setPending('')
    baseKey.current = actionsKey(v)
  }

  // chooseTemplate applies a template (or None = the seed) — see the header.
  function chooseTemplate(t: ProjectTemplateRow | null, confirmed = false): void {
    const changed =
      actionsKey({ actTitle, status, who, ctx, actNote, when, defer, others, pending }) !==
      baseKey.current
    if (changed && !confirmed) {
      setReplaceAsk(t)
      return
    }
    setReplaceAsk(undefined)
    setError(null)

    // First undo what the previous choice filled in — but only a field the
    // user has not edited since, so a typed title, outcome or note survives a
    // switch (or None).
    let nTitle = title
    let nOutcome = outcome
    let nOwn = outcomeOwn
    let nNote = note
    const f = filled.current
    if (f) {
      if (f.title !== null && nTitle === f.title) nTitle = f.prevTitle
      if (f.outcome !== null && nOutcome === f.outcome) {
        nOutcome = f.prevOutcome
        nOwn = f.prevOwn
      } else if (!nOwn) {
        nOutcome = nTitle
      }
      if (nNote === f.note) nNote = f.prevNote
      filled.current = null
    }

    if (t === null) {
      setActions(seedAction, seedOthersRows)
    } else {
      const live = new Set((contexts ?? []).map((c) => c.id))
      const tasks = templateTasks(t, live)
      const first = tasks[0] ?? { title: '', status: 'next_action' as const }
      setActions(
        first,
        tasks.slice(1).map((a) => toOther(nextKey.current++, a)),
      )
      const next: Filled = {
        title: null,
        prevTitle: nTitle,
        outcome: null,
        prevOutcome: nOutcome,
        prevOwn: nOwn,
        note: '',
        prevNote: nNote,
      }
      if (isBlank(nTitle)) {
        nTitle = t.name
        next.title = t.name
        if (!nOwn) nOutcome = t.name
      }
      if (!isBlank(t.outcome)) {
        nOutcome = t.outcome
        nOwn = true
        next.outcome = t.outcome
      }
      nNote = mergeNote(nNote, t.note)
      next.note = nNote
      filled.current = next
    }
    setTitle(nTitle)
    setOutcome(nOutcome)
    setOutcomeOwn(nOwn)
    setNote(nNote)
    setApplied(t?.id ?? null)
  }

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
      const rest: NewTask[] = [...others, { key: -1, title: pending }].map((o) => {
        const t: NewTask = { title: o.title, status: o.status ?? 'next_action' }
        if (o.status === 'waiting_for') t.delegatedTo = o.who ?? ''
        if (o.ctx && o.ctx.length > 0) t.contextIds = o.ctx
        return t
      })
      await onCreate({ title, outcome, note, actions: [action, ...rest] })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function appendOthers(titles: string[]): void {
    if (titles.length === 0) return
    setError(null)
    setOthers((cur) => [...cur, ...titles.map((t) => ({ key: nextKey.current++, title: t }))])
  }

  function addOtherKey(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (isBlank(pending)) {
      void create()
      return
    }
    appendOthers([pending])
    setPending('')
  }

  function addOtherPaste(e: React.ClipboardEvent<HTMLInputElement>): void {
    const text = e.clipboardData.getData('text/plain')
    if (!/[\r\n]/.test(text)) return // one line: the input's own paste
    e.preventDefault()
    const input = e.currentTarget
    const start = input.selectionStart ?? pending.length
    const end = input.selectionEnd ?? pending.length
    // Splice the paste into the field's text, then every line becomes a row.
    appendOthers(splitLines(pending.slice(0, start) + text + pending.slice(end)))
    setPending('')
  }

  function enterCreates(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void create()
    }
  }

  return (
    <div role="group" aria-label="Project" className="space-y-3 rounded border p-3">
      {templates !== undefined && contexts !== undefined && templates.length > 0 && (
        <div className="space-y-1">
          <span id="new-project-template-label" className="text-xs text-gray-500">
            Start from template
          </span>
          <div
            role="group"
            aria-labelledby="new-project-template-label"
            className="flex flex-wrap gap-2"
          >
            {[null, ...templates].map((t) => (
              <button
                key={t?.id ?? 'none'}
                type="button"
                aria-pressed={applied === (t?.id ?? null)}
                className={
                  'min-h-[44px] rounded border px-3 text-sm ' +
                  (applied === (t?.id ?? null) ? 'bg-black text-white' : 'bg-white')
                }
                onClick={() => chooseTemplate(t)}
              >
                {t?.name ?? 'None'}
              </button>
            ))}
          </div>
          {replaceAsk !== undefined && (
            <div
              role="alertdialog"
              aria-label="Replace actions"
              className="space-y-2 rounded border border-amber-400 p-2"
            >
              <p className="text-sm">Replace the actions you typed?</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="min-h-[44px] rounded bg-black px-3 text-sm text-white"
                  onClick={() => chooseTemplate(replaceAsk, true)}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="min-h-[44px] rounded border px-3 text-sm"
                  onClick={() => setReplaceAsk(undefined)}
                >
                  Keep mine
                </button>
              </div>
            </div>
          )}
        </div>
      )}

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

      <fieldset className="space-y-2 border-t pt-3">
        <legend className="text-sm font-medium">Other actions</legend>
        {others.length > 0 && (
          <ul aria-label="Other actions" className="space-y-2">
            {others.map((o) => (
              <li key={o.key} className="flex flex-wrap items-center gap-2">
                <input
                  aria-label="Other action"
                  className="flex-1 rounded border px-2 py-2 text-base"
                  value={o.title}
                  onChange={(e) => {
                    setError(null)
                    const v = e.target.value
                    setOthers((cur) => cur.map((r) => (r.key === o.key ? { ...r, title: v } : r)))
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      addOtherRef.current?.focus()
                    }
                  }}
                />
                {(o.status === 'waiting_for' || (o.ctx && o.ctx.length > 0)) && (
                  <span className="basis-full text-xs text-gray-600 order-last">
                    {[
                      o.status === 'waiting_for'
                        ? 'waiting' + (o.who && !isBlank(o.who) ? ` · ${o.who}` : '')
                        : null,
                      ...(o.ctx ?? []).map(
                        (c) => (contexts ?? []).find((x) => x.id === c)?.name ?? null,
                      ),
                    ]
                      .filter((x): x is string => x !== null)
                      .join(' · ')}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${o.title}`}
                  className="min-h-[44px] min-w-[44px] rounded border text-sm"
                  onClick={() => {
                    setError(null)
                    setOthers((cur) => cur.filter((r) => r.key !== o.key))
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={addOtherRef}
          aria-label="Add another action"
          className="w-full rounded border px-2 py-2 text-base"
          placeholder="Add another action…"
          value={pending}
          onChange={(e) => {
            setError(null)
            setPending(e.target.value)
          }}
          onKeyDown={addOtherKey}
          onPaste={addOtherPaste}
        />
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
