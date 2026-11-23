import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { getMeta } from '../db/meta'
import { syncOnce } from '../sync/loop'
import { APP_VERSION } from '../version'
import { hhmm } from './clock'

function useOnline(): boolean {
  const [online, setOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])
  return online
}

export function SyncStatus() {
  const online = useOnline()
  const pendingCount = useLiveQuery(() => db.outbox.count(), [], 0)
  const lastSync = useLiveQuery(() => getMeta<number>('last_sync'), [], undefined)
  const persistGranted = useLiveQuery(
    () => getMeta<boolean | null>('persist_granted'),
    [],
    undefined,
  )
  const syncState = useLiveQuery(() => getMeta<string>('sync_state'), [], undefined)

  return (
    <header className="space-y-1">
      <div className="flex items-center gap-3 text-sm">
        <span>{online ? 'online' : 'offline'}</span>
        <span>{pendingCount} pending</span>
        <span>
          {lastSync
            ? `synced ${hhmm(new Date(lastSync))}`
            : 'never synced'}
        </span>
        <button className="underline" onClick={() => void syncOnce()}>
          Sync now
        </button>
        <span className="ml-auto text-xs text-gray-500" title="App version">
          v{APP_VERSION}
        </span>
      </div>
      {persistGranted === false && (
        <div role="alert" className="text-xs text-amber-700">
          Storage is not persistent — the browser may evict local data. Capture
          still works.
        </div>
      )}
      {syncState === 'clock_blocked' && (
        <div role="alert" className="text-xs text-red-700">
          This device's clock looks wrong; uploads are paused until it is fixed.
        </div>
      )}
    </header>
  )
}
