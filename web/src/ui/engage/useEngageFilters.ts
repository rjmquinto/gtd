import { useCallback } from 'react'
import { navigate } from '../../nav'
import { engageSearch, type EngageFilters } from '../../routes'

// useEngageFilters reads the filters straight off the parsed route (App passes
// them in) and writes changes back through the URL — replace: true, so a filter
// tweak is not a back-button step. Reload survives for free.
export function useEngageFilters(filters: EngageFilters): {
  filters: EngageFilters
  setFilters: (f: EngageFilters) => void
} {
  const setFilters = useCallback((f: EngageFilters) => {
    navigate('/engage' + engageSearch(f), { replace: true })
  }, [])
  return { filters, setFilters }
}
