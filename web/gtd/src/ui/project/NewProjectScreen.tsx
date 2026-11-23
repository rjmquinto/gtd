// NewProjectScreen — the Projects tab's full-screen new-project form (M20),
// at /projects/new. It hosts NewProjectForm. Create writes the project and
// REPLACES this entry with the new project's page, so Back from there never
// returns to an empty form. Leaving with anything typed (the back button,
// Android's back gesture, the tab bar, a g-chord, a reload) asks first, using
// M18's leave guard and DiscardDialog. A title carried from the Projects tab
// counts as typed.

import { useCallback, useState } from 'react'
import { createProject, type ProjectDraft } from '../../db/mutate'
import { navigate, useLeaveGuard } from '../../nav'
import { useToday } from '../dates/useToday'
import { DiscardDialog } from '../item/DiscardDialog'
import { NewProjectForm } from './NewProjectForm'

// leaveForm returns to the Projects list: an entry the list pushed is popped,
// a cold deep link replaces itself (ItemEditScreen's leaveEditor rule).
function leaveForm(): void {
  const state = window.history.state as { fromList?: boolean } | null
  if (state?.fromList) window.history.back()
  else navigate('/projects', { replace: true })
}

export function NewProjectScreen({ title }: { title: string }) {
  const today = useToday()
  const [initial] = useState<ProjectDraft>(() => ({
    title,
    outcome: title,
    note: '',
    actions: [{ title: '', status: 'next_action' }],
  }))
  const [dirty, setDirty] = useState(false)
  const [confirm, setConfirm] = useState<(() => void) | null>(null)
  const release = useLeaveGuard(dirty, (proceed) => setConfirm(() => proceed))
  const onDirty = useCallback((d: boolean) => setDirty(d), [])

  function back(): void {
    if (dirty) {
      setConfirm(() => () => {
        release()
        leaveForm()
      })
    } else {
      leaveForm()
    }
  }

  async function create(d: ProjectDraft): Promise<void> {
    const { projectId } = await createProject(d)
    release()
    navigate('/projects/' + projectId, { replace: true })
  }

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">New project</h1>
      <NewProjectForm
        initial={initial}
        today={today}
        autoFocus={title === '' ? 'title' : 'action'}
        onCreate={create}
        onBack={back}
        onDirty={onDirty}
      />
      {confirm && (
        <DiscardDialog
          onKeep={() => setConfirm(null)}
          onDiscard={() => {
            const go = confirm
            setConfirm(null)
            go()
          }}
        />
      )}
    </section>
  )
}
