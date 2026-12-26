import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { pageBlocks, pageForTitle } from '../db/queries'
import { cameFromHistory, navigate, pagePath } from '../nav'
import { renamedTo } from './renamed'
import { friendlyDay } from '../domain/dates'
import { DAILY_PREFIX } from '../domain/validate'
import { Outline } from './Outline'
import { References } from './References'
import { PageMenu, RenameTitle } from './PageMenu'

// PageView (M31): any title's page at /p/<title> — a written page, or a
// virtual one that is only linked so far (it looks exactly like an empty page,
// and becomes real on its first keystroke). A daily title is that day's note.
// Below the outline: its linked references and unlinked mentions (M32).
// A written, non-daily page has a page-actions menu: Rename and Delete (M33).
// Back or forward to a title renamed this session that is now an empty
// virtual page opens the new title instead, replacing the history entry
// (M42, renamed.ts).
export function PageView({ title }: { title: string }) {
  const page = useLiveQuery(() => pageForTitle(title), [title])
  const [renaming, setRenaming] = useState(false)
  const isVirtual = page !== undefined && 'virtual' in page
  useEffect(() => {
    const to = renamedTo(title)
    if (!isVirtual || to === undefined || !cameFromHistory()) return
    let stop = false
    void (async () => {
      const [here, there] = await Promise.all([pageBlocks(page!.id), pageForTitle(to)])
      if (stop || here.length > 0 || 'virtual' in there) return
      navigate(pagePath(there.title), { replace: true })
    })()
    return () => {
      stop = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVirtual, title])
  if (page === undefined) return null
  const daily = page.id.startsWith(DAILY_PREFIX)
  const day = daily ? page.id.slice(DAILY_PREFIX.length) : undefined
  const heading = daily ? friendlyDay(day!) : page.title
  const virtual = 'virtual' in page
  return (
    <main className="space-y-3">
      {renaming && !virtual ? (
        <RenameTitle page={page} onDone={() => setRenaming(false)} />
      ) : (
        <div className="flex items-start gap-2">
          <h1 className="flex-1 text-2xl font-semibold" title={page.title}>
            {heading}
          </h1>
          {!daily && !virtual && <PageMenu page={page} onRename={() => setRenaming(true)} />}
        </div>
      )}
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
