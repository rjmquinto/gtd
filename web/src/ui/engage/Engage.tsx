import { useEffect, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { liveContexts } from '../../db/queries'
import type { EngageFilters } from '../../routes'
import { FilterBar } from './FilterBar'
import { ActionList } from './ActionList'
import { useEngageFilters } from './useEngageFilters'
import { useToday } from '../dates/useToday'

function isTyping(): boolean {
  const el = document.activeElement
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
}

// Engage: pick work from a filtered list of next actions. FilterBar owns the
// list tabs + context chips; ActionList renders queries.engageList. Filter state
// lives entirely in the URL (?list=&ctx=).
export function Engage({ filters }: { filters: EngageFilters }) {
  const { setFilters } = useEngageFilters(filters)
  const today = useToday()
  const contexts = useLiveQuery(() => liveContexts(), [], [])
  const barRef = useRef<HTMLDivElement>(null)

  function clearAll() {
    setFilters({ list: 'next', contextIds: [] })
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping()) return
      if (e.key === '/') {
        e.preventDefault()
        barRef.current?.querySelector('button')?.focus()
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
        <FilterBar filters={filters} onChange={setFilters} />
      </div>
      <ActionList filters={filters} today={today} onClearFilters={clearAll} />
    </section>
  )
}
