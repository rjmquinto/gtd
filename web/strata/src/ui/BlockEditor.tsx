import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { bareTag, normalizeTitle, openLinkAt, tagKeys, tagWordEnd, titleKey } from '../domain/links'
import { setBlockText } from '../db/mutate'
import { trackSave, useEditing, type ActiveEditor, type Command } from './editing'
import { BlockView } from './BlockView'
import { LinkSuggest } from './LinkSuggest'
import { useSuggestions, type Suggestion } from './suggest'

export interface BlockEditorProps {
  id: string
  // virtual: the placeholder of an empty scope. Its id is already minted but
  // no row exists yet; the first keystroke saves at once (creating the row),
  // and the same editor then simply carries on as that block.
  virtual?: boolean
  text: string
  label: string
  className?: string
  scope?: string // data-scope, so a zoom heading can find its first child
  // outlinePaste: a multi-line paste becomes an outline (default). The zoom
  // heading turns it off and pastes the text as it is.
  outlinePaste?: boolean
  onSave: (text: string) => void | Promise<void>
  // onCommand runs a structural command; caret is where it was pressed.
  onCommand: (cmd: Command, caret: number) => void | Promise<void>
}

const SAVE_DEBOUNCE_MS = 300

// BlockEditor: one block, in one of two modes (M31). Not being edited, it
// RENDERS its text — links and tags are links to their pages; tapping the text
// (or Enter on the focused view, or a focus request from a command) switches it
// to a textarea, and blur switches back. The placeholder of an empty scope is
// always a textarea.
//
// Editing: typing saves 300 ms after a pause and on blur; every command first
// saves what is typed (saves run in order), then runs. A stored change (a
// pull, or a command's own result) replaces the text unless there is unsaved
// typing.
//
//   Enter split · Shift+Enter newline · Tab / Shift+Tab indent / outdent
//   Backspace at start merge up · Delete at end merge down
//   ↑ on the first line / ↓ on the last line previous / next block
//   Alt+Shift+↑/↓ move · Ctrl+↑/↓ collapse / expand
//   Ctrl/Cmd+Z undo · Ctrl/Cmd+Shift+Z or Ctrl+Y redo · multi-line paste
//
// Links: typing [[ closes it to [[|]]. While the caret is in an unclosed
// [[… or a #tag being typed, suggestions open below; ↑/↓, Enter/Tab and Esc
// belong to them while they are open.
export function BlockEditor({ id, virtual = false, text, label, className = '', scope, outlinePaste = true, onSave, onCommand }: BlockEditorProps) {
  const { focus, consumeFocus, setActive, releaseActive } = useEditing()
  const [editing, setEditing] = useState(virtual)
  const [value, setValue] = useState(text)
  const [caret, setCaret] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null) // start of a link Esc closed
  // The tag being typed (M39): the # list opens only once a keystroke edits
  // inside a tag — never because the caret landed in one — and base is the
  // text before that typing began.
  const [typed, setTyped] = useState<{ start: number; base: string } | null>(null)
  const [selected, setSelected] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saved = useRef(text)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const valueRef = useRef(value)
  valueRef.current = value
  // The caret to place once the textarea is showing and its text rendered. A
  // command's own text change (a merge) can land just after focus does.
  const wantCaret = useRef<number | null>(null)

  const flush = (v: string): Promise<unknown> => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    if (v !== saved.current) {
      saved.current = v
      chain.current = chain.current.then(() => onSave(v)).catch((err) => console.error('save failed', err))
      trackSave(chain.current)
    }
    return chain.current
  }

  const command = (cmd: Command) => {
    const el = ref.current
    const at = el ? el.selectionStart : 0
    // Tracked like a save: a reload waits for the command's write too.
    trackSave(
      flush(valueRef.current)
        .then(() => onCommand(cmd, at))
        .catch((err) => console.error(`command ${cmd.type} failed`, err)),
    )
  }
  const commandRef = useRef(command)
  commandRef.current = command
  // The ActiveEditor this editor registered on focus, released on blur or
  // unmount.
  const activeRef = useRef<ActiveEditor | null>(null)

  const startEditing = (at: number) => {
    wantCaret.current = at
    setEditing(true)
  }

  // Size the textarea, and place a wanted caret once it shows.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (wantCaret.current !== null) {
      const at = Math.min(wantCaret.current, el.value.length)
      if (document.activeElement !== el) el.focus()
      el.setSelectionRange(at, at)
      setCaret(at)
    }
  }, [value, editing])

  // A focus request for this block: edit it, caret where asked.
  useEffect(() => {
    if (!focus || focus.id !== id) return
    consumeFocus(focus.n)
    wantCaret.current = focus.caret === Infinity ? valueRef.current.length : focus.caret
    if (!editing) setEditing(true)
    else if (ref.current) {
      const at = Math.min(wantCaret.current, ref.current.value.length)
      ref.current.focus()
      ref.current.setSelectionRange(at, at)
      setCaret(at)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, id])

  useEffect(() => {
    if (text !== saved.current && valueRef.current === saved.current) {
      saved.current = text
      setValue(text)
      // A stored change (undo, a pull) is no typing: the # list stays shut.
      setTyped(null)
    }
  }, [text])

  // Unmounting while focused (a route change; Firefox fires no blur when a
  // focused element is removed): save the pending typing instead of dropping
  // it, and stop being the toolbar's target. Only into a block that is still
  // live — an editor also unmounts because its block was deleted (a pull) or
  // merged away, and saveBlock would bring that block back.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
      const v = valueRef.current
      if (v !== saved.current) {
        saved.current = v
        chain.current = chain.current.then(() => setBlockText(id, v)).catch((err) => console.error('save failed', err))
        trackSave(chain.current)
      }
      if (activeRef.current) releaseActive(activeRef.current)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [releaseActive],
  )

  const open = editing ? openLinkAt(value, caret) : null
  const query =
    open && open.start !== dismissed && (open.kind === 'link' || typed?.start === open.start) ? open.query : null
  // For a tag: this block's text without the tag being typed, so the list
  // never offers the half-typed tag itself (it may already be saved). A
  // control character stands where it was cut out: it neither starts a tag
  // after it ("foo #wor#bar" has no #bar) nor extends a word before it.
  let rest = value
  if (open?.kind === 'tag') {
    const plain = value[open.start - 1] === '#'
    const end = plain ? tagWordEnd(value, caret) : caret
    rest = `${value.slice(0, open.start - (plain ? 1 : 3))}\u0001${value.slice(end)}`
  }
  const found = useSuggestions(query, open?.kind ?? 'link', { blockId: id, rest })
  // The block's own tag, whole in the text before this typing began (say
  // "#errand" with a letter deleted and typed again), is an exact match: it
  // goes first, so Enter keeps it rather than taking a longer "#errands".
  const own =
    open?.kind === 'tag' && query !== null && typed !== null && tagKeys(typed.base).includes(titleKey(query))
  const items =
    own && !found.some((s) => !s.isNew && titleKey(s.title) === titleKey(query!))
      ? [{ title: normalizeTitle(query!), isNew: false }, ...found.filter((s) => titleKey(s.title) !== titleKey(query!))]
      : found
  const listOpen = query !== null && items.length > 0

  // accept: the text and caret that taking suggestion s would give.
  const accept = (s: Suggestion): { next: string; at: number } | null => {
    if (!open) return null
    const v = valueRef.current
    let from = open.start
    let to = caret
    let insert: string
    if (open.kind === 'tag' && v[open.start - 1] === '#') {
      // A plain #tag: a name that is not all tag-word characters (a space,
      // "C++", "Q&A") becomes #[[Name]].
      to = tagWordEnd(v, to)
      if (!bareTag(s.title)) {
        from = open.start - 1
        insert = `#[[${s.title}]]`
      } else insert = s.title
    } else {
      // Inside [[…]] (or #[[…]]): replace up to this link's closing ]], adding
      // it if missing. A ]] past a newline or past a later [[ belongs to
      // another link, so the link is treated as unclosed.
      const close = v.indexOf(']]', caret)
      const nl = v.indexOf('\n', caret)
      const reopen = v.indexOf('[[', caret)
      const ours = close !== -1 && (nl === -1 || close < nl) && (reopen === -1 || close < reopen)
      to = ours ? close + 2 : caret
      insert = `${s.title}]]`
    }
    return { next: v.slice(0, from) + insert + v.slice(to), at: from + insert.length }
  }

  // pick: take a suggestion and close the list, so the next Enter or Tab is an
  // outline command again.
  const pick = (s: Suggestion) => {
    const r = accept(s)
    if (!r || !open) return
    setDismissed(open.start)
    setTyped(null)
    setValue(r.next)
    wantCaret.current = r.at
    setSelected(0)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(r.next), SAVE_DEBOUNCE_MS)
  }

  const view = (
    <div
      tabIndex={0}
      aria-label={label}
      aria-description="Press Enter to edit"
      data-block-id={id}
      data-scope={scope}
      className={`block min-h-[2rem] w-full cursor-text whitespace-pre-wrap break-words py-1 leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-blue-300 ${className}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) return
        startEditing(offsetAt(e.currentTarget, e.clientX, e.clientY) ?? valueRef.current.length)
      }}
      onKeyDown={(e) => {
        // Keys on a link inside the view belong to the link (Enter follows it).
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          startEditing(valueRef.current.length)
        }
      }}
    >
      <BlockView text={value} />
    </div>
  )

  if (!editing) return view

  return (
    <div className="w-full">
      <textarea
        ref={ref}
        rows={1}
        aria-label={label}
        data-block-id={id}
        data-scope={scope}
        className={`block w-full resize-none overflow-hidden bg-transparent py-1 leading-relaxed outline-none placeholder:text-gray-400 ${className}`}
        placeholder={virtual ? 'Start writing…' : undefined}
        value={value}
        onFocus={() => {
          activeRef.current = { id, run: (cmd) => commandRef.current(cmd) }
          setActive(activeRef.current)
        }}
        onBlur={() => {
          wantCaret.current = null
          void flush(valueRef.current)
          setActive(null)
          activeRef.current = null
          setDismissed(null)
          setTyped(null)
          if (!virtual) setEditing(false)
        }}
        onSelect={(e) => {
          const at = e.currentTarget.selectionStart
          setCaret(at)
          // The caret leaving the tag being typed ends that typing: coming
          // back (Home/End, a tap) without a keystroke never reopens the list.
          const o = openLinkAt(e.currentTarget.value, at)
          if (o?.kind !== 'tag' || o.start !== typed?.start) setTyped(null)
        }}
        onChange={(e) => {
          wantCaret.current = null
          let v = e.target.value
          const at = e.target.selectionStart
          // [[ closes itself: [[|]].
          if (v.length === valueRef.current.length + 1 && v.slice(at - 2, at) === '[[' && v.slice(at, at + 2) !== ']]') {
            v = v.slice(0, at) + ']]' + v.slice(at)
            wantCaret.current = at
          }
          setValue(v)
          setCaret(at)
          setSelected(0)
          // A keystroke inside a tag opens (or keeps open) its list.
          const o = openLinkAt(v, at)
          const before = valueRef.current
          setTyped((t) => (o?.kind !== 'tag' ? null : t?.start === o.start ? t : { start: o.start, base: before }))
          // Editing the text reopens a list that a pick or Esc closed; moving
          // the caret alone does not.
          setDismissed(null)
          if (virtual && saved.current === '' && v !== '') {
            void flush(v) // the first keystroke creates the row
            return
          }
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => void flush(v), SAVE_DEBOUNCE_MS)
        }}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text/plain')
          if (!pasted.includes('\n') || virtual || !outlinePaste) return // native paste
          e.preventDefault()
          command({ type: 'paste', text: pasted })
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (listOpen) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const n = items.length
              setSelected((s) => (e.key === 'ArrowDown' ? (s + 1) % n : (s - 1 + n) % n))
              return
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
              const s = items[Math.min(selected, items.length - 1)]
              const r = accept(s)
              // A plain #tag already typed as this tag, ignoring case, is
              // left as typed: it is the same tag.
              const sameTag =
                open!.kind === 'tag' && valueRef.current[open!.start - 1] === '#' &&
                bareTag(s.title) && titleKey(s.title) === titleKey(open!.query)
              if (r && !sameTag && (r.next !== valueRef.current || r.at !== caret)) {
                e.preventDefault()
                pick(s)
                return
              }
              // Taking it would change nothing (the tag is already typed in
              // full, in any case): close the list and let the key split or
              // indent.
              setDismissed(open!.start)
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setDismissed(open!.start)
              return
            }
          }
          wantCaret.current = null
          const el = e.currentTarget
          const start = el.selectionStart
          const collapsedSel = start === el.selectionEnd
          const mod = e.ctrlKey || e.metaKey
          const lineStart = el.value.lastIndexOf('\n', start - 1) + 1
          let cmd: Command | null = null
          if (mod && !e.altKey && e.key.toLowerCase() === 'z') cmd = { type: e.shiftKey ? 'redo' : 'undo' }
          else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'y') cmd = { type: 'redo' }
          else if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey) {
            // Enter never inserts a newline (Shift+Enter does). In an empty
            // placeholder it does nothing at all.
            if (virtual && el.value === '') {
              e.preventDefault()
              return
            }
            cmd = { type: 'split' }
          }
          else if (e.key === 'Tab' && !mod && !e.altKey) cmd = { type: e.shiftKey ? 'outdent' : 'indent' }
          else if (e.key === 'Backspace' && collapsedSel && start === 0 && !virtual) cmd = { type: 'mergeUp' }
          else if (e.key === 'Delete' && collapsedSel && start === el.value.length && !virtual) cmd = { type: 'mergeDown' }
          else if (e.altKey && e.shiftKey && e.key === 'ArrowUp') cmd = { type: 'moveUp' }
          else if (e.altKey && e.shiftKey && e.key === 'ArrowDown') cmd = { type: 'moveDown' }
          else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'ArrowUp') cmd = { type: 'collapse' }
          else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'ArrowDown') cmd = { type: 'expand' }
          else if (e.key === 'ArrowUp' && !mod && !e.altKey && !e.shiftKey && collapsedSel && lineStart === 0 && onFirstVisualLine(el, start))
            cmd = { type: 'up', column: start }
          else if (
            e.key === 'ArrowDown' && !mod && !e.altKey && !e.shiftKey && collapsedSel &&
            el.value.indexOf('\n', start) === -1 && onLastVisualLine(el, start)
          )
            cmd = { type: 'down', column: start - lineStart }
          if (!cmd) return
          e.preventDefault()
          command(cmd)
        }}
      />
      {listOpen && <LinkSuggest items={items} kind={open!.kind} selected={Math.min(selected, items.length - 1)} onPick={pick} />}
    </div>
  )
}

// offsetAt: the text offset under a tap, so the caret lands where the user
// tapped. The view shows the stored text exactly (brackets included), so the
// length of the text before the hit point is the offset. Null where the
// browser has no hit-testing API (or outside the text): the caller uses the end.
function offsetAt(root: HTMLElement, x: number, y: number): number | null {
  type CaretPos = { offsetNode: Node; offset: number }
  const d = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => CaretPos | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  let node: Node | null = null
  let offset = 0
  if (typeof d.caretPositionFromPoint === 'function') {
    const p = d.caretPositionFromPoint(x, y)
    if (p) ({ offsetNode: node, offset } = p)
  } else if (typeof d.caretRangeFromPoint === 'function') {
    const r = d.caretRangeFromPoint(x, y)
    if (r) ({ startContainer: node, startOffset: offset } = r)
  }
  if (!node || !root.contains(node)) return null
  const range = document.createRange()
  range.setStart(root, 0)
  range.setEnd(node, offset)
  // The empty view shows a zero-width space that is not part of the text.
  return range.toString().replace(/\u200b/g, '').length
}

// --- visual lines -------------------------------------------------------
//
// A paragraph that wraps is one logical line but several visual ones; ↑/↓
// should move within it and leave the block only from its first or last
// visual line. A hidden mirror with the textarea's box and text styles
// measures where the caret's line sits. Without layout (as in jsdom) every
// position measures 0, so the rule falls back to the newline-only check.

const MIRRORED = [
  'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
  'textTransform', 'wordSpacing', 'tabSize',
] as const

function caretTop(el: HTMLTextAreaElement, pos: number): number {
  const mirror = document.createElement('div')
  const cs = window.getComputedStyle(el)
  for (const k of MIRRORED) mirror.style[k] = cs[k]
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'break-word'
  mirror.style.top = '0'
  mirror.style.left = '-9999px'
  mirror.textContent = el.value.slice(0, pos)
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  const top = marker.offsetTop
  document.body.removeChild(mirror)
  return top
}

function onFirstVisualLine(el: HTMLTextAreaElement, pos: number): boolean {
  return caretTop(el, pos) <= caretTop(el, 0)
}

function onLastVisualLine(el: HTMLTextAreaElement, pos: number): boolean {
  return caretTop(el, pos) >= caretTop(el, el.value.length)
}
