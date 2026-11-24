import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta } from '../db/meta'
import { Header } from './Header'
import { Login } from './Login'
import { DailyNotes } from './DailyNotes'

// App: the header, then the daily notes, or the sign-in form when there is no
// token or the server signed this device out (a revoked device lands here).
// Notes written while signed out stay on the device and sync after sign-in.
export function App() {
  const auth = useLiveQuery(async () => {
    const token = await getMeta<string>('token')
    const state = await getMeta<string>('auth_state')
    return { signedOut: !token || state === 'signed_out' }
  }, [])
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 pb-24 pt-2">
      <Header />
      {auth === undefined ? null : auth.signedOut ? <Login /> : <DailyNotes />}
    </div>
  )
}
