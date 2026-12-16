import { useEffect, useState, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, schemaStaleStore } from '../db/schema'
import { getMeta } from '../db/meta'
import { syncOnce } from '../sync/loop'
import { APP_VERSION } from '../version'
import { navigate, openSearch, pagesPath, searchPath } from '../nav'
import { reloadAfterSaves } from './editing'
import { isMac } from './platform'

function useOnline(): boolean {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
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

// Header: the name, the All pages link (M33), the search icon (M34) and one quiet sync dot. Grey offline, amber while changes
// wait to sync, green when everything is up. The words are for screen readers
// and the tooltip; the dot is the at-a-glance signal.
export function Header() {
  const online = useOnline()
  const pending = useLiveQuery(() => db.outbox.count(), [], 0)
  const syncState = useLiveQuery(() => getMeta<string>('sync_state'), [], undefined)
  const stale = useSyncExternalStore(schemaStaleStore.subscribe, schemaStaleStore.get)
  const persistGranted = useLiveQuery(() => getMeta<boolean | null>('persist_granted'), [], undefined)
  const [label, color] = !online
    ? ['Offline', 'bg-gray-400']
    : pending > 0
      ? [`${pending} change${pending === 1 ? '' : 's'} waiting to sync`, 'bg-amber-500']
      : ['Synced', 'bg-emerald-500']
  return (
    <header className="space-y-1">
      <div className="flex items-center gap-2">
        <a
          href="/"
          className="text-base font-semibold tracking-tight"
          onClick={(e) => {
            e.preventDefault()
            navigate('/')
          }}
        >
          Strata
        </a>
        <a
          href={pagesPath()}
          className="flex min-h-[2.75rem] items-center px-2 text-sm text-gray-600 hover:text-gray-900 hover:underline"
          onClick={(e) => {
            e.preventDefault()
            navigate(pagesPath())
          }}
        >
          All pages
        </a>
        <a
          href={searchPath('')}
          aria-label="Search"
          title={`Search (${isMac() ? '⌘K' : 'Ctrl+K'} or /)`}
          className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center text-gray-600 hover:text-gray-900"
          onClick={(e) => {
            // A modified click (new tab or window) is the browser's.
            if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            openSearch()
          }}
        >
          <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M13 13 L17.5 17.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </a>
        <button
          type="button"
          onClick={() => void syncOnce()}
          className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center"
          aria-label={`${label}. Sync now`}
          title={label}
        >
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} aria-hidden="true" />
        </button>
        <span className="sr-only" role="status">
          {label}
        </span>
        <span className="ml-auto text-xs text-gray-500" title="App version">
          v{APP_VERSION}
        </span>
      </div>
      {stale && (
        <div role="alert" className="flex items-center gap-2 text-xs text-amber-700">
          Strata was updated in another tab. Reload this one to keep editing safely.
          <button
            type="button"
            onClick={() => void reloadAfterSaves()}
            className="rounded border border-amber-300 px-2 py-0.5 hover:bg-amber-50"
          >
            Reload
          </button>
        </div>
      )}
      {persistGranted === false && (
        <div role="alert" className="text-xs text-amber-700">
          Storage is not persistent — the browser may evict local notes that have not synced.
        </div>
      )}
      {syncState === 'clock_blocked' && (
        <div role="alert" className="text-xs text-red-700">
          This device&rsquo;s clock looks wrong; uploads are paused until it is fixed.
        </div>
      )}
    </header>
  )
}
