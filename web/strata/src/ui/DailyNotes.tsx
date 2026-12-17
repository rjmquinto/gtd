import { useLiveQuery } from 'dexie-react-hooks'
import { dailyDays } from '../db/queries'
import { dailyId, friendlyDay } from '../domain/dates'
import { useToday } from './useToday'
import { Outline } from './Outline'
import { navigate, pagePath, plainClick } from '../nav'

// DailyNotes: today's note first, then every other day with notes, newest
// first. Each day is an Outline over its daily page.
export function DailyNotes() {
  const today = useToday()
  const days = useLiveQuery(() => dailyDays(today), [today], [today])
  return (
    <main className="space-y-8">
      {days.map((day) => (
        <section key={day} aria-label={friendlyDay(day)}>
          <h2 className="mb-1 text-lg font-semibold" title={day}>
            <a
              href={pagePath(day)}
              className="hover:underline"
              onClick={(e) => {
                // A modified click (new tab or window) is the browser's.
                if (!plainClick(e)) return
                e.preventDefault()
                navigate(pagePath(day))
              }}
            >
              {friendlyDay(day)}
            </a>
          </h2>
          <Outline scope={{ pageId: dailyId(day), rootId: null, day }} allowEmpty={day === today} label={friendlyDay(day)} />
        </section>
      ))}
    </main>
  )
}
