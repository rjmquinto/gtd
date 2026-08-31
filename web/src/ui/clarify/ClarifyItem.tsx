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
  { key: 'e', label: 'Edit' },
  { key: 'k', label: 'Skip' },
  { key: 'u', label: 'Undo' },
]

const L2: Verb[] = [
  { key: 'd', label: 'Do it now' },
  { key: 'w', label: 'Delegate' },
  { key: 'n', label: 'Next action' },
  { key: 'p', label: 'Make a project' },
  { key: 'x', label: 'Decompose' },
  { key: 'Backspace', label: 'Back' },
]

interface ClarifyItemProps {
  item: ItemRow
  level: 'l1' | 'l2'
  canUndo: boolean
  onVerb: (key: string) => void
}

// ClarifyItem pins the item title + note at the top and stacks every verb as a
// full-width >=48px row in the bottom half (thumb zone). The verbs mirror the
// desktop keyboard table exactly.
export function ClarifyItem({ item, level, canUndo, onVerb }: ClarifyItemProps) {
  const verbs = (level === 'l1' ? L1 : L2).filter(
    (v) => v.key !== 'u' || canUndo,
  )

  return (
    <div className="flex min-h-[70vh] flex-col">
      <div className="flex-1 space-y-2">
        <h2 className="text-xl font-semibold">{item.title}</h2>
        {item.note && (
          <p className="whitespace-pre-wrap text-sm text-gray-600">
            {item.note}
          </p>
        )}
        <p className="text-xs uppercase tracking-wide text-gray-400">
          {level === 'l1' ? 'Is it actionable?' : 'One step, or more than one?'}
        </p>
      </div>

      <div className="space-y-2">
        {verbs.map((v) => (
          <button
            key={v.key}
            type="button"
            className="min-h-[48px] w-full rounded border px-4 py-3 text-left text-base"
            onClick={() => onVerb(v.key)}
          >
            {v.label}
          </button>
        ))}
      </div>
    </div>
  )
}
