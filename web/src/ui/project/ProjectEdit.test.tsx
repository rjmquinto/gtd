// M11 — the row Edit panel (title, note, contexts) in the project view. See
// docs/m11-edit-contexts-design.md.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectDetail } from './ProjectDetail'
import { db } from '../../db/schema'
import { ROW_HEAD, ROW_LINE, ROW_META, ROW_STATUS, ROW_TITLE } from '../item/rowLayout'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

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

describe('M11 §2.10 — the date and who panels report errors as alerts', () => {
  it('datesAndWaitingPanelErrorsAreAlerts', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'X', title: 'row x', status: 'next_action', project_id: 'P', sort_key: 1 })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    // Waiting-for panel: an over-long who throws and renders role="alert".
    await userEvent.click(screen.getByRole('button', { name: 'Actions for row x' }))
    await userEvent.click(screen.getByRole('button', { name: 'Waiting for…' }))
    const who = await screen.findByLabelText('Waiting for who')
    // Paste, not type: one key per character is seconds on a slow runner.
    await userEvent.click(who)
    await userEvent.paste('w'.repeat(201))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 200/)

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // Dates panel: a transaction failure throws and renders role="alert".
    // Cancel returned to the ⋯ menu, so it is already open. M12: an
    // UNTOUCHED Save now writes nothing at all (E19), so the panel needs an
    // actual change before Save opens a transaction for the mock to reject.
    await userEvent.click(screen.getByRole('button', { name: 'Dates: defer, when…' }))
    await screen.findByLabelText('Defer until')
    await userEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
    vi.spyOn(db, 'transaction').mockImplementationOnce(
      (() =>
        Promise.reject(new Error('QuotaExceededError'))) as unknown as typeof db.transaction,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('QuotaExceededError')
  })
})

describe('M11 §2.9 — project rows show context chips on a fixed one-line row', () => {
  it('projectRowShowsContextChips', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'R', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'D', title: 'done row', status: 'done', project_id: 'P', sort_key: 3, completed_at: '1' })
    await seedContext('home', '@home')
    await seedContext('errands', '@errands')
    await seedLink('l1', 'R', 'home')
    await seedLink('l2', 'R', 'errands')
    await seedLink('l3', 'D', 'home')

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    // Leaf spans only — a naive `span` scan also matches the ContextChips
    // names-group WRAPPER (itself a <span>, R1 gap 1), whose concatenated
    // textContent also starts with '@'.
    const leafChips = (root: ParentNode): HTMLElement[] =>
      Array.from(root.querySelectorAll<HTMLElement>('span')).filter(
        (s) => s.children.length === 0 && s.textContent?.startsWith('@'),
      )

    const rRow = screen.getByText('other').closest('li')!
    await within(rRow).findByText('@errands')
    expect(within(rRow).getByText('@errands')).toBeInTheDocument()
    expect(within(rRow).getByText('@home')).toBeInTheDocument()
    // sorted: @errands before @home
    const rChips = leafChips(rRow)
    expect(rChips.map((c) => c.textContent)).toEqual(['@errands', '@home'])

    const lRow = screen.getByText('lead').closest('li')!
    expect(within(lRow).queryByText(/^@/)).toBeNull()

    await userEvent.click(screen.getByText('1 completed'))
    const dRow = await screen.findByText('done row')
    const dLi = dRow.closest('li')!
    expect(within(dLi).getByText('@home')).toBeInTheDocument()

    for (const row of [rRow, dLi]) {
      expect(row.querySelector('button')?.textContent).not.toMatch(/^@/)
      for (const chip of leafChips(row)) {
        expect(chip.tagName).toBe('SPAN')
        expect(chip).not.toHaveAttribute('role')
      }
    }
  })

  it('projectRowTitleTruncatesAndMetaLineNeverWraps', async () => {
    const bigTitle = 'x'.repeat(500)
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'lead',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
    })
    await seedItem({
      id: 'R',
      title: bigTitle,
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      defer_date: '2099-01-01',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
      ['c4', '@d'],
      ['c5', '@e'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'R', id)
    }

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const titleSpan = await screen.findByTitle(bigTitle)
    const row = titleSpan.closest('li')!
    expect(row.className).not.toMatch(/flex-wrap/)
    const lineDiv = row.firstElementChild as HTMLElement
    expect(lineDiv.className).toBe(ROW_LINE)
    expect(titleSpan.className).toContain(ROW_TITLE)
    expect(titleSpan.parentElement!.className).toMatch(/\bmin-w-0\b/)

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    expect(metaLine.className).toBe(ROW_META)

    // ROW_HEAD is ROW_META's protected first child — it never wraps.
    const head = metaLine.firstElementChild as HTMLElement
    expect(head.className).toBe(ROW_HEAD)

    const visibleText = (el: Element): string =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
    const chips = Array.from(head.querySelectorAll('span'))
      .map((s) => ({ el: s, text: visibleText(s) }))
      .filter(({ text }) => text.startsWith('@') || text.startsWith('+'))
    expect(chips.map((c) => c.text)).toEqual(['@a', '@b', '+3'])
    // "+3" must sit directly inside ROW_HEAD — there is no wrapper element
    // to nest it inside (the architect's R1 gap-1 ruling).
    expect(chips[chips.length - 1].el.parentElement).toBe(head)

    // R is deferred, so the head's first child is the primary (deferred)
    // date badge, followed by the two chips and "+N".
    const primaryBadge = head.firstElementChild as HTMLElement
    expect(primaryBadge.textContent).toBe('From Thu 1 Jan')
    expect(primaryBadge.className).toMatch(/\bmin-w-0\b/)
    expect(primaryBadge.className).toMatch(/\bshrink\b/)
    expect(primaryBadge.className).toMatch(/\btruncate\b/)
    expect(head.children).toHaveLength(4)
  })

  it('projectMetaLineIsAProtectedHeadAndADroppableTail', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({
      id: 'L',
      title: 'lead',
      status: 'next_action',
      project_id: 'P',
      sort_key: 1,
    })
    await seedItem({
      id: 'R',
      title: 'row r',
      status: 'waiting_for',
      delegated_to: 'Alex',
      project_id: 'P',
      sort_key: 2,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
    })
    for (const [id, name] of [
      ['c1', '@a'],
      ['c2', '@b'],
      ['c3', '@c'],
      ['c4', '@d'],
    ] as const) {
      await seedContext(id, name)
      await seedLink(`l-${id}`, 'R', id)
    }

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const row = (await screen.findByText('row r')).closest('li')!
    await within(row).findByText('@a')
    const metaLine = within(row).getByText('@a').closest('div')!
    const metaChildren = Array.from(metaLine.children) as HTMLElement[]

    const head = metaChildren[0]
    expect(head.tagName).toBe('SPAN')
    const status = metaChildren[1]
    expect(status.className).toBe(ROW_STATUS)
    expect(status.childNodes).toHaveLength(0)
    // The title line ends with the who chip (M12 §3.5).
    const titleLine = (await screen.findByTitle('row r')).parentElement!.parentElement as HTMLElement
    const whoChip = titleLine.lastElementChild as HTMLElement
    expect(whoChip.textContent).toBe('Waiting for Alex')
    const repeatBadge = metaChildren[2]
    expect(repeatBadge.textContent).toMatch(/^Repeats/)
    // No project chip on a project row.
    expect(metaChildren).toHaveLength(3)

    const headChildren = Array.from(head.children) as HTMLElement[]
    // R4: the repeat marker leads the head, gray (no duplicate here), ahead
    // of the occurrence badge.
    const marker = headChildren[0]
    expect(marker).toHaveAttribute('role', 'img')
    expect(marker.className).toMatch(/\btext-gray-600\b/)
    expect(marker.getAttribute('aria-label')).toBe(repeatBadge.textContent)
    expect(headChildren[1].textContent).not.toMatch(/^On /)
    expect(headChildren[1].className).toMatch(/min-w-0 shrink truncate$/)
    expect(headChildren[2].textContent).toBe('@a')
    expect(headChildren[3].textContent).toBe('@b')
    expect(headChildren[4].textContent?.startsWith('+2')).toBe(true)
    expect(headChildren).toHaveLength(5)

    expect(repeatBadge.className).toMatch(/\bshrink-0\b/)
    expect(repeatBadge.className).not.toMatch(/\btruncate\b/)
    expect(repeatBadge.className).not.toMatch(/\bmin-w-0\b/)
  })

  it('projectRowsHaveNoSyncWord', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'R', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'W', title: 'wait row', status: 'waiting_for', project_id: 'P', sort_key: 3 })
    await seedItem({ id: 'S', title: 'someday row', status: 'someday', project_id: 'P', sort_key: 4 })
    await seedItem({
      id: 'D',
      title: 'done row',
      status: 'done',
      project_id: 'P',
      sort_key: 5,
      completed_at: '1',
    })
    await seedContext('home', '@home')
    await seedLink('l-r-home', 'R', 'home')
    await db.outbox.add({
      kind: 'item',
      id: 'R',
      updated_at: (await db.items.get('R'))!.updated_at,
      attempts: 0,
      last_error: null,
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))
    await screen.findByText('done row')
    await settle()

    expect(screen.queryByText('synced')).toBeNull()
    expect(screen.queryByText('pending')).toBeNull()
  })

  it('projectRepeatingRowShowsTheMarkerBeforeTheDate', async () => {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({
      id: 'W',
      title: 'weekly row',
      status: 'next_action',
      project_id: 'P',
      sort_key: 2,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
    })
    await seedItem({
      id: 'D',
      title: 'done weekly row',
      status: 'done',
      project_id: 'P',
      sort_key: 3,
      completed_at: '1',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
      occurrence_date: '2026-03-09T14:00',
    })

    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const openRow = (await screen.findByText('weekly row')).closest('li')!
    const openBadge = within(openRow).getByText(/^Mon /)
    const openHead = openBadge.parentElement as HTMLElement
    expect(openHead.firstElementChild).toHaveAttribute('role', 'img')

    await userEvent.click(screen.getByText('1 completed'))
    const doneRow = (await screen.findByText('done weekly row')).closest('li')!
    const doneBadge = within(doneRow).getByText(/^Mon /)
    const doneHead = doneBadge.parentElement as HTMLElement
    const doneMarker = doneHead.firstElementChild as HTMLElement
    expect(doneMarker).toHaveAttribute('role', 'img')
    // Inert: not a control — no tab stop, no button role, no handler.
    expect(doneMarker.tagName).toBe('SPAN')
    expect(doneMarker).not.toHaveAttribute('tabindex')
    expect(doneMarker.querySelector('button')).toBeNull()
  })
})


// ===========================================================================
// M11 §7.9 — the row Edit panel in the project view
// ===========================================================================

describe('M11 — project view row Edit panel', () => {
  async function seedFixture() {
    await seedProject({ id: 'P', title: 'P', status: 'active' })
    await seedItem({ id: 'L', title: 'lead', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'R', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })
    await seedItem({ id: 'W', title: 'wait row', status: 'waiting_for', project_id: 'P', sort_key: 3 })
    await seedItem({ id: 'S', title: 'someday row', status: 'someday', project_id: 'P', sort_key: 4 })
    await seedItem({
      id: 'D',
      title: 'done row',
      status: 'done',
      project_id: 'P',
      sort_key: 5,
      completed_at: '1',
    })
    await seedContext('home', '@home')
    await seedContext('errands', '@errands')
    await seedContext('phone', '@phone')
    await seedLink('l-r-home', 'R', 'home')
    await seedLink('l-r-errands', 'R', 'errands')
    await seedLink('l-d-home', 'D', 'home')
  }

  async function openMenuFor(title: string) {
    // The ⋯ button TOGGLES; skip the click if the menu is already open, so
    // callers can chain openEditFor(...) after a Save (which returns to the
    // menu) without accidentally closing it.
    if (screen.queryByRole('group', { name: `Action menu for ${title}` })) return
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }))
  }

  async function closeMenuFor(title: string) {
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }))
  }

  async function openEditFor(title: string) {
    await openMenuFor(title)
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit: title, note, contexts…' }),
    )
    const group = within(screen.getByRole('group', { name: `Editing ${title}` }))
    await settle()
    return group
  }

  it('projectRowChipsFollowASaveWithTheRowLineUnchanged', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const rRowBefore = screen.getByText('other').closest('li')!
    const lineBefore = (rRowBefore.firstElementChild as HTMLElement).className
    const titleBefore = within(rRowBefore).getByText('other')

    const group = await openEditFor('other')
    for (const name of ['@a', '@b', '@c']) {
      const filter = group.getByPlaceholderText('Filter or create a context…')
      await userEvent.clear(filter)
      await userEvent.type(filter, name)
      await userEvent.click(group.getByRole('button', { name: `Create “${name}”` }))
      // The mirror write and the panel's re-render (onCreated -> the touched
      // map) are two independent async sources with no ordering guarantee
      // between them (the same race 17b7068 fixed in
      // engageCreateInlineThenSave) — wait for the DOM before the next Create.
      await waitFor(() =>
        expect(group.getByRole('button', { name })).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      )
    }
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByRole('group', { name: `Action menu for other` })
    await closeMenuFor('other')

    const rRowAfter = screen.getByText('other').closest('li')!
    const lineAfter = (rRowAfter.firstElementChild as HTMLElement).className
    expect(lineAfter).toBe(lineBefore)
    expect(within(rRowAfter).getByText('other').className).toContain(ROW_TITLE)
    expect(titleBefore.className).toBe(within(rRowAfter).getByText('other').className)

    // Filter by DIRECT text, not full textContent — a naive `span` scan also
    // matches the ContextChips names-group WRAPPER (R1 gap 1).
    const visible = (el: Element) =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
    await waitFor(() => {
      const chips = Array.from(rRowAfter.querySelectorAll('span'))
        .map((s) => ({ el: s, text: visible(s) }))
        .filter(({ text }) => text.startsWith('@') || text.startsWith('+'))
      expect(chips.map((c) => c.text)).toEqual(['@a', '@b', '+3'])
    })
  })

  it('projectRowMenuOffersEditOnEveryOpenStatus', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    for (const title of ['lead', 'other', 'wait row', 'someday row']) {
      if (title === 'someday row') {
        await userEvent.click(screen.getByText('Someday', { selector: 'summary' }))
      }
      await openMenuFor(title)
      const menu = within(screen.getByRole('group', { name: `Action menu for ${title}` }))
      const entries = Array.from(menu.getAllByRole('button')).map((b) => b.textContent)
      const datesIdx = entries.indexOf('Dates: defer, when…')
      const editIdx = entries.indexOf('Edit: title, note, contexts…')
      const deleteIdx = entries.indexOf('Delete')
      expect(datesIdx).toBeGreaterThanOrEqual(0)
      expect(editIdx).toBe(datesIdx + 1)
      expect(deleteIdx).toBe(editIdx + 1)
      await closeMenuFor(title) // close it before the next iteration
    }
  })

  it('projectDoneRowMenuHasNoEditEntry', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await userEvent.click(screen.getByText('1 completed'))
    await openMenuFor('done row')

    const menu = within(screen.getByRole('group', { name: 'Action menu for done row' }))
    expect(menu.queryByRole('button', { name: /Edit:/ })).toBeNull()
    expect(menu.getByRole('button', { name: 'Reopen as next action' })).toBeInTheDocument()
    expect(menu.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })

  it('projectEditSaveIsOneTransactionAndReturnsToTheMenu', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    const group = await openEditFor('other')

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'other retitled')
    await userEvent.type(group.getByLabelText('Note'), 'a note')
    await userEvent.click(group.getByRole('button', { name: '@home' }))

    const txSpy = vi.spyOn(db, 'transaction')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    // Save's onClick is fire-and-forget; wait for it to actually finish
    // before counting transactions — otherwise a mutation that splits the
    // item op and the link ops into two separate applyLocal calls can read
    // as "1" simply because the second call hasn't happened yet.
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Editing other' })).toBeNull(),
    )

    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(await db.outbox.where('kind').equals('item').count()).toBe(1)
    expect(await db.outbox.where('kind').equals('item_context').count()).toBe(1)
    expect(
      screen.getByRole('group', { name: 'Action menu for other retitled' }),
    ).toBeInTheDocument()
  })

  it('projectTitleEditChangesNoGroupLeaderOrOrder', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    const before = new Map<string, unknown>()
    for (const id of ['L', 'R', 'W', 'S', 'D']) before.set(id, await db.items.get(id))
    const projectBefore = await db.projects.get('P')
    const headingsBefore = screen
      .getAllByRole('heading')
      .map((h) => h.textContent)

    let group = await openEditFor('lead')
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'lead renamed')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByText('lead renamed')

    await userEvent.click(screen.getByText('Someday', { selector: 'summary' }))
    group = await openEditFor('someday row')
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'someday renamed')
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByText('someday renamed')

    expect(await import('../../db/queries').then((m) => m.leadingNextActionId('P'))).toBe('L')
    const lAfter = (await db.items.get('L'))!
    const sAfter = (await db.items.get('S'))!
    const lBefore = before.get('L') as typeof lAfter
    const sBefore = before.get('S') as typeof sAfter
    expect(lAfter.status).toBe(lBefore.status)
    expect(lAfter.sort_key).toBe(lBefore.sort_key)
    expect(lAfter.project_id).toBe(lBefore.project_id)
    expect(sAfter.status).toBe(sBefore.status)
    expect(sAfter.sort_key).toBe(sBefore.sort_key)
    expect(sAfter.project_id).toBe(sBefore.project_id)

    for (const id of ['R', 'W', 'D']) {
      expect(await db.items.get(id)).toEqual(before.get(id))
    }
    expect(await db.projects.get('P')).toEqual(projectBefore)

    const headingsAfter = screen.getAllByRole('heading').map((h) => h.textContent)
    expect(headingsAfter).toEqual(headingsBefore)
    expect(screen.queryByText(/STALLED/)).toBeNull()
  })

  it('projectContextOnlyEditWritesNoItemRow', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    const wBefore = await db.items.get('W')
    const othersBefore = new Map<string, unknown>()
    for (const id of ['L', 'R', 'D']) othersBefore.set(id, await db.items.get(id))

    const group = await openEditFor('wait row')
    await userEvent.click(group.getByRole('button', { name: '@phone' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    expect(await db.items.get('W')).toEqual(wBefore)
    for (const id of ['L', 'R', 'D']) {
      expect(await db.items.get(id)).toEqual(othersBefore.get(id))
    }
    expect(screen.getByText('wait row')).toBeInTheDocument()
    expect(screen.getByText('Waiting for')).toBeInTheDocument()
  })

  it('projectEditCancelReturnsToTheMenuAndWritesNothing', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    const group = await openEditFor('other')

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'discard me')
    await userEvent.type(group.getByLabelText('Note'), 'discard')
    await userEvent.click(group.getByRole('button', { name: '@home' }))

    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('group', { name: 'Action menu for other' })).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
    expect(screen.getByText('other')).toBeInTheDocument()
  })

  it('projectBlankTitleShowsAnErrorAndWritesNothing', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    const group = await openEditFor('other')

    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    expect(await group.findByRole('alert')).toHaveTextContent(/title is required/)
    expect(screen.getByRole('group', { name: 'Editing other' })).toBeInTheDocument()
    expect(await db.outbox.count()).toBe(0)
  })

  it('projectCreateOverlongShowsAnError', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    const group = await openEditFor('other')

    const longName = 'z'.repeat(101)
    await userEvent.type(group.getByPlaceholderText('Filter or create a context…'), longName)
    const contextsBefore = await db.contexts.count()
    await userEvent.click(group.getByRole('button', { name: `Create “${longName}”` }))

    expect(await group.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    expect(await db.contexts.count()).toBe(contextsBefore)
    expect(await db.outbox.count()).toBe(0)
    // Text kept, panel open.
    expect(
      group.getByPlaceholderText<HTMLInputElement>('Filter or create a context…').value,
    ).toBe(longName)
    expect(screen.getByRole('group', { name: 'Editing other' })).toBeInTheDocument()
  })

  it('projectEditPanelIsOneOfOne', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('someday row') // every seeded row is on screen

    await openEditFor('other')
    await openMenuFor('lead')

    expect(screen.queryByRole('group', { name: 'Editing other' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Action menu for lead' })).toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'j' })
    await focused('other')
    const group = await openEditFor('other')
    const someButton = group.getByRole('button', { name: '@phone' })
    someButton.focus()
    fireEvent.keyDown(document.body, { key: 'w' })

    // Scoped to "other"'s row — a focused-row bug (`w` targeting the first
    // row regardless of focus) would still satisfy an unscoped
    // findByLabelText, since "lead" is also an open next_action row that can
    // show the same "Waiting for who" label.
    const otherRow = screen.getByText('other').closest('li')!
    await within(otherRow).findByLabelText('Waiting for who')
    expect(screen.queryByRole('group', { name: 'Editing other' })).toBeNull()
    expect(await db.outbox.count()).toBe(0)
  })

  it('projectCompletionIsDisabledWhileTheRowsEditPanelIsOpen', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('someday row') // every seeded row is on screen

    fireEvent.keyDown(document.body, { key: 'j' })
    await focused('other')
    const group = await openEditFor('other')
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'unsaved title')

    const checkbox = screen.getByRole('checkbox', { name: 'Complete other' })
    expect(checkbox).toBeDisabled()

    // Blur the title field so isTyping() is false and the Space key actually
    // reaches ProjectDetail's key handler — document.body.focus() is a no-op
    // while an <input> holds focus, which let this test pass even with the
    // Space-skip guard removed.
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    fireEvent.keyDown(document.body, { key: ' ' })
    await settle()
    expect((await db.items.get('R'))!.status).toBe('next_action')
    expect(group.getByLabelText('Title')).toHaveValue('unsaved title')
    expect(screen.queryByRole('status')).toBeNull() // no UndoBar

    await userEvent.click(checkbox)
    expect((await db.items.get('R'))!.status).toBe('next_action')

    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('checkbox', { name: 'Complete other' })).not.toBeDisabled()

    fireEvent.keyDown(document.body, { key: ' ' })
    await waitFor(async () => expect((await db.items.get('R'))!.status).toBe('done'))
  })

  it('projectSpaceOnAFocusedChipTogglesItAndCompletesNothing', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('someday row') // every seeded row is on screen

    fireEvent.keyDown(document.body, { key: 'j' })
    await focused('other')
    const group = await openEditFor('other')
    const phoneChip = group.getByRole('button', { name: '@phone' })
    phoneChip.focus()
    await userEvent.keyboard(' ')

    expect(phoneChip).toHaveAttribute('aria-pressed', 'true')
    expect((await db.items.get('R'))!.status).toBe('next_action')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('projectEnterOnAFocusedChipTogglesItAndPromotesNothing', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('someday row') // every seeded row is on screen
    const rBefore = await db.items.get('R')

    fireEvent.keyDown(document.body, { key: 'j' })
    await focused('other')
    const group = await openEditFor('other')
    const phoneChip = group.getByRole('button', { name: '@phone' })
    phoneChip.focus()
    await userEvent.keyboard('{Enter}')

    expect(phoneChip).toHaveAttribute('aria-pressed', 'true')
    const rAfter = (await db.items.get('R'))!
    expect(rAfter.sort_key).toBe(rBefore!.sort_key)
    expect(rAfter.status).toBe(rBefore!.status)
    expect(await import('../../db/queries').then((m) => m.leadingNextActionId('P'))).toBe('L')
  })

  it('projectEnterInTheTitleFieldSavesAndPromotesNothing', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await screen.findByText('someday row') // every seeded row is on screen
    const rBefore = await db.items.get('R')

    fireEvent.keyDown(document.body, { key: 'j' })
    await focused('other')
    const group = await openEditFor('other')
    const title = group.getByLabelText('Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'saved by enter{Enter}')

    await screen.findByText('saved by enter')
    expect(screen.queryByRole('group', { name: /Editing/ })).toBeNull()
    // The menu is back.
    expect(
      screen.getByRole('group', { name: 'Action menu for saved by enter' }),
    ).toBeInTheDocument()
    const rAfter = (await db.items.get('R'))!
    expect(rAfter.sort_key).toBe(rBefore!.sort_key)
    expect(await import('../../db/queries').then((m) => m.leadingNextActionId('P'))).toBe('L')
  })

  it('projectAPanelOnARowThatBecomesDoneDisappears', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')
    await openEditFor('other')

    await db.items.update('R', { status: 'done', completed_at: '1' })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Editing other' })).toBeNull())

    // R joined D in "completed" — 2 now.
    await userEvent.click(screen.getByText(/completed/))
    expect(screen.queryByRole('group', { name: 'Editing other' })).toBeNull()
    expect(await db.outbox.count()).toBe(0)
  })

  it('projectViewEditIssuesZeroFetches', async () => {
    await seedFixture()
    render(<ProjectDetail projectId="P" />)
    await screen.findByLabelText('Current next action')

    let group = await openEditFor('other')
    await userEvent.clear(group.getByLabelText('Title'))
    await userEvent.type(group.getByLabelText('Title'), 'edited')
    await userEvent.click(group.getByRole('button', { name: '@phone' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByText('edited')

    group = await openEditFor('edited')
    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))

    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('M20 — the project description on the project page', () => {
  it('projectDetailEditsDescriptionOnBlur', async () => {
    await seedProject({ id: 'P', title: 'Party', note: 'budget ~20k', status: 'active' })

    render(<ProjectDetail projectId="P" />)
    const desc = await screen.findByLabelText('Project description')
    await waitFor(() => expect(desc).toHaveValue('budget ~20k'))

    await userEvent.type(desc, ', near Tagaytay')
    // Nothing is written until the field loses focus.
    expect((await db.projects.get('P'))!.note).toBe('budget ~20k')
    fireEvent.blur(desc)
    await waitFor(async () =>
      expect((await db.projects.get('P'))!.note).toBe('budget ~20k, near Tagaytay'),
    )
    expect(await db.outbox.where('[kind+id]').equals(['project', 'P']).count()).toBe(1)
  })
})
