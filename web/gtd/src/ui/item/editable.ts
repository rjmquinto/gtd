// editable — the plain helpers shared by the two full-screen Engage task
// screens: the task editor (M18, ItemEditScreen) and the make-it-a-project
// step (M21, TaskToProjectScreen). They live outside the component files so
// that react-refresh's only-export-components rule holds.

import type { ItemRow } from '../../db/schema'
import { engageSearch, type EngageFilters } from '../../routes'
import { navigate } from '../../nav'

export type EditableStatus = 'next_action' | 'waiting_for' | 'someday'

export const LISTS: [EditableStatus, string][] = [
  ['next_action', 'Next'],
  ['waiting_for', 'Waiting'],
  ['someday', 'Someday'],
]

// isEditable: the task is still on an Engage list. Anything else (done, trash,
// back in the inbox, gone) means it changed elsewhere since the screen opened.
export function isEditable(item: ItemRow | null): item is ItemRow & { status: EditableStatus } {
  return (
    item !== null &&
    (item.status === 'next_action' ||
      item.status === 'waiting_for' ||
      item.status === 'someday')
  )
}

// leaveEditor returns to the list the screen was opened from. An entry the list
// pushed is popped, so no second list entry stacks up behind it; a cold deep
// link has nothing to pop, so it replaces itself with the list instead.
export function leaveEditor(filters: EngageFilters): void {
  const state = window.history.state as { fromList?: boolean } | null
  if (state?.fromList) window.history.back()
  else navigate('/engage' + engageSearch(filters), { replace: true })
}
