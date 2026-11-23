import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts } from '../../db/queries'
import type { EngageFilters, EngageList } from '../../routes'

const LISTS: EngageList[] = ['scheduled', 'next', 'waiting', 'someday']
const LIST_LABEL: Record<EngageList, string> = {
  next: 'Next',
  waiting: 'Waiting',
  someday: 'Someday',
  scheduled: 'Scheduled',
}

interface FilterBarProps {
  filters: EngageFilters
  onChange: (f: EngageFilters) => void
  untaggedCount: number
}

// FilterBar: list tabs (single-select) + context chips (multi, OR). Two
// dimensions only — no time filter, no energy filter.
export function FilterBar({ filters, onChange, untaggedCount }: FilterBarProps) {
  const contexts = useLiveQuery(() => liveContexts(), [], [])

  function toggleCtx(id: string) {
    const has = filters.contextIds.includes(id)
    onChange({
      ...filters,
      contextIds: has
        ? filters.contextIds.filter((x) => x !== id)
        : [...filters.contextIds, id],
    })
  }

  function toggleNone() {
    onChange({ ...filters, untagged: !filters.untagged })
  }

  const chipClass = (pressed: boolean) =>
    'rounded-full border px-2 py-1 text-xs ' + (pressed ? 'bg-black text-white' : '')

  return (
    <div className="space-y-2">
      <div className="flex gap-2" role="tablist" aria-label="List">
        {LISTS.map((l) => (
          <button
            key={l}
            type="button"
            role="tab"
            aria-selected={filters.list === l}
            onClick={() => onChange({ ...filters, list: l })}
            className={
              'rounded px-3 py-1 text-sm ' +
              (filters.list === l ? 'bg-black text-white' : 'border')
            }
          >
            {LIST_LABEL[l]}
          </button>
        ))}
      </div>
      {(contexts.length > 0 || filters.untagged) && (
        <div className="flex flex-wrap gap-1">
          {(filters.untagged || untaggedCount > 0) && (
            <button
              type="button"
              aria-pressed={filters.untagged}
              aria-label={`No context, ${untaggedCount} tasks`}
              onClick={toggleNone}
              className={chipClass(filters.untagged)}
            >
              {`None (${untaggedCount})`}
            </button>
          )}
          {contexts.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={filters.contextIds.includes(c.id)}
              onClick={() => toggleCtx(c.id)}
              className={chipClass(filters.contextIds.includes(c.id))}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
