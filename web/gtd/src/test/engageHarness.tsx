// The Engage list and the task editor (M18) as App routes them, without the
// rest of App's chrome (SyncStatus, Login, the tab bar). Tests that open the
// editor render through here: tapping a row navigates, and the harness swaps
// the screen exactly as App's `Screen` does.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'
import userEvent from '@testing-library/user-event'
import { EngageScreens } from './EngageScreens'
import { navigate } from '../nav'
import { engageSearch, type EngageFilters, type EngageList } from '../routes'


// renderEngage renders the harness on /engage with `filters`.
export function renderEngage(filters: EngageFilters) {
  return renderEngageAt('/engage' + engageSearch(filters))
}

// renderEngageAt renders the harness on any URL — a cold deep link to the
// editor included (no history state, as after a reload).
export function renderEngageAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<EngageScreens />)
}

// editorClosed waits until a save or discard has actually left the editor and
// the list is back. "The row is gone from the list" is NOT that signal: while
// the editor shows, no row is on screen at all.
export async function editorClosed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('group', { name: /^Editing / })).toBeNull())
  await screen.findByRole('heading', { name: 'Engage' })
}

// showList switches the visible Engage tab, as a filter-tab tap does. It first
// waits for any editor to close — navigating while one still holds unsaved
// changes would (correctly) be blocked by the leave guard.
export async function showList(filters: EngageFilters): Promise<void> {
  await editorClosed()
  act(() => navigate('/engage' + engageSearch(filters), { replace: true }))
}

// tabOf — the Engage tab a row is in: switch across all four tabs and report
// the first that shows `title` (M14 idiom 2), or null.
export async function tabOf(title: string): Promise<EngageList | null> {
  for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
    await showList({ list, contextIds: [], untagged: false })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    if (screen.queryByTitle(title)) return list
  }
  return null
}

// openEditor taps a row's title and resolves to queries scoped to the editor.
export async function openEditor(title: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Edit ${title}` }))
  return within(await screen.findByRole('group', { name: `Editing ${title}` }))
}

// saveEditor taps the check button.
export async function saveEditor(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
}
