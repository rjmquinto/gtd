// M8 §8.7 — project detail safe completion: the leading checkbox (Complete /
// Reopen) replacing the `done` micro-link, the screen-local UndoBar for
// completion and deletion, and the two-step "Delete project" confirm.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { pinItem } from '../../db/mutate'
import { pinnedNextId } from '../../db/queries'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  window.history.replaceState(null, '', '/projects/P')
})

function key(k: string) {
  fireEvent.keyDown(document.body, { key: k, bubbles: true, cancelable: true })
}

// focused — waits until the named row's <li> is the focus ring's current
// row. ProjectDetail's `actions` and `leadingNextActionId` are two
// INDEPENDENT live queries, so right after a fresh render there is a real
// window where the keydown listener's closure still holds an empty or
// partial `ordered` even though every row is already on screen (a human
// cannot press a key before the effect that installs the listener has run —
// this is test-only). Waiting for aria-current after every j/k gives that
// effect real time to settle before the next synthetic key fires.
async function focused(title: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByText(title).closest('li')).toHaveAttribute('aria-current', 'true'),
  )
}

const DONE_AT = '000000000009-0000-00000000000000AA'

describe('ProjectDetail — the completion checkbox', () => {
  it('projectRowUsesACheckboxNotADoneLink', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'the lead', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')

    const boxes = within(slot).getAllByRole('checkbox')
    expect(boxes).toHaveLength(1)
    expect(boxes[0]).toHaveAccessibleName('Complete the lead')
    expect(boxes[0]).not.toBeChecked()
    // the M7 `done` micro-link rendered the visible word "done" in the row — it
    // must be gone (the project-status <select> also has a "done" option, hence
    // the row scope)
    expect(within(slot).queryByText('done')).toBeNull()
    await settle()
  })

  it('projectRowTitleIsStillInert', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'the lead', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    const title = await screen.findByText('the lead')

    expect(title.tagName).toBe('SPAN')
    expect(screen.queryByRole('button', { name: 'the lead' })).toBeNull()
    await settle()
  })

  it('checkingTheProjectRowBoxCompletesIt', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'other action', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('checkbox', { name: 'Complete other action' }))

    await waitFor(async () => {
      const r = await db.items.get('X')
      expect(r!.status).toBe('done')
      expect(r!.completed_at).not.toBeNull()
    })
    await screen.findByText('1 completed')
    expect(await db.outbox.toArray()).toHaveLength(1)
    expect((await db.outbox.toArray())[0].id).toBe('X')
    await settle()
  })

  it('completedRowShowsACheckedReopenBox', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'D', title: 'finished', status: 'done', project_id: 'P', sort_key: 2, completed_at: DONE_AT })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))

    const box = screen.getByRole('checkbox', { name: 'Reopen finished' })
    expect(box).toBeChecked()
    await settle()
  })

  it('uncheckingAReopensTheRowAsTheLeader', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'D', title: 'finished', status: 'done', project_id: 'P', sort_key: 5, completed_at: DONE_AT })
    const lBefore = await db.items.get('L')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))

    await userEvent.click(screen.getByRole('checkbox', { name: 'Reopen finished' }))

    await waitFor(async () => {
      const r = await db.items.get('D')
      expect(r!.status).toBe('next_action')
      expect(r!.completed_at).toBeNull()
    })
    const d = await db.items.get('D')
    expect(d!.sort_key).toBeLessThan(1) // below every peer
    await waitFor(() => {
      const slot = screen.getByLabelText('Current next action')
      expect(within(slot).getByText('finished')).toBeInTheDocument()
    })
    expect((await db.items.get('L'))!.updated_at).toBe(lBefore!.updated_at)
    await settle()
  })

  it('projectRowMenuStillOffersReopen', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'D', title: 'finished', status: 'done', project_id: 'P', sort_key: 2, completed_at: DONE_AT })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))
    await userEvent.click(screen.getByRole('button', { name: 'Actions for finished' }))

    const menu = screen.getByRole('group', { name: 'Action menu for finished' })
    expect(within(menu).getByRole('button', { name: 'Reopen as next action' })).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Waiting for…' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Someday' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Dates: defer, due, repeat…' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Move up' })).toBeNull()
    await settle()
  })
})

describe('ProjectDetail — the UndoBar', () => {
  it('spaceCompletesAndRaisesTheUndoBar', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'second action', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('second action') // every seeded row is on screen

    key('j') // focus X (ordered = [L, X])
    await focused('second action')
    key(' ')

    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('done'))
    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Completed “second action”')

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('next_action'))
    await settle()
  })

  it('hashDeletesAndRaisesTheUndoBar', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'second action', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('second action') // every seeded row is on screen

    key('j')
    await focused('second action')
    key('#')

    await waitFor(async () => expect((await db.items.get('X'))!.deleted_at).not.toBeNull())
    expect(screen.queryByText('second action')).toBeNull() // gone from every group
    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Deleted “second action”')
    await settle()
  })

  it('undoRestoresADeletedActionAndItsLinks', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedContext('c1', '@home')
    await seedContext('c2', '@errands')
    await seedLink('l1', 'X', 'c1')
    await seedLink('l2', 'X', 'c2')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(async () => expect((await db.items.get('X'))!.deleted_at).not.toBeNull())

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('X'))!.live).toBe(1))
    const x = await db.items.get('X')
    expect(x!.status).toBe('next_action')
    expect(x!.sort_key).toBe(2) // original sort_key
    expect((await db.item_contexts.get('l1'))!.live).toBe(1)
    expect((await db.item_contexts.get('l2'))!.live).toBe(1)
    await screen.findByText('row x') // back in its group
    await settle()
  })

  it('undoOfADeleteLeavesOneOutboxEntryPerRow', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedContext('c1', '@home')
    await seedContext('c2', '@errands')
    await seedLink('l1', 'X', 'c1')
    await seedLink('l2', 'X', 'c2')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(async () => expect((await db.items.get('X'))!.deleted_at).not.toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('X'))!.live).toBe(1))

    const entries = await db.outbox.toArray()
    const keys = entries.map((e) => `${e.kind}|${e.id}`)
    expect(keys.sort()).toEqual(['item_context|l1', 'item_context|l2', 'item|X'])
    for (const e of entries) {
      const row =
        e.kind === 'item'
          ? await db.items.get(e.id)
          : await db.item_contexts.get(e.id)
      expect(e.updated_at).toBe(row!.updated_at)
    }
    await settle()
  })

  it('deletingTheLeaderAndUndoingRestoresTheSlot', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'do X', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'Y', title: 'do Y', status: 'next_action', project_id: 'P', sort_key: 2 })
    const yBefore = await db.items.get('Y')

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('do X')).toBeInTheDocument()
    await screen.findByText('do Y') // every seeded row is on screen

    key('#') // delete the focused leader X
    await waitFor(async () => expect((await db.items.get('X'))!.deleted_at).not.toBeNull())
    await waitFor(() => {
      const s = screen.getByLabelText('Current next action')
      expect(within(s).getByText('do Y')).toBeInTheDocument() // slot flips to Y
    })
    const xAfterDelete = (await db.items.get('X'))!.updated_at

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('X'))!.live).toBe(1))
    await waitFor(() => {
      const s = screen.getByLabelText('Current next action')
      expect(within(s).getByText('do X')).toBeInTheDocument() // slot back to X
    })
    expect((await db.items.get('X'))!.updated_at > xAfterDelete).toBe(true) // 2nd write
    expect(await db.items.get('Y')).toEqual(yBefore) // Y never written
    await settle()
  })

  it('completeAllRaisesNoUndoBar', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'n', title: 'do it', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'w', title: 'wait on it', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 's', title: 'maybe later', status: 'someday', project_id: 'P', sort_key: 3 })
    const sBefore = await db.items.get('s')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.selectOptions(screen.getByLabelText('Project status'), 'done')
    await userEvent.click(screen.getByRole('button', { name: 'Complete all' }))

    await waitFor(async () => expect((await db.projects.get('P'))!.status).toBe('done'))
    expect((await db.items.get('n'))!.status).toBe('done')
    expect((await db.items.get('w'))!.status).toBe('done')
    expect(await db.items.get('s')).toEqual(sBefore)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await settle()
  })
})

describe('ProjectDetail — Delete project confirm', () => {
  it('deleteProjectAsksFirst', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    const pBefore = await db.projects.get('P')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))

    const dialog = screen.getByRole('dialog', { name: 'Delete project' })
    // M24: the confirm says the actions go too.
    expect(dialog).toHaveTextContent('Delete this project and all of its actions? This can’t be undone.')
    expect(await db.projects.get('P')).toEqual(pBefore) // byte-identical, live
    expect(await db.outbox.count()).toBe(0)
    expect(window.location.pathname).toBe('/projects/P') // no navigation
    await settle()
  })

  it('deleteProjectCancelWritesNothing', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    const pBefore = await db.projects.get('P')
    const lBefore = await db.items.get('L')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete project' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Delete project' })).toBeNull()
    expect(await db.projects.get('P')).toEqual(pBefore)
    expect(await db.items.get('L')).toEqual(lBefore)
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('deleteProjectConfirmDeletesAndNavigates', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete project' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }))

    await waitFor(async () =>
      expect((await db.projects.get('P'))!.deleted_at).not.toBeNull(),
    )
    // M24: the action is deleted with its project, not detached.
    const l = (await db.items.get('L'))!
    expect(l.live).toBe(0)
    expect(l.project_id).toBe('P')
    expect(window.location.pathname).toBe('/projects')
    await settle()
  })

  it('projectViewIssuesZeroFetches', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('row x') // every seeded row is on screen

    // complete, undo
    key('j')
    await focused('row x')
    key(' ')
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('done'))
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('next_action'))
    // "row x" stays on screen throughout (only its status/checkbox changes),
    // so its text alone is not a status-change signal — wait for the
    // checkbox's aria-label to reflect the Undo before the next key.
    await screen.findByRole('checkbox', { name: 'Complete row x' })
    // delete, undo
    fireEvent.mouseEnter(screen.getByText('row x').closest('li')!)
    await focused('row x')
    key('#')
    await waitFor(async () => expect((await db.items.get('X'))!.deleted_at).not.toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('X'))!.live).toBe(1))
    // reopen a done row
    await screen.findByText('row x')
    fireEvent.mouseEnter(screen.getByText('row x').closest('li')!)
    await focused('row x')
    key(' ')
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('done'))
    await userEvent.click(await screen.findByText('1 completed'))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Reopen row x' }))
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('next_action'))

    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })
})

// M38: completing or deleting the pinned leader from project detail unpins it,
// and the UndoBar's Undo re-pins it.
describe('ProjectDetail — undo restores the Next pin', () => {
  it('undoingACompleteOrDeleteOfThePinnedLeaderRepinsIt', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'the lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await pinItem('L')

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    await userEvent.click(within(slot).getByRole('checkbox', { name: 'Complete the lead' }))
    await waitFor(async () => expect((await db.items.get('L'))!.status).toBe('done'))
    expect(await pinnedNextId()).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect(await pinnedNextId()).toBe('L'))
    // Wait for the row to be back in the leader slot, unchecked, before
    // opening its menu: a click on the Done group's copy of the row, which
    // is about to unmount, opens nothing.
    await waitFor(() =>
      expect(
        within(screen.getByLabelText('Current next action')).getByRole('checkbox', { name: 'Complete the lead' }),
      ).not.toBeChecked(),
    )
    await settle()
    await userEvent.click(
      within(screen.getByLabelText('Current next action')).getByRole('button', { name: 'Actions for the lead' }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(async () => expect((await db.items.get('L'))!.deleted_at).not.toBeNull())
    expect(await pinnedNextId()).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect(await pinnedNextId()).toBe('L'))
    await settle()
  })
})
