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
import { ROW_LINE, ROW_META, ROW_TITLE } from '../item/rowLayout'
import { seedContext, seedItem, seedLink, seedProject, settle } from '../../test/seed'
import { signIn } from '../../test/helpers'
import type { EngageFilters } from '../../routes'

async function waitForContext(name: string): Promise<ContextRow> {
  return waitFor(async () => {
    const row = await db.contexts.where('name').equals(name).first()
    if (!row) throw new Error(`context ${name} not found yet`)
    return row
  })
}

const nextFilters: EngageFilters = { list: 'next', contextIds: [] }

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

    render(<Engage filters={{ list: 'waiting', contextIds: [] }} />)
    const titleSpan = await screen.findByTitle(bigTitle)
    const row = titleSpan.closest('li')!

    expect(row.className).not.toMatch(/flex-wrap/)
    const lineDiv = row.firstElementChild as HTMLElement
    expect(lineDiv.className).toBe(ROW_LINE)

    expect(titleSpan.className).toContain(ROW_TITLE)
    expect(titleSpan.parentElement!.className).toMatch(/\bmin-w-0\b/)

    await within(row).findByText('@a')
    const metaLine = within(row).getByText('waiting · ' + who).closest('div')!
    expect(metaLine.className).toBe(ROW_META)
    // Filter by DIRECT text, not full textContent — the "+N" span's own
    // direct text is "+4", but its full (recursive) textContent also
    // includes its sr-only child's name list.
    const visibleText = (el: Element): string =>
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
    const chips = Array.from(metaLine.querySelectorAll('span'))
      .map((s) => ({ el: s, text: visibleText(s) }))
      .filter(({ text }) => text.startsWith('@') || text.startsWith('+'))
    // Engage shows ONE chip plus "+(n-1)" — the project view shows two (E16
    // becomes "Engage one chip +4, project two +3").
    expect(chips.map((c) => c.text)).toEqual(['@a', '+4'])
    // "+4" must sit directly in the meta line — there is no wrapper element
    // to nest it inside (the architect's R1 gap-1 ruling).
    const overflowChip = chips[chips.length - 1].el
    expect(overflowChip.parentElement).toBe(metaLine)
    // The "+N" overflow's sr-only child (found in a real browser to escape an
    // unpositioned overflow-hidden ancestor and widen the whole page — R1
    // gap 1 follow-up) must live inside ROW_META, which is `relative` (the
    // containing block for its `position: absolute`) and `overflow-hidden`.
    // jsdom cannot lay out or measure real overflow/scrollWidth, so the
    // browser measurement itself is M-25 (docs/operations.md), not this test.
    const srOnly = overflowChip.querySelector('.sr-only')!
    expect(metaLine.contains(srOnly)).toBe(true)
    expect(metaLine.className).toMatch(/\brelative\b/)
    expect(metaLine.className).toMatch(/\boverflow-hidden\b/)

    const dateBadgesContainer = metaLine.querySelector('span.whitespace-nowrap')!
    expect(dateBadgesContainer.className).toMatch(/\bmin-w-0\b/)
    expect(dateBadgesContainer.className).not.toMatch(/\bshrink-0\b/)

    const statusSpan = within(metaLine).getByText('waiting · ' + who)
    const statusWrapper = statusSpan.parentElement!
    expect(statusWrapper.className).toMatch(/\bmin-w-0\b/)
    expect(statusWrapper.className).toMatch(/\bshrink-\[10000\]/)
    expect(statusWrapper.className).toMatch(/\btruncate\b/)

    const projectChip = within(metaLine).getByText('Kitchen renovation project')
    expect(projectChip.className).toMatch(/max-w-\[8rem\]/)
    expect(projectChip.className).toMatch(/\btruncate\b/)
    expect(projectChip.className).toMatch(/\bmin-w-0\b/)
    expect(projectChip.className).toMatch(/\bshrink-\[10000\]/)

    await settle()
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

  async function openEdit(title = 'Email Alex') {
    const row = screen.getByText(title).closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: `Edit ${title}` }))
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
    const row = (await screen.findByText('Email Alex')).closest('li')!

    const editBtn = within(row).getByRole('button', { name: 'Edit Email Alex' })
    const datesBtn = within(row).getByRole('button', { name: 'Edit dates for Email Alex' })
    expect(editBtn.textContent).toBe('edit')
    expect(editBtn.className).toBe(datesBtn.className)

    const line = editBtn.closest('[class]')!.parentElement!
    const buttons = Array.from(line.querySelectorAll<HTMLElement>('button'))
    expect(buttons.indexOf(editBtn) + 1).toBe(buttons.indexOf(datesBtn))

    expect(within(row).queryByRole('button', { name: 'contexts' })).toBeNull()
    expect(within(row).queryByText('contexts')).toBeNull()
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

  it('engageEditPanelDoesNotTakeFocus', async () => {
    await seedFixture()
    render(<Engage filters={nextFilters} />)
    const row = (await screen.findByText('Email Alex')).closest('li')!
    const editBtn = within(row).getByRole('button', { name: 'Edit Email Alex' })
    await userEvent.click(editBtn)

    expect(document.activeElement).toBe(editBtn)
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
    const link = (await db.item_contexts.toArray()).find(
      (l) => l.context_id === gym.id && l.live === 1,
    )
    expect(link).toBeDefined()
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
    render(<Engage filters={{ list: 'next', contextIds: ['home'] }} />)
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
    render(<Engage filters={{ list: 'next', contextIds: ['home'] }} />)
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
    render(<Engage filters={{ list: 'next', contextIds: ['home', 'errands'] }} />)
    await screen.findByText('Email Alex')
    const group = await openEdit()

    await userEvent.click(group.getByRole('button', { name: '@home' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByRole('group')).toBeNull())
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
    const xRow = screen.getByText('Email Alex').closest('li')!
    const yRow = screen.getByText('Second row').closest('li')!

    await userEvent.click(within(xRow).getByRole('button', { name: 'Edit dates for Email Alex' }))
    await screen.findByLabelText('Defer until')

    await userEvent.click(within(xRow).getByRole('button', { name: 'Edit Email Alex' }))
    expect(screen.queryByLabelText('Defer until')).toBeNull()
    expect(screen.getByRole('group', { name: 'Editing Email Alex' })).toBeInTheDocument()

    await userEvent.click(within(yRow).getByRole('button', { name: 'Edit Second row' }))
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
    await within(row).findByText('synced')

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
    await userEvent.click(group.getByRole('button', { name: '@errands' }))
    await userEvent.click(group.getByRole('button', { name: 'Save' }))
    await screen.findByText('edited once')

    group = await openEdit('edited once')
    await userEvent.click(group.getByRole('button', { name: 'Cancel' }))

    expect(fetch).not.toHaveBeenCalled()
  })
})
