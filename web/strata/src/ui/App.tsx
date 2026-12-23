import { useEffect } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta } from '../db/meta'
import { clearUndo } from '../db/undo'
import { redo, undo } from '../db/mutate'
import { openSearch, useRoute } from '../nav'
import { Header } from './Header'
import { Login } from './Login'
import { DailyNotes } from './DailyNotes'
import { ZoomView } from './ZoomView'
import { PageView } from './PageView'
import { AllPages } from './AllPages'
import { SearchView } from './SearchView'
import { isMac } from './platform'
import { EditingProvider } from './EditingProvider'
import { Toolbar } from './Toolbar'

// App: the header, then the screen for the route — daily notes at /, a
// zoomed-in block at /b/<id>, a page at /p/<title>, All pages at /pages,
// search at /search?q=… — or the sign-in form when there is no token or
// the server signed this device out. Notes written while signed out stay on
// the device and sync after sign-in; the undo history does not survive it.
export function App() {
  const route = useRoute()
  const auth = useLiveQuery(async () => {
    const token = await getMeta<string>('token')
    const state = await getMeta<string>('auth_state')
    return { signedOut: !token || state === 'signed_out' }
  }, [])
  const signedOut = auth?.signedOut === true
  useEffect(() => {
    if (signedOut) clearUndo()
  }, [signedOut])
  // Ctrl/Cmd+Z and redo outside an editor (M33): a page rename or delete is
  // undone from wherever it left you — All pages has no editor. Inside a
  // text field the field's own keys win (BlockEditor runs undo itself).
  //
  // Search (M34): Ctrl+K (Cmd+K on a Mac) anywhere, even while editing, and "/" outside a
  // text field open /search with its box focused (on /search they focus and
  // select the box).
  useEffect(() => {
    if (signedOut) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const inField = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)
      const k = e.key.toLowerCase()
      // Cmd+K on a Mac (Ctrl+K is its text fields' "delete to end of
      // line"), Ctrl+K elsewhere.
      const kMod = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      const searchKey =
        // e.code too, but only when e.key is no Latin letter (a Cyrillic
        // layout): on Colemak or Dvorak the K position is another command.
        ((k === 'k' || (!/^[a-z]$/.test(k) && e.code === 'KeyK')) && kMod && !e.altKey && !e.shiftKey) ||
        (e.key === '/' && !inField && !e.ctrlKey && !e.metaKey && !e.altKey)
      // Not mid-IME-composition, and not from a plain text input (a page
      // rename in progress would be dropped); the search boxes are fine.
      const busy = e.isComposing || (t?.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'search')
      if (searchKey && !e.defaultPrevented && !busy) {
        e.preventDefault()
        // Leave a block editor through its own blur (save, toolbar off)
        // before its screen goes.
        if (inField && t.tagName === 'TEXTAREA') t.blur()
        openSearch()
        return
      }
      if (inField) return
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      // As in BlockEditor: Ctrl+Y (not Cmd+Y, the macOS History shortcut) redoes.
      const action = k === 'z' ? (e.shiftKey ? redo : undo) : k === 'y' && e.ctrlKey && !e.metaKey ? redo : null
      if (!action) return
      e.preventDefault()
      void action().catch((err) => console.warn('strata: undo failed', err))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [signedOut])
  return (
    <EditingProvider>
      <div className="mx-auto max-w-2xl space-y-6 px-4 pb-32 pt-2">
        <Header />
        {auth === undefined ? null : signedOut ? (
          <Login />
        ) : route.kind === 'block' ? (
          <ZoomView key={route.id} id={route.id} />
        ) : route.kind === 'page' ? (
          <PageView key={route.title} title={route.title} />
        ) : route.kind === 'pages' ? (
          <AllPages />
        ) : route.kind === 'search' ? (
          <SearchView q={route.q} tags={route.tags} />
        ) : (
          <DailyNotes />
        )}
      </div>
      {!signedOut && <Toolbar />}
    </EditingProvider>
  )
}
