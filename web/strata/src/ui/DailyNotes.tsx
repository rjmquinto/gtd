import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { dailyDays, pageBlocks } from '../db/queries'
import { deleteBlock, insertBlockAfter, saveBlock, uuidv7 } from '../db/mutate'
import { buildTree, flatten } from '../domain/tree'
import { dailyId, friendlyDay } from '../domain/dates'
import { useToday } from './useToday'
import { BlockEditor } from './BlockEditor'

// DailyNotes: today's note first, then every other day with notes, newest
// first. One shared focus request lets Enter/Backspace move the caret to the
// block they create or reveal, even on another render.
export function DailyNotes() {
  const today = useToday()
  const days = useLiveQuery(() => dailyDays(today), [today], [today])
  const [focusId, setFocusId] = useState<string | null>(null)
  return (
    <main className="space-y-8">
      {days.map((day) => (
        <DayNote key={day} day={day} isToday={day === today} focusId={focusId} setFocusId={setFocusId} />
      ))}
    </main>
  )
}

function DayNote({
  day,
  isToday,
  focusId,
  setFocusId,
}: {
  day: string
  isToday: boolean
  focusId: string | null
  setFocusId: (id: string | null) => void
}) {
  const pageId = dailyId(day)
  // The id the empty day's first block will have. Minted up front, so the
  // placeholder and the real block share one React key and one editor: the
  // caret and the typed text survive the row being created.
  const [firstId] = useState(() => uuidv7())
  const blocks = useLiveQuery(() => pageBlocks(pageId), [pageId], undefined)
  if (blocks === undefined) return null
  const ordered = flatten(buildTree(pageId, blocks))
  return (
    <section aria-label={friendlyDay(day)}>
      <h2 className="mb-1 text-lg font-semibold" title={day}>
        {friendlyDay(day)}
      </h2>
      <ul className="list-disc space-y-0.5 pl-5 marker:text-gray-400">
        {/* One list, so the placeholder and the block it becomes share a key
            in the same position and React keeps the same editor. */}
        {(ordered.length === 0 && isToday ? [null] : ordered).map((b, i) =>
          b === null ? (
            <li key={firstId}>
              <BlockEditor
                id={firstId}
                virtual
                text=""
                label="Today's first note"
                autoFocus={false}
                onSave={(text) => saveBlock({ pageId, rootId: null, day }, firstId, text)}
                onEnter={() => {}}
                onBackspaceEmpty={() => {}}
                onFocused={() => {}}
              />
            </li>
          ) : (
            <li key={b.id}>
              <BlockEditor
                id={b.id}
                text={b.text}
                label={`Note ${i + 1} of ${friendlyDay(day)}`}
                autoFocus={focusId === b.id}
                onSave={(text) => saveBlock({ pageId, rootId: null, day }, b.id, text)}
                onEnter={async () => setFocusId(await insertBlockAfter(b.id))}
                onBackspaceEmpty={async () => {
                  setFocusId(i > 0 ? ordered[i - 1].id : null)
                  await deleteBlock(b.id)
                }}
                onFocused={() => {
                  if (focusId !== b.id) setFocusId(b.id)
                }}
              />
            </li>
          ),
        )}
      </ul>
    </section>
  )
}
