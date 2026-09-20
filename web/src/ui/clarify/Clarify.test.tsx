import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Clarify } from './Clarify'
import organizePanelSource from './OrganizePanel.tsx?raw'
import { db } from '../../db/schema'
import { getMeta } from '../../db/meta'
import { writeDraft } from './draft'
import { seedContext, seedItem, settle, ts } from '../../test/seed'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  // Reset between tests: several tests wait for a navigation to '/inbox', and
  // window.location persists across tests in this file — without this a later
  // test's waitFor would pass vacuously on a PRIOR test's leftover pathname.
  window.history.replaceState(null, '', '/clarify')
})

const TYPE_LABEL: Record<string, string> = {
  n: 'Next action',
  w: 'Waiting for',
  s: 'Someday',
  r: 'Reference',
  p: 'Project',
}

async function addPiece(type: string, title: string, firstAction?: string) {
  await userEvent.selectOptions(
    screen.getByLabelText('Piece type'),
    TYPE_LABEL[type],
  )
  await userEvent.type(screen.getByLabelText('Piece title'), title)
  if (type === 'p' && firstAction !== undefined) {
    await userEvent.type(screen.getByLabelText('First action'), firstAction)
  }
  await userEvent.click(screen.getByRole('button', { name: 'Add piece' }))
}

describe('Clarify — L1/L2 verb presentation', () => {
  it('actionableIsGreenAndTrashIsRedAndNothingElseIs', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')

    const actionable = screen.getByRole('button', { name: 'Actionable' })
    expect(actionable.className).toMatch(/\bbg-green-100\b/)
    expect(actionable.className).toMatch(/\bborder-green-400\b/)

    const trash = screen.getByRole('button', { name: 'Trash' })
    expect(trash.className).toMatch(/\bbg-red-100\b/)
    expect(trash.className).toMatch(/\bborder-red-400\b/)

    // No other L1 verb picked up either color by accident.
    for (const name of ['Someday', 'Reference', 'Skip']) {
      const btn = screen.getByRole('button', { name })
      expect(btn.className, name).not.toMatch(/\bbg-green-100\b|\bbg-red-100\b/)
    }
  })

  it('l2OffersDoItNowNextActionProjectDelegateDecomposeBackInThatOrder', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')

    const labels = screen
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(labels).toEqual([
      'Do it now',
      'Next action',
      'Project',
      'Delegate',
      'Decompose',
      'Back',
    ])
  })
})

describe('Clarify — queue and skip', () => {
  it('clarifyQueueAdvancesAfterEachDecision', async () => {
    await seedItem({ id: 'a', title: 'one', created_at: ts(1) })
    await seedItem({ id: 'b', title: 'two', created_at: ts(2) })
    await seedItem({ id: 'c', title: 'three', created_at: ts(3) })

    render(<Clarify />)
    await screen.findByDisplayValue('one')
    await userEvent.keyboard('s')
    await screen.findByDisplayValue('two')
    await userEvent.keyboard('r')
    await screen.findByDisplayValue('three')
    await userEvent.keyboard('t')
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))

    expect((await db.items.get('a'))!.status).toBe('someday')
    expect((await db.items.get('b'))!.status).toBe('reference')
    expect((await db.items.get('c'))!.status).toBe('trash')
  })

  it('clarifyGoesToInboxInsteadOfShowingItsOwnEmptyScreen', async () => {
    await seedItem({ id: 'a', title: 'only one' })
    const lengthBefore = window.history.length

    render(<Clarify />)
    await screen.findByDisplayValue('only one')
    await userEvent.keyboard('t')

    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    // The empty moment replaces the history entry rather than pushing a new
    // one — Back from /inbox should not land on a now-pointless empty Clarify.
    expect(window.history.length).toBe(lengthBefore)
    expect(screen.queryByText(/inbox zero/i)).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('clarifySkipDoesNotWrite', async () => {
    await seedItem({ id: 'a', title: 'skip me' })

    render(<Clarify />)
    await screen.findByDisplayValue('skip me')
    await userEvent.keyboard('k')
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))

    expect(await db.outbox.count()).toBe(0)
    expect((await db.items.get('a'))!.status).toBe('inbox')
  })

  it('clarifySkipSetIsSessionOnly', async () => {
    await seedItem({ id: 'a', title: 'come back' })

    const view = render(<Clarify />)
    await screen.findByDisplayValue('come back')
    await userEvent.keyboard('k')
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    view.unmount()

    render(<Clarify />)
    await screen.findByDisplayValue('come back')
  })
})

describe('Clarify — every branch writes the right entity and status', () => {
  it.each([
    { keys: ['t'], status: 'trash' },
    { keys: ['s'], status: 'someday' },
    { keys: ['r'], status: 'reference' },
  ])('clarifyEveryBranchWritesCorrectEntityAndStatus $status', async ({
    keys,
    status,
  }) => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    for (const k of keys) await userEvent.keyboard(k)
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe(status),
    )
    expect(await db.items.count()).toBe(1)
  })

  it('clarifyEveryBranchWritesCorrectEntityAndStatus do-now', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await screen.findByText('Do it now')
    await userEvent.keyboard('d')
    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('done')
      expect(r!.completed_at).not.toBeNull()
    })
  })

  it('clarifyEveryBranchWritesCorrectEntityAndStatus delegate', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('w')
    await userEvent.type(await screen.findByLabelText('Who'), 'Alex{Enter}')
    await screen.findByLabelText('Organize')
    await userEvent.keyboard('{Escape}')
    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('waiting_for')
      expect(r!.delegated_to).toBe('Alex')
    })
  })

  it('clarifyEveryBranchWritesCorrectEntityAndStatus next-action', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')
    await userEvent.keyboard('{Escape}')
    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
  })
})

describe('Clarify — organize panel', () => {
  it('clarifyOrganizePanelHasContextsAndProjectOnly', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')

    expect(screen.queryByText(/minute/i)).toBeNull()
    expect(screen.queryByText(/energy/i)).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Commit' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
    const links = await db.item_contexts.where('item_id').equals('x').toArray()
    expect(links).toHaveLength(1)
    expect(links[0].context_id).toBe('c1')
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    await settle()
  })

  it('clarifyCommitsAOneOffInOneTransaction', async () => {
    await seedItem({ id: 'x', title: 'dentist' })
    await seedContext('c1', '@home')
    const txSpy = vi.spyOn(db, 'transaction')

    render(<Clarify />)
    await screen.findByDisplayValue('dentist')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')

    await userEvent.click(screen.getByRole('button', { name: '@home' }))
    await userEvent.click(screen.getByRole('tab', { name: 'On a date' }))
    fireEvent.change(screen.getByLabelText('On date'), { target: { value: '2026-03-09' } })
    await userEvent.click(screen.getByRole('button', { name: 'Commit' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('next_action'),
    )
    const item = await db.items.get('x')
    expect(item!.occurrence_date).toBe('2026-03-09T00:00')
    expect(item!.rrule).toBeNull()
    const links = await db.item_contexts.where('item_id').equals('x').toArray()
    expect(links).toHaveLength(1)
    expect(links[0].context_id).toBe('c1')
    expect(txSpy).toHaveBeenCalledTimes(1) // one applyLocal transaction
    expect(fetch).not.toHaveBeenCalled()
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    await settle()
  })
})

// M11 §4.8/§7.10 — the organize panel's contexts block is now the shared
// ContextPicker, extracted so the row Edit panel can use it too.
describe('Clarify — M11 shared ContextPicker', () => {
  it('organizePanelUsesTheSharedPicker', () => {
    // Strip line comments before scanning — a doc comment mentioning the OLD
    // direct calls must not make this test pass vacuously or fail on prose.
    const code = organizePanelSource
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n')
    expect(code).toMatch(
      /import\s*\{\s*ContextPicker\s*\}\s*from\s*['"]\.\.\/item\/ContextPicker['"]/,
    )
    expect(code).not.toMatch(/\bcreateContext\b/)
    expect(code).not.toMatch(/\bliveContexts\b/)
  })

  it('organizePanelCStillFocusesTheContextsInput', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    await seedContext('c1', '@home')

    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')

    await userEvent.keyboard('c')
    expect(document.activeElement).toBe(screen.getByLabelText('Contexts'))
    await settle()
  })
})

describe('Clarify — project branch', () => {
  it('clarifyProjectBranchWritesProjectPlusAction', async () => {
    await seedItem({ id: 'x', title: 'plan the trip' })

    render(<Clarify />)
    await screen.findByDisplayValue('plan the trip')
    await userEvent.keyboard('a')
    await userEvent.keyboard('p')
    await screen.findByLabelText('Project')
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('trash'),
    )
    const projects = await db.projects.toArray()
    expect(projects).toHaveLength(1)
    expect(projects[0].status).toBe('active')
    expect(projects[0].source_item_id).toBe('x')

    const action = (await db.items.toArray()).find((i) => i.id !== 'x')!
    expect(action.status).toBe('next_action')
    expect(action.project_id).toBe(projects[0].id)
    expect(action.sort_key).toBe(1)
    expect(action.source_item_id).toBe('x')

    expect(await db.outbox.count()).toBe(3)
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    await settle()
  })
})

describe('Clarify — decompose', () => {
  it('clarifyDecomposeUiToDexie', async () => {
    await seedItem({ id: 'x', title: 'doctor consultation' })

    render(<Clarify />)
    await screen.findByDisplayValue('doctor consultation')
    await userEvent.keyboard('a')
    await userEvent.keyboard('x')
    await screen.findByLabelText('Decompose')

    await addPiece('n', 'call the clinic')
    await addPiece('w', 'insurance callback')
    await addPiece('p', 'renovation project', 'get three quotes')

    await userEvent.click(screen.getByRole('button', { name: 'Done splitting' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('trash'),
    )
    const spawned = (await db.items.toArray()).filter((i) => i.id !== 'x')
    expect(spawned).toHaveLength(3) // 2 standalone items + 1 project first action
    expect(spawned.every((s) => s.source_item_id === 'x')).toBe(true)
    const projects = await db.projects.toArray()
    expect(projects).toHaveLength(1)
    expect(projects[0].source_item_id).toBe('x')

    expect(await db.outbox.count()).toBe(5)
    expect(fetch).not.toHaveBeenCalled()
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    await settle()
  })

  it('clarifyDecomposeDraftPersistsAndResumes', async () => {
    await seedItem({ id: 'x', title: 'split later' })

    const realSetTimeout = globalThis.setTimeout
    let draftCb: (() => void) | null = null
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms === 500) {
        draftCb = fn as () => void
        return 1 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(fn as () => void, ms, ...args)
    }) as typeof globalThis.setTimeout)

    const view = render(<Clarify />)
    await screen.findByDisplayValue('split later')
    await userEvent.keyboard('a')
    await userEvent.keyboard('x')
    await screen.findByLabelText('Decompose')
    await addPiece('n', 'piece one')
    await addPiece('s', 'piece two')

    expect(draftCb).not.toBeNull()
    draftCb!()
    await waitFor(async () => {
      const d = await getMeta<{ children: unknown[] }>('clarify_draft')
      expect(d?.children).toHaveLength(2)
    })
    expect(await db.items.where('id').notEqual('x').count()).toBe(0)
    expect(await db.projects.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)

    vi.mocked(globalThis.setTimeout).mockRestore()
    view.unmount()

    render(<Clarify />)
    await screen.findByLabelText('Decompose')
    await screen.findByText(/piece one/)
    await screen.findByText(/piece two/)
  })

  it('clarifyDraftDiscardedWhenSourceGone', async () => {
    await seedItem({ id: 'x', title: 'was here', created_at: ts(1) })
    await seedItem({ id: 'y', title: 'next one', created_at: ts(2) })
    await writeDraft('x', [
      { kind: 'item', title: 'piece', status: 'next_action' },
    ])
    await db.items.update('x', { status: 'someday' })

    render(<Clarify />)
    await screen.findByDisplayValue('next one')
    await waitFor(async () =>
      expect(await getMeta('clarify_draft')).toBeUndefined(),
    )
    expect(screen.queryByLabelText('Decompose')).toBeNull()
  })

  it('clarifyDraftClearedOnCommit', async () => {
    await seedItem({ id: 'x', title: 'commit me' })

    render(<Clarify />)
    await screen.findByDisplayValue('commit me')
    await userEvent.keyboard('a')
    await userEvent.keyboard('x')
    await screen.findByLabelText('Decompose')
    await addPiece('n', 'thing')
    await userEvent.click(screen.getByRole('button', { name: 'Done splitting' }))

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('trash'),
    )
    expect(await getMeta('clarify_draft')).toBeUndefined()
    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    await settle()
  })

  it('clarifyDraftWriteIsNotAMutation', async () => {
    await seedItem({ id: 'x', title: 'draft only' })

    const realSetTimeout = globalThis.setTimeout
    let draftCb: (() => void) | null = null
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms === 500) {
        draftCb = fn as () => void
        return 1 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(fn as () => void, ms, ...args)
    }) as typeof globalThis.setTimeout)

    render(<Clarify />)
    await screen.findByDisplayValue('draft only')
    await userEvent.keyboard('a')
    await userEvent.keyboard('x')
    await screen.findByLabelText('Decompose')
    await addPiece('n', 'piece')

    draftCb!()
    await waitFor(async () =>
      expect(await getMeta('clarify_draft')).toBeDefined(),
    )

    expect(await db.outbox.count()).toBe(0)
    expect(await getMeta('hlc')).toBeUndefined()
  })
})

describe('Clarify — undo and typing guard', () => {
  it('clarifyUndoRestoresSourceAndRemovesSpawned', async () => {
    await seedItem({ id: 'x', title: 'undo source', created_at: ts(1) })
    await seedItem({ id: 'y', title: 'other item', created_at: ts(2) })

    render(<Clarify />)
    await screen.findByDisplayValue('undo source')
    await userEvent.keyboard('a')
    await userEvent.keyboard('p')
    await screen.findByLabelText('Project')
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }))

    await screen.findByDisplayValue('other item')
    await userEvent.keyboard('u')

    await waitFor(async () =>
      expect((await db.items.get('x'))!.status).toBe('inbox'),
    )
    const project = (await db.projects.toArray())[0]
    expect(project.live).toBe(0)
    const action = (await db.items.toArray()).find(
      (i) => i.id !== 'x' && i.id !== 'y',
    )!
    expect(action.live).toBe(0)
    await settle()
  })

  it('clarifyKeyboardVerbsIgnoredWhileTyping', async () => {
    await seedItem({ id: 'x', title: 'do not trash' })

    render(<Clarify />)
    const titleInput = await screen.findByDisplayValue('do not trash')
    titleInput.focus()
    await userEvent.type(titleInput, 't')

    expect((titleInput as HTMLInputElement).value).toContain('t')
    expect((await db.items.get('x'))!.status).toBe('inbox')
  })
})


describe('Clarify - M9 validation parity', () => {
  // The title/note fields are always live at L1 — there is no separate "Edit"
  // mode to open. A verb (mouse or keyboard) flushes them first; these two
  // cover the flush failing and the flush succeeding.
  it('clarifyInlineEditBlankTitleShowsErrorAndBlocksTheDecision', async () => {
    await seedItem({ id: 'x', title: 'keep me' })
    render(<Clarify />)
    const titleInput = await screen.findByDisplayValue('keep me')
    await userEvent.clear(titleInput)
    titleInput.blur() // leave the field so a keyboard verb is not just typed text
    await userEvent.keyboard('s')

    expect(await screen.findByRole('alert')).toHaveTextContent(/title is required/)
    expect((titleInput as HTMLInputElement).value).toBe('')
    const row = await db.items.get('x')
    expect(row!.title).toBe('keep me') // unwritten — the flush never ran
    expect(row!.status).toBe('inbox') // the decision never ran either
    await settle()
  })

  it('clarifyInlineEditFlushesBeforeADecision', async () => {
    await seedItem({ id: 'x', title: 'keep me' })
    render(<Clarify />)
    const titleInput = await screen.findByDisplayValue('keep me')
    await userEvent.clear(titleInput)
    await userEvent.type(titleInput, 'new title')
    titleInput.blur()
    await userEvent.keyboard('s')

    await waitFor(async () => {
      const row = await db.items.get('x')
      expect(row!.title).toBe('new title')
      expect(row!.status).toBe('someday')
    })
    expect(screen.queryByRole('alert')).toBeNull()
    await settle()
  })

  it('organizePanelCreateContextShowsAnError', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    await screen.findByLabelText('Organize')

    await userEvent.type(screen.getByLabelText('Contexts'), 'c'.repeat(101))
    await userEvent.click(screen.getByRole('button', { name: /^Create/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    expect(await db.contexts.count()).toBe(0)
    await settle()
  })
})

const HEADING_CLASS =
  'sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold'

// ===========================================================================
// M12 §3.1 — the task's name on top of the organize/delegate panels
// ===========================================================================

describe('Clarify — M12 the task name is on top', () => {
  // C13 — organizePanelShowsTheTaskNameOnTop
  it('organizePanelShowsTheTaskNameOnTop', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    const panel = await screen.findByLabelText('Organize')

    const heading = panel.firstElementChild as HTMLElement
    expect(heading.tagName).toBe('H2')
    expect(heading.textContent).toBe('branch')
    expect(heading.className).toBe(HEADING_CLASS)
  })

  // C14 — delegateAndItsOrganizePanelShowTheTaskName
  it('delegateAndItsOrganizePanelShowTheTaskName', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    await screen.findByDisplayValue('branch')
    await userEvent.keyboard('a')
    await userEvent.keyboard('w')
    const form = await screen.findByLabelText('Delegate')
    const formHeading = form.firstElementChild as HTMLElement
    expect(formHeading.tagName).toBe('H2')
    expect(formHeading.textContent).toBe('branch')

    await userEvent.type(screen.getByLabelText('Who'), 'Alex')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const panel = await screen.findByLabelText('Organize')
    const panelHeading = panel.firstElementChild as HTMLElement
    expect(panelHeading.tagName).toBe('H2')
    expect(panelHeading.textContent).toBe('branch')
  })

  // C15 — organizeHeadingShowsTheFlushedTitle
  it('organizeHeadingShowsTheFlushedTitle', async () => {
    await seedItem({ id: 'x', title: 'branch' })
    render(<Clarify />)
    const titleInput = await screen.findByDisplayValue('branch')
    await userEvent.clear(titleInput)
    await userEvent.type(titleInput, 'renamed')
    titleInput.blur()
    await userEvent.keyboard('a')
    await userEvent.keyboard('n')
    const panel = await screen.findByLabelText('Organize')

    const heading = panel.firstElementChild as HTMLElement
    expect(heading.textContent).toBe('renamed')
  })
})
