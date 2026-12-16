import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { EditingContext, type ActiveEditor, type Command, type FocusRequest } from './editing'

export function EditingProvider({ children }: { children: ReactNode }) {
  const [focus, setFocus] = useState<FocusRequest | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const active = useRef<ActiveEditor | null>(null)
  const counter = useRef(0)
  const requestFocus = useCallback((id: string, caret: number) => {
    counter.current++
    setFocus({ id, caret, n: counter.current })
  }, [])
  const consumeFocus = useCallback((n: number) => {
    setFocus((f) => (f && f.n === n ? null : f))
  }, [])
  const setActive = useCallback((e: ActiveEditor | null) => {
    active.current = e
    setActiveId(e ? e.id : null)
  }, [])
  const releaseActive = useCallback((e: ActiveEditor) => {
    if (active.current !== e) return
    active.current = null
    setActiveId(null)
  }, [])
  const runActive = useCallback((cmd: Command) => active.current?.run(cmd), [])
  const value = useMemo(
    () => ({ focus, requestFocus, consumeFocus, activeId, setActive, releaseActive, runActive }),
    [focus, requestFocus, consumeFocus, activeId, setActive, releaseActive, runActive],
  )
  return <EditingContext.Provider value={value}>{children}</EditingContext.Provider>
}

