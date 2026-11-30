import { useLiveQuery } from 'dexie-react-hooks'
import { pageForTitle } from '../db/queries'
import { friendlyDay } from '../domain/dates'
import { DAILY_PREFIX } from '../domain/validate'
import { Outline } from './Outline'
import { References } from './References'

// PageView (M31): any title's page at /p/<title> — a written page, or a
// virtual one that is only linked so far (it looks exactly like an empty page,
// and becomes real on its first keystroke). A daily title is that day's note.
// Below the outline: its linked references and unlinked mentions (M32).
export function PageView({ title }: { title: string }) {
  const page = useLiveQuery(() => pageForTitle(title), [title])
  if (page === undefined) return null
  const daily = page.id.startsWith(DAILY_PREFIX)
  const day = daily ? page.id.slice(DAILY_PREFIX.length) : undefined
  const heading = daily ? friendlyDay(day!) : page.title
  return (
    <main className="space-y-3">
      <h1 className="text-2xl font-semibold" title={page.title}>
        {heading}
      </h1>
      <Outline
        key={page.id}
        scope={daily ? { pageId: page.id, rootId: null, day } : { pageId: page.id, rootId: null, title: page.title }}
        allowEmpty
        label={heading}
      />
      <References page={page} asked={title} />
    </main>
  )
}
