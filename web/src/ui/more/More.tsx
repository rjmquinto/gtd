import { Suspense, lazy, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta, setMeta } from '../../db/meta'
import { liveReferenceCount, liveTemplates } from '../../db/queries'
import { navigate } from '../../nav'
import { ContextManager } from './ContextManager'

// The `?` overlay is normally opened from the keyboard, which a phone does not
// have. This entry is the touch-reachable path to the same lazy component.
const ShortcutHelp = lazy(() => import('../ShortcutHelp'))

// More holds everything that is neither capture nor a GTD list: context
// management, the project-templates entry (M23), the notes hand-off's waiting
// count (M26, only while any wait), the keyboard-help entry point,
// storage-persistence state, and logout.
//
// It does NOT render <SyncStatus />. App renders that once for every route,
// above the screen, so a copy here appeared twice on this tab and nowhere else.
export function More() {
  const [helpOpen, setHelpOpen] = useState(false)
  const persistGranted = useLiveQuery(
    () => getMeta<boolean | null>('persist_granted'),
    [],
    undefined,
  )
  const authState = useLiveQuery(() => getMeta<string>('auth_state'), [], undefined)
  const templateCount = useLiveQuery(async () => (await liveTemplates()).length, [], undefined)
  const waitingReferences = useLiveQuery(liveReferenceCount, [], undefined)

  async function logout() {
    await setMeta('token', '')
    await setMeta('auth_state', 'signed_out')
  }

  return (
    <section className="space-y-6">
      <h1 className="text-lg font-semibold">More</h1>

      <ContextManager />

      <section className="space-y-1 text-sm">
        <h2 className="font-semibold">Project templates</h2>
        <p className="text-xs text-gray-500">
          Ready-made action lists to start a project from.
          {templateCount !== undefined && ` ${templateCount} saved.`}
        </p>
        <button
          type="button"
          className="min-h-[44px] rounded border px-3 py-2 text-sm"
          onClick={() => navigate('/templates')}
        >
          Templates
        </button>
      </section>

      {waitingReferences !== undefined && waitingReferences > 0 && (
        <section className="space-y-1 text-sm">
          <h2 className="font-semibold">Notes hand-off</h2>
          <p role="status" className="text-xs text-gray-500">
            {waitingReferences === 1
              ? '1 reference waiting to send to your notes.'
              : `${waitingReferences} references waiting to send to your notes.`}{' '}
            They go once this device syncs.
          </p>
        </section>
      )}

      <section className="space-y-1 text-sm">
        <h2 className="font-semibold">Keyboard</h2>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={() => setHelpOpen(true)}
        >
          Keyboard shortcuts
        </button>
      </section>

      {helpOpen && (
        <Suspense fallback={null}>
          <ShortcutHelp
            route={{ kind: 'more' }}
            onClose={() => setHelpOpen(false)}
          />
        </Suspense>
      )}

      <section className="space-y-1 text-sm">
        <h2 className="font-semibold">This device</h2>
        <p className="text-xs text-gray-500">
          Storage persistence:{' '}
          {persistGranted === true
            ? 'granted'
            : persistGranted === false
              ? 'denied'
              : 'unknown'}
        </p>
        <p className="text-xs text-gray-500">
          Account: {authState === 'signed_out' ? 'signed out' : 'signed in'}
        </p>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={() => void logout()}
        >
          Log out
        </button>
      </section>
    </section>
  )
}
