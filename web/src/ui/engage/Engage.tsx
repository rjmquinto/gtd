import { useEffect, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts, untaggedCount } from '../../db/queries'
import type { EngageFilters } from '../../routes'
import { FilterBar } from './FilterBar'
import { AddTask } from './AddTask'
import { ActionList } from './ActionList'
import { useEngageFilters } from './useEngageFilters'
import { useToday } from '../dates/useToday'
import { isTyping } from '../keys'
import { useRegisterPrimaryInput } from '../PrimaryInputContext'

// Engage: pick work from a filtered list of next actions. FilterBar owns the
// list tabs + context chips; ActionList renders queries.engageList. Filter state
// lives entirely in the URL (?list=&ctx=). `/` (focus the filter bar) is the
// global layer's job now — Engage just registers the bar as its primary input.
export function Engage({ filters }: { filters: EngageFilters }) {
  const { setFilters } = useEngageFilters(filters)
  const today = useToday()
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const noneCount = useLiveQuery(
    () => untaggedCount(filters.list, today),
    [filters.list, today],
    0,
  )
  const barRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLInputElement>(null)

  // Focus lands on the selected tab — the tablist convention (M12 §3.3),
  // in place of the bar's first button.
  useRegisterPrimaryInput(
    () =>
      barRef.current?.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      ) ?? null,
  )

  function clearAll() {
    // Back to the default view — Scheduled since 1.6.1, not Next.
    setFilters({ list: 'scheduled', contextIds: [], untagged: false })
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      if (e.key === 'a') {
        e.preventDefault()
        addRef.current?.focus()
        return
      }
      if (e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1
        const ctx = contexts[idx]
        if (!ctx) return
        e.preventDefault()
        const has = filters.contextIds.includes(ctx.id)
        setFilters({
          ...filters,
          contextIds: has
            ? filters.contextIds.filter((x) => x !== ctx.id)
            : [...filters.contextIds, ctx.id],
        })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">Engage</h1>
      <div ref={barRef}>
        <FilterBar
          filters={filters}
          onChange={setFilters}
          untaggedCount={noneCount}
        />
      </div>
      <AddTask filters={filters} today={today} inputRef={addRef} />
      <ActionList filters={filters} today={today} onClearFilters={clearAll} />
    </section>
  )
}
