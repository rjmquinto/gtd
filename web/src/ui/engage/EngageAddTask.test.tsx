// M15 — the permanent add field above every Engage list (design doc
// docs/m15-add-tasks-from-engage-design.md §6.4-6.6): shape and placement
// (F1-F9), creating (F10-F20), rejections (F21-F23), filter inheritance
// (F24-F31, through <App>), form state (F32-F36), the landing invariant
// (L1-L8), keyboard (K1-K4) and the capture-path scan (C1). Every case pins
// the clock at Mon 2026-06-15 (the project's idiom): T = 2026-06-16,
// Y = 2026-06-14, F = 2026-07-15.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import { App } from '../../App'
import { db } from '../../db/schema'
import { readRoute } from '../../routes'
import type { EngageFilters, EngageList } from '../../routes'
import { deleteContext } from '../../db/mutate'
import { countRunes } from '../../domain/validate'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, settle } from '../../test/seed'
import type { BootState } from '../../boot'
import appSource from '../../App.tsx?raw'
import captureSource from '../Capture.tsx?raw'
import itemListSource from '../ItemList.tsx?raw'

const TODAY = '2026-06-15' // Mon
const T = '2026-06-16' // Tue
const Y = '2026-06-14' // Sun

const TAB_LABEL: Record<EngageList, string> = {
  next: 'Next',
  waiting: 'Waiting',
  someday: 'Someday',
  scheduled: 'Scheduled',
}

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  fetchMock = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMock)
  await signIn()
  window.history.replaceState(null, '', '/')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

function filters(list: EngageList): EngageFilters {
  return { list, contextIds: [], untagged: false }
}

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

// groupElement — the raw group node, for structural (parentElement /
// querySelector) assertions that `within()` cannot express.
function groupElement(list: EngageList): HTMLElement {
  return screen.getByRole('group', { name: `Add to ${TAB_LABEL[list]}` })
}

// group scopes every query to one tab's add form — E12: the form and an open
// row panel can both be on screen, and their controls can share a name.
function group(list: EngageList) {
  return within(groupElement(list))
}

async function typeTitle(list: EngageList, title: string) {
  await userEvent.type(
    group(list).getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` }),
    title,
  )
}

async function submitAdd(list: EngageList) {
  await userEvent.click(group(list).getByRole('button', { name: `Add to ${TAB_LABEL[list]}` }))
}

async function openMore(list: EngageList) {
  await userEvent.click(
    group(list).getByRole('button', { name: 'More options for the new task' }),
  )
}

// collapsedDateInput — the Scheduled tab's own On-date input, found by its
// unique id rather than its label. Its label is deliberately the SAME
// accessible name ("On date") as WhenFields' own AnchorRow in "On a date"
// mode when More… is open (§3.3 "one value, two editors"), so a query by
// label alone is ambiguous whenever both are on screen at once.
function collapsedDateInput(): HTMLInputElement {
  return document.getElementById('add-when-date') as HTMLInputElement
}

// findChip — a context toggle chip inside one tab's own ContextPicker.
// ContextPicker runs its own liveQuery, so the chip is not present the
// instant More… opens; poll for it rather than a synchronous getByRole.
async function findChip(list: EngageList, name: string): Promise<HTMLElement> {
  return group(list).findByRole('button', { name })
}

function precedes(a: Element, b: Element): boolean {
  return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
}

async function itemByTitle(title: string) {
  return (await db.items.toArray()).find((i) => i.title === title)
}

async function liveLinksFor(itemId: string) {
  return (await db.item_contexts.toArray()).filter((l) => l.item_id === itemId && l.live === 1)
}

// tabOf — idiom 2, copied from EngageMembership.test.tsx: assert the tab a
// row landed in by switching the SAME render's filters across all four tabs.
async function tabOf(
  view: ReturnType<typeof render>,
  title: string,
): Promise<EngageList | null> {
  for (const list of ['scheduled', 'next', 'waiting', 'someday'] as const) {
    view.rerender(<Engage filters={filters(list)} />)
    await settle()
    if (screen.queryByTitle(title)) return list
  }
  return null
}

// ===========================================================================
// Shape and placement (F1-F9)
// ===========================================================================

describe('EngageAddTask — shape and placement', () => {
  it('theAddFormSitsAboveTheListOnEveryTab', async () => {
    const rowFor: Record<EngageList, Parameters<typeof seedItem>[0]> = {
      next: { id: 'row-next', title: 'row', status: 'next_action' },
      waiting: { id: 'row-waiting', title: 'row', status: 'waiting_for' },
      someday: { id: 'row-someday', title: 'row', status: 'someday' },
      scheduled: {
        id: 'row-scheduled',
        title: 'row',
        status: 'next_action',
        occurrence_date: `${TODAY}T09:00`,
      },
    }
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      await seedItem(rowFor[list])
      const view = render(<Engage filters={filters(list)} />)
      await screen.findByText('row')

      const g = screen.getByRole('group', { name: `Add to ${TAB_LABEL[list]}` })
      expect(
        within(g).getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` }),
      ).toBeInTheDocument()
      expect(
        within(g).getByRole('button', { name: `Add to ${TAB_LABEL[list]}` }),
      ).toBeInTheDocument()

      const ul = screen.getByRole('list')
      expect(precedes(g, ul)).toBe(true)
      view.unmount()
      await db.items.clear()
    }
  })

  it('theAddFormShowsOnAnEmptyListToo', async () => {
    render(<Engage filters={filters('next')} />)
    await screen.findByText('Nothing matches. Loosen a filter.')
    const g = screen.getByRole('group', { name: 'Add to Next' })
    const empty = screen.getByText('Nothing matches. Loosen a filter.')
    expect(precedes(g, empty)).toBe(true)
  })

  it('theCollapsedFormOnNextIsTitleAndAddOnly', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    const g = group('next')
    expect(g.getAllByRole('textbox')).toHaveLength(1)
    expect(g.getByRole('button', { name: 'Add to Next' })).toBeInTheDocument()
    expect(
      g.getByRole('button', { name: 'More options for the new task' }),
    ).toBeInTheDocument()
    expect(g.queryByText('Contexts')).toBeNull()
    expect(g.queryByLabelText('On date')).toBeNull()
    expect(g.queryByRole('tablist', { name: 'When mode' })).toBeNull()
    expect(g.queryByLabelText(/Waiting for who/)).toBeNull()
  })

  // N30 — the collapsed DOM is byte-unchanged on every tab: no defer input,
  // no When tablist, no end input, anywhere but Scheduled's own date input.
  it('theCollapsedFormIsByteUnchangedOnEveryTab', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      expect(g.getAllByRole('textbox')).toHaveLength(1)
      expect(g.getByRole('button', { name: `Add to ${TAB_LABEL[list]}` })).toBeInTheDocument()
      expect(g.getByRole('button', { name: 'More options for the new task' })).toBeInTheDocument()
      if (list === 'scheduled') {
        expect(g.getByLabelText('On date')).toBeInTheDocument()
      } else {
        expect(g.queryByLabelText('On date')).toBeNull()
      }
      expect(g.queryByRole('tablist', { name: 'When mode' })).toBeNull()
      expect(g.queryByText('Defer until')).toBeNull()
      expect(g.queryByLabelText('On end time')).toBeNull()
      view.unmount()
    }
  })

  it('moreOpensTheSharedContextPickerOnEveryTab', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const moreBtn = group(list).getByRole('button', {
        name: 'More options for the new task',
      })
      expect(moreBtn).toHaveAttribute('aria-expanded', 'false')
      await userEvent.click(moreBtn)
      expect(moreBtn).toHaveAttribute('aria-expanded', 'true')
      expect(group(list).getByText('Contexts')).toBeInTheDocument()
      view.unmount()
    }
  })

  it('moreOnWaitingOffersTheWhoFieldAndNothingElse', async () => {
    render(<Engage filters={filters('waiting')} />)
    await settle()
    await openMore('waiting')
    expect(group('waiting').getByLabelText('Waiting for who (new task)')).toBeInTheDocument()
    expect(group('waiting').queryByLabelText('On date')).toBeNull()
    expect(group('waiting').queryByRole('tablist', { name: 'When mode' })).toBeNull()
  })

  it('scheduledShowsADateSeededToTodayWhileCollapsed', async () => {
    const scheduled = render(<Engage filters={filters('scheduled')} />)
    await settle()
    expect(collapsedDateInput()).toHaveValue(TODAY)
    scheduled.unmount()

    for (const list of ['next', 'waiting', 'someday'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      expect(group(list).queryByLabelText('On date')).toBeNull()
      view.unmount()
    }
  })

  // N33 — the Scheduled half of the pre-M17
  // moreOnScheduledOffersOnlyTheTwoDatedWhenModes, unchanged in content, now
  // also asserting no defer field (X5).
  it('moreOnScheduledStillOffersOnlyTheTwoDatedModesAndNoDefer', async () => {
    const scheduled = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await openMore('scheduled')
    const tablist = group('scheduled').getByRole('tablist', { name: 'When mode' })
    expect(within(tablist).getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'On a date',
      'On a schedule',
    ])
    expect(group('scheduled').queryByRole('tab', { name: 'No date' })).toBeNull()
    expect(group('scheduled').queryByRole('tab', { name: 'After I complete it' })).toBeNull()
    expect(group('scheduled').queryByText('Defer until')).toBeNull()
    expect(groupElement('scheduled').querySelector('#add-defer')).toBeNull()
    scheduled.unmount()
  })

  // N32 — the pre-M17 second loop narrowed to Waiting and Someday: Next gains
  // its own chore tablist (N31), so it is no longer part of this "offers
  // nothing" assertion (X5).
  it('moreOnWaitingAndSomedayStillOfferNoWhenAndNoDefer', async () => {
    for (const list of ['waiting', 'someday'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      await openMore(list)
      const g = group(list)
      expect(g.queryByRole('tablist', { name: 'When mode' })).toBeNull()
      expect(g.queryByLabelText('On date')).toBeNull()
      expect(g.queryByText('Defer until')).toBeNull()
      expect(groupElement(list).querySelector('#add-defer')).toBeNull()
      view.unmount()
    }
  })

  // N31 — Next's chore modes: restricted to `No date` / `After I complete
  // it`, with `On a date` / `On a schedule` absent from the DOM (either would
  // move the row to Scheduled).
  it('moreOnNextOffersTheTwoChoreModesAndTheDeferField', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await openMore('next')
    const g = group('next')
    const tablist = g.getByRole('tablist', { name: 'When mode' })
    expect(within(tablist).getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'No date',
      'After I complete it',
    ])
    expect(g.queryByRole('tab', { name: 'On a date' })).toBeNull()
    expect(g.queryByRole('tab', { name: 'On a schedule' })).toBeNull()
    expect(g.getByText('Defer until')).toBeInTheDocument()
    expect(groupElement('next').querySelector('#add-defer')).not.toBeNull()
    expect(g.getByLabelText('Contexts')).toBeInTheDocument()
    view.unmount()
  })

  // X4 — retargets the pre-M17 noDeferFieldExistsAnywhereInTheAddForm:
  // present on Next expanded; absent on Next collapsed and on all three
  // other tabs in both states.
  it('theDeferFieldExistsOnNextOnly', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      expect(g.queryByText('Defer until')).toBeNull()
      await openMore(list)
      if (list === 'next') {
        expect(g.getByText('Defer until')).toBeInTheDocument()
        expect(groupElement(list).querySelector('#add-defer')).not.toBeNull()
      } else {
        expect(g.queryByText('Defer until')).toBeNull()
        expect(g.queryByRole('button', { name: 'Tomorrow' })).toBeNull()
        expect(g.queryByRole('button', { name: 'Next Monday' })).toBeNull()
        expect(groupElement(list).querySelector('#add-defer')).toBeNull()
      }
      view.unmount()
    }
  })

  it('theAddFormIssuesZeroFetches', async () => {
    await seedContext('home', '@home')
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      await typeTitle(list, 'task')
      await openMore(list)
      await userEvent.click(group(list).getByRole('button', { name: '@home' }))
      await submitAdd(list)
      await settle()
      view.unmount()
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// Creating (F10-F20)
// ===========================================================================

describe('EngageAddTask — creating', () => {
  it('addingOnNextCreatesANextActionAndClearsTheField', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Call Bob')
    await submitAdd('next')

    await screen.findByText('Call Bob')
    expect(group('next').getByRole('textbox', { name: 'Add a task to Next' })).toHaveValue('')
    expect(await screen.findByRole('status')).toHaveTextContent('Added “Call Bob”')

    const row = (await itemByTitle('Call Bob'))!
    expect(row.status).toBe('next_action')
    expect(row.occurrence_date).toBeNull()
    expect(row.defer_date).toBeNull()
    expect(row.rrule).toBeNull()
  })

  it('addingOnWaitingCreatesAWaitingForWithTheWho', async () => {
    render(<Engage filters={filters('waiting')} />)
    await settle()
    await typeTitle('waiting', 'Ask Sam')
    await openMore('waiting')
    await userEvent.type(group('waiting').getByLabelText('Waiting for who (new task)'), 'Sam')
    await submitAdd('waiting')

    await screen.findByText('Ask Sam')
    const row = (await itemByTitle('Ask Sam'))!
    expect(row.status).toBe('waiting_for')
    expect(row.delegated_to).toBe('Sam')
    const li = screen.getByTitle('Ask Sam').closest('li')!
    expect(within(li).getByText(/Waiting for/)).toBeInTheDocument()
  })

  it('addingOnWaitingWithNoWhoIsLegal', async () => {
    render(<Engage filters={filters('waiting')} />)
    await settle()
    await typeTitle('waiting', 'No who')
    await submitAdd('waiting')

    await screen.findByText('No who')
    const row = (await itemByTitle('No who'))!
    expect(row.status).toBe('waiting_for')
    expect(row.delegated_to).toBe('')
    const li = screen.getByTitle('No who').closest('li')!
    expect(within(li).getByText('waiting')).toBeInTheDocument()
  })

  it('addingOnSomedayCreatesASomeday', async () => {
    render(<Engage filters={filters('someday')} />)
    await settle()
    await typeTitle('someday', 'Read a book')
    await submitAdd('someday')

    await screen.findByText('Read a book')
    const row = (await itemByTitle('Read a book'))!
    expect(row.status).toBe('someday')
    const li = screen.getByTitle('Read a book').closest('li')!
    expect(within(li).getByText('someday')).toBeInTheDocument()
  })

  it('addingOnScheduledWithTheSeededDateCreatesATodayDatedTask', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Meeting')
    await submitAdd('scheduled')

    await screen.findByText('Meeting')
    const row = (await itemByTitle('Meeting'))!
    expect(row.status).toBe('next_action')
    expect(row.occurrence_date).toBe(`${TODAY}T00:00`)
    expect(row.rrule).toBeNull()
    expect(row.defer_date).toBeNull()
    const li = screen.getByTitle('Meeting').closest('li')!
    expect(within(li).getByText('On Mon 15 Jun')).toBeInTheDocument()
  })

  it('addingOnScheduledWithAChosenDateAndTime', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Dentist')
    fireEvent.change(collapsedDateInput(), {
      target: { value: '2026-06-19' },
    })
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
    fireEvent.change(group('scheduled').getByLabelText('On time'), {
      target: { value: '14:00' },
    })
    await submitAdd('scheduled')

    await screen.findByText('Dentist')
    const row = (await itemByTitle('Dentist'))!
    expect(row.occurrence_date).toBe('2026-06-19T14:00')
    const li = screen.getByTitle('Dentist').closest('li')!
    expect(within(li).getByText('On Fri 19 Jun, 2pm')).toBeInTheDocument()
  })

  it('addingAPastDatedTaskOnScheduledIsAllowedAndSortsFirst', async () => {
    await seedItem({
      id: 'today-row',
      title: 'today row',
      status: 'next_action',
      occurrence_date: `${TODAY}T09:00`,
    })
    render(<Engage filters={filters('scheduled')} />)
    await screen.findByText('today row')

    await typeTitle('scheduled', 'Missed')
    fireEvent.change(collapsedDateInput(), { target: { value: Y } })
    await submitAdd('scheduled')

    await screen.findByText('Missed')
    expect(screen.queryByRole('alert')).toBeNull()
    const rows = screen.getAllByRole('listitem')
    expect(within(rows[0]).getByTitle('Missed')).toBeInTheDocument()
  })

  it('addingARepeatOnScheduledSeedsTheSeriesFromTheNewRow', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Water plants')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a schedule' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor date'), {
      target: { value: '2026-06-22' },
    })
    await submitAdd('scheduled')

    await screen.findByText('Water plants')
    const row = (await itemByTitle('Water plants'))!
    expect(row.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row.occurrence_date).toBe('2026-06-22T00:00')
    expect(row.series_id).toBe(row.id)
    const li = screen.getByTitle('Water plants').closest('li')!
    expect(within(li).getByRole('img')).toBeInTheDocument()
    expect(await tabOf(view, 'Water plants')).toBe('scheduled')
  })

  it('theCollapsedDateAndTheWhenControlEditOneValue', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Trash day')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a schedule' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor date'), {
      target: { value: '2026-06-22' },
    })

    fireEvent.change(collapsedDateInput(), {
      target: { value: '2026-06-23' },
    })
    expect(group('scheduled').getByLabelText('Anchor date')).toHaveValue('2026-06-23')

    await submitAdd('scheduled')
    await screen.findByText('Trash day')
    const row = (await itemByTitle('Trash day'))!
    expect(row.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row.occurrence_date).toBe('2026-06-23T00:00')
  })

  it('anOverlongTitleIsTruncatedNotRejected', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    const longTitle = 'x'.repeat(600)
    fireEvent.change(group('next').getByRole('textbox', { name: 'Add a task to Next' }), {
      target: { value: longTitle },
    })
    await submitAdd('next')

    await waitFor(async () => expect(await db.items.count()).toBe(1))
    const row = (await db.items.toArray())[0]
    expect(countRunes(row.title)).toBe(500)
    expect(row.title.endsWith('…')).toBe(true)
    expect(row.note).toBe(longTitle)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('aBlankTitleAddsNothingAndShowsNoAlert', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    const input = group('next').getByRole('textbox', { name: 'Add a task to Next' })

    fireEvent.change(input, { target: { value: '   ' } })
    await submitAdd('next')
    await settle()
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.change(input, { target: { value: '' } })
    await submitAdd('next')
    await settle()
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input).toHaveValue('')
  })
})

// ===========================================================================
// Rejections (F21-F23)
// ===========================================================================

// ===========================================================================
// M17 — chores and a defer from Next's add form, an end time on Scheduled
// ===========================================================================

describe('EngageAddTask — M17 chores, defers and end times', () => {
  // N34 — the case that resolves U6.
  it('addingAChoreOnNextLandsInNextUndatedGreyFree', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Water the plants')
    await openMore('next')
    await userEvent.click(group('next').getByRole('tab', { name: 'After I complete it' }))
    fireEvent.change(group('next').getByLabelText('After'), { target: { value: '14' } })
    await submitAdd('next')

    await screen.findByText('Water the plants')
    expect(await tabOf(view, 'Water the plants')).toBe('next')
    const row = (await itemByTitle('Water the plants'))!
    expect(row.status).toBe('next_action')
    expect(row.rrule).toBe('AFTER=14;UNIT=DAY')
    expect(row.occurrence_date).toBe(`${TODAY}T00:00`)
    expect(row.series_id).toBe(row.id)
    const titleEl = screen.getByTitle('Water the plants')
    expect(titleEl.className).not.toContain('text-gray-500')
    const li = titleEl.closest('li')!
    expect(within(li).getByRole('img')).toBeInTheDocument() // the ↻ marker
  })

  // N35
  it('theChoreAnchorSeedsToTodayInTheAddForm', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Water the plants')
    await openMore('next')
    await userEvent.click(group('next').getByRole('tab', { name: 'After I complete it' }))
    fireEvent.change(group('next').getByLabelText('After'), { target: { value: '30' } })
    await submitAdd('next')

    await screen.findByText('Water the plants')
    const row = (await itemByTitle('Water the plants'))!
    expect(row.occurrence_date).toBe(`${TODAY}T00:00`)
  })

  // N36 — the full chore loop from one form.
  it('completingAFreshlyAddedChoreMintsTheNextOneGreyed', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Water the plants')
    await openMore('next')
    await userEvent.click(group('next').getByRole('tab', { name: 'After I complete it' }))
    fireEvent.change(group('next').getByLabelText('After'), { target: { value: '14' } })
    await submitAdd('next')
    await screen.findByText('Water the plants')
    const source = (await itemByTitle('Water the plants'))!

    const checkbox = screen.getByRole('checkbox', { name: 'Complete Water the plants' })
    await userEvent.click(checkbox)

    await waitFor(async () => expect((await db.items.get(source.id))!.status).toBe('done'))
    const minted = (await db.items.toArray()).find(
      (i) => i.series_id === source.series_id && i.id !== source.id,
    )!
    expect(minted.status).toBe('next_action')
    expect(minted.occurrence_date).toBe('2026-06-29T00:00')
    await screen.findByTitle('Water the plants')
    const mintedTitleEl = screen.getByTitle('Water the plants')
    expect(mintedTitleEl.className).toContain('text-gray-500')
  })

  // N37
  it('addingOnNextWithADeferLandsInNextGreyedAndSaysSo', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Renew passport')
    await openMore('next')
    fireEvent.change(group('next').getByLabelText('Defer until'), { target: { value: T } })
    expect(group('next').getByText(/it will sit at the bottom of Next until then/)).toBeInTheDocument()
    await submitAdd('next')

    await screen.findByText('Renew passport')
    expect(await tabOf(view, 'Renew passport')).toBe('next')
    const row = (await itemByTitle('Renew passport'))!
    expect(row.defer_date).toBe(T)
    const titleEl = screen.getByTitle('Renew passport')
    expect(titleEl.className).toContain('text-gray-500')
  })

  // N38
  it('aTodayOrPastDeferIsRejectedInline', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Renew passport')
    await openMore('next')
    for (const bad of [TODAY, Y]) {
      fireEvent.change(group('next').getByLabelText('Defer until'), { target: { value: bad } })
      await submitAdd('next')
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toBe('Defer to tomorrow or later.')
    }
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(group('next').getByRole('textbox', { name: 'Add a task to Next' })).toHaveValue('Renew passport')
  })

  // N39
  it('theDeferFieldsEarliestPickIsTomorrow', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await openMore('next')
    expect(group('next').getByLabelText('Defer until')).toHaveAttribute('min', T)
    expect(group('next').getByRole('button', { name: 'Tomorrow' })).toBeInTheDocument()
    expect(group('next').getByRole('button', { name: 'Next Monday' })).toBeInTheDocument()
  })

  // N40
  it('theDeferFieldResetsAfterAnAddAndOnATabSwitch', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'first')
    await openMore('next')
    fireEvent.change(group('next').getByLabelText('Defer until'), { target: { value: T } })
    await submitAdd('next')
    await screen.findByText('first')
    expect(group('next').getByLabelText('Defer until')).toHaveValue('')

    fireEvent.change(group('next').getByLabelText('Defer until'), { target: { value: T } })
    view.rerender(<Engage filters={filters('someday')} />)
    await settle()
    view.rerender(<Engage filters={filters('next')} />)
    await settle()
    // More… stays open across the tab round trip (its own state); no need to
    // re-open it.
    expect(group('next').getByLabelText('Defer until')).toHaveValue('')

    await typeTitle('next', 'second')
    await submitAdd('next')
    await screen.findByText('second')
    const row = (await itemByTitle('second'))!
    expect(row.defer_date).toBeNull()
  })

  // N41
  it('addingAnEndTimeOnScheduled', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Dentist')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a date' }))
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
    fireEvent.change(group('scheduled').getByLabelText('On time'), { target: { value: '09:00' } })
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add an end' }))
    fireEvent.change(group('scheduled').getByLabelText('On end time'), { target: { value: '10:30' } })
    await submitAdd('scheduled')

    await screen.findByText('Dentist')
    const row = (await itemByTitle('Dentist'))!
    expect(row.occurrence_date).toBe(`${TODAY}T09:00`)
    expect(row.occurrence_minutes).toBe(90)
    const li = screen.getByTitle('Dentist').closest('li')!
    expect(within(li).getByText('On Mon 15 Jun, 9–10:30am')).toBeInTheDocument()
  })

  // N42
  it('addingARepeatWithAnEndOnScheduled', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Team sync')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a schedule' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor date'), { target: { value: '2026-06-22' } })
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor time'), { target: { value: '14:00' } })
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add an end' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor end time'), { target: { value: '15:00' } })
    await submitAdd('scheduled')

    await screen.findByText('Team sync')
    const row = (await itemByTitle('Team sync'))!
    expect(row.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')
    expect(row.occurrence_date).toBe('2026-06-22T14:00')
    expect(row.occurrence_minutes).toBe(60)
    expect(row.series_id).toBe(row.id)
  })

  // N43
  it('theCollapsedDateEditDoesNotLoseTheEnd', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Checkup')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
    fireEvent.change(group('scheduled').getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add an end' }))
    fireEvent.change(group('scheduled').getByLabelText('On end time'), { target: { value: '15:00' } })

    fireEvent.change(collapsedDateInput(), { target: { value: '2026-06-20' } })
    await submitAdd('scheduled')

    await screen.findByText('Checkup')
    const row = (await itemByTitle('Checkup'))!
    expect(row.occurrence_date).toBe('2026-06-20T14:00')
    expect(row.occurrence_minutes).toBe(60)
  })

  // N44 — the defer half is covered separately by
  // theDeferFieldResetsAfterAnAddAndOnATabSwitch; this one is the end alone.
  it('switchingTabsClearsTheEnd', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
    fireEvent.change(group('scheduled').getByLabelText('On time'), { target: { value: '14:00' } })
    await userEvent.click(group('scheduled').getByRole('button', { name: 'add an end' }))
    fireEvent.change(group('scheduled').getByLabelText('On end time'), { target: { value: '15:00' } })

    view.rerender(<Engage filters={filters('next')} />)
    await settle()
    view.rerender(<Engage filters={filters('scheduled')} />)
    await settle()

    await typeTitle('scheduled', 'Fresh')
    await submitAdd('scheduled')
    await screen.findByText('Fresh')
    const row = (await itemByTitle('Fresh'))!
    expect(row.occurrence_minutes).toBeNull()
  })

  // N45
  it('theAddFormStillIssuesZeroFetches', async () => {
    for (const list of ['next', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      await openMore(list)
      if (list === 'next') {
        await userEvent.click(group(list).getByRole('tab', { name: 'After I complete it' }))
        fireEvent.change(group(list).getByLabelText('Defer until'), { target: { value: T } })
      } else {
        await userEvent.click(group(list).getByRole('button', { name: 'add a time' }))
        fireEvent.change(group(list).getByLabelText('On time'), { target: { value: '09:00' } })
        await userEvent.click(group(list).getByRole('button', { name: 'add an end' }))
      }
      view.unmount()
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('EngageAddTask — rejections', () => {
  it('addingOnScheduledWithTheDateClearedIsRejected', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Nothing')
    fireEvent.change(collapsedDateInput(), { target: { value: '' } })
    await submitAdd('scheduled')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Scheduled holds work that happens on a date — pick one.')
    expect(group('scheduled').getByRole('textbox', { name: 'Add a task to Scheduled' })).toHaveValue(
      'Nothing',
    )
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('anOverlongWhoShowsAnAlertAndWritesNothing', async () => {
    render(<Engage filters={filters('waiting')} />)
    await settle()
    await typeTitle('waiting', 'Something')
    await openMore('waiting')
    fireEvent.change(group('waiting').getByLabelText('Waiting for who (new task)'), {
      target: { value: 'a'.repeat(201) },
    })
    await submitAdd('waiting')

    await screen.findByRole('alert')
    expect(group('waiting').getByRole('textbox', { name: 'Add a task to Waiting' })).toHaveValue(
      'Something',
    )
    expect(group('waiting').getByLabelText('Waiting for who (new task)')).toHaveValue(
      'a'.repeat(201),
    )
    expect(await db.items.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('theAlertClearsOnTheNextEdit', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'X')
    fireEvent.change(collapsedDateInput(), { target: { value: '' } })
    await submitAdd('scheduled')
    await screen.findByRole('alert')

    fireEvent.change(collapsedDateInput(), { target: { value: T } })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

// ===========================================================================
// Filter inheritance (F24-F31) — through <App> (idiom 3)
// ===========================================================================

describe('EngageAddTask — filter inheritance', () => {
  it('oneActiveChipIsInheritedByTheNewTask', async () => {
    await seedContext('home', '@home')
    renderAppAt('/engage?list=next&ctx=home')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await typeTitle('next', 'Errand')
    await submitAdd('next')

    await screen.findByText('Errand')
    const row = (await itemByTitle('Errand'))!
    const links = await liveLinksFor(row.id)
    expect(links).toHaveLength(1)
    expect(links[0].context_id).toBe('home')
  })

  it('severalActiveChipsAreAllInherited', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    renderAppAt('/engage?list=next&ctx=home,work')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await group('next').findByText('New tasks get @home, @work')
    await typeTitle('next', 'Both')
    await submitAdd('next')

    await screen.findByText('Both')
    const row = (await itemByTitle('Both'))!
    const links = await liveLinksFor(row.id)
    expect(links.map((l) => l.context_id).sort()).toEqual(['home', 'work'])
  })

  it('noFilterMeansNoContextsAndNoHint', async () => {
    renderAppAt('/engage?list=next')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    expect(group('next').queryByText(/New tasks get/)).toBeNull()
    await typeTitle('next', 'None')
    await submitAdd('next')

    await screen.findByText('None')
    const row = (await itemByTitle('None'))!
    expect(await liveLinksFor(row.id)).toHaveLength(0)
  })

  it('theNoneChipAloneMeansNoContexts', async () => {
    renderAppAt('/engage?list=next&untagged=1')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await typeTitle('next', 'Untagged task')
    await submitAdd('next')

    await screen.findByText('Untagged task')
    const row = (await itemByTitle('Untagged task'))!
    expect(await liveLinksFor(row.id)).toHaveLength(0)
  })

  it('theNoneChipWithAContextChipInheritsTheContext', async () => {
    await seedContext('home', '@home')
    renderAppAt('/engage?list=next&ctx=home&untagged=1')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await typeTitle('next', 'Both filters')
    await submitAdd('next')

    await screen.findByText('Both filters')
    const row = (await itemByTitle('Both filters'))!
    const links = await liveLinksFor(row.id)
    expect(links).toHaveLength(1)
    expect(links[0].context_id).toBe('home')
  })

  it('togglingAFilterChipReSeedsThePicker', async () => {
    await seedContext('home', '@home')
    await seedContext('work', '@work')
    renderAppAt('/engage?list=next&ctx=home')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    const g = screen.getByRole('group', { name: 'Add to Next' })
    await openMore('next')
    await userEvent.click(await findChip('next', '@home')) // untick, in the picker

    const filterWorkBtn = screen
      .getAllByRole('button', { name: '@work' })
      .find((b) => !g.contains(b))!
    await userEvent.click(filterWorkBtn)

    await waitFor(() => {
      expect(within(g).getByRole('button', { name: '@home' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })
    expect(within(g).getByRole('button', { name: '@work' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await typeTitle('next', 'Reseeded')
    await submitAdd('next')
    await screen.findByText('Reseeded')
    const row = (await itemByTitle('Reseeded'))!
    const links = await liveLinksFor(row.id)
    expect(links.map((l) => l.context_id).sort()).toEqual(['home', 'work'])
  })

  it('aDeletedContextInTheFilterIsDroppedNotThrown', async () => {
    await seedContext('gone', '@gone')
    await deleteContext('gone')
    renderAppAt('/engage?list=next&ctx=gone')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await typeTitle('next', 'Orphan filter')
    await submitAdd('next')

    // The row has zero links, so it does NOT match the ?ctx=gone filter and
    // never renders — assert creation through Dexie, polling rather than
    // racing a DOM query that this case never promises to satisfy.
    await waitFor(async () => expect(await itemByTitle('Orphan filter')).toBeDefined())
    const row = (await itemByTitle('Orphan filter'))!
    expect(await liveLinksFor(row.id)).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('theInheritedContextsAreResetAfterAnAdd', async () => {
    await seedContext('home', '@home')
    renderAppAt('/engage?list=next&ctx=home')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await openMore('next')
    await userEvent.click(await findChip('next', '@home')) // untick

    await typeTitle('next', 'First')
    await submitAdd('next')
    // "First" carries no link, so it does not match ?ctx=home and never
    // renders — poll Dexie instead of the DOM for this one (idiom 1's
    // exception: a case that never promises DOM visibility).
    await waitFor(async () => expect(await itemByTitle('First')).toBeDefined())

    await typeTitle('next', 'Second')
    await submitAdd('next')
    await screen.findByText('Second')

    const first = (await itemByTitle('First'))!
    const second = (await itemByTitle('Second'))!
    expect(await liveLinksFor(first.id)).toHaveLength(0)
    const secondLinks = await liveLinksFor(second.id)
    expect(secondLinks).toHaveLength(1)
    expect(secondLinks[0].context_id).toBe('home')
  })
})

// ===========================================================================
// Form state (F32-F36)
// ===========================================================================

describe('EngageAddTask — form state', () => {
  it('switchingTabsKeepsTheTitleAndResetsTheTabFields', async () => {
    const view = render(<Engage filters={filters('waiting')} />)
    await settle()
    await typeTitle('waiting', 'Buy milk')
    await openMore('waiting')
    await userEvent.type(group('waiting').getByLabelText('Waiting for who (new task)'), 'Sam')

    view.rerender(<Engage filters={filters('scheduled')} />)
    await settle()
    expect(
      group('scheduled').getByRole('textbox', { name: 'Add a task to Scheduled' }),
    ).toHaveValue('Buy milk')
    expect(screen.queryByLabelText('Waiting for who (new task)')).toBeNull()
    expect(collapsedDateInput()).toHaveValue(TODAY)

    await submitAdd('scheduled')
    await screen.findByText('Buy milk')
    const row = (await itemByTitle('Buy milk'))!
    expect(row.status).toBe('next_action')
    expect(row.delegated_to).toBe('')
    expect(row.occurrence_date).toBe(`${TODAY}T00:00`)
  })

  it('switchingFromScheduledResetsTheWhenValue', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a schedule' }))

    view.rerender(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Plain task')
    await submitAdd('next')

    await screen.findByText('Plain task')
    const row = (await itemByTitle('Plain task'))!
    expect(row.rrule).toBeNull()
    expect(row.occurrence_date).toBeNull()
  })

  it('theAddedNoticeClearsWhenTypingResumes', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Call Bob')
    await submitAdd('next')
    await screen.findByText('Call Bob')
    await screen.findByRole('status')

    await userEvent.type(
      group('next').getByRole('textbox', { name: 'Add a task to Next' }),
      'x',
    )
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('moreStaysOpenAcrossASuccessfulAdd', async () => {
    render(<Engage filters={filters('waiting')} />)
    await settle()
    const moreBtn = group('waiting').getByRole('button', {
      name: 'More options for the new task',
    })
    await userEvent.click(moreBtn)
    await typeTitle('waiting', 'Ping Sam')
    await userEvent.type(group('waiting').getByLabelText('Waiting for who (new task)'), 'Sam')
    await submitAdd('waiting')

    await screen.findByText('Ping Sam')
    expect(moreBtn).toHaveAttribute('aria-expanded', 'true')
    expect(group('waiting').getByLabelText('Waiting for who (new task)')).toHaveValue('')
  })

  it('enterInTheTitleAddsAndEnterInTheContextFilterDoesNot', async () => {
    await seedContext('home', '@home')
    render(<Engage filters={filters('next')} />)
    await settle()
    const input = group('next').getByRole('textbox', { name: 'Add a task to Next' })
    await userEvent.type(input, 'Enter creates{Enter}')

    await screen.findByText('Enter creates')
    expect(await db.items.count()).toBe(1)

    await openMore('next')
    const ctxInput = group('next').getByPlaceholderText('Filter or create a context…')
    await userEvent.type(ctxInput, 'hom{Enter}')
    await settle()
    expect(await db.items.count()).toBe(1)
    expect(ctxInput).toHaveValue('hom')

    fireEvent.change(input, { target: { value: 'composing text' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    await settle()
    expect(await db.items.count()).toBe(1)
  })
})

// ===========================================================================
// The landing invariant (L1-L8)
// ===========================================================================

describe('EngageAddTask — the landing invariant', () => {
  it('aTaskAddedOnNextIsInNextAndInNoOtherTab', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Plain next')
    await submitAdd('next')
    await screen.findByText('Plain next')
    expect(await tabOf(view, 'Plain next')).toBe('next')
  })

  it('aTaskAddedOnWaitingIsInWaitingAndInNoOtherTab', async () => {
    const view = render(<Engage filters={filters('waiting')} />)
    await settle()
    await typeTitle('waiting', 'Plain waiting')
    await submitAdd('waiting')
    await screen.findByText('Plain waiting')
    expect(await tabOf(view, 'Plain waiting')).toBe('waiting')
  })

  it('aTaskAddedOnSomedayIsInSomedayAndInNoOtherTab', async () => {
    const view = render(<Engage filters={filters('someday')} />)
    await settle()
    await typeTitle('someday', 'Plain someday')
    await submitAdd('someday')
    await screen.findByText('Plain someday')
    expect(await tabOf(view, 'Plain someday')).toBe('someday')
  })

  it('aTaskAddedOnScheduledStaysInScheduledAcrossMidnight', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Tomorrow meeting')
    fireEvent.change(collapsedDateInput(), { target: { value: T } })
    await submitAdd('scheduled')
    await screen.findByText('Tomorrow meeting')
    expect(await tabOf(view, 'Tomorrow meeting')).toBe('scheduled')
    const before = (await itemByTitle('Tomorrow meeting'))!
    const outboxCountBefore = await db.outbox
      .where('[kind+id]')
      .equals(['item', before.id])
      .count()

    vi.setSystemTime(new Date(2026, 5, 16, 10, 0))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()

    expect(await tabOf(view, 'Tomorrow meeting')).toBe('scheduled')
    const after = (await itemByTitle('Tomorrow meeting'))!
    expect(after.updated_at).toBe(before.updated_at)
    expect(
      await db.outbox.where('[kind+id]').equals(['item', before.id]).count(),
    ).toBe(outboxCountBefore)
  })

  it('aTodayDatedAddIsInScheduledNotNext', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Short notice meeting')
    await submitAdd('scheduled')
    await screen.findByText('Short notice meeting')
    expect(await tabOf(view, 'Short notice meeting')).toBe('scheduled')
    view.rerender(<Engage filters={filters('next')} />)
    await settle()
    expect(screen.queryByTitle('Short notice meeting')).toBeNull()
  })

  it('everyAddLandsInTheListTheUserIsLookingAt', async () => {
    await seedContext('home', '@home')
    let n = 0
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      for (const query of ['', '&ctx=home', '&untagged=1']) {
        n++
        const title = `Row ${n}`
        const view = renderAppAt(`/engage?list=${list}${query}`)
        await screen.findByRole('heading', { name: 'Engage', level: 1 })
        const urlBefore = window.location.search
        await typeTitle(list, title)
        await submitAdd(list)
        await screen.findByText(title)
        expect(window.location.search).toBe(urlBefore)
        view.unmount()
      }
    }
  })

  it('completingADirectlyAddedRepeatMintsItsNextInstance', async () => {
    const view = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await typeTitle('scheduled', 'Water plants weekly')
    await openMore('scheduled')
    await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a schedule' }))
    fireEvent.change(group('scheduled').getByLabelText('Anchor date'), {
      target: { value: '2026-06-22' },
    })
    await submitAdd('scheduled')
    await screen.findByText('Water plants weekly')
    const seriesId = (await itemByTitle('Water plants weekly'))!.id

    const checkbox = screen.getByRole('checkbox', { name: 'Complete Water plants weekly' })
    await userEvent.click(checkbox)
    await waitFor(async () => expect((await db.items.get(seriesId))!.status).toBe('done'))

    await waitFor(async () => {
      const all = await db.items.where('series_id').equals(seriesId).toArray()
      expect(all).toHaveLength(2)
    })
    const all = await db.items.where('series_id').equals(seriesId).toArray()
    const minted = all.find((r) => r.id !== seriesId)!
    expect(minted.status).toBe('next_action')
    expect(minted.series_id).toBe(seriesId)
    expect(minted.occurrence_date).toBe('2026-06-29T00:00')
    expect(await tabOf(view, 'Water plants weekly')).toBe('scheduled')
  })

  it('aNewlyAddedNextTaskIsNotGreyed', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Fresh task')
    await submitAdd('next')
    await screen.findByText('Fresh task')
    expect(screen.getByTitle('Fresh task').className).not.toContain('text-gray-500')
  })
})

// ===========================================================================
// Keyboard (K1-K4; K5 lives in ui/keys.test.ts)
// ===========================================================================

describe('EngageAddTask — keyboard', () => {
  it('aFocusesTheAddFieldOnEngage', async () => {
    render(<Engage filters={filters('next')} />)
    await settle()
    ;(document.activeElement as HTMLElement | null)?.blur()

    fireEvent.keyDown(document.body, { key: 'a' })

    expect(document.activeElement).toBe(
      group('next').getByRole('textbox', { name: 'Add a task to Next' }),
    )
    expect(await db.items.count()).toBe(0)
  })

  it('aDoesNothingWhileTypingInAnotherField', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('X')
    const row = screen.getByRole('checkbox', { name: 'Complete X' }).closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: 'Actions for X' }))
    const menu = within(screen.getByRole('group', { name: 'Action menu for X' }))
    await userEvent.click(menu.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    const titleField = await screen.findByLabelText('Title')

    await userEvent.click(titleField)
    await userEvent.clear(titleField)
    await userEvent.type(titleField, 'abc')

    expect(titleField).toHaveValue('abc')
    expect(document.activeElement).toBe(titleField)
    expect(await db.items.count()).toBe(1)
  })

  it('enterInTheAddFieldCompletesNoRow', async () => {
    await seedItem({ id: 'a', title: 'Row A', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('Row A')
    const before = await db.items.get('a')

    const input = group('next').getByRole('textbox', { name: 'Add a task to Next' })
    await userEvent.type(input, 'New via enter{Enter}')

    await screen.findByText('New via enter')
    const after = await db.items.get('a')
    expect(after).toEqual(before)
  })

  it('screenVerbsDoNothingWhileTypingInTheAddField', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'a', title: 'Row A', status: 'next_action' })
    render(<Engage filters={filters('next')} />)
    await screen.findByText('Row A')
    const urlBefore = window.location.search

    const input = group('next').getByRole('textbox', { name: 'Add a task to Next' })
    await userEvent.click(input)
    await userEvent.type(input, 'jk1')

    expect(input).toHaveValue('jk1')
    expect(document.activeElement).toBe(input)
    expect(window.location.search).toBe(urlBefore)
    expect((await db.items.get('a'))!.status).toBe('next_action')
  })
})

// ===========================================================================
// Capture-path scan (C1)
// ===========================================================================

describe('EngageAddTask — capture path', () => {
  it('theAddTaskFormIsNotOnTheCapturePath', () => {
    for (const src of [appSource, captureSource, itemListSource]) {
      expect(src).not.toMatch(/from ['"][^'"]*engage\/AddTask['"]/)
      expect(src).not.toMatch(/from ['"][^'"]*ui\/engage\//)
    }
  })
})

// ===========================================================================
// M16 — the declared layout (Y1-Y9, docs/m16-add-form-two-rows-design.md
// §6.1). jsdom performs no layout, so these assert the DECLARED structure —
// element parentage and class-string membership — never a width, a height
// or a line count.
// ===========================================================================

describe('EngageAddTask — the declared layout (M16)', () => {
  it('theCollapsedFormIsOneDeclaredRowOnNextWaitingAndSomeday', async () => {
    for (const list of ['next', 'waiting', 'someday'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      const titleInput = g.getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` })
      const submitBtn = g.getByRole('button', { name: `Add to ${TAB_LABEL[list]}` })
      // Same CONTROLS ancestor — the title's direct parent, which also
      // contains the submit button (nested inside the submit row).
      const controls = titleInput.parentElement!
      expect(controls.contains(submitBtn)).toBe(true)
      expect(controls.className).toContain('flex')
      expect(controls.className).toContain('items-center')
      expect(controls.className).not.toContain('flex-wrap')
      expect(controls.className).not.toContain('space-y-2')
      expect(groupElement(list).querySelector('input[type=date]')).toBeNull()
      view.unmount()
    }
  })

  it('theScheduledCollapsedFormIsTwoDeclaredRows', async () => {
    render(<Engage filters={filters('scheduled')} />)
    await settle()
    const g = group('scheduled')
    const titleInput = g.getByRole('textbox', { name: 'Add a task to Scheduled' })
    const submitBtn = g.getByRole('button', { name: 'Add to Scheduled' })

    const controls = titleInput.parentElement!
    expect(controls.className).toContain('space-y-2')
    expect(controls.className).not.toContain('flex')

    const submitRow = submitBtn.parentElement!
    expect(submitRow.contains(collapsedDateInput())).toBe(true)
    expect(submitRow.contains(titleInput)).toBe(false)
    expect(submitRow.className).toContain('flex')
    expect(submitRow.className).not.toContain('flex-wrap')
  })

  it('theTitleInputIsNeverAFlexSiblingOfTheDateInput', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      const dateInput = groupElement(list).querySelector('input[type=date]')
      if (dateInput) {
        const titleInput = g.getByRole('textbox', {
          name: `Add a task to ${TAB_LABEL[list]}`,
        })
        expect(dateInput.parentElement).not.toBe(titleInput.parentElement)
        expect(dateInput.parentElement!.contains(titleInput)).toBe(false)
      }
      view.unmount()
    }
  })

  it('everyAddFormControlCarriesThe44pxFloor', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      expect(
        g.getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` }).className,
      ).toContain('min-h-[2.75rem]')
      expect(g.getByRole('button', { name: `Add to ${TAB_LABEL[list]}` }).className).toContain(
        'min-h-[2.75rem]',
      )
      if (list === 'scheduled') {
        expect(collapsedDateInput().className).toContain('min-h-[2.75rem]')
      }
      view.unmount()
    }
  })

  // N46 — every new BUTTON carries the floor except the documented app-wide
  // 16px text-link exception (`add an end` / `remove end` / `More…`); the
  // native date/time inputs follow the file's existing convention (py-2
  // sizing, not the arbitrary class — the same as every pre-M17 anchor
  // input in this file).
  it('everyNewAddFormControlCarriesThe44pxFloor', async () => {
    const next = render(<Engage filters={filters('next')} />)
    await settle()
    await openMore('next')
    for (const tab of group('next').getAllByRole('tab')) {
      expect(tab.className).toContain('min-h-[2.75rem]')
    }
    expect(group('next').getByRole('button', { name: 'More options for the new task' }).className).not.toContain(
      'min-h-[2.75rem]',
    )
    next.unmount()

    const scheduled = render(<Engage filters={filters('scheduled')} />)
    await settle()
    await openMore('scheduled')
    const g = group('scheduled')
    await userEvent.click(g.getByRole('button', { name: 'add a time' }))
    fireEvent.change(g.getByLabelText('On time'), { target: { value: '09:00' } })
    expect(g.getByRole('button', { name: 'add an end' }).className).not.toContain('min-h-[2.75rem]')
    await userEvent.click(g.getByRole('button', { name: 'add an end' }))
    expect(g.getByRole('button', { name: 'remove end' }).className).not.toContain('min-h-[2.75rem]')
    scheduled.unmount()
  })

  it('theTitleInputKeepsTheSixteenPixelFontFloor', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const cls = group(list).getByRole('textbox', {
        name: `Add a task to ${TAB_LABEL[list]}`,
      }).className
      expect(cls).toContain('text-base')
      expect(cls).not.toContain('text-sm')
      expect(cls).not.toContain('text-xs')
      view.unmount()
    }
  })

  it('noPartOfTheCollapsedFormUsesFlexWrap', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      const g = group(list)
      const titleInput = g.getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` })
      const submitBtn = g.getByRole('button', { name: `Add to ${TAB_LABEL[list]}` })
      expect(titleInput.parentElement!.className).not.toContain('flex-wrap')
      expect(submitBtn.parentElement!.className).not.toContain('flex-wrap')
      view.unmount()
    }
  })

  it('theScheduledTitleIsFullWidthAndTheDateIsTheOneThatGivesWay', async () => {
    const scheduled = render(<Engage filters={filters('scheduled')} />)
    await settle()
    const scheduledTitle = group('scheduled').getByRole('textbox', {
      name: 'Add a task to Scheduled',
    })
    expect(scheduledTitle.className).toContain('w-full')
    expect(scheduledTitle.className).not.toContain('flex-1')
    expect(scheduledTitle.className).not.toContain('min-w-0')

    const dateCls = collapsedDateInput().className
    expect(dateCls).toContain('min-w-0')
    expect(dateCls).toContain('flex-1')
    expect(dateCls).toContain('max-w-[14rem]')
    scheduled.unmount()

    const next = render(<Engage filters={filters('next')} />)
    await settle()
    const nextTitle = group('next').getByRole('textbox', { name: 'Add a task to Next' })
    expect(nextTitle.className).toContain('min-w-0 flex-1')
    expect(nextTitle.className).not.toContain('w-full')
    next.unmount()
  })

  it('everyAccessibleNameInTheAddFormIsUnchanged', async () => {
    for (const list of ['next', 'waiting', 'someday', 'scheduled'] as const) {
      const view = render(<Engage filters={filters(list)} />)
      await settle()
      expect(screen.getByRole('group', { name: `Add to ${TAB_LABEL[list]}` })).toBeInTheDocument()
      expect(
        group(list).getByRole('textbox', { name: `Add a task to ${TAB_LABEL[list]}` }),
      ).toBeInTheDocument()
      expect(
        group(list).getByRole('button', { name: `Add to ${TAB_LABEL[list]}` }),
      ).toBeInTheDocument()
      expect(
        group(list).getByRole('button', { name: 'More options for the new task' }),
      ).toBeInTheDocument()
      if (list === 'scheduled') {
        expect(group(list).getByLabelText('On date')).toBeInTheDocument()
        expect(collapsedDateInput()).toHaveAttribute('id', 'add-when-date')
      }
      if (list === 'waiting') {
        await openMore('waiting')
        expect(
          group('waiting').getByLabelText('Waiting for who (new task)'),
        ).toBeInTheDocument()
      }
      // M17: the new names this milestone adds.
      if (list === 'next') {
        await openMore('next')
        expect(group('next').getByRole('tablist', { name: 'When mode' })).toBeInTheDocument()
        expect(group('next').getByText('Defer until')).toBeInTheDocument()
      }
      if (list === 'scheduled') {
        await openMore('scheduled')
        await userEvent.click(group('scheduled').getByRole('tab', { name: 'On a date' }))
        await userEvent.click(group('scheduled').getByRole('button', { name: 'add a time' }))
        await userEvent.click(group('scheduled').getByRole('button', { name: 'add an end' }))
        expect(group('scheduled').getByLabelText('On end time')).toBeInTheDocument()
      }
      view.unmount()
    }
  })

  it('switchingIntoAndOutOfScheduledReusesTheSameTitleInput', async () => {
    const view = render(<Engage filters={filters('next')} />)
    await settle()
    await typeTitle('next', 'Buy milk')
    const before = group('next').getByRole('textbox', { name: 'Add a task to Next' })

    view.rerender(<Engage filters={filters('scheduled')} />)
    await settle()
    const duringScheduled = group('scheduled').getByRole('textbox', {
      name: 'Add a task to Scheduled',
    })
    expect(duringScheduled).toBe(before)
    expect(duringScheduled).toHaveValue('Buy milk')

    view.rerender(<Engage filters={filters('next')} />)
    await settle()
    const after = group('next').getByRole('textbox', { name: 'Add a task to Next' })
    expect(after).toBe(before)
    expect(after).toHaveValue('Buy milk')
  })
})
