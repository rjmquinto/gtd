import { useState } from 'react'
import type { ItemRow } from '../../db/schema'
import {
  deleteItem,
  moveAction,
  promoteNextAction,
  setItemStatus,
} from '../../db/mutate'
import { DateBadges } from '../dates/DateBadges'
import { InlineDateEditor } from '../dates/InlineDateEditor'

interface ActionRowProps {
  item: ItemRow
  focused: boolean
  isLeader: boolean
  today: string
  duplicateCount?: number
  onFocus: () => void
}

// ActionRow renders one action plus its controls. Keyboard verbs (a / [ / ] /
// Enter / space / #) are handled by ProjectDetail's one document handler; the
// buttons here are the touch equivalents. The "dates" button opens the inline
// Defer / Due / Repeat editor. A deferred leader still leads — its "Deferred
// until …" badge is shown here, not hidden.
export function ActionRow({
  item,
  focused,
  isLeader,
  today,
  duplicateCount,
  onFocus,
}: ActionRowProps) {
  const done = item.status === 'done'
  const [editing, setEditing] = useState(false)
  return (
    <li
      aria-current={focused ? 'true' : undefined}
      className={
        'flex flex-wrap items-center gap-2 py-2 ' +
        (focused ? 'bg-gray-100 ' : '') +
        (isLeader ? 'rounded border-l-4 border-black pl-2' : '')
      }
      onMouseEnter={onFocus}
    >
      <span
        className={'flex-1 text-base ' + (done ? 'text-gray-400 line-through' : '')}
      >
        {item.title}
      </span>
      {item.status === 'waiting_for' && (
        <span className="rounded bg-gray-200 px-1 text-xs">waiting</span>
      )}
      <DateBadges row={item} today={today} duplicateCount={duplicateCount} />
      {!done && (
        <>
          <button
            type="button"
            aria-label={`Move ${item.title} up`}
            className="text-xs underline"
            onClick={() => void moveAction(item.id, 'up')}
          >
            [
          </button>
          <button
            type="button"
            aria-label={`Move ${item.title} down`}
            className="text-xs underline"
            onClick={() => void moveAction(item.id, 'down')}
          >
            ]
          </button>
          {!isLeader && (
            <button
              type="button"
              aria-label={`Promote ${item.title}`}
              className="text-xs underline"
              onClick={() => void promoteNextAction(item.id)}
            >
              promote
            </button>
          )}
          <button
            type="button"
            aria-label={`Complete ${item.title}`}
            className="text-xs underline"
            onClick={() => void setItemStatus(item.id, 'done')}
          >
            done
          </button>
          <button
            type="button"
            aria-label={`Edit dates for ${item.title}`}
            className="text-xs underline"
            onClick={() => setEditing((e) => !e)}
          >
            dates
          </button>
        </>
      )}
      <button
        type="button"
        aria-label={`Delete ${item.title}`}
        className="text-xs underline"
        onClick={() => void deleteItem(item.id)}
      >
        #
      </button>
      {editing && (
        <InlineDateEditor
          item={item}
          today={today}
          onClose={() => setEditing(false)}
        />
      )}
    </li>
  )
}
