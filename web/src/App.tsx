import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta } from './db/meta'
import { Capture } from './ui/Capture'
import { ItemList } from './ui/ItemList'
import { Login } from './ui/Login'
import { SyncStatus } from './ui/SyncStatus'

// One screen. No router. Login is shown only when there is no usable token.
export function App() {
  const token = useLiveQuery(() => getMeta<string>('token'), [], undefined)
  const authState = useLiveQuery(() => getMeta<string>('auth_state'), [], undefined)

  const signedIn = Boolean(token) && authState !== 'signed_out'

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      {signedIn ? (
        <>
          <SyncStatus />
          <Capture />
          <ItemList />
        </>
      ) : (
        <Login />
      )}
    </main>
  )
}
