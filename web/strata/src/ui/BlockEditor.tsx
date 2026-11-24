import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEditing, type Command } from './editing'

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
  onSave: (text: string) => void | Promise<void>
  // onCommand runs a structural command; caret is where it was pressed.
  onCommand: (cmd: Command, caret: number) => void | Promise<void>
}

const SAVE_DEBOUNCE_MS = 300

// BlockEditor: one block's textarea. Typing saves 300 ms after a pause and on
// blur; every command first saves what is typed (saves run in order, so a
// command never acts on stale text), then runs. A stored change (a pull, or
// the command's own result) replaces the text unless there is unsaved typing.
//
//   Enter split · Shift+Enter newline · Tab / Shift+Tab indent / outdent
//   Backspace at start merge up · Delete at end merge down
//   ↑ on the first line / ↓ on the last line previous / next block
//   Alt+Shift+↑/↓ move · Ctrl+↑/↓ collapse / expand
//   Ctrl/Cmd+Z undo · Ctrl/Cmd+Shift+Z or Ctrl+Y redo · multi-line paste
export function BlockEditor({ id, virtual = false, text, label, className = '', scope, onSave, onCommand }: BlockEditorProps) {
  const { focus, setActive } = useEditing()
  const [value, setValue] = useState(text)
  const ref = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saved = useRef(text)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const valueRef = useRef(value)
  valueRef.current = value
  // The caret a focus request asked for. A command's own text change (a
  // merge, say) can land just after focus does; re-placing the caret after
  // that render keeps it where the command meant, until the user types.
  const wantCaret = useRef<number | null>(null)

  const flush = (v: string): Promise<unknown> => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    if (v !== saved.current) {
      saved.current = v
      chain.current = chain.current.then(() => onSave(v)).catch((err) => console.error('save failed', err))
    }
    return chain.current
  }

  const command = (cmd: Command) => {
    const el = ref.current
    const caret = el ? el.selectionStart : 0
    void flush(valueRef.current).then(() => onCommand(cmd, caret))
  }
  const commandRef = useRef(command)
  commandRef.current = command

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (wantCaret.current !== null && document.activeElement === el) {
      const at = Math.min(wantCaret.current, el.value.length)
      el.setSelectionRange(at, at)
    }
  }, [value])

  // A focus request for this block: focus it and place the caret.
  useEffect(() => {
    if (!focus || focus.id !== id || !ref.current) return
    const el = ref.current
    const at = Math.min(focus.caret, el.value.length)
    wantCaret.current = focus.caret === Infinity ? null : focus.caret
    el.focus()
    el.setSelectionRange(at, at)
  }, [focus, id])

  // Take a stored change (a pull, or a command such as split or undo) unless
  // there is unsaved typing in this editor: then what is being typed wins and
  // is saved over it, last-writer-wins.
  useEffect(() => {
    if (text !== saved.current && valueRef.current === saved.current) {
      saved.current = text
      setValue(text)
    }
  }, [text])

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={label}
      data-block-id={id}
      data-scope={scope}
      className={`block w-full resize-none overflow-hidden bg-transparent py-1 leading-relaxed outline-none placeholder:text-gray-400 ${className}`}
      placeholder={virtual ? 'Start writing…' : undefined}
      value={value}
      onFocus={() => setActive({ id, run: (cmd) => commandRef.current(cmd) })}
      onBlur={() => {
        wantCaret.current = null
        void flush(valueRef.current)
        setActive(null)
      }}
      onChange={(e) => {
        wantCaret.current = null
        const v = e.target.value
        setValue(v)
        if (virtual && saved.current === '' && v !== '') {
          void flush(v) // the first keystroke creates the row
          return
        }
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => void flush(v), SAVE_DEBOUNCE_MS)
      }}
      onPaste={(e) => {
        const pasted = e.clipboardData.getData('text/plain')
        if (!pasted.includes('\n') || virtual) return // native paste
        e.preventDefault()
        command({ type: 'paste', text: pasted })
      }}
      onKeyDown={(e) => {
        wantCaret.current = null
        if (e.nativeEvent.isComposing) return
        const el = e.currentTarget
        const start = el.selectionStart
        const collapsedSel = start === el.selectionEnd
        const mod = e.ctrlKey || e.metaKey
        const lineStart = el.value.lastIndexOf('\n', start - 1) + 1
        let cmd: Command | null = null
        if (mod && !e.altKey && e.key.toLowerCase() === 'z') cmd = { type: e.shiftKey ? 'redo' : 'undo' }
        else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'y') cmd = { type: 'redo' }
        else if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey) cmd = virtual && el.value === '' ? null : { type: 'split' }
        else if (e.key === 'Tab' && !mod && !e.altKey) cmd = { type: e.shiftKey ? 'outdent' : 'indent' }
        else if (e.key === 'Backspace' && collapsedSel && start === 0 && !virtual) cmd = { type: 'mergeUp' }
        else if (e.key === 'Delete' && collapsedSel && start === el.value.length && !virtual) cmd = { type: 'mergeDown' }
        else if (e.altKey && e.shiftKey && e.key === 'ArrowUp') cmd = { type: 'moveUp' }
        else if (e.altKey && e.shiftKey && e.key === 'ArrowDown') cmd = { type: 'moveDown' }
        else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'ArrowUp') cmd = { type: 'collapse' }
        else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'ArrowDown') cmd = { type: 'expand' }
        else if (e.key === 'ArrowUp' && !mod && !e.altKey && !e.shiftKey && collapsedSel && lineStart === 0)
          cmd = { type: 'up', column: start }
        else if (e.key === 'ArrowDown' && !mod && !e.altKey && !e.shiftKey && collapsedSel && el.value.indexOf('\n', start) === -1)
          cmd = { type: 'down', column: start - lineStart }
        if (!cmd) return
        e.preventDefault()
        command(cmd)
      }}
    />
  )
}
