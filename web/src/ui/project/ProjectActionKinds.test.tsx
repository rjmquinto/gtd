// M7 §8.6 — project detail: the row `⋯` menu, the Waiting-for panel, the id-based
// keyboard focus, the four groups, and the someday-aware complete-all.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { seedItem, seedProject, settle } from '../../test/seed'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
})

function key(k: string) {
  fireEvent.keyDown(document.body, { key: k, bubbles: true, cancelable: true })
}

async function outboxIds(): Promise<string[]> {
  return (await db.outbox.toArray()).map((e) => e.id).sort()
}

// focused — waits until the named row's <li> is the focus ring's current
// row. The keyboard describe block below fires keys right after the seeded
// rows first appear; ProjectDetail's `actions` and `leadingNextActionId` are
// two INDEPENDENT live queries, so there is a real window, right after the
// first render, where the keydown listener's closure still holds an empty or
// partial `ordered` even though every row is already on screen (a human
// cannot press a key before the effect that installs the listener has run —
// this is test-only). Waiting for aria-current after every j/k, and for a
// re-grouped row to reach its new group, gives that effect real time to
// settle before the next synthetic key fires.
async function focused(title: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByText(title).closest('li')).toHaveAttribute('aria-current', 'true'),
  )
}

// --- the row menu ---------------------------------------------------------

describe('ProjectActionKinds — the row menu', () => {
  it('rowMenuOpensFromTheEllipsisAndListsTheVerbs', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'R', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for other' }))
    const menu = screen.getByRole('group', { name: 'Action menu for other' })
    for (const label of [
      'Move up',
      'Move down',
      'Make it the next action',
      'Waiting for…',
      'Someday',
      'Dates: defer, when…',
      'Delete',
    ]) {
      expect(within(menu).getByRole('button', { name: label })).toBeInTheDocument()
    }
    await settle()
  })

  it('rowMenuHidesMoveOnANonNextActionRow', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'W', title: 'blocked', status: 'waiting_for', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByText('blocked')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for blocked' }))
    const menu = screen.getByRole('group', { name: 'Action menu for blocked' })
    expect(within(menu).queryByRole('button', { name: 'Move up' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Move down' })).toBeNull()
    for (const label of [
      'Make it the next action',
      'Waiting for…',
      'Someday',
      'Dates: defer, when…',
      'Delete',
    ]) {
      expect(within(menu).getByRole('button', { name: label })).toBeInTheDocument()
    }
    await settle()
  })

  it('rowMenuOnADoneRowOffersOnlyReopenAndDelete', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({
      id: 'D',
      title: 'finished',
      status: 'done',
      project_id: 'P',
      sort_key: 2,
      completed_at: '000000000009-0000-00000000000000AA',
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))

    await userEvent.click(screen.getByRole('button', { name: 'Actions for finished' }))
    const menu = screen.getByRole('group', { name: 'Action menu for finished' })
    expect(within(menu).getByRole('button', { name: 'Reopen as next action' })).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Waiting for…' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Someday' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Dates: defer, when…' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Move up' })).toBeNull()
    await settle()
  })

  it('onlyOnePanelIsOpenAtATime', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'A', title: 'row a', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'B', title: 'row b', status: 'next_action', project_id: 'P', sort_key: 3 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row a' }))
    expect(screen.getByRole('group', { name: 'Action menu for row a' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row b' }))
    expect(screen.queryByRole('group', { name: 'Action menu for row a' })).toBeNull()
    expect(screen.getAllByRole('group', { name: /^Action menu for/ })).toHaveLength(1)
    await settle()
  })

  it('waitingPanelCancelReturnsToTheMenuWithNoWrite', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    await screen.findByLabelText('Waiting for who')

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('group', { name: 'Action menu for row x' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Waiting for who')).toBeNull()
    expect((await db.items.get('X'))!.status).toBe('next_action')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('rowMenuMoveAndSomedayButtonsAreWired', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'A', title: 'row a', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'B', title: 'row b', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'C', title: 'row c', status: 'next_action', project_id: 'P', sort_key: 3 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const sk = async (id: 'B' | 'C') => (await db.items.get(id))!.sort_key

    // Move down: B drops below C
    await userEvent.click(screen.getByRole('button', { name: 'Actions for row b' }))
    await userEvent.click(screen.getByRole('button', { name: 'Move down' }))
    await waitFor(async () => expect(await sk('B')).toBeGreaterThan(await sk('C')))

    // Move up: B climbs back above C
    await userEvent.click(screen.getByRole('button', { name: 'Move up' }))
    await waitFor(async () => expect(await sk('B')).toBeLessThan(await sk('C')))

    // Someday: C leaves the ordered list
    await userEvent.click(screen.getByRole('button', { name: 'Actions for row c' }))
    await userEvent.click(screen.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('C'))!.status).toBe('someday'))
    await settle()
  })
})

// --- the Waiting-for panel ----------------------------------------------

describe('ProjectActionKinds — the Waiting-for panel', () => {
  async function openWaiting(title: string) {
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    return screen.findByLabelText('Waiting for who')
  }

  it('waitingPanelWritesStatusAndWho', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'email quote', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const input = await openWaiting('email quote')
    await userEvent.type(input, 'Alex')
    fireEvent.submit(input.closest('form')!)

    await waitFor(async () =>
      expect((await db.items.get('X'))!.status).toBe('waiting_for'),
    )
    expect((await db.items.get('X'))!.delegated_to).toBe('Alex')
    const titleSpan = await screen.findByTitle('email quote')
    const titleLine = titleSpan.parentElement!.parentElement as HTMLElement
    // The title text itself does not change on this write, so findByTitle
    // above can resolve on a render from BEFORE the who chip lands (the DB
    // write and the live-query-driven re-render are independent async
    // sources) — wait for the chip to actually be there.
    await waitFor(() => expect(titleLine.children).toHaveLength(2))
    const whoChip = titleLine.lastElementChild as HTMLElement
    expect(within(whoChip).getByText('Alex')).toBeInTheDocument()
    expect(whoChip.textContent).toBe('Waiting for Alex')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  it('waitingPanelPrefillsTheExistingDelegate', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({
      id: 'X',
      title: 'chase invoice',
      status: 'waiting_for',
      project_id: 'P',
      sort_key: 2,
      delegated_to: 'Alex',
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByText('chase invoice')

    const input = await openWaiting('chase invoice')
    expect((input as HTMLInputElement).value).toBe('Alex')
    await settle()
  })

  it('waitingPanelAcceptsAnEmptyWho', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'await parts', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const input = await openWaiting('await parts')
    expect((input as HTMLInputElement).value).toBe('')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('X'))!.status).toBe('waiting_for'),
    )
    expect((await db.items.get('X'))!.delegated_to).toBe('')
    const badge = await screen.findByText('waiting')
    expect(badge.textContent).toBe('waiting')
    await settle()
  })

  it('waitingPanelTrimsWhitespaceOnlyInput', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'await parts', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const input = await openWaiting('await parts')
    await userEvent.type(input, '   ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('X'))!.status).toBe('waiting_for'),
    )
    expect((await db.items.get('X'))!.delegated_to).toBe('')
    expect(await db.outbox.where('[kind+id]').equals(['item', 'X']).count()).toBe(1)
    await settle()
  })

  it('waitingPanelShowsTheErrorAndStaysOpenOnAnOverlongWho', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'await parts', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const input = await openWaiting('await parts')
    fireEvent.change(input, { target: { value: 'z'.repeat(201) } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText(/must be at most 200 characters/)
    expect(screen.getByLabelText('Waiting for who')).toBeInTheDocument()
    expect((await db.items.get('X'))!.status).toBe('next_action')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })
})

// --- keyboard ----------------------------------------------------------

describe('ProjectActionKinds — keyboard', () => {
  it('keyboardWOpensTheWaitingPanelForTheFocusedRow', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'A', title: 'row a', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'B', title: 'row b', status: 'next_action', project_id: 'P', sort_key: 3 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('row b') // every seeded row is on screen

    key('j') // focus row 2 (index 1 = A)
    await focused('row a')
    key('w')

    const input = await screen.findByLabelText('Waiting for who')
    expect(within(screen.getByText('row a').closest('li')!).getByLabelText('Waiting for who')).toBe(
      input,
    )
    expect(input).toHaveFocus()
    await settle()
  })

  it('keyboardSParksTheFocusedRow', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'the lead', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('the lead') // the (only) seeded row is on screen

    key('s')

    await waitFor(async () => expect((await db.items.get('L'))!.status).toBe('someday'))
    expect(await outboxIds()).toEqual(['L'])
    const someday = await screen.findByText('Someday')
    expect(someday.tagName).toBe('SUMMARY')
    const details = someday.closest('details')!
    expect(details).not.toHaveAttribute('open') // collapsed, §4.3
    expect(within(details).getByText('the lead')).toBeInTheDocument()
    await settle()
  })

  it('keyboardSOnASomedayRowWritesNothing', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'S', title: 'parked row', status: 'someday', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('parked row') // every seeded row is on screen
    const sBefore = await db.items.get('S')

    key('j') // focus the someday row (ordered = [L, S])
    await focused('parked row')
    key('s')
    await settle()

    expect(await db.items.get('S')).toEqual(sBefore) // the s-guard held
    expect(await db.outbox.count()).toBe(0)
  })

  it('keyboardVerbsDoNothingWhileTypingInTheWhoField', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText<HTMLInputElement>('Waiting for who')
    await userEvent.type(input, 'sw#')

    expect(input.value).toBe('sw#')
    expect((await db.items.get('X'))!.status).toBe('next_action')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('enterUnwaitsTheFocusedRowAndMakesItTheLeader', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'X', title: 'the lead', status: 'next_action', project_id: 'P', sort_key: 5 })
    await seedItem({
      id: 'Y',
      title: 'was blocked',
      status: 'waiting_for',
      project_id: 'P',
      sort_key: 9, // starts ABOVE X's 5 — the promote must pull it below
      delegated_to: 'Bo',
    })
    const xBefore = await db.items.get('X')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('was blocked') // every seeded row is on screen

    key('j') // focus Y (index 1, the waiting row)
    await focused('was blocked')
    key('Enter')

    await waitFor(async () => {
      const slot = screen.getByLabelText('Current next action')
      expect(within(slot).getByText('was blocked')).toBeInTheDocument()
    })
    const y = await db.items.get('Y')
    expect(y!.status).toBe('next_action')
    expect(y!.sort_key).toBe(4) // min(peers = [X@5]) - 1
    expect(y!.sort_key).toBeLessThan(5)
    expect(y!.delegated_to).toBe('Bo')
    expect((await db.items.get('X'))!.updated_at).toBe(xBefore!.updated_at)
    await settle()
  })

  it('focusFollowsTheRowAcrossAStatusChange', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'A', title: 'row a', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'B', title: 'row b', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'C', title: 'row c', status: 'next_action', project_id: 'P', sort_key: 3 })
    const aBefore = await db.items.get('A')
    const cBefore = await db.items.get('C')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('row c') // every seeded row is on screen

    key('j') // focus B
    await focused('row b')
    key('s') // B -> someday; the list re-groups under the cursor
    await waitFor(async () => expect((await db.items.get('B'))!.status).toBe('someday'))
    // B reached its new group (the collapsed Someday <details>) before #.
    await waitFor(() => expect(screen.getByText('row b').closest('details')).toBeInTheDocument())
    key('#') // delete the STILL-focused row — B, not C

    await waitFor(async () => expect((await db.items.get('B'))!.deleted_at).not.toBeNull())
    expect((await db.items.get('A'))!.live).toBe(1)
    expect((await db.items.get('C'))!.live).toBe(1)
    expect((await db.items.get('A'))!.updated_at).toBe(aBefore!.updated_at)
    expect((await db.items.get('C'))!.updated_at).toBe(cBefore!.updated_at)
    await settle()
  })

  it('focusFallsBackWhenTheFocusedRowLeavesTheList', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'A', title: 'row a', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'B', title: 'row b', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'C', title: 'row c', status: 'next_action', project_id: 'P', sort_key: 3 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('row c') // every seeded row is on screen

    key('j')
    await focused('row b')
    key('j') // focus C (the last row)
    await focused('row c')
    key(' ') // complete it

    await waitFor(async () => expect((await db.items.get('C'))!.status).toBe('done'))
    expect(await outboxIds()).toEqual(['C'])
    await waitFor(() =>
      expect(screen.getByText('row b').closest('li')).toHaveAttribute('aria-current', 'true'),
    )
    await settle()
  })
})

// --- leader / stalled --------------------------------------------------

describe('ProjectActionKinds — leader and stalled', () => {
  async function delegate(title: string, who = '') {
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    if (who) await userEvent.type(input, who)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  }

  it('delegatingTheLeaderStallsTheProjectWithOneWrite', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'only action', status: 'next_action', project_id: 'P', sort_key: 1 })
    const pBefore = await db.projects.get('P')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await delegate('only action')

    await screen.findByText('STALLED — no next action')
    await waitFor(() =>
      expect(screen.getByLabelText('Add the next action')).toHaveFocus(),
    )
    expect(await outboxIds()).toEqual(['X'])
    expect(await db.projects.get('P')).toEqual(pBefore)
    await settle()
  })

  it('delegatingTheLeaderRederivesTheSlotToTheNextAction', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'do X', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'Y', title: 'do Y', status: 'next_action', project_id: 'P', sort_key: 2 })
    const yBefore = await db.items.get('Y')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await delegate('do X')

    await waitFor(() => {
      const slot = screen.getByLabelText('Current next action')
      expect(within(slot).getByText('do Y')).toBeInTheDocument()
    })
    expect((await db.items.get('Y'))!.updated_at).toBe(yBefore!.updated_at)
    expect(screen.queryByText('STALLED — no next action')).toBeNull()
    await settle()
  })

  it('stalledCopyNamesTheWaitingCount', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'w1', title: 'ask alex', status: 'waiting_for', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'w2', title: 'ask bo', status: 'waiting_for', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)

    await screen.findByText('STALLED — no next action')
    await screen.findByText('2 waiting on someone else')
    await settle()
  })

  it('enterReopensADoneAction', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({
      id: 'D',
      title: 'was done',
      status: 'done',
      project_id: 'P',
      sort_key: 2,
      completed_at: '000000000009-0000-00000000000000AA',
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))

    await userEvent.click(screen.getByRole('button', { name: 'Actions for was done' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reopen as next action' }))

    await waitFor(async () => expect((await db.items.get('D'))!.status).toBe('next_action'))
    expect((await db.items.get('D'))!.completed_at).toBeNull()
    await waitFor(() => expect(screen.queryByText('1 completed')).toBeNull())
    await settle()
  })

  it('deferredLeaderStaysInTheNextActionSlot', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'book flights',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
      defer_date: '2099-04-01',
    })

    render(<ProjectDetail projectId="P" />)
    const slot = await screen.findByLabelText('Current next action')
    expect(within(slot).getByText('book flights')).toBeInTheDocument()
    expect(within(slot).getByText('From Wed 1 Apr')).toBeInTheDocument()
    expect(screen.queryByText('STALLED — no next action')).toBeNull()
    expect(screen.queryByText(/Scheduled/)).toBeNull()
    await settle()
  })
})

// --- groups, dates editor, complete-all, fetch, add ---------------------

describe('ProjectActionKinds — groups and the rest', () => {
  it('groupsRenderInOrderAndOmitEmptyOnes', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'N', title: 'next two', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'W', title: 'blocked', status: 'waiting_for', project_id: 'P', sort_key: 3 })
    await seedItem({ id: 'S', title: 'parked', status: 'someday', project_id: 'P', sort_key: 4 })
    await seedItem({
      id: 'D',
      title: 'done one',
      status: 'done',
      project_id: 'P',
      sort_key: 5,
      completed_at: '000000000009-0000-00000000000000AA',
    })

    const { unmount } = render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const headers = () =>
      Array.from(document.querySelectorAll('h2, summary'))
        .map((el) => el.textContent)
        .filter((t) =>
          ['Next action', 'Other actions', 'Waiting for', 'Someday', '1 completed'].includes(
            t ?? '',
          ),
        )
    expect(headers()).toEqual([
      'Next action',
      'Other actions',
      'Waiting for',
      'Someday',
      '1 completed',
    ])
    await settle()
    unmount()

    await db.items.where('id').equals('W').modify({ status: 'next_action' })
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    expect(screen.queryByText('Waiting for')).toBeNull()
    await settle()
  })

  it('datesEditorIsReachableFromTheRowMenu', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'X', title: 'set a date', status: 'next_action', project_id: 'P', sort_key: 2 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for set a date' }))
    await userEvent.click(screen.getByRole('button', { name: 'Dates: defer, when…' }))
    const defer = await screen.findByLabelText('Defer until')
    fireEvent.change(defer, { target: { value: '2099-05-01' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () =>
      expect((await db.items.get('X'))!.defer_date).toBe('2099-05-01'),
    )
    await screen.findByText('From Fri 1 May')
    // returning lands back on the menu, not on nothing
    expect(screen.getByRole('group', { name: 'Action menu for set a date' })).toBeInTheDocument()
    await settle()
  })

  it('completeAllSkipsSomedayRows', async () => {
    await seedProject({ id: 'P', status: 'active' })
    await seedItem({ id: 'n', title: 'do it', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'w', title: 'wait on it', status: 'waiting_for', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 's', title: 'maybe later', status: 'someday', project_id: 'P', sort_key: 3 })
    const sBefore = await db.items.get('s')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.selectOptions(screen.getByLabelText('Project status'), 'done')

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Left as someday/)).toBeInTheDocument()
    expect(within(dialog).getByText('maybe later')).toBeInTheDocument()
    expect(within(dialog).getByText(/Will be completed/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Complete all' }))

    await waitFor(async () => expect((await db.projects.get('P'))!.status).toBe('done'))
    expect((await db.items.get('n'))!.status).toBe('done')
    expect((await db.items.get('n'))!.completed_at).not.toBeNull()
    expect((await db.items.get('w'))!.status).toBe('done')
    expect((await db.items.get('w'))!.completed_at).not.toBeNull()
    expect(await db.items.get('s')).toEqual(sBefore)
    await settle()
  })

  it('projectViewIssuesZeroFetches', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'Y', title: 'row y', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'Z', title: 'row z', status: 'next_action', project_id: 'P', sort_key: 3 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    // delegate X via the menu + panel
    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('X'))!.status).toBe('waiting_for'))
    await waitFor(() => {
      const slot = screen.getByLabelText('Current next action')
      expect(within(slot).getByText('row y')).toBeInTheDocument()
    })

    // focus Y, then park / promote / delete it — all keyboard
    fireEvent.mouseEnter(screen.getByText('row y').closest('li')!)
    await focused('row y')
    key('s')
    await waitFor(async () => expect((await db.items.get('Y'))!.status).toBe('someday'))
    key('Enter')
    await waitFor(async () => expect((await db.items.get('Y'))!.status).toBe('next_action'))
    // "row y" stays on screen throughout (only its group/status changes), so
    // its text alone is not a status-change signal — re-focus and wait
    // before the next key.
    fireEvent.mouseEnter(screen.getByText('row y').closest('li')!)
    await focused('row y')
    key('#')
    await waitFor(async () => expect((await db.items.get('Y'))!.deleted_at).not.toBeNull())

    expect(fetchMock).not.toHaveBeenCalled()
    await settle()
  })

  it('addActionStillCreatesANextAction', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 4 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const input = screen.getByLabelText('Add action')
    const form = input.closest('form')!
    expect(within(form).queryByRole('combobox')).toBeNull()

    await userEvent.type(input, 'brand new action')
    fireEvent.submit(form)

    await screen.findByText('brand new action')
    const rows = await db.items.where('[live+project_id]').equals([1, 'P']).toArray()
    const created = rows.find((r) => r.title === 'brand new action')!
    expect(created.status).toBe('next_action')
    expect(created.project_id).toBe('P')
    expect(created.sort_key).toBe(5)
    await settle()
  })
})
