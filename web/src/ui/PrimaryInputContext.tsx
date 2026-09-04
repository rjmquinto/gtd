/* eslint-disable react-refresh/only-export-components */
// A tiny registry so `/` can focus "this screen's primary input" without
// GlobalKeys importing any screen module. The current screen registers a getter
// for its main field (Capture's capture box, Projects' new-project input, the
// project add-action input, Engage's filter bar); GlobalKeys reads it. Screens
// with no obvious primary input register nothing and `/` is a no-op there.
//
// React only — no Dexie, no fetch. It sits above the `full` gate in App so it is
// mounted for the whole session.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react'

type Getter = () => HTMLElement | null

interface PrimaryInput {
  register: (getter: Getter | null) => void
  focusPrimary: () => boolean
}

const noop: PrimaryInput = {
  register: () => {},
  focusPrimary: () => false,
}

const Ctx = createContext<PrimaryInput | null>(null)

export function PrimaryInputProvider({ children }: { children: ReactNode }) {
  const getterRef = useRef<Getter | null>(null)

  const register = useCallback((getter: Getter | null) => {
    getterRef.current = getter
  }, [])

  const focusPrimary = useCallback((): boolean => {
    const el = getterRef.current?.() ?? null
    if (el && el.isConnected) {
      el.focus()
      return document.activeElement === el
    }
    return false
  }, [])

  const value = useMemo(
    () => ({ register, focusPrimary }),
    [register, focusPrimary],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

// usePrimaryInput never throws when the provider is absent (some screen unit
// tests render a screen in isolation) — it returns an inert registry.
export function usePrimaryInput(): PrimaryInput {
  return useContext(Ctx) ?? noop
}

// useRegisterPrimaryInput — a screen calls this with a getter for its main
// field. Registered on mount, cleared on unmount, so a route change leaves no
// stale target behind.
export function useRegisterPrimaryInput(getter: Getter): void {
  const { register } = usePrimaryInput()
  const getterRef = useRef(getter)
  getterRef.current = getter
  useEffect(() => {
    register(() => getterRef.current())
    return () => register(null)
  }, [register])
}
