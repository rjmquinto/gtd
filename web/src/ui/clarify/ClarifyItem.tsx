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
  level: 'l1' | 'l2'
  canUndo: boolean
  onVerb: (key: string) => void
}

// ClarifyItem stacks every verb as a full-width >=48px row in the bottom half
// (thumb zone), under the question. The verbs mirror the desktop keyboard table
// exactly. The title and note above it are ClarifyText, mounted by Clarify.tsx.
export function ClarifyItem({ level, canUndo, onVerb }: ClarifyItemProps) {
  const verbs = (level === 'l1' ? L1 : L2).filter(
    (v) => v.key !== 'u' || canUndo,
  )

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex-1">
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
