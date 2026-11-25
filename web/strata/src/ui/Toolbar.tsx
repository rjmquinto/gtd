import { useEffect, useState } from 'react'
import { useEditing, type Command } from './editing'

const BUTTONS: { cmd: Command; label: string; path: string }[] = [
  { cmd: { type: 'outdent' }, label: 'Outdent', path: 'M14 6l-6 6 6 6M20 12H8' },
  { cmd: { type: 'indent' }, label: 'Indent', path: 'M10 6l6 6-6 6M4 12h12' },
  { cmd: { type: 'moveUp' }, label: 'Move up', path: 'M6 14l6-6 6 6M12 8v12' },
  { cmd: { type: 'moveDown' }, label: 'Move down', path: 'M6 10l6 6 6-6M12 16V4' },
  { cmd: { type: 'undo' }, label: 'Undo', path: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3' },
  { cmd: { type: 'redo' }, label: 'Redo', path: 'M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3' },
]

// Toolbar: while a block is being edited, a slim bar sits just above the
// on-screen keyboard (the phone has no Tab or Alt keys). Buttons act on
// pointer-down and prevent the default, so the textarea keeps focus and the
// keyboard stays up.
export function Toolbar() {
  const { activeId, runActive } = useEditing()
  const bottom = useKeyboardInset()
  if (!activeId) return null
  return (
    <div
      role="toolbar"
      aria-label="Block actions"
      style={{ bottom }}
      className="fixed inset-x-0 z-30 flex justify-center gap-1 border-t border-gray-200 bg-white/95 px-2 py-1 backdrop-blur"
    >
      {BUTTONS.map((b) => (
        <button
          key={b.label}
          type="button"
          aria-label={b.label}
          title={b.label}
          className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center rounded text-gray-700 active:bg-gray-200"
          onPointerDown={(e) => {
            e.preventDefault()
            runActive(b.cmd)
          }}
          onClick={(e) => {
            // Keyboard activation (Enter/Space on a focused button) arrives as a
            // click with no pointer-down: still run it.
            if (e.detail === 0) runActive(b.cmd)
          }}
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={b.path} />
          </svg>
        </button>
      ))}
    </div>
  )
}

// useKeyboardInset: how far the visual viewport's bottom sits above the
// layout viewport's — the on-screen keyboard's height on a phone, 0 elsewhere.
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => setInset(Math.max(0, window.innerHeight - (vv.height + vv.offsetTop)))
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])
  return inset
}
