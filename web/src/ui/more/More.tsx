import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta, setMeta } from '../../db/meta'
import { SyncStatus } from '../SyncStatus'
import { ContextManager } from './ContextManager'

// More holds everything that is neither capture nor a GTD list: context
// management, sync status, storage-persistence state, and logout.
export function More() {
  const persistGranted = useLiveQuery(
    () => getMeta<boolean | null>('persist_granted'),
    [],
    undefined,
  )
  const authState = useLiveQuery(() => getMeta<string>('auth_state'), [], undefined)

  async function logout() {
    await setMeta('token', '')
    await setMeta('auth_state', 'signed_out')
  }

  return (
    <section className="space-y-6">
      <h1 className="text-lg font-semibold">More</h1>

      <SyncStatus />

      <ContextManager />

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
