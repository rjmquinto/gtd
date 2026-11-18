import { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getMeta } from './db/meta'
import { removeBootShell, type BootState } from './boot'
import type { Route } from './routes'
import { useRoute } from './nav'
import { Capture } from './ui/Capture'
import { GlobalKeys } from './ui/GlobalKeys'
import { ItemList } from './ui/ItemList'
import { Login } from './ui/Login'
import { PrimaryInputProvider } from './ui/PrimaryInputContext'
import { ShareTarget } from './ui/ShareTarget'
import { SyncStatus } from './ui/SyncStatus'
import { TabBar } from './ui/nav/TabBar'

export interface AppProps {
  route: Route
  boot: BootState
}

// Every screen module is lazy — the clarify/engage/project module graph (Dexie
// queries, filter parsing, the action comparator) must not sit in the entry
// chunk. Capture is the ONLY static screen import: it must paint alone in the
// first commit with nothing else loaded.
const Inbox = lazy(() =>
  import('./ui/inbox/Inbox').then((m) => ({ default: m.Inbox })),
)
const Clarify = lazy(() =>
  import('./ui/clarify/Clarify').then((m) => ({ default: m.Clarify })),
)
const Engage = lazy(() =>
  import('./ui/engage/Engage').then((m) => ({ default: m.Engage })),
)
const ItemEditScreen = lazy(() =>
  import('./ui/item/ItemEditScreen').then((m) => ({ default: m.ItemEditScreen })),
)
const TaskToProjectScreen = lazy(() =>
  import('./ui/engage/TaskToProjectScreen').then((m) => ({
    default: m.TaskToProjectScreen,
  })),
)
const ProjectList = lazy(() =>
  import('./ui/project/ProjectList').then((m) => ({ default: m.ProjectList })),
)
const NewProjectScreen = lazy(() =>
  import('./ui/project/NewProjectScreen').then((m) => ({ default: m.NewProjectScreen })),
)
const ProjectDetail = lazy(() =>
  import('./ui/project/ProjectDetail').then((m) => ({ default: m.ProjectDetail })),
)
const More = lazy(() =>
  import('./ui/more/More').then((m) => ({ default: m.More })),
)
const TemplateList = lazy(() =>
  import('./ui/templates/TemplateList').then((m) => ({ default: m.TemplateList })),
)
const TemplateEditor = lazy(() =>
  import('./ui/templates/TemplateEditor').then((m) => ({ default: m.TemplateEditor })),
)

function Screen({ route }: { route: Route }) {
  switch (route.kind) {
    case 'inbox':
      return <Inbox />
    case 'clarify':
      return <Clarify />
    case 'engage':
      return <Engage filters={route.filters} />
    case 'engageItem':
      return <ItemEditScreen key={route.id} id={route.id} filters={route.filters} />
    case 'engageToProject':
      return <TaskToProjectScreen key={route.id} id={route.id} filters={route.filters} />
    case 'projects':
      return <ProjectList />
    case 'newProject':
      return <NewProjectScreen title={route.title} />
    case 'project':
      return <ProjectDetail projectId={route.id} />
    case 'more':
      return <More />
    case 'templates':
      return <TemplateList />
    case 'newTemplate':
      return <TemplateEditor key="new" id={null} />
    case 'template':
      return <TemplateEditor key={route.id} id={route.id} />
    default:
      return null
  }
}

// One <main>, no router library. Two hard rules from the capture budget:
//   1. Cold start at '/' -> the first commit renders <Capture> and nothing else.
//      SyncStatus, the recently-captured strip, the screen, GlobalKeys, the tab
//      bar and Login all arrive on the `full` tick.
//   2. Cold start at a deep link -> the first commit is an empty <main>; the
//      screen mounts with `full`.
//   3. <Login> renders BELOW the fold and only once the token liveQuery has
//      actually resolved to a falsy value — never while it is still undefined.
export function App({ route, boot }: AppProps) {
  const r = useRoute(route)
  const [full, setFull] = useState(false)
  useEffect(() => setFull(true), [])

  // The boot shell never outlives the first commit, whatever the route. On a
  // capture route <Capture> already removed it (a child's layout effect runs
  // first), so this is a no-op there. On a screen route nothing else ever
  // would: the shell would sit above the screen for the life of the page, its
  // Add button wired to a flag no one reads after boot. index.html's
  // #gtd-screen-guard stops it painting on those routes; this removes the node.
  useLayoutEffect(() => removeBootShell(), [])

  const auth = useLiveQuery(async () => {
    const token = await getMeta<string>('token')
    const authState = await getMeta<string>('auth_state')
    return { token: token ?? null, authState: authState ?? null }
  }, [])

  const signedOut =
    auth !== undefined && (!auth.token || auth.authState === 'signed_out')

  const isCapture =
    r.kind === 'app' || r.kind === 'capture' || r.kind === 'share'

  return (
    <PrimaryInputProvider>
      <main className="mx-auto max-w-2xl space-y-4 p-4 pb-24">
        {full && <SyncStatus />}
        {isCapture && (
          <Capture initialValue={boot.value} autoSubmit={boot.submitted} />
        )}
        {r.kind === 'share' && <ShareTarget payload={r.payload} />}
        {isCapture && full && <ItemList />}
        {full && (
          <Suspense fallback={null}>
            <Screen route={r} />
          </Suspense>
        )}
        {full && <GlobalKeys route={r} />}
        {full && <TabBar route={r} />}
        {full && signedOut && <Login />}
      </main>
    </PrimaryInputProvider>
  )
}
