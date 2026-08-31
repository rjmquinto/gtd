import type { ItemRow } from '../../db/schema'
import {
  deleteItem,
  moveAction,
  promoteNextAction,
  setItemStatus,
} from '../../db/mutate'

interface ActionRowProps {
  item: ItemRow
  focused: boolean
  isLeader: boolean
  onFocus: () => void
}

// ActionRow renders one action plus its controls. Keyboard verbs (a / [ / ] /
// Enter / space / #) are handled by ProjectDetail's one document handler; the
// buttons here are the touch equivalents.
export function ActionRow({ item, focused, isLeader, onFocus }: ActionRowProps) {
  const done = item.status === 'done'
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
    </li>
  )
}
