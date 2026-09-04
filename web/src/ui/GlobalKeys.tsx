import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { navigate } from '../nav'
import type { Route } from '../routes'
import { CHORD_PREFIX, CHORD_TARGETS, CHORD_WINDOW_MS, isTyping } from './keys'
import { usePrimaryInput } from './PrimaryInputContext'

// GlobalKeys — the one document-level keydown listener, in the CAPTURE phase, so
// it can consume a key (a g-chord, `?`, `/`, or anything at all while the overlay
// is open) with stopPropagation() before any screen's bubble-phase handler runs.
//
// Boot budget: it is a STATIC import in App (the 2nd screen-adjacent one after
// TabBar) but is rendered INSIDE the `full` gate, so no listener exists before
// first paint. It may import only ../nav, ./keys, ./PrimaryInputContext, React
// and types — NEVER Dexie, queries.ts, mutate.ts or fetch. The overlay is lazy.

const ShortcutHelp = lazy(() => import('./ShortcutHelp'))

export function GlobalKeys({ route }: { route: Route }) {
  const { focusPrimary } = usePrimaryInput()
  const [helpOpen, setHelpOpen] = useState(false)

  const pendingChord = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)

  // Latest values for the stable capture-phase listener.
  const stateRef = useRef({ helpOpen, focusPrimary })
  stateRef.current = { helpOpen, focusPrimary }

  const clearChord = useCallback(() => {
    if (pendingChord.current !== null) {
      clearTimeout(pendingChord.current)
      pendingChord.current = null
    }
  }, [])

  const closeHelp = useCallback(() => setHelpOpen(false), [])

  // Chord state is per-screen: a route change or a window blur drops a dangling
  // `g`.
  useEffect(() => {
    clearChord()
  }, [route, clearChord])

  useEffect(() => {
    function onBlur() {
      clearChord()
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [clearChord])

  // Restore focus to wherever it was when the overlay closes.
  useEffect(() => {
    if (helpOpen || !restoreFocus.current) return
    const el = restoreFocus.current
    restoreFocus.current = null
    if (el.isConnected) el.focus()
  }, [helpOpen])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Browser / OS shortcuts and IME composition are never ours.
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.isComposing || e.keyCode === 229) return

      const { helpOpen } = stateRef.current
      const active = document.activeElement
      const typing = isTyping(active)

      // Overlay open: swallow every screen verb. Escape / `?` close it; Tab is
      // left for ShortcutHelp's focus trap.
      if (helpOpen) {
        if (e.key === 'Tab') return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape' || e.key === '?') closeHelp()
        return
      }

      // Escape: blur a focused field and stop; otherwise fall through to the
      // screen (clarify's undo).
      if (e.key === 'Escape') {
        if (typing && active instanceof HTMLElement) {
          e.stopPropagation()
          active.blur()
        }
        clearChord()
        return
      }

      // Nothing else fires while typing — the keys are plain characters.
      if (typing) return

      // Auto-repeat never queues chords or re-fires a single key.
      if (e.repeat) return

      // Resolve a pending g-chord.
      if (pendingChord.current !== null) {
        e.preventDefault()
        e.stopPropagation()
        clearChord()
        const dest = CHORD_TARGETS[e.key]
        if (dest) navigate(dest)
        return
      }

      if (e.key === CHORD_PREFIX) {
        e.preventDefault()
        e.stopPropagation()
        pendingChord.current = setTimeout(() => {
          pendingChord.current = null
        }, CHORD_WINDOW_MS)
        return
      }

      if (e.key === '?') {
        e.preventDefault()
        e.stopPropagation()
        restoreFocus.current =
          active instanceof HTMLElement ? active : null
        setHelpOpen(true)
        return
      }

      if (e.key === '/') {
        e.preventDefault()
        e.stopPropagation()
        stateRef.current.focusPrimary()
        return
      }
    }

    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
    }
  }, [clearChord, closeHelp])

  if (!helpOpen) return null
  return (
    <Suspense fallback={null}>
      <ShortcutHelp route={route} onClose={closeHelp} />
    </Suspense>
  )
}
