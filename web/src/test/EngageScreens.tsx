// The Engage list and the task editor (M18), switched on the current route
// exactly as App's `Screen` switches them. Rendered by engageHarness.tsx.

import { Engage } from '../ui/engage/Engage'
import { ItemEditScreen } from '../ui/item/ItemEditScreen'
import { useRoute } from '../nav'
import { readRoute } from '../routes'

export function EngageScreens() {
  const r = useRoute(readRoute(window.location))
  if (r.kind === 'engageItem') {
    return <ItemEditScreen key={r.id} id={r.id} filters={r.filters} />
  }
  if (r.kind === 'engage') return <Engage filters={r.filters} />
  return null
}
