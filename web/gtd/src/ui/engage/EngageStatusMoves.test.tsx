// M13 — moving a task to Someday, Next or Waiting from Engage's row menu
// (§3.4 the landing-tab matrix, T1-T18), the shared who panel (W1-W9) and the
// undo bar over a status move (N1-N8). Every case pins the clock at Mon
// 2026-06-15 (M12's idiom): T = 2026-06-16, Y = 2026-06-14.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import { editorClosed, openEditor, renderEngage, saveEditor } from '../../test/engageHarness'
import { db, type ItemRow } from '../../db/schema'
import { signIn } from '../../test/helpers'
import { seedItem, seedProject, settle, ts } from '../../test/seed'
import { leadingNextActionId } from '../../db/queries'
import type { EngageFilters, EngageList } from '../../routes'
import actionListSource from './ActionList.tsx?raw'
import actionRowSource from '../project/ActionRow.tsx?raw'

const TODAY = '2026-06-15' // Mon
const T = '2026-06-16' // Tue
const Y = '2026-06-14' // Sun
const F = '2026-07-15' // a month out

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  await signIn()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

function filters(list: EngageList): EngageFilters {
  return { list, contextIds: [], untagged: false }
}

async function openMenu(title: string) {
  const row = screen.getByRole('checkbox', { name: `Complete ${title}` }).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: `Actions for ${title}` }))
  return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
}

// tabOf finds which of the four Engage tabs currently lists `title` — the
// real UI, not a second predicate — by switching the SAME render's filters
// (idiom 2: assert the tab a row landed in, not merely that it left).
async function tabOf(view: ReturnType<typeof render>, title: string): Promise<EngageList | null> {
  for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
    view.rerender(<Engage filters={filters(list)} />)
    await settle()
    if (screen.queryByText(title)) return list
  }
  return null
}

describe('EngageStatusMoves — T1-T3 Someday from every tab', () => {
  // T1 — M14: this row carries an occurrence, so it starts in Scheduled
  // (not Next, as under M12).
  it('somedayFromScheduledLandsInSomedayAndKeepsItsDates', async () => {
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'next_action',
      defer_date: Y,
      occurrence_date: `${Y}T09:00`,
    })
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))
    await waitFor(() => expect(screen.queryByText('X')).toBeNull())

    expect(await tabOf(view, 'X')).toBe('someday')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText(/^On Sun 14 Jun, 9am$/)).toBeInTheDocument()

    const stored = await db.items.get('x')
    expect(stored!.defer_date).toBe(Y)
    expect(stored!.occurrence_date).toBe(`${Y}T09:00`)
  })

  // T2 — M14: a defer-only row starts in Next (greyed), never Scheduled.
  it('somedayFromAGreyedNextRowKeepsItsFutureDefer', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action', defer_date: T })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    expect(await tabOf(view, 'X')).toBe('someday')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    expect((await db.items.get('x'))!.defer_date).toBe(T)
  })

  it('somedayFromWaitingLandsInSomeday', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', delegated_to: 'Alex' })
    const view = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    expect(await tabOf(view, 'X')).toBe('someday')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).queryByText('Alex')).toBeNull()
    expect((await db.items.get('x'))!.delegated_to).toBe('Alex')
  })
})

describe('EngageStatusMoves — T4-T6 Make it a next action from Someday', () => {
  it('makeItANextActionFromSomedayLandsInNext', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'someday' })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('next')
  })

  // T5 — M14: a defer-only row lands in Next, greyed (never Scheduled).
  it('makeItANextActionFromSomedayWithAFutureDeferLandsInNextGreyed', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'someday', defer_date: T })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('next')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    expect(screen.getByTitle('X').className).toContain('text-gray-500')
  })

  // T6 — M14: any occurrence (past included) lands in Scheduled, at the top.
  it('makeItANextActionFromSomedayWithAPastOccurrenceLandsAtTheTopOfScheduled', async () => {
    await seedItem({ id: 'decoy', title: 'Decoy', status: 'next_action', occurrence_date: `${F}T00:00` })
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'someday',
      occurrence_date: `${Y}T09:00`,
      created_at: ts(2),
    })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    view.rerender(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')
    await screen.findByText('Decoy')
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('X')
    expect(rows[1]).toHaveTextContent('Decoy')
  })
})

describe('EngageStatusMoves — T7-T9 Make it a next action from Waiting', () => {
  it('makeItANextActionFromWaitingLandsInNext', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', delegated_to: 'Alex' })
    const view = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('next')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).queryByText('Alex')).toBeNull()
  })

  // T8 — M14: waiting always wins (R1), so a deferred waiting row starts in
  // Waiting, not Scheduled; making it a next action lands it in Next, greyed.
  it('makeItANextActionFromADeferredWaitingRowLandsInNextGreyed', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', defer_date: T })
    const view = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('next')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    expect(screen.getByTitle('X').className).toContain('text-gray-500')
  })

  it('makeItANextActionFromAWaitingRowWithAFutureOccurrenceLandsInScheduled', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', occurrence_date: `${T}T09:00` })
    const view = render(<Engage filters={filters('waiting')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('scheduled')
  })
})

describe('EngageStatusMoves — T10-T13 delegate from every tab', () => {
  it('delegateFromNextLandsInWaiting', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    expect(await tabOf(view, 'X')).toBe('waiting')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText('Sam').parentElement!.textContent).toBe('Waiting for Sam')
    expect((await db.items.get('x'))!.delegated_to).toBe('Sam')
  })

  it('delegateFromScheduledWithAFutureOccurrenceLandsInWaiting', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action', occurrence_date: `${T}T09:00` })
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    expect(await tabOf(view, 'X')).toBe('waiting')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText(/^On Tue 16 Jun, 9am$/)).toBeInTheDocument()
    expect(within(row).getByText('Sam')).toBeInTheDocument()
  })

  // T12 — M14: a defer-only next action starts in Next, greyed (never
  // Scheduled); delegating it lands it in Waiting like any other row.
  it('delegateFromAGreyedNextRowLandsInWaiting', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action', defer_date: T })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')
    expect(screen.getByTitle('X').className).toContain('text-gray-500')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    expect(await tabOf(view, 'X')).toBe('waiting')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText('From Tue 16 Jun')).toBeInTheDocument()
    expect(within(row).getByText('Sam')).toBeInTheDocument()
  })

  it('delegateFromSomedayLandsInWaiting', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'someday' })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    expect(await tabOf(view, 'X')).toBe('waiting')
  })
})

describe('EngageStatusMoves — T14 the project escape hatch', () => {
  it('unparkingANonLeaderProjectActionLeavesEngageEntirely', async () => {
    await seedProject({ id: 'P' })
    await seedItem({ id: 'L', title: 'L', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'U', title: 'U', status: 'someday', project_id: 'P', sort_key: 2 })
    const before = await db.items.get('L')

    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('U')

    const menu = await openMenu('U')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('U'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'U')).toBeNull()
    expect(await leadingNextActionId('P')).toBe('L')
    expect(await db.items.get('L')).toEqual(before)

    view.rerender(<Engage filters={filters('someday')} />)
    const undoBtn = await screen.findByRole('button', { name: 'Undo' })
    expect(undoBtn.closest('[role="status"]') ?? screen.getByRole('status')).toHaveTextContent(
      'Made “U” a next action',
    )
    await userEvent.click(undoBtn)
    await waitFor(async () => expect((await db.items.get('U'))!.status).toBe('someday'))
    await screen.findByText('U')
    expect(await leadingNextActionId('P')).toBe('L')
  })
})

describe('EngageStatusMoves — T15 a status move writes only status and completed_at', () => {
  it('aStatusMoveWritesOnlyStatusAndCompletedAt', async () => {
    await seedProject({ id: 'P' })
    const seed = await seedItem({
      id: 'x',
      title: 'X',
      note: 'a note',
      status: 'next_action',
      defer_date: T,
      occurrence_date: `${T}T09:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=TU',
      series_id: 'x',
      sort_key: 3,
      project_id: 'P',
      delegated_to: 'Alex',
    })

    const txSpy = vi.spyOn(db, 'transaction')
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))
    await settle()

    const stored = (await db.items.get('x'))!
    const keys = Object.keys(seed) as (keyof ItemRow)[]
    for (const k of keys) {
      if (k === 'status' || k === 'completed_at' || k === 'updated_at') continue
      expect(stored[k]).toEqual(seed[k])
    }
    expect(stored.status).toBe('someday')

    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    view.unmount()
  })
})

describe('EngageStatusMoves — T16-T17 park and a repeat', () => {
  it('parkAndUnparkIsALosslessRoundTripForARepeat', async () => {
    const seed = await seedItem({
      id: 'x',
      title: 'X',
      status: 'next_action',
      occurrence_date: '2026-06-22T09:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
    })
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    let menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    view.rerender(<Engage filters={filters('someday')} />)
    // Wait for the Someday list's own row (it carries the "someday" badge):
    // just after the rerender the Scheduled list's row for X can still be on
    // screen, and its menu has no "Make it a next action". On a slow single
    // core that window was long enough to open the stale menu.
    await waitFor(() => expect(within(screen.getByText('X').closest('li')!).getByText('someday')).toBeInTheDocument())
    menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await tabOf(view, 'X')).toBe('scheduled')
    const row = screen.getByText('X').closest('li')!
    expect(within(row).getByText(/^Mon 22 Jun, 9am$/)).toBeInTheDocument()
    expect(within(row).getByRole('img')).toBeInTheDocument()

    const stored = (await db.items.get('x'))!
    expect(stored.rrule).toBe(seed.rrule)
    expect(stored.occurrence_date).toBe(seed.occurrence_date)
    expect(stored.series_id).toBe(seed.series_id)
  })

  it('completingAParkedRepeatStillMintsTheNextInstance', async () => {
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      series_id: 'x',
    })
    // M14: a schedule repeat (FREQ=…) carries an occurrence, so it starts in
    // Scheduled, not Next.
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    view.rerender(<Engage filters={filters('someday')} />)
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete X' })
    await userEvent.click(checkbox)
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('done'))

    const seriesRows = await db.items.where('series_id').equals('x').toArray()
    const minted = seriesRows.find((r) => r.id !== 'x')
    expect(minted).toBeDefined()
    expect(minted!.status).toBe('next_action')
    expect(minted!.occurrence_date).toBe('2026-06-22T09:00')

    view.rerender(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')
  })
})

describe('EngageStatusMoves — T18 one transaction, zero fetches', () => {
  it('everyStatusMoveIsOneTransactionAndZeroFetches', async () => {
    await seedItem({ id: 'a', title: 'A', status: 'next_action', created_at: ts(1) })
    await seedItem({ id: 'b', title: 'B', status: 'someday', created_at: ts(2) })
    await seedItem({ id: 'c', title: 'C', status: 'next_action', created_at: ts(3) })

    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('A')

    const txSpy = vi.spyOn(db, 'transaction')

    const aMenu = await openMenu('A')
    await userEvent.click(aMenu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('someday'))
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'a']).count()).toBe(1)

    view.rerender(<Engage filters={filters('someday')} />)
    await screen.findByText('B')
    const bMenu = await openMenu('B')
    await userEvent.click(bMenu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('next_action'))
    expect(txSpy).toHaveBeenCalledTimes(2)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'b']).count()).toBe(1)

    view.rerender(<Engage filters={filters('next')} />)
    await screen.findByText('C')
    const cMenu = await openMenu('C')
    await userEvent.click(cMenu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('c'))!.status).toBe('waiting_for'))
    expect(txSpy).toHaveBeenCalledTimes(3)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'c']).count()).toBe(1)

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('EngageStatusMoves — W1-W9 the who panel on Engage', () => {
  it('theEngageWhoPanelOpensFromTheMenuAndPrefills', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'waiting_for', delegated_to: 'Alex' })
    render(<Engage filters={filters('waiting')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))

    const form = await screen.findByRole('form', { name: 'Waiting for' })
    const input = within(form).getByLabelText('Waiting for who')
    expect(input).toHaveValue('Alex')
    expect(input).toHaveFocus()
  })

  it('theEngageWhoPanelWritesStatusAndWhoInOneTransaction', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const txSpy = vi.spyOn(db, 'transaction')
    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))
    expect((await db.items.get('x'))!.delegated_to).toBe('Sam')
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('theEngageWhoPanelAcceptsAnEmptyWho', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))
    expect((await db.items.get('x'))!.delegated_to).toBe('')

    view.rerender(<Engage filters={filters('waiting')} />)
    // Same shape as delegateFromAGreyedNextRowLandsInWaiting: X
    // can still be on screen from the Next render, so findByText matches the
    // stale row. Wait for the status word, not the title.
    await waitFor(() =>
      expect(within(screen.getByText('X').closest('li')!).getByText('waiting')).toBeInTheDocument(),
    )
  })

  it('theEngageWhoPanelTrimsAWhitespaceOnlyWho', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, '   ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))
    expect((await db.items.get('x'))!.delegated_to).toBe('')
  })

  it('theEngageWhoPanelShowsAnAlertAndWritesNothingOnAnOverlongWho', async () => {
    const seed = await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    // Paste, not type: one key per character is seconds on a slow runner.
    await userEvent.click(input)
    await userEvent.paste('x'.repeat(201))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByLabelText('Waiting for who')).toHaveValue('x'.repeat(201))
    expect(await db.items.get('x')).toEqual(seed)
    expect(await db.outbox.count()).toBe(0)
  })

  it('theEngageWhoPanelCancelWritesNothingAndReturnsToTheMenu', async () => {
    const seed = await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('group', { name: 'Action menu for X' })).toBeInTheDocument()
    expect(await db.items.get('x')).toEqual(seed)
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageKeyVerbsDoNothingWhileTypingInTheWhoField', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText<HTMLInputElement>('Waiting for who')
    await userEvent.clear(input)
    await userEvent.type(input, 'jk1')

    expect(input).toHaveFocus()
    expect(input.value).toBe('jk1')
    expect((await db.items.get('x'))!.status).toBe('next_action')

    await userEvent.keyboard('{Enter}')
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))
    expect((await db.items.get('x'))!.delegated_to).toBe('jk1')
  })

  it('reDelegatingPrefillsTheKeptName', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    let menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    let input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Alex')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    view.rerender(<Engage filters={filters('waiting')} />)
    // Wait for the Waiting tab's own row (its who chip), not the Next list's
    // stale copy of X that can still be on screen right after the rerender.
    await screen.findByText('Alex')
    menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    await waitFor(() => expect(screen.queryByText('Alex')).toBeNull())

    view.rerender(<Engage filters={filters('next')} />)
    await screen.findByText('X')
    menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    input = await screen.findByLabelText('Waiting for who')
    expect(input).toHaveValue('Alex')
  })

  it('bothScreensUseOneWhoPanel', () => {
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

    for (const raw of [actionListSource, actionRowSource]) {
      const src = stripComments(raw)
      expect(src).toMatch(/import\s*\{\s*WhoPanel\s*\}\s*from\s*['"]\.\.\/item\/WhoPanel['"]/)
      expect(src).not.toMatch(/aria-label="Waiting for"/)
      expect(src).not.toMatch(/delegateItem\(/)
    }
  })
})

describe('EngageStatusMoves — N1-N8 undo', () => {
  it('somedayRaisesTheUndoBarAndUndoRestoresTheRow', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))
    expect((await db.items.get('x'))!.completed_at).toBeNull()

    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Moved “X” to Someday')
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    expect((await db.items.get('x'))!.completed_at).toBeNull()
    view.rerender(<Engage filters={filters('next')} />)
    await screen.findByText('X')
  })

  it('makeItANextActionRaisesTheUndoBarAndUndoRestoresSomeday', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'someday' })
    const view = render(<Engage filters={filters('someday')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Make it a next action' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Made “X” a next action')
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))
    view.rerender(<Engage filters={filters('someday')} />)
    await screen.findByText('X')
  })

  it('delegateRaisesTheUndoBarAndUndoRestoresTheStatusNotTheWho', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Waiting for…' }))
    const input = await screen.findByLabelText('Waiting for who')
    await userEvent.type(input, 'Sam')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('waiting_for'))

    const bar = await screen.findByRole('status')
    expect(bar).toHaveTextContent('Delegated “X”')
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    expect((await db.items.get('x'))!.delegated_to).toBe('Sam')
    view.rerender(<Engage filters={filters('next')} />)
    const row = await screen.findByText('X')
    expect(within(row.closest('li')!).queryByText('Sam')).toBeNull()
  })

  it('undoOfAStatusMoveIsAForwardWriteAtAHigherHlc', async () => {
    const seed = await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))
    const parked = (await db.items.get('x'))!

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    const restored = (await db.items.get('x'))!

    expect(restored.updated_at > parked.updated_at).toBe(true)
    expect(restored.updated_at > seed.updated_at).toBe(true)
    expect(await db.outbox.where('[kind+id]').equals(['item', 'x']).count()).toBe(1)
    const entry = await db.outbox.where('[kind+id]').equals(['item', 'x']).first()
    expect(entry!.updated_at).toBe(restored.updated_at)
  })

  it('undoOfAStatusMoveTombstonesNothing', async () => {
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'next_action',
      occurrence_date: `${T}T09:00`,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=TU',
      series_id: 'x',
    })
    const countBefore = await db.items.count()
    const view = render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    view.rerender(<Engage filters={filters('someday')} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))

    expect(await db.items.count()).toBe(countBefore)
    for (const row of await db.items.toArray()) expect(row.deleted_at).toBeNull()
    const open = (await db.items.where('series_id').equals('x').toArray()).filter(
      (r) => r.status !== 'done' && r.status !== 'trash',
    )
    expect(open).toHaveLength(1)
  })

  it('theUndoBarSurvivesTheTabChangeTheMoveCaused', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    const view = render(<Engage filters={filters('next')} />)
    await screen.findByText('X')

    const menu = await openMenu('X')
    await userEvent.click(menu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('someday'))

    view.rerender(<Engage filters={filters('someday')} />)
    const undoBtn = await screen.findByRole('button', { name: 'Undo' })
    await userEvent.click(undoBtn)

    await waitFor(async () => expect((await db.items.get('x'))!.status).toBe('next_action'))
    view.rerender(<Engage filters={filters('next')} />)
    await screen.findByText('X')
  })

  it('aSecondStatusMoveReplacesTheUndoEntry', async () => {
    await seedItem({ id: 'a', title: 'A', status: 'next_action', created_at: ts(1) })
    await seedItem({ id: 'b', title: 'B', status: 'next_action', created_at: ts(2) })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('A')

    const aMenu = await openMenu('A')
    await userEvent.click(aMenu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('a'))!.status).toBe('someday'))

    const bMenu = await openMenu('B')
    await userEvent.click(bMenu.getByRole('button', { name: 'Someday' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('someday'))

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await db.items.get('b'))!.status).toBe('next_action'))
    expect((await db.items.get('a'))!.status).toBe('someday')
  })

  // M18: edits and dates are saved from the full-screen editor now (the row
  // menu's Edit and Dates entries are gone); a save there still raises no
  // UndoBar.
  it('editAndDatesStillRaiseNoUndoBar', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    renderEngage(filters('next'))

    let editor = await openEditor('X')
    await userEvent.type(editor.getByLabelText('Title'), 'Y')
    await saveEditor()
    await editorClosed()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

    editor = await openEditor('XY')
    await userEvent.click(editor.getByRole('button', { name: 'Tomorrow' }))
    await saveEditor()
    await editorClosed()
    expect((await db.items.get('x'))!.defer_date).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
