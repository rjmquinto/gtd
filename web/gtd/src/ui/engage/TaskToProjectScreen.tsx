// TaskToProjectScreen — an Engage task made a project (M21), at
// /engage/project/<id>. Opened from a row's `⋯` menu ("Make it a project…").
// It is Clarify's Project step for a task that is already organised: the
// shared NewProjectForm, seeded the way Clarify's `p` seeds it — the task's
// title becomes the title and the outcome, its note the description, and the
// first action is left blank for the user to write. The task's contexts,
// dates and who are not carried over. See docs/m21-task-to-project-design.md.
//
// Create is ONE createProject(draft, { sourceItemId }) — the project, its
// action and the source -> trash in one transaction, exactly as Clarify —
// then the entry is REPLACED with the new project's page. Back returns to the
// list it came from (editable.leaveEditor) and writes nothing. Leaving with a
// change from the seed — Back, Android back, the tab bar, a g-chord, a reload
// — asks first, through M18's leave guard and DiscardDialog. An untouched
// seed discards nothing, so it leaves without asking (`dirtyFrom="initial"`).

import { useCallback, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { ItemRow } from '../../db/schema'
import { liveItem } from '../../db/queries'
import { createProject, type ProjectDraft } from '../../db/mutate'
import type { EngageFilters } from '../../routes'
import { navigate, useLeaveGuard } from '../../nav'
import { useToday } from '../dates/useToday'
import { DiscardDialog } from '../item/DiscardDialog'
import { Gone } from '../item/ItemEditScreen'
import { isEditable, leaveEditor } from '../item/editable'
import { NewProjectForm } from '../project/NewProjectForm'

const TITLE = 'Make it a project'

interface TaskToProjectScreenProps {
  id: string
  filters: EngageFilters
}

export function TaskToProjectScreen({ id, filters }: TaskToProjectScreenProps) {
  const item = useLiveQuery(() => liveItem(id), [id])
  // Set just before our own Create writes: that write trashes the task, and
  // the liveQuery must not swap the form for "changed elsewhere" in the
  // moment before the navigation lands.
  const [creating, setCreating] = useState(false)
  if (item === undefined) return null
  if (!creating && !isEditable(item)) {
    return <Gone title={TITLE} onBack={() => leaveEditor(filters)} />
  }
  if (item === null) return null
  return (
    <Step key={id} item={item} filters={filters} onCreating={setCreating} />
  )
}

function Step({
  item,
  filters,
  onCreating,
}: {
  item: ItemRow
  filters: EngageFilters
  onCreating: (on: boolean) => void
}) {
  const today = useToday()
  // Seeded ONCE, at mount: a pull that lands while the form is open must not
  // clobber what the user is typing (the E9 precedent).
  const [initial] = useState<ProjectDraft>(() => ({
    title: item.title,
    outcome: item.title,
    note: item.note,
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
        leaveEditor(filters)
      })
    } else {
      leaveEditor(filters)
    }
  }

  async function create(d: ProjectDraft): Promise<void> {
    onCreating(true)
    let projectId: string
    try {
      ;({ projectId } = await createProject(d, { sourceItemId: item.id }))
    } catch (e) {
      // Nothing was written (createProject validates before it opens the
      // transaction); the form shows the error, and a real change elsewhere
      // may show again.
      onCreating(false)
      throw e
    }
    release()
    navigate('/projects/' + projectId, { replace: true })
  }

  return (
    <section className="space-y-4">
      <h1 className="text-lg font-semibold">{TITLE}</h1>
      <NewProjectForm
        initial={initial}
        today={today}
        autoFocus="action"
        dirtyFrom="initial"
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
