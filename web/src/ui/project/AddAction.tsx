import { useState } from 'react'
import { addProjectAction } from '../../db/mutate'
import { isBlank } from '../../domain/validate'

interface AddActionProps {
  projectId: string
  autoFocus?: boolean
  label?: string
  inputRef?: React.RefObject<HTMLInputElement>
}

// AddAction is the "add the next action" input — focused automatically when the
// project is stalled.
export function AddAction({ projectId, autoFocus, label, inputRef }: AddActionProps) {
  const [title, setTitle] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (isBlank(title)) return
    setTitle('')
    await addProjectAction(projectId, title)
  }

  return (
    <form className="flex gap-2" onSubmit={submit}>
      <input
        ref={inputRef}
        aria-label={label ?? 'Add action'}
        className="flex-1 rounded border px-2 py-1 text-base"
        placeholder={label ?? 'Add an action…'}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        autoFocus={autoFocus}
      />
      <button type="submit" className="rounded border px-3 py-1 text-sm">
        Add
      </button>
    </form>
  )
}
