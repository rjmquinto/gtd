// TemplateEditor — /templates/new and /templates/<id> (M23). Edits one
// project template: a name (what the new-project picker shows), an optional
// outcome and description (copied into the project), and an ORDERED list of
// actions, each with a title, Next or Waiting (with who) and contexts. Order
// matters: the first Next action leads the project it is applied to.
//
// Save is one whole-row write (mutate.saveTemplate) and returns to the list.
// Leaving with unsaved changes asks first (M18's leave guard + DiscardDialog).
// Delete is a two-step confirm, the project page's precedent.
//
// The add field follows M22's "Other actions": Enter appends a line and keeps
// the focus, and a multi-line paste adds one action per non-blank line. Text
// still in it at Save is kept as the last action (typed text is never
// silently dropped).
//
// A context the template names that is no longer live is dropped when the
// editor opens, so it is neither shown nor saved back.

import { useCallback, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { deleteTemplate, saveTemplate } from '../../db/mutate'
import { liveContexts, liveTemplate } from '../../db/queries'
import type { ContextRow, ProjectTemplateRow } from '../../db/schema'
import { isBlank } from '../../domain/validate'
import type { TemplateActionText } from '../../domain/template'
import { navigate, useLeaveGuard } from '../../nav'
import { ContextPicker } from '../item/ContextPicker'
import { DiscardDialog } from '../item/DiscardDialog'

type Kind = 'next_action' | 'waiting_for'

interface Row {
  key: number
  title: string
  status: Kind
  who: string
  ctx: string[]
}

interface Draft {
  name: string
  outcome: string
  note: string
  rows: Row[]
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/).filter((l) => !isBlank(l))
}

// leave returns to the list: an entry the list pushed is popped, a cold deep
// link replaces itself (NewProjectScreen's rule).
function leave(): void {
  const state = window.history.state as { fromList?: boolean } | null
  if (state?.fromList) window.history.back()
  else navigate('/templates', { replace: true })
}

export function TemplateEditor({ id }: { id: string | null }) {
  // undefined while loading; null once known to be gone.
  const row = useLiveQuery(
    () => (id ? liveTemplate(id) : Promise.resolve(null)),
    [id],
    undefined,
  )
  const contexts = useLiveQuery(() => liveContexts(), [], undefined)

  if (contexts === undefined || (id !== null && row === undefined)) return null
  if (id !== null && row === null) {
    return (
      <section className="space-y-4">
        <h1 className="text-lg font-semibold">Template</h1>
        <p className="text-sm">This template was deleted.</p>
        <button
          type="button"
          className="min-h-[44px] rounded border px-3 py-2 text-sm"
          onClick={() => navigate('/templates', { replace: true })}
        >
          Back to templates
        </button>
      </section>
    )
  }
  return <TemplateForm id={id} initial={row ?? null} contexts={contexts} />
}

function seedRows(t: ProjectTemplateRow | null, live: ReadonlySet<string>): Row[] {
  return (t?.actions ?? []).map((a, i) => ({
    key: i,
    title: a.title,
    status: a.status,
    who: a.delegated_to,
    ctx: a.context_ids.filter((c) => live.has(c)),
  }))
}

function sameDraft(a: Draft, b: Draft): boolean {
  const strip = (d: Draft) =>
    JSON.stringify([d.name, d.outcome, d.note, d.rows.map((r) => [r.title, r.status, r.who, r.ctx])])
  return strip(a) === strip(b)
}

function TemplateForm({
  id,
  initial,
  contexts,
}: {
  id: string | null
  initial: ProjectTemplateRow | null
  contexts: ContextRow[]
}) {
  const live = new Set(contexts.map((c) => c.id))
  const nameOf = new Map(contexts.map((c) => [c.id, c.name]))
  const [seed] = useState<Draft>(() => ({
    name: initial?.name ?? '',
    outcome: initial?.outcome ?? '',
    note: initial?.note ?? '',
    rows: seedRows(initial, live),
  }))
  const nextKey = useRef(seed.rows.length)
  const [name, setName] = useState(seed.name)
  const [outcome, setOutcome] = useState(seed.outcome)
  const [note, setNote] = useState(seed.note)
  const [rows, setRows] = useState<Row[]>(seed.rows)
  const [pending, setPending] = useState('')
  const [openCtx, setOpenCtx] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<(() => void) | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const addRef = useRef<HTMLInputElement>(null)

  const dirty = !isBlank(pending) || !sameDraft({ name, outcome, note, rows }, seed)
  const release = useLeaveGuard(dirty, (proceed) => setConfirm(() => proceed))

  const update = useCallback((key: number, patch: Partial<Row>) => {
    setError(null)
    setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }, [])

  function append(titles: string[]): void {
    if (titles.length === 0) return
    setError(null)
    setRows((cur) => [
      ...cur,
      ...titles.map((t) => ({ key: nextKey.current++, title: t, status: 'next_action' as Kind, who: '', ctx: [] })),
    ])
  }

  function move(key: number, by: -1 | 1): void {
    setRows((cur) => {
      const i = cur.findIndex((r) => r.key === key)
      const j = i + by
      if (i < 0 || j < 0 || j >= cur.length) return cur
      const next = cur.slice()
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  }

  async function save(): Promise<void> {
    if (busy) return
    const all = isBlank(pending)
      ? rows
      : [...rows, { key: -1, title: pending, status: 'next_action' as Kind, who: '', ctx: [] }]
    const actions: TemplateActionText[] = all
      .filter((r) => !isBlank(r.title))
      .map((r) => ({
        title: r.title,
        status: r.status,
        delegated_to: r.status === 'waiting_for' ? r.who : '',
        // Not filtered by `live`: a context created in this form may not have
        // reached the live query yet. The seed already dropped dead ids, and
        // applying a template skips any that die later.
        context_ids: r.ctx,
      }))
    setBusy(true)
    try {
      await saveTemplate({ name, outcome, note, actions }, id ?? undefined)
      release()
      leave()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function back(): void {
    if (dirty) {
      setConfirm(() => () => {
        release()
        leave()
      })
    } else {
      leave()
    }
  }

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">{id ? 'Edit template' : 'New template'}</h1>

      <div role="group" aria-label="Template" className="space-y-3 rounded border p-3">
        <label className="block space-y-1">
          <span className="text-xs text-gray-500">Name</span>
          <input
            aria-label="Template name"
            className="w-full rounded border px-2 py-2 text-base"
            placeholder="Work reimbursement"
            value={name}
            autoFocus={id === null}
            onChange={(e) => {
              setError(null)
              setName(e.target.value)
            }}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-gray-500">Outcome (optional)</span>
          <input
            aria-label="Template outcome"
            className="w-full rounded border px-2 py-2 text-base"
            placeholder="What does done look like?"
            value={outcome}
            onChange={(e) => {
              setError(null)
              setOutcome(e.target.value)
            }}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-gray-500">Description (optional)</span>
          <textarea
            aria-label="Template description"
            className="w-full rounded border px-2 py-1 text-base"
            rows={2}
            value={note}
            onChange={(e) => {
              setError(null)
              setNote(e.target.value)
            }}
          />
        </label>

        <fieldset className="space-y-2 border-t pt-3">
          <legend className="text-sm font-medium">Actions</legend>
          {rows.length > 0 && (
            <ol aria-label="Template actions" className="space-y-3">
              {rows.map((r, i) => (
                <li key={r.key} aria-label={`Action ${i + 1}`} className="space-y-2 rounded border p-2">
                  <input
                    aria-label={`Action ${i + 1} title`}
                    className="w-full rounded border px-2 py-2 text-base"
                    value={r.title}
                    onChange={(e) => update(r.key, { title: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        addRef.current?.focus()
                      }
                    }}
                  />
                  <div
                    role="radiogroup"
                    aria-label={`Action ${i + 1} kind`}
                    className="flex overflow-hidden rounded border"
                  >
                    {(
                      [
                        ['next_action', 'Next'],
                        ['waiting_for', 'Waiting'],
                      ] as [Kind, string][]
                    ).map(([value, label]) => (
                      <label
                        key={value}
                        className={
                          'flex min-h-[2.75rem] flex-1 cursor-pointer items-center justify-center text-sm ' +
                          (r.status === value ? 'bg-black text-white' : 'bg-white')
                        }
                      >
                        <input
                          type="radio"
                          name={`tpl-kind-${r.key}`}
                          className="sr-only"
                          value={value}
                          checked={r.status === value}
                          onChange={() => update(r.key, { status: value })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                  {r.status === 'waiting_for' && (
                    <input
                      aria-label={`Action ${i + 1} waiting for who`}
                      className="w-full rounded border px-2 py-2 text-base"
                      placeholder="Waiting for who?"
                      value={r.who}
                      onChange={(e) => update(r.key, { who: e.target.value })}
                    />
                  )}
                  <p className="text-xs text-gray-600">
                    {r.ctx.filter((c) => nameOf.has(c)).length === 0
                      ? 'No contexts'
                      : r.ctx
                          .map((c) => nameOf.get(c))
                          .filter((n): n is string => n !== undefined)
                          .join(', ')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-expanded={openCtx === r.key}
                      aria-label={`Contexts for action ${i + 1}`}
                      className="min-h-[44px] rounded border px-3 text-sm"
                      onClick={() => setOpenCtx((k) => (k === r.key ? null : r.key))}
                    >
                      Contexts
                    </button>
                    <button
                      type="button"
                      aria-label={`Move action ${i + 1} up`}
                      disabled={i === 0}
                      className="min-h-[44px] min-w-[44px] rounded border text-sm disabled:opacity-40"
                      onClick={() => move(r.key, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move action ${i + 1} down`}
                      disabled={i === rows.length - 1}
                      className="min-h-[44px] min-w-[44px] rounded border text-sm disabled:opacity-40"
                      onClick={() => move(r.key, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove action ${i + 1}`}
                      className="min-h-[44px] min-w-[44px] rounded border text-sm"
                      onClick={() => {
                        setError(null)
                        setRows((cur) => cur.filter((x) => x.key !== r.key))
                      }}
                    >
                      ×
                    </button>
                  </div>
                  {openCtx === r.key && (
                    <ContextPicker
                      inputId={`tpl-ctx-${r.key}`}
                      selected={new Set(r.ctx)}
                      onToggle={(c) =>
                        update(r.key, {
                          ctx: r.ctx.includes(c) ? r.ctx.filter((x) => x !== c) : [...r.ctx, c],
                        })
                      }
                      onCreated={(c) =>
                        update(r.key, { ctx: r.ctx.includes(c) ? r.ctx : [...r.ctx, c] })
                      }
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
          <input
            ref={addRef}
            aria-label="Add an action"
            className="w-full rounded border px-2 py-2 text-base"
            placeholder="Add an action…"
            value={pending}
            onChange={(e) => {
              setError(null)
              setPending(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              if (isBlank(pending)) return
              append([pending])
              setPending('')
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text/plain')
              if (!/[\r\n]/.test(text)) return
              e.preventDefault()
              const input = e.currentTarget
              const start = input.selectionStart ?? pending.length
              const end = input.selectionEnd ?? pending.length
              append(splitLines(pending.slice(0, start) + text + pending.slice(end)))
              setPending('')
            }}
          />
        </fieldset>

        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="min-h-[44px] rounded bg-black px-3 py-2 text-sm text-white disabled:opacity-40"
            disabled={busy}
            onClick={() => void save()}
          >
            Save template
          </button>
          <button
            type="button"
            className="min-h-[44px] rounded border px-3 py-2 text-sm"
            onClick={back}
          >
            Back
          </button>
          {id !== null && (
            <button
              type="button"
              className="min-h-[44px] rounded border border-red-400 px-3 py-2 text-sm text-red-700"
              onClick={() => setConfirmDelete(true)}
            >
              Delete template
            </button>
          )}
        </div>
      </div>

      {id !== null && confirmDelete && (
        <div className="space-y-2 rounded border border-red-400 p-3" role="dialog" aria-label="Delete template">
          <p className="text-sm">
            Delete this template? Projects already started from it are not affected.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="min-h-[44px] rounded bg-red-700 px-3 py-2 text-sm text-white"
              onClick={() => {
                release()
                void deleteTemplate(id)
                navigate('/templates', { replace: true })
              }}
            >
              Delete template
            </button>
            <button
              type="button"
              className="min-h-[44px] rounded border px-3 py-2 text-sm"
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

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
