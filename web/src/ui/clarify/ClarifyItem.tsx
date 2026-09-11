import type { ItemRow } from '../../db/schema'

interface Verb {
  key: string
  label: string
}

const L1: Verb[] = [
  { key: 'a', label: 'Actionable' },
  { key: 's', label: 'Someday' },
  { key: 'r', label: 'Reference' },
  { key: 't', label: 'Trash' },
  { key: 'k', label: 'Skip' },
  { key: 'u', label: 'Undo' },
]

// Do it now, Next action and Project first (the common path); Delegate and
// Decompose are the two that need another screen before anything is written.
const L2: Verb[] = [
  { key: 'd', label: 'Do it now' },
  { key: 'n', label: 'Next action' },
  { key: 'p', label: 'Project' },
  { key: 'w', label: 'Delegate' },
  { key: 'x', label: 'Decompose' },
  { key: 'Backspace', label: 'Back' },
]

// verbClassName highlights the two ends of the L1 decision — the button that
// opens the actionable branch and the one that discards the item — so they
// read at a glance instead of blending into the neutral list. 'a'/'t' never
// appear in L2, so this is safe to apply unconditionally.
function verbClassName(key: string): string {
  const base = 'min-h-[48px] w-full rounded border px-4 py-3 text-left text-base'
  if (key === 'a') return `${base} border-green-400 bg-green-100 text-green-900`
  if (key === 't') return `${base} border-red-400 bg-red-100 text-red-900`
  return base
}

interface ClarifyItemProps {
  item: ItemRow
  level: 'l1' | 'l2'
  canUndo: boolean
  onVerb: (key: string) => void
  editTitle: string
  editNote: string
  editError: string
  onEditTitle: (title: string) => void
  onEditNote: (note: string) => void
}

// ClarifyItem pins the item title + note at the top and stacks every verb as a
// full-width >=48px row in the bottom half (thumb zone). The verbs mirror the
// desktop keyboard table exactly.
//
// L1's title and note are LIVE text fields, not a static display — there is no
// separate "Edit" mode or button. Clarify.tsx owns the value (`editTitle`/
// `editNote`) and flushes it to the row before any L1 verb acts on the item, so
// typing a correction and immediately pressing a verb (mouse or keyboard) just
// works. L2 shows the title/note read-only: editing is a first-step-only
// affordance, and by the time L2 is reached any edit has already been flushed.
export function ClarifyItem({
  item,
  level,
  canUndo,
  onVerb,
  editTitle,
  editNote,
  editError,
  onEditTitle,
  onEditNote,
}: ClarifyItemProps) {
  const verbs = (level === 'l1' ? L1 : L2).filter(
    (v) => v.key !== 'u' || canUndo,
  )

  return (
    <div className="flex min-h-[70vh] flex-col">
      <div className="flex-1 space-y-2">
        {level === 'l1' ? (
          <>
            <input
              aria-label="Title"
              className="w-full rounded border px-2 py-1 text-xl font-semibold"
              value={editTitle}
              onChange={(e) => onEditTitle(e.target.value)}
            />
            <textarea
              aria-label="Note"
              placeholder="Note (optional)"
              className="w-full rounded border px-2 py-1 text-sm text-gray-600"
              value={editNote}
              onChange={(e) => onEditNote(e.target.value)}
            />
            {editError && (
              <p role="alert" className="text-xs text-red-700">
                {editError}
              </p>
            )}
          </>
        ) : (
          <>
            <h2 className="text-xl font-semibold">{item.title}</h2>
            {item.note && (
              <p className="whitespace-pre-wrap text-sm text-gray-600">
                {item.note}
              </p>
            )}
          </>
        )}
        <p className="text-xs uppercase tracking-wide text-gray-500">
          {level === 'l1' ? 'Is it actionable?' : 'One step, or more than one?'}
        </p>
      </div>

      <div className="space-y-2">
        {verbs.map((v) => (
          <button
            key={v.key}
            type="button"
            className={verbClassName(v.key)}
            onClick={() => onVerb(v.key)}
          >
            {v.label}
          </button>
        ))}
      </div>
    </div>
  )
}
