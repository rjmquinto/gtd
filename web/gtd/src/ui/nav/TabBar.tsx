import { navigate } from '../../nav'
import type { Route } from '../../routes'

// Five tabs. Bottom bar on mobile (thumb zone), a top row on desktop — the same
// component. navigate() on tap: pushState, no reload. Clarify (/clarify) is
// entered from Inbox, not a peer tab, so it highlights the Inbox tab.
interface Tab {
  label: string
  path: string
  kinds: Route['kind'][]
}

const TABS: Tab[] = [
  { label: 'Capture', path: '/', kinds: ['app', 'capture', 'share'] },
  { label: 'Inbox', path: '/inbox', kinds: ['inbox', 'clarify'] },
  { label: 'Engage', path: '/engage', kinds: ['engage', 'engageItem', 'engageToProject'] },
  { label: 'Projects', path: '/projects', kinds: ['projects', 'newProject', 'project'] },
  { label: 'More', path: '/more', kinds: ['more', 'templates', 'newTemplate', 'template'] },
]

export function TabBar({ route }: { route: Route }) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-10 mx-auto flex max-w-2xl border-t bg-white sm:static sm:rounded sm:border"
    >
      {TABS.map((t) => {
        const active = t.kinds.includes(route.kind)
        return (
          <button
            key={t.path}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => navigate(t.path)}
            className={
              'flex-1 px-2 py-3 text-center text-sm ' +
              (active ? 'font-semibold text-black' : 'text-gray-500')
            }
          >
            {t.label}
          </button>
        )
      })}
    </nav>
  )
}
