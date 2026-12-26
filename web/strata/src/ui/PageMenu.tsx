import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { deletePage, renamePage } from '../db/mutate'
import { pageBlocks } from '../db/queries'
import { normalizeTitle } from '../domain/links'
import { navigate, pagePath, pagesPath, readRoute } from '../nav'
import { trackSave, useEditing } from './editing'
import { noteRename } from './renamed'

type Page = { id: string; title: string }

// PageMenu (M33): the "⋯" page-actions button beside a written, non-daily
// page's heading, with Rename and Delete. Delete asks inline first (never
// window.confirm). Both are one undoable edit.
export function PageMenu({ page, onRename }: { page: Page; onRename: () => void }) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const wrap = useRef<HTMLDivElement>(null)
  const count = useLiveQuery(async () => (await pageBlocks(page.id)).length, [page.id])

  const remove = async () => {
    const why = await deletePage(page.id).catch((err: Error) => err.message)
    // Replace: Back should not open the deleted page as an empty one.
    if (why) setError(why)
    else navigate(pagesPath(), { replace: true })
  }

  // Close on a pointer-down outside. (A blur alone is not enough: Safari does
  // not focus a clicked button, so a blur's relatedTarget can be null even
  // for a click on a menu item.)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', down)
    return () => document.removeEventListener('pointerdown', down)
  }, [open])

  return (
    <div
      ref={wrap}
      className="relative"
      onBlur={(e) => {
        // Keyboard focus moving out (Tab) closes it; a null relatedTarget
        // (a click in Safari) is left to the pointer-down handler.
        if (e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        aria-label="Page actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-[2.75rem] min-w-[2.75rem] items-center justify-center rounded text-xl text-gray-500 hover:bg-gray-100"
      >
        ⋯
      </button>
      {open && (
        <div role="menu" aria-label="Page actions" className="absolute right-0 z-10 w-36 rounded border border-gray-200 bg-white py-1 shadow">
          <button
            type="button"
            role="menuitem"
            className="block min-h-[2.75rem] w-full px-3 text-left hover:bg-gray-100"
            onClick={() => {
              setOpen(false)
              onRename()
            }}
          >
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className="block min-h-[2.75rem] w-full px-3 text-left text-red-700 hover:bg-gray-100"
            onClick={() => {
              setOpen(false)
              setError('')
              setConfirming(true)
            }}
          >
            Delete
          </button>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-label="Delete page" className="absolute right-0 z-10 w-72 space-y-2 rounded border border-red-200 bg-white p-3 shadow">
          <p className="text-sm">
            Delete &ldquo;{page.title}&rdquo; and its {count ?? 0} block{count === 1 ? '' : 's'}?
          </p>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="min-h-[2.75rem] rounded px-3 hover:bg-gray-100" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="min-h-[2.75rem] rounded bg-red-600 px-3 text-white hover:bg-red-700" onClick={() => void remove()}>
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// RenameTitle (M33, M42): the heading as an input. Enter or a blur saves, Esc
// cancels; a refusal shows inline and keeps the input (and what was typed).
// On success the page opens at its new title, replacing the history entry —
// unless the user has already gone elsewhere (a click on a link blurs the
// input first): then only the rename is written, and Back or forward to the
// old title redirects to the new one (renamed.ts). A blur on a mouse-down
// waits for the click to land before writing, so the write never pulls the
// link or block out from under the pointer. A click into this page's
// outline keeps editing that block: the new title remounts PageView, so the
// block is asked to take focus again, caret where it was. A blur from the
// window losing focus (a tab or app switch) does not save: the input stays
// open. Unmounting with typing unsaved (Back in Firefox fires no blur) saves
// it without navigating. Every write is tracked (trackSave), so a reload
// waits for it.
export function RenameTitle({ page, onDone }: { page: Page; onDone: () => void }) {
  const [value, setValue] = useState(page.title)
  const [error, setError] = useState('')
  const { requestFocus } = useEditing()
  const busy = useRef(false)
  // closed: Esc or a finished save closed it, so a blur that follows (the
  // unmount, or focus moving) must not save.
  const closed = useRef(false)
  const valueRef = useRef(value)
  valueRef.current = value
  // The block a blur moved focus to (its view is focusable), if any.
  const toBlock = useRef<string | null>(null)
  // pressed: resolves once the pointer that is down is released and its
  // click has run (the next macrotask after the pointer-up); null when no
  // pointer is down.
  const pressed = useRef<Promise<void> | null>(null)
  useEffect(() => {
    let release: (() => void) | null = null
    const down = () => {
      if (release) return
      pressed.current = new Promise<void>((resolve) => {
        const cap = setTimeout(() => release?.(), 3000) // a lost pointer-up
        release = () => {
          release = null
          clearTimeout(cap)
          setTimeout(() => {
            pressed.current = null
            resolve()
          }, 0)
        }
      })
    }
    const up = () => release?.()
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      release?.()
    }
  }, [])

  const close = () => {
    closed.current = true
    onDone()
  }

  const save = async () => {
    if (busy.current || closed.current) return
    const title = normalizeTitle(value)
    if (title === page.title) {
      close()
      return
    }
    busy.current = true
    const from = readRoute()
    // A blur on a mouse-down: let the click land before writing. The write
    // empties this page's outline (its blocks move to the new id), which
    // would pull a link or block out from under the pointer.
    const held = pressed.current
    const write = (held ?? Promise.resolve()).then(() => renamePage(page.id, value)).catch((err: Error) => err.message)
    trackSave(write)
    const why = await write
    busy.current = false
    if (why) {
      setError(why)
      return
    }
    close()
    const now = readRoute()
    const stayed = from.kind === 'page' && now.kind === 'page' && now.title === from.title
    if (!stayed) {
      // The user left before the save landed: their old entry still holds
      // the old title, so Back there should open the new one.
      noteRename(page.title, title)
      return
    }
    // The block the user clicked into, as it is now: its editor if the click
    // already opened it (caret kept), else the view the blur went to. Block
    // ids survive a rename; only page_id changes.
    const at = document.activeElement
    const editor = at instanceof HTMLTextAreaElement && at.dataset.blockId ? at : null
    const block = editor?.dataset.blockId ?? toBlock.current
    navigate(pagePath(title), { replace: true })
    if (block) requestFocus(block, editor ? editor.selectionStart : Infinity)
  }

  // Leaving with no blur (an unmount while focused: Firefox's Back): save
  // what was typed, without navigating.
  useEffect(
    () => () => {
      if (closed.current || busy.current) return
      const title = normalizeTitle(valueRef.current)
      if (title === page.title) return
      trackSave(
        renamePage(page.id, valueRef.current)
          .then((why) => {
            if (!why) noteRename(page.title, title)
          })
          .catch((err) => console.error('rename failed', err)),
      )
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  return (
    <div className="flex-1 space-y-1">
      <input
        autoFocus
        aria-label="Page title"
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          setError('')
        }}
        onKeyDown={(e) => {
          // Enter or Esc that ends an IME composition belongs to the IME.
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            void save()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            close()
          }
        }}
        onBlur={(e) => {
          // The window losing focus blurs the input too; that is no click away.
          if (document.visibilityState === 'hidden' || !document.hasFocus()) return
          const to = e.relatedTarget instanceof HTMLElement ? e.relatedTarget.closest<HTMLElement>('[data-block-id]') : null
          toBlock.current = to?.dataset.blockId ?? null
          void save()
        }}
        aria-invalid={error !== ''}
        className="w-full rounded border border-gray-300 px-2 text-2xl font-semibold"
      />
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  )
}
