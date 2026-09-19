import { useState } from 'react'
import type { ContextRow, ItemRow } from '../../db/schema'
import {
  delegateItem,
  moveAction,
  promoteNextAction,
  setItemStatus,
} from '../../db/mutate'
import { DateBadges } from '../dates/DateBadges'
import { InlineDateEditor } from '../dates/InlineDateEditor'
import { StatusBadge } from '../StatusBadge'
import { ContextChips } from '../item/ContextChips'
import { InlineItemEditor } from '../item/InlineItemEditor'
import { WhoChip } from '../item/WhoChip'
import {
  ROW_HEAD,
  ROW_LINE,
  ROW_MAIN,
  ROW_META,
  ROW_STATUS,
  ROW_TITLE,
  ROW_TITLE_BOX,
  ROW_TITLE_LINE,
} from '../item/rowLayout'

export type RowPanel = 'menu' | 'dates' | 'waiting' | 'edit'

interface ActionRowProps {
  item: ItemRow
  focused: boolean
  isLeader: boolean
  today: string
  duplicateCount?: number
  contexts: ContextRow[]
  panel: RowPanel | null
  onPanel: (p: RowPanel | null) => void
  onFocus: () => void
  // ProjectDetail owns completion and deletion so it can raise the screen-local
  // UndoBar; ActionRow no longer calls setItemStatus(done) or deleteItem itself.
  onComplete: () => void
  onDelete: () => void
}

// ActionRow renders one action. A leading completion checkbox and a `⋯` menu are
// the always-visible controls; every other verb lives in the `⋯` menu (§4.2), a
// vertical list of full-width ≥48 px labelled rows. On an open row the checkbox
// is unchecked and completes; on a `done` row it is CHECKED and named
// `Reopen <title>` — unchecking runs promoteNextAction (the row becomes the
// leader). The keyboard verbs (a / [ / ] / j / k / Enter / Space / # / w / s)
// are ProjectDetail's; the buttons here are the touch equivalents.
//
// Panel state is OWNED BY ProjectDetail (`panel` / `onPanel`) so `w` can target a
// specific row and at most one panel is ever open list-wide. The who form takes
// focus, so keys.ts::isTyping is true and every screen key handler goes quiet on
// its own — no handler needs to know the panel exists.
export function ActionRow({
  item,
  focused,
  isLeader,
  today,
  duplicateCount,
  contexts,
  panel,
  onPanel,
  onFocus,
  onComplete,
  onDelete,
}: ActionRowProps) {
  const done = item.status === 'done'
  const isNext = item.status === 'next_action'
  const canWait =
    item.status === 'next_action' ||
    item.status === 'waiting_for' ||
    item.status === 'someday'
  const canSomeday =
    item.status === 'next_action' || item.status === 'waiting_for'

  return (
    <li
      aria-current={focused ? 'true' : undefined}
      className={
        'py-2 ' +
        (focused ? 'bg-gray-100 ' : '') +
        (isLeader ? 'rounded border-l-4 border-black pl-2' : '')
      }
      onMouseEnter={onFocus}
    >
      <div className={ROW_LINE}>
        <span className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center">
          <input
            type="checkbox"
            className="h-6 w-6"
            aria-label={`${done ? 'Reopen' : 'Complete'} ${item.title}`}
            checked={done}
            disabled={panel === 'edit'}
            onChange={() => (done ? void promoteNextAction(item.id) : onComplete())}
          />
        </span>
        <div className={ROW_MAIN}>
          <div className={ROW_TITLE_LINE}>
            <div className={ROW_TITLE_BOX}>
              <span
                className={ROW_TITLE + (done ? ' text-gray-500 line-through' : '')}
                title={item.title}
              >
                {item.title}
              </span>
            </div>
            <WhoChip item={item} />
          </div>
          <div className={ROW_META}>
            <span className={ROW_HEAD}>
              <DateBadges row={item} today={today} duplicateCount={duplicateCount} part="head" />
              <ContextChips contexts={contexts} max={2} />
            </span>
            <span className={ROW_STATUS}>
              <StatusBadge item={item} />
            </span>
            <DateBadges row={item} today={today} duplicateCount={duplicateCount} part="tail" />
          </div>
        </div>
        <button
          type="button"
          aria-label={`Actions for ${item.title}`}
          className="min-h-[2rem] min-w-[2rem] shrink-0 rounded border px-2 text-xs"
          onClick={() => onPanel(panel === 'menu' ? null : 'menu')}
        >
          ⋯
        </button>
      </div>

      {panel === 'menu' && (
        <div
          role="group"
          aria-label={`Action menu for ${item.title}`}
          className="flex w-full flex-col gap-1 rounded border p-2"
        >
          {isNext && (
            <>
              <MenuButton onClick={() => void moveAction(item.id, 'up')}>
                Move up
              </MenuButton>
              <MenuButton onClick={() => void moveAction(item.id, 'down')}>
                Move down
              </MenuButton>
            </>
          )}
          {done ? (
            <MenuButton onClick={() => void promoteNextAction(item.id)}>
              Reopen as next action
            </MenuButton>
          ) : (
            !isLeader && (
              <MenuButton onClick={() => void promoteNextAction(item.id)}>
                Make it the next action
              </MenuButton>
            )
          )}
          {canWait && (
            <MenuButton onClick={() => onPanel('waiting')}>Waiting for…</MenuButton>
          )}
          {canSomeday && (
            <MenuButton onClick={() => void setItemStatus(item.id, 'someday')}>
              Someday
            </MenuButton>
          )}
          {!done && (
            <MenuButton onClick={() => onPanel('dates')}>
              Dates: defer, when…
            </MenuButton>
          )}
          {!done && (
            <MenuButton onClick={() => onPanel('edit')}>
              Edit: title, note, contexts…
            </MenuButton>
          )}
          <MenuButton onClick={onDelete}>Delete</MenuButton>
        </div>
      )}

      {panel === 'waiting' && (
        <WaitingPanel
          item={item}
          onClose={() => onPanel('menu')}
        />
      )}

      {panel === 'dates' && (
        <InlineDateEditor
          item={item}
          today={today}
          onClose={() => onPanel('menu')}
        />
      )}

      {panel === 'edit' && !done && (
        <InlineItemEditor item={item} onClose={() => onPanel('menu')} />
      )}
    </li>
  )
}

function MenuButton({
  onClick,
  children,
}: {
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className="min-h-[2.5rem] w-full rounded border px-2 text-left text-sm"
      onClick={onClick}
    >
      {children}
    </button>
  )
}

// WaitingPanel — the exact shape of InlineDateEditor: an inline, row-local form.
// The input takes focus (autoFocus), so isTyping() is true and the screen key
// handlers go quiet. The "who" is optional — Save with an empty field writes
// delegated_to: ''. On throw (over 200 scalars) the message renders inline and
// the panel stays open.
function WaitingPanel({
  item,
  onClose,
}: {
  item: ItemRow
  onClose: () => void
}) {
  const [who, setWho] = useState(item.delegated_to)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    try {
      await delegateItem(item.id, who.trim())
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form
      aria-label="Waiting for"
      className="w-full space-y-2 rounded border p-3"
      onSubmit={(e) => void submit(e)}
    >
      <label className="block text-xs text-gray-500">
        Waiting for who?
        <input
          aria-label="Waiting for who"
          className="mt-1 w-full rounded border px-2 py-1 text-base"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          autoFocus
        />
      </label>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded bg-black px-3 py-2 text-sm text-white"
        >
          Save
        </button>
        <button
          type="button"
          className="rounded border px-3 py-2 text-sm"
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
