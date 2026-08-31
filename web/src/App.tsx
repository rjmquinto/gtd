import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta } from './db/meta'
import type { BootState } from './boot'
import type { Route } from './routes'
import { Capture } from './ui/Capture'
import { ItemList } from './ui/ItemList'
import { Login } from './ui/Login'
import { ShareTarget } from './ui/ShareTarget'
import { SyncStatus } from './ui/SyncStatus'

export interface AppProps {
  route: Route
  boot: BootState
}

// One screen, no router. Two hard rules from the capture budget:
//   1. The first commit renders <Capture> (and <ShareTarget> on the share route)
//      and nothing else — the input must paint alone. Everything else arrives on
//      the next tick.
//   2. <Capture> is rendered unconditionally. <Login> renders BELOW it and only
//      once the token has actually resolved to a falsy value — never while the
//      liveQuery is still pending. A signed-out capture lands in Dexie and the
//      outbox and pushes after the next login.
export function App({ route, boot }: AppProps) {
  const [full, setFull] = useState(false)
  useEffect(() => setFull(true), [])

  const auth = useLiveQuery(async () => {
    const token = await getMeta<string>('token')
    const authState = await getMeta<string>('auth_state')
    return { token: token ?? null, authState: authState ?? null }
  }, [])

  const signedOut =
    auth !== undefined && (!auth.token || auth.authState === 'signed_out')

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      {full && <SyncStatus />}
      <Capture initialValue={boot.value} autoSubmit={boot.submitted} />
      {route.kind === 'share' && <ShareTarget payload={route.payload} />}
      {full && <ItemList />}
      {full && signedOut && <Login />}
    </main>
  )
}
