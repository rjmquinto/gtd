// M11 — the row Edit panel (title, note, contexts) on Engage, plus the
// Enter/Space-yields-to-a-focused-control fix (§2.7) that ships in the same
// milestone. See docs/m11-edit-contexts-design.md.
//
// Scope every chip query: <Engage> also renders FilterBar, whose chips are
// buttons with the SAME names and their own aria-pressed. Every panel query
// goes through `within(getByRole('group', { name: 'Editing <title>' }))`, and
// every row query through `within(<that row's listitem>)`.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Engage } from './Engage'
import { GlobalKeys } from '../GlobalKeys'
import { PrimaryInputProvider } from '../PrimaryInputContext'
import { db, type ContextRow } from '../../db/schema'
import {
  ROW_HEAD,
  ROW_LINE,
  ROW_META,
  ROW_STATUS,
  ROW_TITLE,
  ROW_TITLE_LINE,
} from '../item/rowLayout'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'
import { signIn } from '../../test/helpers'
import type { EngageFilters } from '../../routes'
import { ProjectDetail } from '../project/ProjectDetail'

async function waitForContext(name: string): Promise<ContextRow> {
  return waitFor(async () => {
    const row = await db.contexts.where('name').equals(name).first()
    if (!row) throw new Error(`context ${name} not found yet`)
    return row
  })
}

const nextFilters: EngageFilters = { list: 'next', contextIds: [], untagged: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
})

describe('M11 §2.7 — Enter yields to a focused control on Engage', () => {
  it('enterOnAFocusedFilterTabCompletesNothing', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    await seedItem({ id: 'y', title: 'Y', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')
    await screen.findByText('Y')

    // `/` focuses the filter bar's first button — the "Next" tab.
    const nextTab = screen.getByRole('tab', { name: 'Next' })
    nextTab.focus()
    fireEvent.keyDown(document.body, { key: 'Enter', bubbles: true, cancelable: true })
    await settle()

    expect((await db.items.get('x'))?.status).toBe('next_action')
    expect((await db.items.get('y'))?.status).toBe('next_action')
    expect(screen.queryByRole('status')).toBeNull() // no UndoBar
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('M11 §2.9 — the Engage row is a fixed one-line row', () => {
  it('engageRowTitleTruncatesAndMetaLineNeverWraps', async () => {
    const bigTitle = 'x'.repeat(500)
    const who = 'w'.repeat(200)
    await seedProject({ id: 'P', title: 'Kitchen renovation project' })
    await seedItem({
      id: 'x',
      title: bigTitle,
      status: 'waiting_for',
      delegated_to: who,
      project_id: 'P',
      occurrence_date: '2026-03-10T14:00',
      rrule: null,
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
      ['c4', '@d'],
      ['c5', '@e'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    const titleSpan = await screen.findByTitle(bigTitle)
    const row = titleSpan.closest('li')!

    expect(row.className).not.toMatch(/flex-wrap/)
    const lineDiv = row.firstElementChild as HTMLElement
    expect(lineDiv.className).toBe(ROW_LINE)

    expect(titleSpan.className).toContain(ROW_TITLE)
    // titleSpan.parentElement is now the ROW_TITLE_BOX div; the loose
    // min-w-0 match holds on both (M12).
    expect(titleSpan.parentElement!.className).toMatch(/\bmin-w-0\b/)
    const titleLine = titleSpan.parentElement!.parentElement as HTMLElement
    expect(titleLine.className).toBe(ROW_TITLE_LINE)

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    expect(metaLine.className).toBe(ROW_META)

    // ROW_HEAD is ROW_META's protected first child — it never wraps.
    const head = metaLine.firstElementChild as HTMLElement
    expect(head.className).toBe(ROW_HEAD)

    // Filter by DIRECT text, not full textContent — the "+N" span's own
    // direct text is "+4", but its full (recursive) textContent also
    // includes its sr-only child's name list.
    const visibleText = (el: Element): string =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
    const chips = Array.from(head.querySelectorAll('span'))
      .map((s) => ({ el: s, text: visibleText(s) }))
      .filter(({ text }) => text.startsWith('@') || text.startsWith('+'))
    // Engage shows ONE chip plus "+(n-1)" — the project view shows two (E16
    // becomes "Engage one chip +4, project two +3").
    expect(chips.map((c) => c.text)).toEqual(['@a', '+4'])
    // "+4" must sit directly inside ROW_HEAD — there is no wrapper element
    // to nest it inside (the architect's R1 gap-1 ruling).
    const overflowChip = chips[chips.length - 1].el
    expect(overflowChip.parentElement).toBe(head)
    // The "+N" overflow's sr-only child (found in a real browser to escape an
    // unpositioned overflow-hidden ancestor and widen the whole page — R1
    // gap 1 follow-up) must live inside ROW_HEAD, which is `overflow-hidden`.
    // jsdom cannot lay out or measure real overflow/scrollWidth, so the
    // browser measurement itself is M-25 (docs/operations.md), not this test.
    const srOnly = overflowChip.querySelector('.sr-only')!
    expect(head.contains(srOnly)).toBe(true)
    expect(metaLine.className).toMatch(/\brelative\b/)
    expect(head.className).toMatch(/\boverflow-hidden\b/)

    // The primary date badge is the head's first child.
    const primaryBadge = head.firstElementChild as HTMLElement
    expect(primaryBadge.className).toMatch(/\bmin-w-0\b/)
    expect(primaryBadge.className).toMatch(/\bshrink\b/)
    expect(primaryBadge.className).toMatch(/\btruncate\b/)

    const projectChip = within(metaLine).getByText('Kitchen renovation project')
    expect(projectChip.className).toMatch(/\bmax-w-\[8rem\]/)
    expect(projectChip.className).toMatch(/\bshrink-0\b/)
    expect(projectChip.className).toMatch(/\btruncate\b/)
    expect(projectChip.className).not.toMatch(/\bmin-w-0\b/)
    expect(projectChip.parentElement).toBe(metaLine)
    // The status wrapper is empty now — the who moved to the title line.
    const statusWrapper = projectChip.previousElementSibling as HTMLElement
    expect(statusWrapper.className).toBe(ROW_STATUS)
    expect(statusWrapper.childNodes).toHaveLength(0)

    // The 200-character who is on the title line, in the who chip's own text
    // span (M12 §3.5).
    const whoChip = titleLine.lastElementChild as HTMLElement
    const whoText = within(whoChip).getByText(who)
    expect(whoText.className).toBe('min-w-0 truncate')

    await settle()
  })
})

// ===========================================================================
// R3 — Engage drops "synced"; the meta line is a protected head and a
// droppable tail
// ===========================================================================

describe('R3 — Engage rows drop "synced"', () => {
  it('engageSyncedRowShowsNoStatusWord', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')!
    await settle()

    expect(within(row).queryByText('synced')).toBeNull()
    expect(within(row).queryByText('pending')).toBeNull()

    const line = row.firstElementChild as HTMLElement
    const children = Array.from(line.children) as HTMLElement[]
    expect(children.map((c) => c.tagName)).toEqual(['SPAN', 'DIV', 'BUTTON'])
    expect(children[2]).toHaveAccessibleName('Actions for X')

    for (const el of Array.from(row.querySelectorAll<HTMLElement>('*'))) {
      expect(el.className).not.toMatch(/\btext-green-600\b/)
    }
    const srOnlyNodes = row.querySelectorAll('.sr-only')
    expect(srOnlyNodes).toHaveLength(1)
    expect(srOnlyNodes[0].parentElement!.textContent?.startsWith('+2')).toBe(true)
  })

  it('engagePendingWordIsAnAmberSpanBeforeTheMenu', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    await seedItem({ id: 'y', title: 'Y', status: 'next_action' })
    await seedItem({ id: 'z', title: 'Z', status: 'next_action' })
    await seedContext('home', '@home')
    await seedLink('ly', 'y', 'home')

    await db.outbox.add({
      kind: 'item',
      id: 'x',
      updated_at: (await db.items.get('x'))!.updated_at,
      attempts: 0,
      last_error: null,
    })
    await db.outbox.add({
      kind: 'item_context',
      id: 'ly',
      updated_at: (await db.item_contexts.get('ly'))!.updated_at,
      attempts: 0,
      last_error: null,
    })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')
    await screen.findByText('Y')
    await screen.findByText('Z')
    await settle()

    for (const title of ['X', 'Y']) {
      const row = screen.getByText(title).closest('li')!
      const pending = within(row).getByText('pending')
      expect(pending.tagName).toBe('SPAN')
      expect(pending.className).toBe('shrink-0 text-xs text-amber-600')
      expect(pending.parentElement).toBe(row.firstElementChild)
      expect(pending.nextElementSibling).toHaveAccessibleName(`Actions for ${title}`)
    }
    const zRow = screen.getByText('Z').closest('li')!
    expect(within(zRow).queryByText('pending')).toBeNull()
    expect(within(zRow).queryByText('synced')).toBeNull()
  })

  it('engagePendingToSyncedRemovesTheWordAndKeepsTheRowLine', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    await db.outbox.add({
      kind: 'item',
      id: 'x',
      updated_at: (await db.items.get('x'))!.updated_at,
      attempts: 0,
      last_error: null,
    })

    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')! as HTMLElement
    await screen.findByText('pending')
    const line = row.firstElementChild as HTMLElement
    const liClassBefore = row.className
    const lineClassBefore = line.className
    const menuBefore = screen.getByRole('button', { name: 'Actions for X' })
    const menuClassBefore = menuBefore.className

    // Mirror a push's compare-and-clear: the outbox entry goes, nothing else.
    await db.outbox.where('[kind+id]').equals(['item', 'x']).delete()

    await waitFor(() => expect(within(row).queryByText('pending')).toBeNull())
    expect(within(row).queryByText('synced')).toBeNull()
    expect(row.className).toBe(liClassBefore)
    expect(line.className).toBe(lineClassBefore)
    const childrenAfter = Array.from(line.children) as HTMLElement[]
    expect(childrenAfter).toHaveLength(3)
    expect(childrenAfter[2]).toHaveAccessibleName('Actions for X')
    expect(childrenAfter[2].className).toBe(menuClassBefore)
  })

  it('engageMetaLineIsAProtectedHeadAndADroppableTail', async () => {
    await seedProject({ id: 'P', title: 'Kitchen' })
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'waiting_for',
      delegated_to: 'Alex',
      project_id: 'P',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
      series_id: 'series-x',
    })
    // A second open instance of the same series — the duplicate count.
    await seedItem({
      id: 'x2',
      title: 'X2',
      status: 'next_action',
      series_id: 'series-x',
      occurrence_date: '2026-03-16T14:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    const row = (await screen.findByText('X')).closest('li')!
    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    const metaChildren = Array.from(metaLine.children) as HTMLElement[]

    const head = metaChildren[0]
    expect(head.tagName).toBe('SPAN')
    const status = metaChildren[1]
    expect(status.childNodes).toHaveLength(0)
    const projectChip = metaChildren[2]
    expect(projectChip.textContent).toBe('Kitchen')
    const repeatBadge = metaChildren[3]
    expect(repeatBadge.textContent).toMatch(/^Repeats/)
    const dupBadge = metaChildren[4]
    expect(dupBadge.textContent).toBe('Repeating: 2 open — keep one')
    expect(metaChildren).toHaveLength(5)

    // The title line ends with the who chip (M12 §3.5).
    const titleLine = (await screen.findByTitle('X')).parentElement!.parentElement as HTMLElement
    const whoChip = titleLine.lastElementChild as HTMLElement
    expect(whoChip.textContent).toBe('Waiting for Alex')

    const headChildren = Array.from(head.children) as HTMLElement[]
    // R4: the repeat marker leads the head, amber and named for the
    // duplicated series, ahead of the occurrence badge.
    const marker = headChildren[0]
    expect(marker).toHaveAttribute('role', 'img')
    expect(marker.className).toMatch(/\btext-amber-700\b/)
    expect(marker.getAttribute('aria-label')).toMatch(/— 2 open, keep one$/)
    expect(headChildren[1].textContent).not.toMatch(/^On /)
    expect(headChildren[1].className).toMatch(/min-w-0 shrink truncate$/)
    expect(headChildren[2].textContent).toBe('@a')
    expect(headChildren[3].textContent?.startsWith('+2')).toBe(true)
    expect(headChildren).toHaveLength(4)

    for (const b of [repeatBadge, dupBadge]) {
      expect(b.className).toMatch(/\bshrink-0\b/)
      expect(b.className).not.toMatch(/\btruncate\b/)
      expect(b.className).not.toMatch(/\bmin-w-0\b/)
    }
  })

  it('engageStatusWrapperIsEmptyWithoutAStatus', async () => {
    await seedProject({ id: 'P', title: 'Kitchen' })
    await seedItem({ id: 'x', title: 'X', status: 'next_action', project_id: 'P' })

    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')!
    const projectChip = await within(row).findByText('Kitchen')
    const status = projectChip.previousElementSibling as HTMLElement
    expect(status.className).toMatch(/\bempty:hidden\b/)
    expect(status.childNodes).toHaveLength(0)
    expect(status.nextElementSibling).toBe(projectChip)
  })

  it('engageRepeatingRowShowsTheMarkerBeforeTheDate', async () => {
    await seedItem({
      id: 'w',
      title: 'W',
      status: 'next_action',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'w', id)
    }
    await seedItem({
      id: 'o',
      title: 'O',
      status: 'next_action',
      occurrence_date: '2026-03-10T09:00',
      rrule: null,
    })

    // M14: both seeded rows carry an occurrence, so they are Scheduled rows.
    render(<Engage filters={{ list: 'scheduled', contextIds: [], untagged: false }} />)
    const wRow = (await screen.findByText('W')).closest('li')!
    await within(wRow).findByText('@a')
    const wHead = (within(wRow).getByText('@a').closest('div')!
      .firstElementChild) as HTMLElement
    const wHeadChildren = Array.from(wHead.children) as HTMLElement[]
    expect(wHeadChildren[0]).toHaveAttribute('role', 'img')
    expect(wHeadChildren[0].getAttribute('aria-label')).toMatch(/^Repeats every week on /)
    expect(wHeadChildren[1].textContent).not.toMatch(/^On /)
    expect(wHeadChildren[2].textContent).toBe('@a')
    expect(wHeadChildren[3].textContent?.startsWith('+2')).toBe(true)

    const oRow = (await screen.findByText('O')).closest('li')!
    const oMeta = within(oRow).getByText(/^On /).closest('div')!
    expect(oMeta.querySelector('[role="img"]')).toBeNull()
  })
})

// ===========================================================================
// M13 §4.5/§4.9 — row layout after the `⋯` swap
// ===========================================================================

describe('M13 — row layout after the menu swap', () => {
  it('engageSyncedRowLineIsCheckboxMainAndTheMenu', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')!
    await settle()

    const line = row.firstElementChild as HTMLElement
    const children = Array.from(line.children) as HTMLElement[]
    expect(children.map((c) => c.tagName)).toEqual(['SPAN', 'DIV', 'BUTTON'])
    expect(children[2]).toHaveAccessibleName('Actions for X')
    expect(within(row).queryByText('synced')).toBeNull()
    expect(within(row).queryByText('pending')).toBeNull()

    const srOnlyNodes = row.querySelectorAll('.sr-only')
    expect(srOnlyNodes).toHaveLength(1)
    expect(srOnlyNodes[0].parentElement!.textContent?.startsWith('+2')).toBe(true)
  })

  it('engagePendingRowShowsPendingBeforeTheMenu', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    await seedItem({ id: 'y', title: 'Y', status: 'next_action' })
    await seedContext('home', '@home')
    await seedLink('ly', 'y', 'home')

    await db.outbox.add({
      kind: 'item',
      id: 'x',
      updated_at: (await db.items.get('x'))!.updated_at,
      attempts: 0,
      last_error: null,
    })
    await db.outbox.add({
      kind: 'item_context',
      id: 'ly',
      updated_at: (await db.item_contexts.get('ly'))!.updated_at,
      attempts: 0,
      last_error: null,
    })

    await seedItem({ id: 'z', title: 'Z', status: 'next_action' })

    render(<Engage filters={nextFilters} />)
    await screen.findByText('X')
    await screen.findByText('Y')
    await screen.findByText('Z')
    await settle()

    for (const title of ['X', 'Y']) {
      const row = screen.getByText(title).closest('li')!
      const line = row.firstElementChild as HTMLElement
      const children = Array.from(line.children) as HTMLElement[]
      expect(children.map((c) => c.tagName)).toEqual(['SPAN', 'DIV', 'SPAN', 'BUTTON'])
      expect(children[2].textContent).toBe('pending')
      expect(children[3]).toHaveAccessibleName(`Actions for ${title}`)
    }

    // L2's second half: a synced sibling carries no status word at all, so its
    // row line is the three-child form.
    const zLine = screen.getByText('Z').closest('li')!.firstElementChild as HTMLElement
    expect(Array.from(zLine.children).map((c) => c.tagName)).toEqual(['SPAN', 'DIV', 'BUTTON'])
    expect(within(zLine).queryByText('pending')).toBeNull()
  })

  it('theMenuButtonHasTheSameNameOnBothScreens', async () => {
    await seedItem({ id: 'x', title: 'Shared Name', status: 'next_action' })
    const engageRender = render(<Engage filters={nextFilters} />)
    const engageRow = (await screen.findByText('Shared Name')).closest('li')!
    const engageBtn = within(engageRow).getByRole('button', { name: 'Actions for Shared Name' })
    engageRender.unmount()

    await seedProject({ id: 'P' })
    await seedItem({ id: 'y', title: 'Shared Name', status: 'next_action', project_id: 'P' })
    render(<ProjectDetail projectId="P" />)
    const projectRow = (await screen.findByText('Shared Name')).closest('li')!
    const projectBtn = within(projectRow).getByRole('button', { name: 'Actions for Shared Name' })

    expect(engageBtn.textContent).toBe('⋯')
    expect(projectBtn.textContent).toBe('⋯')
    expect(engageBtn.className).toBe(projectBtn.className)
  })

  it('theOpenMenuSitsBelowTheRowLineAndLeavesItUnchanged', async () => {
    await seedItem({ id: 'x', title: 'X', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('X')).closest('li')!
    const line = row.firstElementChild as HTMLElement
    const lineClassBefore = line.className
    const childClassesBefore = Array.from(line.children).map((c) => c.className)

    await userEvent.click(within(row).getByRole('button', { name: 'Actions for X' }))

    expect(row.children).toHaveLength(2)
    expect(row.children[0]).toBe(line)
    expect(row.children[1]).toHaveAttribute('aria-label', 'Action menu for X')
    expect(line.className).toBe(lineClassBefore)
    expect(Array.from(line.children).map((c) => c.className)).toEqual(childClassesBefore)
  })

  it('engageMetaLineIsUnchangedByTheMenu', async () => {
    await seedProject({ id: 'P', title: 'Kitchen' })
    await seedItem({
      id: 'x',
      title: 'X',
      status: 'waiting_for',
      delegated_to: 'Alex',
      project_id: 'P',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
      series_id: 'series-x',
    })
    await seedItem({
      id: 'x2',
      title: 'X2',
      status: 'next_action',
      series_id: 'series-x',
      occurrence_date: '2026-03-16T14:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'x', id)
    }

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    const row = (await screen.findByText('X')).closest('li')!
    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    const metaChildren = Array.from(metaLine.children) as HTMLElement[]

    expect(metaLine.className).toBe(ROW_META)
    const head = metaChildren[0]
    expect(head.tagName).toBe('SPAN')
    expect(head.className).toBe(ROW_HEAD)
    const status = metaChildren[1]
    expect(status.className).toBe(ROW_STATUS)
    expect(status.childNodes).toHaveLength(0)
    const projectChip = metaChildren[2]
    expect(projectChip.textContent).toBe('Kitchen')
    const repeatBadge = metaChildren[3]
    expect(repeatBadge.textContent).toMatch(/^Repeats/)
    const dupBadge = metaChildren[4]
    expect(dupBadge.textContent).toBe('Repeating: 2 open — keep one')
    expect(metaChildren).toHaveLength(5)
  })
})

// ===========================================================================
// M11 §7.8 — the row Edit panel on Engage
// ===========================================================================

describe('M11 — Engage row Edit panel', () => {
  async function seedFixture() {
    await seedContext('home', '@home')
    await seedContext('errands', '@errands')
    await seedContext('phone', '@phone')
    await seedItem({ id: 'x', title: 'Email Alex', note: 'n0', status: 'next_action' })
    await seedLink('lx-home', 'x', 'home')
  }

  // The M13 idiom: open the row's `⋯` menu, then click an entry. Located by
  // the row's checkbox, not by its title text — a Dates panel showing the
  // task-name heading duplicates the title text elsewhere on the page.
  async function openMenu(title: string) {
    // Save and Cancel close a panel back to the MENU, not to a closed row
    // (ActionList's onClose sets panel: 'menu'). The `⋯` button toggles, so
    // clicking it in that state SHUTS the menu. Click only when it is not
    // already showing — with a dates or edit panel open the menu is absent,
    // so engageOnePanelOpenAtATime still clicks, as it must.
    if (!screen.queryByRole('group', { name: `Action menu for ${title}` })) {
      const row = screen.getByRole('checkbox', { name: `Complete ${title}` }).closest('li')!
      await userEvent.click(within(row).getByRole('button', { name: `Actions for ${title}` }))
    }
    return within(screen.getByRole('group', { name: `Action menu for ${title}` }))
  }

  async function openEdit(title = 'Email Alex') {
    const menu = await openMenu(title)
    await userEvent.click(menu.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    const group = within(screen.getByRole('group', { name: `Editing ${title}` }))
    // The panel's liveLinked contexts query resolves asynchronously; flush it
    // before the caller asserts on chip pressed-state (settle.ts hygiene rule
    // 1 — this is the awaited form of "open the panel", not a substitute for
    // an assertion).
    await settle()
    return group
  }

  it('engageRowHasAnEditControl', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')

    const menu = await openMenu('Email Alex')
    expect(
      menu.getByRole('button', { name: 'Edit: title, note, contexts…' }),
    ).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'contexts' })).toBeNull()
    expect(screen.queryByText('contexts')).toBeNull()
  })

  it('engageEditPanelShowsTitleNoteAndContexts', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    expect(group.getByLabelText('Title')).toHaveValue('Email Alex')
    expect(group.getByLabelText('Note')).toHaveValue('n0')
    expect(group.getByRole('button', { name: '@home' })).toHaveAttribute('aria-pressed', 'true')
    expect(group.getByRole('button', { name: '@errands' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(group.getByRole('button', { name: '@phone' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  // C20 — editPanelKeepsItsTitleFieldFirstAndHasNoHeading (M12 §3.1)
  it('editPanelKeepsItsTitleFieldFirstAndHasNoHeading', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const panel = screen.getByRole('group', { name: 'Editing Email Alex' })
    expect(group.queryByRole('heading', { level: 2 })).toBeNull()
    expect(panel.querySelector('h2')).toBeNull()
    const firstLabelled = group.getByLabelText('Title')
    expect(firstLabelled).toHaveValue('Email Alex')
  })

  it('engageEditPanelDoesNotTakeFocus', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const menu = await openMenu('Email Alex')
    await userEvent.click(menu.getByRole('button', { name: 'Edit: title, note, contexts…' }))

    const group = screen.getByRole('group', { name: 'Editing Email Alex' })
    expect(document.activeElement).not.toBe(within(group).getByLabelText('Title'))
  })

  it('engageContextOnlySaveWritesOnlyLinksInOneTransaction', async () => {
    await seedFixture()
    const before = await db.items.get('x')
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(group.getByRole('button', { name: '@errands' }))

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    // Save's onClick is fire-and-forget; wait for it to actually finish
    // (the panel closes only after editItem resolves) before counting
    // transactions — otherwise a mutation that splits the item op and the
    // link ops into two separate applyLocal calls can read as "1" simply
    // because the second call hasn't happened yet.
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull(),
    )

    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(2)
    expect(await db.outbox.where('kind').equals('item').count()).toBe(0)
    expect(await db.items.get('x')).toEqual(before)
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    const row = screen.getByText('Email Alex').closest('li')!
    await within(row).findByText('@errands')
    expect(within(row).queryByText('@home')).toBeNull()
  })

  it('engageTitleSaveWritesOnlyTheItemRow', async () => {
    await seedFixture()
    const linksBefore = await db.item_contexts.toArray()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'Email Alex re: tiles')
    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull(),
    )

    expect(txSpy).toHaveBeenCalledTimes(1)
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'item', id: 'x' })
    expect(await db.item_contexts.toArray()).toEqual(linksBefore)
    await screen.findByText('Email Alex re: tiles')
  })

  it('engageTitleNoteAndContextsSaveIsOneTransaction', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'New title')
    await userEvent.type(group.getByLabelText('Note'), ' more')
    await userEvent.click(group.getByRole('button', { name: '@errands' }))

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull(),
    )

    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('kind').equals('item').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(1)
    const row = (await db.items.get('x'))!
    expect(row.title).toBe('New title')
    expect(row.note).toBe('n0 more')
    const links = (await db.item_contexts.toArray()).filter((l) => l.live === 1)
    expect(links.map((l) => l.context_id).sort()).toEqual(['errands', 'home'])
  })

  it('engageToggleOnThenOffWritesNothing', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: '@errands' }))

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
  })

  it('engageUntouchedSaveWritesNothing', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    expect(txSpy).not.toHaveBeenCalled()
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageCancelWritesNothing', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'Changed')
    await userEvent.type(group.getByLabelText('Note'), ' more')
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: '@home' }))

    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))

    expect(await db.outbox.count()).toBe(0)
    expect(screen.getByText('Email Alex')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
  })

  it('engageCreateInlineThenSave', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.type(
      group.getByPlaceholderText('Filter or create a context…'),
      '@gym',
    )
    await userEvent.click(group.getByRole('button', { name: 'Create “@gym”' }))

    const gym = await waitForContext('@gym')
    expect(gym.live).toBe(1)
    expect(
      await db.item_contexts.where('context_id').equals(gym.id).count(),
    ).toBe(0)
    // The mirror write and the panel's re-render (onCreated -> touched map)
    // are two independent async sources with no ordering guarantee between
    // them — wait for the DOM, not just the DB.
    await waitFor(() =>
      expect(group.getByRole('button', { name: '@gym' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )

    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    // Save's write and this read are two independent async paths: the click
    // returns before editItem's transaction commits. Wait for the link, don't
    // assume it has landed (the same lesson as the pre-Save wait above; this
    // side was missed, and failed ~2 runs in 12 under load).
    await waitFor(async () => {
      const link = (await db.item_contexts.toArray()).find(
        (l) => l.context_id === gym.id && l.live === 1,
      )
      expect(link).toBeDefined()
    })
  })

  it('engageCreateOverlongShowsAnError', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const longName = 'x'.repeat(101)
    await userEvent.type(group.getByPlaceholderText('Filter or create a context…'), longName)
    const contextsBefore = await db.contexts.count()
    const outboxBefore = await db.outbox.count()
    await userEvent.click(group.getByRole('button', { name: `Create “${longName}”` }))

    expect(await group.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    expect(await db.contexts.count()).toBe(contextsBefore)
    expect(await db.outbox.count()).toBe(outboxBefore)
    // Text kept, panel open.
    expect(
      group.getByPlaceholderText<HTMLInputElement>('Filter or create a context…').value,
    ).toBe(longName)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
  })

  it('engageBlankTitleShowsAnErrorAndWritesNothing', async () => {
    // Two passes: a lone U+0085 (blank by the canonical rule, not by a plain
    // .trim()) and a literal empty string.
    for (const blankTitle of ['', '']) {
      await db.items.clear()
      await db.item_contexts.clear()
      await db.contexts.clear()
      await db.outbox.clear()
      await seedFixture()
      const { unmount } = render(<Engage filters={nextFilters} />)
      await screen.findByText('Email Alex')
      const group = await openEdit()

      const title = group.getByLabelText<HTMLInputElement>('Title')
      await userEvent.clear(title)
      if (blankTitle) fireEvent.change(title, { target: { value: blankTitle } })
      await userEvent.click(group.getByRole('button', { name: '@errands' }))
      await userEvent.click(group.getByRole('button', { name: 'Save' }))

      expect(await group.findByRole('alert')).toHaveTextContent(/title is required/)
      expect(title.value).toBe(blankTitle)
      expect(group.getByRole('button', { name: '@errands' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(await db.outbox.count()).toBe(0)
      expect(
        (await db.item_contexts.toArray()).filter((l) => l.context_id === 'errands'),
      ).toHaveLength(0)
      unmount()
    }
  })

  it('engageOverlongTitleShowsAnErrorAndKeepsTheText', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const longTitle = 'y'.repeat(501)
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), longTitle)
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    expect(await group.findByRole('alert')).toHaveTextContent(/at most 500/)
    expect(group.getByLabelText<HTMLInputElement>('Title').value).toBe(longTitle)
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageSaveFailureIsSurfacedAndThePanelStaysOpen', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'racy title')

    vi.spyOn(db, 'transaction').mockImplementationOnce(
      (() => Promise.reject(new Error('QuotaExceededError'))) as unknown as typeof db.transaction,
    )
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    expect(await group.findByRole('alert')).toHaveTextContent('QuotaExceededError')
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
    expect(group.getByLabelText('Title')).toHaveValue('racy title')
    expect((await db.items.get('x'))!.title).toBe('Email Alex')
  })

  it('engageEnterInTheTitleFieldSaves', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const title = group.getByLabelText('Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'Saved via enter{Enter}')

    await waitFor(async () => expect((await db.items.get('x'))!.title).toBe('Saved via enter'))
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    expect((await db.items.get('x'))!.status).toBe('next_action')
  })

  it('engageEnterWhileComposingDoesNotSave', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const title = group.getByLabelText('Title')
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true })
    await settle()

    expect(await db.outbox.count()).toBe(0)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
  })

  it('engageEnterInTheNoteFieldInsertsANewline', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const note = group.getByLabelText<HTMLTextAreaElement>('Note')
    await userEvent.clear(note)
    await userEvent.type(note, 'a{Enter}b')

    expect(note.value).toBe('a\nb')
    expect(await db.outbox.count()).toBe(0)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
  })

  it('engageEnterInTheContextFilterIsInert', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const filter = group.getByPlaceholderText('Filter or create a context…')
    await userEvent.type(filter, 'ho{Enter}')

    expect(await db.outbox.count()).toBe(0)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
    expect(await db.contexts.count()).toBe(3)
  })

  it('engageVerbsAndGlobalKeysAreQuietWhileTypingInTheEditFields', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    render(
      <PrimaryInputProvider>
        <GlobalKeys route={{ kind: 'engage', filters: nextFilters }} />
        <Engage filters={nextFilters} />
      </PrimaryInputProvider>,
    )
    await screen.findByText('Email Alex')
    const group = await openEdit()
    const title = group.getByLabelText('Title')
    await userEvent.clear(title)

    await userEvent.type(title, 'jg p?/')

    expect(title).toHaveValue('jg p?/')
    const row = screen.getByText('Email Alex') // title unchanged in the row (unsaved)
    expect(row.closest('li')).toHaveAttribute('aria-current', 'true')
    expect(window.location.pathname).toBe('/')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(title)
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageEscapeInTheTitleFieldBlursAndKeepsTheText', async () => {
    await seedFixture()
    render(
      <PrimaryInputProvider>
        <GlobalKeys route={{ kind: 'engage', filters: nextFilters }} />
        <Engage filters={nextFilters} />
      </PrimaryInputProvider>,
    )
    await screen.findByText('Email Alex')
    const group = await openEdit()
    const title = group.getByLabelText('Title')
    await userEvent.type(title, ' typed')

    fireEvent.keyDown(title, { key: 'Escape' })

    expect(document.activeElement).not.toBe(title)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
    expect(title).toHaveValue('Email Alex typed')
    expect(await db.outbox.count()).toBe(0)
  })

  it('engagePullWhileOpenNeverOverwritesAnUntouchedField', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()
    await userEvent.click(group.getByRole('button', { name: '@errands' }))

    // Simulate a pull: mirror-only writes, never through mutate.ts.
    await db.items.update('x', { title: 'Pulled title' })
    await seedLink('lx-phone', 'x', 'phone')
    await db.item_contexts.update('lx-home', { live: 0, deleted_at: '1' })

    await waitFor(() =>
      expect(group.getByRole('button', { name: '@phone' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    expect(group.getByRole('button', { name: '@home' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(group.getByLabelText('Title')).toHaveValue('Email Alex')

    const phoneLinkBefore = await db.item_contexts.get('lx-phone')
    const homeLinkBefore = await db.item_contexts.get('lx-home')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    expect((await db.items.get('x'))!.title).toBe('Pulled title')
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0].kind).toBe('item_context')
    expect(await db.item_contexts.get('lx-phone')).toEqual(phoneLinkBefore)
    expect(await db.item_contexts.get('lx-home')).toEqual(homeLinkBefore)
  })

  it('engageFilteredRowStaysWhileEditing', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    await seedLink('ly-home', 'y', 'home')
    render(<Engage filters={{ list: 'next', contextIds: ['home'], untagged: false }} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'still here')

    expect(screen.getByText('Email Alex')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageFilteredRowLeavesOnSave', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    await seedLink('ly-home', 'y', 'home')
    render(<Engage filters={{ list: 'next', contextIds: ['home'], untagged: false }} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByText('Email Alex')).toBeNull())
    expect(screen.getByText('Second row')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Second row').closest('li')).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('engageFilteredRowKeepingAnotherFilteredContextStays', async () => {
    await seedFixture()
    await seedLink('lx-errands', 'x', 'errands')
    render(<Engage filters={{ list: 'next', contextIds: ['home', 'errands'], untagged: false }} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    // Save returns to the menu (M13), not the bare row.
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull(),
    )
    expect(screen.getByRole('group', { name: 'Action menu for Email Alex' })).toBeInTheDocument()
    const row = screen.getByText('Email Alex').closest('li')!
    await within(row).findByText('@errands')
  })

  it('engageUnfilteredEditNeverRemovesTheRow', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'no contexts now')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    await screen.findByText('no contexts now')
    const row = screen.getByText('no contexts now').closest('li')!
    await waitFor(() => expect(within(row).queryByText('@home')).toBeNull())
  })

  it('engageTitleEditKeepsTheRowInPlace', async () => {
    await seedItem({ id: 'p', title: 'P row', status: 'next_action' })
    await seedFixture()
    await seedItem({ id: 'q', title: 'Q row', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const rowTitle = (li: Element): string | null =>
      li.querySelector('[title]')?.getAttribute('title') ?? null
    const before = screen.getAllByRole('listitem').map(rowTitle)
    expect(before).toEqual(['P row', 'Email Alex', 'Q row'])

    const group = await openEdit()
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'AAA')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    await screen.findByText('AAA')
    expect(screen.getAllByRole('listitem').map(rowTitle)).toEqual([
      'P row',
      'AAA',
      'Q row',
    ])
  })

  it('engageOnePanelOpenAtATime', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')

    const xMenu1 = await openMenu('Email Alex')
    await userEvent.click(xMenu1.getByRole('button', { name: 'Dates: defer, when…' }))
    await screen.findByLabelText('Defer until')

    const xMenu2 = await openMenu('Email Alex')
    await userEvent.click(xMenu2.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    expect(screen.queryByLabelText('Defer until')).toBeNull()
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()

    const yMenu = await openMenu('Second row')
    await userEvent.click(yMenu.getByRole('button', { name: 'Edit: title, note, contexts…' }))
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Editing Second row' })).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageAPanelWhoseRowLeftDoesNotReopenWhenItReturns', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    await openEdit()

    await db.items.update('x', { status: 'done' })
    await waitFor(() => expect(screen.queryByText('Email Alex')).toBeNull())

    await db.items.update('x', { status: 'next_action' })
    await screen.findByText('Email Alex')

    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    expect(screen.queryByLabelText('Defer until')).toBeNull()
  })

  it('engageCompletionIsDisabledWhileTheRowsEditPanelIsOpen', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'typed but unsaved')

    const xCheckbox = screen.getByRole('checkbox', { name: 'Complete Email Alex' })
    expect(xCheckbox).toBeDisabled()
    await userEvent.click(xCheckbox)
    expect((await db.items.get('x'))!.status).toBe('next_action')

    // Blur the title field so isTyping() is false and Enter actually reaches
    // ActionList's key handler — document.body.focus() is a no-op while an
    // <input> holds focus, which let this test pass even with the Edit-panel
    // skip guard removed.
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    fireEvent.keyDown(document.body, { key: 'Enter' })
    await settle()
    expect((await db.items.get('x'))!.status).toBe('next_action')
    expect(group.getByLabelText('Title')).toHaveValue('typed but unsaved')
    expect(screen.queryByRole('status')).toBeNull() // no UndoBar

    const yCheckbox = screen.getByRole('checkbox', { name: 'Complete Second row' })
    await userEvent.click(yCheckbox)
    await waitFor(async () => expect((await db.items.get('y'))!.status).toBe('done'))

    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('checkbox', { name: 'Complete Email Alex' })).not.toBeDisabled()
  })

  it('engageEnterOnAFocusedChipTogglesItAndCompletesNothing', async () => {
    await seedFixture()
    await seedItem({ id: 'y', title: 'Second row', status: 'next_action' })
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    const errandsChip = group.getByRole('button', { name: '@errands' })
    errandsChip.focus()
    // userEvent (not fireEvent) so Enter's native "activate the focused
    // button" behaviour actually fires — this is what the real bug depended
    // on: jsdom's plain keydown dispatch does not click a button by itself.
    await userEvent.keyboard('{Enter}')

    expect(errandsChip).toHaveAttribute('aria-pressed', 'true')
    expect((await db.items.get('x'))!.status).toBe('next_action')
    expect((await db.items.get('y'))!.status).toBe('next_action')
    expect(screen.queryByRole('status')).toBeNull()
    expect(await db.outbox.where('kind').equals('item').count()).toBe(0)
  })

  it('engageEnterOnSaveSavesAndCompletesNothing', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    const saveBtn = group.getByRole('button', { name: 'Save' })
    saveBtn.focus()
    await userEvent.keyboard('{Enter}')

    await waitFor(async () =>
      expect(
        (await db.item_contexts.toArray()).some(
          (l) => l.context_id === 'errands' && l.live === 1,
        ),
      ).toBe(true),
    )
    expect(screen.queryByRole('group', { name: 'Editing Email Alex' })).toBeNull()
    expect((await db.items.get('x'))!.status).toBe('next_action')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('engagePendingBadgeShowsForAnOfflineContextEdit', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')
    const row = screen.getByText('Email Alex').closest('li')!
    await settle()
    // R3: synced is the default, unmarked state — neither word shows.
    expect(within(row).queryByText('synced')).toBeNull()
    expect(within(row).queryByText('pending')).toBeNull()

    const group = await openEdit()
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    await within(row).findByText('pending')
  })

  it('engageRowContextChipsAreStillInert', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('Email Alex')).closest('li')!
    const chip = await within(row).findByText('@home')

    expect(chip.tagName).toBe('SPAN')
    expect(chip).not.toHaveAttribute('role')
    expect(within(row).queryByRole('button', { name: '@home' })).toBeNull()

    const before = await db.items.get('x')
    await userEvent.click(chip)
    await settle()
    expect(await db.items.get('x')).toEqual(before)
    expect(await db.outbox.count()).toBe(0)
  })

  it('engageEditIssuesZeroFetches', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    await screen.findByText('Email Alex')

    let group = await openEdit()
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'edited once')
    await userEvent.type(
      group.getByPlaceholderText('Filter or create a context…'),
      '@gym',
    )
    await userEvent.click(group.getByRole('button', { name: 'Create “@gym”' }))
    // Creating a context CLEARS the filter box inside the picker, and only
    // then does the full chip list come back. Reaching for @errands before
    // that re-render finds a list still filtered to "@gym" — the same wait
    // engageCreateInlineThenSave already does.
    await waitFor(() =>
      expect(group.getByRole('button', { name: '@gym' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByText('edited once')

    group = await openEdit('edited once')
    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))

    expect(fetch).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// M12 §3.5 — the who rides the title line
// ===========================================================================

describe('M12 — the who on the title line', () => {
  // C31 — waitingRowsCarryTheWhoOnTheTitleLine
  it('waitingRowsCarryTheWhoOnTheTitleLine', async () => {
    await seedItem({
      id: 'X',
      title: 'follow up',
      status: 'waiting_for',
      delegated_to: 'Alex',
      occurrence_date: '2020-01-01T00:00',
      rrule: null,
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'X', id)
    }

    render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
    const titleSpan = await screen.findByTitle('follow up')
    const row = titleSpan.closest('li')!
    const titleLine = titleSpan.parentElement!.parentElement as HTMLElement
    expect(titleLine.className).toBe(
      'flex h-6 min-w-0 items-center gap-2 overflow-hidden',
    )
    expect(titleLine.children).toHaveLength(2)
    const titleBox = titleLine.children[0] as HTMLElement
    expect(titleBox.className).toBe('min-w-0 flex-auto')
    expect(titleBox.contains(titleSpan)).toBe(true)

    const whoChip = titleLine.children[1] as HTMLElement
    expect(whoChip.className).toBe(
      'relative flex h-4 min-w-[3.5rem] max-w-[7rem] shrink-[100000] items-center gap-0.5 rounded bg-gray-200 px-1 text-xs',
    )
    expect(whoChip.textContent).toBe('Waiting for Alex')
    expect(within(whoChip).getByText('Alex').tagName).toBe('SPAN')

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    const status = metaLine.children[1] as HTMLElement
    expect(status.className).toBe(ROW_STATUS)
    expect(status.childNodes).toHaveLength(0)

    expect(
      Array.from(row.querySelectorAll('*')).some((el) =>
        (el.textContent ?? '').startsWith('waiting ·'),
      ),
    ).toBe(false)
  })

  // C32 — theWhoFollowsTheRowIntoWaitingAndTheProjectView (M14: waiting
  // always wins — a deferred waiting row is in Waiting, not Scheduled)
  it('theWhoFollowsTheRowIntoWaitingAndTheProjectView', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0)) // Mon 2026-06-15
    try {
      await seedItem({
        id: 'B',
        title: 'ping the vendor',
        status: 'waiting_for',
        delegated_to: 'Bea',
        defer_date: '2026-06-16',
      })

      const engage = render(<Engage filters={{ list: 'waiting', contextIds: [], untagged: false }} />)
      const bSpan = await screen.findByTitle('ping the vendor')
      const bRow = bSpan.closest('li')!
      const bTitleLine = bSpan.parentElement!.parentElement as HTMLElement
      const bWhoChip = bTitleLine.lastElementChild as HTMLElement
      expect(bWhoChip.textContent).toBe('Waiting for Bea')
      const bHead = within(bRow).getByText(/^From /)
      expect(bHead.textContent).toBe('From Tue 16 Jun')
      engage.unmount()

      await seedProject({ id: 'P', status: 'active' })
      await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
      await seedItem({
        id: 'A',
        title: 'chase the invoice',
        status: 'waiting_for',
        delegated_to: 'Alex',
        project_id: 'P',
        sort_key: 2,
      })

      render(<ProjectDetail projectId="P" />)
      const aSpan = await screen.findByTitle('chase the invoice')
      const aTitleLine = aSpan.parentElement!.parentElement as HTMLElement
      const aWhoChip = aTitleLine.lastElementChild as HTMLElement
      expect(aWhoChip.textContent).toBe('Waiting for Alex')
    } finally {
      vi.useRealTimers()
    }
  })

  // C35 — nonWaitingRowsKeepATitleOnlyTitleLine
  it('nonWaitingRowsKeepATitleOnlyTitleLine', async () => {
    await seedItem({ id: 'n', title: 'plain next', status: 'next_action' })
    await seedItem({ id: 's', title: 'parked one', status: 'someday' })

    const nextRender = render(<Engage filters={{ list: 'next', contextIds: [], untagged: false }} />)
    const nSpan = await screen.findByTitle('plain next')
    const nTitleLine = nSpan.parentElement!.parentElement as HTMLElement
    expect(nTitleLine.children).toHaveLength(1)
    nextRender.unmount()

    render(<Engage filters={{ list: 'someday', contextIds: [], untagged: false }} />)
    const sSpan = await screen.findByTitle('parked one')
    const sTitleLine = sSpan.parentElement!.parentElement as HTMLElement
    expect(sTitleLine.children).toHaveLength(1)
    const sRow = sSpan.closest('li')!
    expect(within(sRow).getByText('someday')).toBeInTheDocument()
  })
})
