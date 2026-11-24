import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface BlockEditorProps {
  id: string
  // virtual: the placeholder of an empty day. Its id is already minted but no
  // row exists yet; the first keystroke saves at once (creating the rows), and
  // the same editor then simply carries on as that block.
  virtual?: boolean
  text: string
  label: string
  autoFocus: boolean
  onSave: (text: string) => void | Promise<void>
  onEnter: (text: string) => void | Promise<void>
  onBackspaceEmpty: () => void | Promise<void>
  onFocused: () => void
}

const SAVE_DEBOUNCE_MS = 300

// BlockEditor: one block. It is always a textarea — the plain-text editing
// surface Roam-style outliners use — sized to its content. Edits are saved 300
// ms after typing stops and again on blur. Enter (without Shift) saves and asks
// for a new block after this one; Backspace in an empty block deletes it.
//
// A pull that lands while the block is focused must not overwrite what is
// being typed; a remote change to a block that is NOT focused is shown.
export function BlockEditor({ id, virtual = false, text, label, autoFocus, onSave, onEnter, onBackspaceEmpty, onFocused }: BlockEditorProps) {
  const [value, setValue] = useState(text)
  const ref = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saved = useRef(text)
  // Saves run one after another, so a save can never overtake the one that
  // creates the block.
  const chain = useRef<Promise<unknown>>(Promise.resolve())

  const flush = (v: string): Promise<unknown> => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
    if (v !== saved.current) {
      saved.current = v
      chain.current = chain.current.then(() => onSave(v)).catch((err) => console.error('save failed', err))
    }
    return chain.current
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [value])

  useEffect(() => {
    if (!autoFocus || !ref.current) return
    const el = ref.current
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])

  useEffect(() => {
    if (ref.current && document.activeElement !== ref.current && text !== saved.current) {
      saved.current = text
      setValue(text)
    }
  }, [text])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={label}
      data-block-id={id}
      className="block w-full resize-none overflow-hidden bg-transparent py-1 leading-relaxed outline-none placeholder:text-gray-400"
      placeholder={virtual ? 'Start writing…' : undefined}
      value={value}
      onFocus={onFocused}
      onChange={(e) => {
        const v = e.target.value
        setValue(v)
        if (virtual && saved.current === '' && v !== '') {
          // The placeholder has no row yet: the first keystroke creates it.
          void flush(v)
          return
        }
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => flush(v), SAVE_DEBOUNCE_MS)
      }}
      onBlur={() => {
        void flush(value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          if (value === '' && virtual) return
          const v = value
          void flush(v).then(() => onEnter(v))
        } else if (e.key === 'Backspace' && value === '' && !virtual) {
          e.preventDefault()
          void chain.current.then(() => onBackspaceEmpty())
        }
      }}
    />
  )
}
