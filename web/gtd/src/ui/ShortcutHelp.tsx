import { useEffect, useRef } from 'react'
import type { Route } from '../routes'
import { KEYMAP, type KeyHelp, type RouteKind } from './keys'

// The `?` overlay. Lazy-loaded (not on the cold path) but precached by the
// service worker so it opens offline. It renders straight from KEYMAP — no
// hardcoded shortcut list. GlobalKeys owns the open/close key handling when it
// opened the overlay; this component still handles Escape / `?` / the close
// button itself so the touch-reachable "More → Keyboard shortcuts" path works
// with no GlobalKeys involvement.

const SCREEN_TITLE: Record<RouteKind, string> = {
  app: 'Capture',
  capture: 'Capture',
  share: 'Capture',
  inbox: 'Inbox',
  clarify: 'Clarify',
  engage: 'Engage',
  engageItem: 'Edit task',
  engageToProject: 'Make it a project',
  projects: 'Projects',
  newProject: 'New project',
  project: 'Project detail',
  more: 'More',
  templates: 'Project templates',
  newTemplate: 'New template',
  template: 'Edit template',
}

function Section({ title, rows }: { title: string; rows: KeyHelp[] }) {
  if (rows.length === 0) return null
  return (
    <div className="mt-4">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        {title}
      </h3>
      <ul className="mt-1 space-y-1">
        {rows.map((r) => (
          <li key={r.keys} className="flex gap-3">
            <kbd className="min-w-[3.5rem] shrink-0 rounded bg-gray-100 px-1 text-center font-mono text-xs text-gray-700">
              {r.keys}
            </kbd>
            <span>{r.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function ShortcutHelp({
  route,
  onClose,
}: {
  route: Route
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  // Self-contained key handling + focus trap. Capture phase so Tab is trapped
  // before the browser moves focus. When GlobalKeys opened the overlay it has
  // already handled Escape/`?` (and swallowed everything else); a second onClose
  // here is idempotent.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key !== 'Tab') return
      const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (!nodes || nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-md rounded bg-white p-4 text-sm shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Keyboard shortcuts</h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            className="rounded border px-2 py-1 text-base leading-none"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <Section title="Global" rows={KEYMAP.global} />
        <Section
          title={`This screen — ${SCREEN_TITLE[route.kind]}`}
          rows={KEYMAP.screen[route.kind]}
        />

        <p className="mt-4 text-xs text-gray-500">
          Nothing here fires while a text field is focused.
        </p>
      </div>
    </div>
  )
}
