import { Profiler, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../App'
import { GlobalKeys } from './GlobalKeys'
import { PrimaryInputProvider } from './PrimaryInputContext'
import { Engage } from './engage/Engage'
import { Clarify } from './clarify/Clarify'
import { ProjectDetail } from './project/ProjectDetail'
import { TabBar } from './nav/TabBar'
import { db } from '../db/schema'
import { readRoute, type Route } from '../routes'
import { KEYMAP } from './keys'
import appSource from '../App.tsx?raw'
import gkSource from './GlobalKeys.tsx?raw'
import tabBarSource from './nav/TabBar.tsx?raw'
import { signIn } from '../test/helpers'
import { seedContext, seedItem, seedProject, settle } from '../test/seed'
import type { BootState } from '../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }
const ENGAGE_FILTERS = { list: 'next' as const, contextIds: [] as string[], untagged: false }
const ENGAGE_ROUTE: Route = { kind: 'engage', filters: ENGAGE_FILTERS }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

// GlobalKeys installs its listener on the `full` tick — waiting for SyncStatus
// proves that tick has happened.
async function waitForFull() {
  await screen.findByRole('navigation', { name: 'Primary' })
}

function fireKey(k: string, init: KeyboardEventInit = {}): boolean {
  const target: Element = document.activeElement ?? document.body
  return fireEvent.keyDown(target, {
    key: k,
    bubbles: true,
    cancelable: true,
    ...init,
  })
}

// ---------------------------------------------------------------------------
// g-chord navigation
// ---------------------------------------------------------------------------

describe('GlobalKeys — g-chord navigation', () => {
  it('gChordNavigatesToEachTab', async () => {
    const cases: [string, string][] = [
      ['c', '/'],
      ['i', '/inbox'],
      ['e', '/engage'],
      ['p', '/projects'],
      ['m', '/more'],
    ]
    for (const [second, dest] of cases) {
      renderAppAt('/inbox')
      await waitForFull()
      const pushSpy = vi.spyOn(window.history, 'pushState')

      fireKey('g')
      fireKey(second)

      await waitFor(() => expect(window.location.pathname).toBe(dest))
      // client-side navigation (pushState), never a document reload
      expect(pushSpy).toHaveBeenCalledWith(null, '', dest)
      pushSpy.mockRestore()
      await settle()
      cleanup()
    }
  })

  it('gAloneExpiresAfterTheWindow', async () => {
    renderAppAt('/inbox')
    await waitForFull()

    vi.useFakeTimers()
    fireKey('g')
    vi.advanceTimersByTime(1201)
    fireKey('i')
    vi.useRealTimers()

    expect(window.location.pathname).toBe('/inbox')
    await settle()
  })

  it('gThenUnmappedKeyCancels', async () => {
    renderAppAt('/projects')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Projects' })
    const push = vi.spyOn(window.history, 'pushState')

    fireKey('g')
    // 'z' is not a chord target: it cancels the chord and is NOT re-dispatched
    const notPrevented = fireKey('z')

    expect(window.location.pathname).toBe('/projects')
    expect(push).not.toHaveBeenCalled()
    // GlobalKeys consumed 'z' (stopPropagation) so no screen handler sees it
    expect(notPrevented).toBe(false)
    await settle()
  })

  it('chordResetsOnRouteChange', async () => {
    renderAppAt('/inbox')
    await waitForFull()

    fireKey('g')
    await userEvent.click(screen.getByRole('button', { name: 'Engage' }))
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    fireKey('i')

    expect(window.location.pathname).toBe('/engage')
    await settle()
  })

  it('chordResetsOnWindowBlur', async () => {
    renderAppAt('/inbox')
    await waitForFull()

    fireKey('g')
    fireEvent.blur(window)
    fireKey('e')

    expect(window.location.pathname).toBe('/inbox')
    await settle()
  })

  it('heldGDoesNotQueueChords', async () => {
    renderAppAt('/projects')
    await waitForFull()
    const push = vi.spyOn(window.history, 'pushState')

    fireKey('g')
    for (let i = 0; i < 5; i++) fireKey('g', { repeat: true })
    fireKey('i')

    await waitFor(() => expect(window.location.pathname).toBe('/inbox'))
    expect(push.mock.calls.filter((c) => c[2] === '/inbox')).toHaveLength(1)
    await settle()
  })
})

// ---------------------------------------------------------------------------
// typing is sacred / modifiers / IME
// ---------------------------------------------------------------------------

describe('GlobalKeys — suppression rules', () => {
  it('noGlobalShortcutFiresWhileTyping', async () => {
    renderAppAt('/')
    await waitForFull()
    const input = await screen.findByLabelText<HTMLInputElement>('Capture')
    input.focus()

    await userEvent.type(input, 'gi?/')

    expect(input.value).toBe('gi?/')
    expect(window.location.pathname).toBe('/')
    expect(screen.queryByRole('dialog')).toBeNull()
    await settle()
  })

  it('escapeWhileTypingBlursAndNothingElse', async () => {
    await seedItem({ id: 'a', title: 'to edit' })
    renderAppAt('/clarify')
    await waitForFull()
    // The title field is live at L1 — no key opens it, it is just there.
    const title = await screen.findByDisplayValue<HTMLInputElement>('to edit')
    title.focus()
    expect(title).toHaveFocus()

    fireKey('Escape')

    expect(title).not.toHaveFocus()
    expect(await db.outbox.count()).toBe(0) // no undo, no write
    await settle()
  })

  it('modifierChordsAreIgnored', async () => {
    renderAppAt('/engage')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    const a = fireKey('g', { ctrlKey: true })
    const b = fireKey('i', { ctrlKey: true })
    const c = fireKey('e', { metaKey: true })
    const d = fireKey('p', { altKey: true })

    expect(window.location.pathname).toBe('/engage')
    // none were preventDefault-ed — browser/OS shortcuts are untouched
    for (const r of [a, b, c, d]) expect(r).toBe(true)
    await settle()
  })

  it('imeCompositionIsIgnored', async () => {
    renderAppAt('/inbox')
    await waitForFull()

    fireKey('g', { isComposing: true, keyCode: 229 })
    fireKey('i', { isComposing: true, keyCode: 229 })

    expect(window.location.pathname).toBe('/inbox')
    await settle()
  })
})

// ---------------------------------------------------------------------------
// the ? overlay
// ---------------------------------------------------------------------------

describe('GlobalKeys — the shortcut overlay', () => {
  it('questionMarkOpensAndClosesTheOverlay', async () => {
    renderAppAt('/engage')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    fireKey('?')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Global')).toBeInTheDocument()
    expect(within(dialog).getByText(/This screen — Engage/)).toBeInTheDocument()

    fireKey('?')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await settle()
  })

  it('helpOverlayShowsTheCurrentScreensVerbs', async () => {
    await seedProject({ id: 'P', title: 'Proj' })
    await seedItem({ id: 'x', status: 'next_action', project_id: 'P', sort_key: 1 })

    renderAppAt('/projects/P')
    await waitForFull()
    await screen.findByLabelText('Current next action')

    fireKey('?')
    let dialog = await screen.findByRole('dialog')
    for (const k of ['a', '[', ']', 'j', 'k', 'Enter', 'Space', '#']) {
      expect(
        within(dialog).getAllByText(k).length,
        `project help missing "${k}"`,
      ).toBeGreaterThan(0)
    }
    fireKey('?')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    cleanup()

    renderAppAt('/engage')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    fireKey('?')
    dialog = await screen.findByRole('dialog')
    for (const k of ['j', 'k', 'Enter', '/', '1–9']) {
      expect(
        within(dialog).getAllByText(k).length,
        `engage help missing "${k}"`,
      ).toBeGreaterThan(0)
    }
    await settle()
  })

  it('helpOverlayShowsTheProjectVerbs', async () => {
    await seedProject({ id: 'P', title: 'Proj' })
    await seedItem({ id: 'x', status: 'next_action', project_id: 'P', sort_key: 1 })

    renderAppAt('/projects/P')
    await waitForFull()
    await screen.findByLabelText('Current next action')

    fireKey('?')
    const dialog = await screen.findByRole('dialog')
    for (const k of ['a', '[', ']', 'j', 'k', 'Enter', 'Space', '#', 'w', 's']) {
      expect(
        within(dialog).getAllByText(k).length,
        `project help missing "${k}"`,
      ).toBeGreaterThan(0)
    }
    fireKey('?')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await settle()
  })

  it('escapeClosesTheOverlayAndDoesNotReachTheScreen', async () => {
    await seedItem({ id: 'a', title: 'one', created_at: '00000000000001-0000-00000000000000AA' })
    await seedItem({ id: 'b', title: 'two', created_at: '00000000000002-0000-00000000000000AA' })
    renderAppAt('/clarify')
    await waitForFull()
    await screen.findByDisplayValue('one')

    fireKey('s') // decision: item a -> someday, an undo entry now exists
    await screen.findByDisplayValue('two')
    expect((await db.items.get('a'))!.status).toBe('someday')

    fireKey('?')
    await screen.findByRole('dialog')
    fireKey('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // clarify's Escape=undo did NOT fire
    expect((await db.items.get('a'))!.status).toBe('someday')
    await settle()
  })

  it('overlaySwallowsEveryScreenVerb', async () => {
    await seedProject({ id: 'P', title: 'Proj' })
    await seedItem({ id: 'a1', title: 'leader', status: 'next_action', project_id: 'P', sort_key: 1 })
    await seedItem({ id: 'a2', title: 'other', status: 'next_action', project_id: 'P', sort_key: 2 })

    renderAppAt('/projects/P')
    await waitForFull()
    const slot = await screen.findByLabelText('Current next action')
    within(slot).getByText('leader')

    fireKey('?')
    await screen.findByRole('dialog')

    fireKey('#')
    fireKey(' ')

    // still live, still next_action
    const row = await db.items.get('a1')
    expect(row!.live).toBe(1)
    expect(row!.status).toBe('next_action')
    expect(await db.outbox.count()).toBe(0)
    await settle()
  })

  it('overlayRestoresFocusOnClose', async () => {
    renderAppAt('/engage')
    await waitForFull()
    const tab = await screen.findByRole('tab', { name: 'Next' })
    tab.focus()
    expect(tab).toHaveFocus()

    fireKey('?')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()

    fireKey('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(tab).toHaveFocus()
    await settle()
  })

  it('moreScreenOpensTheShortcutOverlay', async () => {
    renderAppAt('/more')
    await waitForFull()
    await screen.findByRole('heading', { name: 'More' })

    await userEvent.click(
      await screen.findByRole('button', { name: 'Keyboard shortcuts' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Global')).toBeInTheDocument()
    await settle()
  })

  it('clarifyNoLongerHandlesQuestionMark', async () => {
    await seedItem({ id: 'a', title: 'clarify me' })
    renderAppAt('/clarify')
    await waitForFull()
    await screen.findByDisplayValue('clarify me')

    fireKey('?')

    await screen.findByRole('dialog')
    // the deleted inline panel
    expect(screen.queryByLabelText('Key help')).toBeNull()
    await settle()
  })
})

// ---------------------------------------------------------------------------
// the / registry
// ---------------------------------------------------------------------------

describe('GlobalKeys — slash focuses the primary input', () => {
  it('slashFocusesTheScreensPrimaryInput', async () => {
    renderAppAt('/projects')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Projects' })
    fireKey('/')
    expect(screen.getByLabelText('New project title')).toHaveFocus()
    cleanup()

    renderAppAt('/engage')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    fireKey('/')
    // `/` focuses the SELECTED tab, and Engage opens on Scheduled (1.6.1).
    expect(screen.getByRole('tab', { name: 'Scheduled' })).toHaveFocus()
    cleanup()

    renderAppAt('/')
    await waitForFull()
    const capture = await screen.findByLabelText<HTMLInputElement>('Capture')
    capture.blur()
    expect(capture).not.toHaveFocus()
    fireKey('/')
    expect(capture).toHaveFocus()
    await settle()
  })

  // C24 — slashFocusesTheSelectedTab (M12 §3.3)
  it('slashFocusesTheSelectedTab', async () => {
    renderAppAt('/engage?list=waiting')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    fireKey('/')
    expect(screen.getByRole('tab', { name: 'Waiting' })).toHaveFocus()
    cleanup()

    renderAppAt('/engage?list=scheduled')
    await waitForFull()
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    fireKey('/')
    expect(screen.getByRole('tab', { name: 'Scheduled' })).toHaveFocus()
    await settle()
  })

  it('slashIsANoOpWhereNoPrimaryInputIsRegistered', async () => {
    await seedItem({ id: 'a', title: 'clarify me' })
    renderAppAt('/clarify')
    await waitForFull()
    await screen.findByDisplayValue('clarify me')
    ;(document.activeElement as HTMLElement | null)?.blur()

    expect(() => fireKey('/')).not.toThrow()

    expect(window.location.pathname).toBe('/clarify')
    expect(document.activeElement).toBe(document.body)
    await settle()
  })
})

// ---------------------------------------------------------------------------
// boot budget / import hygiene
// ---------------------------------------------------------------------------

describe('GlobalKeys — boot budget and import hygiene', () => {
  it('globalKeysIsNotInTheFirstCommit', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener')
    const keydownCalls = () =>
      addSpy.mock.calls.filter((c) => c[0] === 'keydown').length

    const commits: { keydown: number; capture: boolean }[] = []
    function P({ children }: { children: ReactNode }) {
      return (
        <Profiler
          id="app"
          onRender={() =>
            commits.push({
              keydown: keydownCalls(),
              capture: !!document.querySelector('input[aria-label="Capture"]'),
            })
          }
        >
          {children}
        </Profiler>
      )
    }

    render(
      <P>
        <App route={{ kind: 'app' }} boot={emptyBoot} />
      </P>,
    )

    expect(commits[0].capture).toBe(true)
    expect(commits[0].keydown).toBe(0)

    await waitForFull()
    // GlobalKeys installed its capture-phase listener on the `full` tick
    expect(keydownCalls()).toBeGreaterThanOrEqual(1)
    addSpy.mockRestore()
    await settle()
  })

  it('globalKeysAddsOnlyAKeydownListener', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')

    const view = render(
      <PrimaryInputProvider>
        <GlobalKeys route={ENGAGE_ROUTE} />
      </PrimaryInputProvider>,
    )

    const added = addSpy.mock.calls.map((c) => c[0])
    expect(added.filter((t) => t === 'keydown')).toHaveLength(1)
    expect(
      added.filter((t) => ['pointerdown', 'touchstart', 'click'].includes(t as string)),
    ).toHaveLength(0)

    view.unmount()
    expect(removeSpy.mock.calls.filter((c) => c[0] === 'keydown')).toHaveLength(1)

    // no reads, no writes, no fetches
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await db.items.count()).toBe(0)
    expect(await db.projects.count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('globalKeysImportsNoDexie', () => {
    const specs = [...gkSource.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
      (m) => m[1],
    )
    for (const s of specs) {
      expect(s, `GlobalKeys imports "${s}"`).not.toMatch(/\/db\/|queries|mutate/)
    }
    expect(gkSource).not.toMatch(/\bfetch\s*\(/)
    // it may reach only ../nav, ./keys, ./PrimaryInputContext, ./ShortcutHelp, ../routes
    for (const s of specs) {
      expect(
        /^(react|\.\.\/nav|\.\/keys|\.\/PrimaryInputContext|\.\/ShortcutHelp|\.\.\/routes)$/.test(
          s,
        ),
        `unexpected import "${s}"`,
      ).toBe(true)
    }
  })

  it('helpOverlayIsLazyLoaded', () => {
    for (const src of [appSource, gkSource]) {
      expect(src).not.toMatch(
        /^\s*import\s[^\n]*from\s+['"][^'"]*ShortcutHelp['"]/m,
      )
    }
    expect(gkSource).toMatch(/lazy\(\(\)\s*=>\s*import\(\s*['"]\.\/ShortcutHelp['"]/)
  })

  it('tabBarUnchanged', () => {
    const specs = [
      ...tabBarSource.matchAll(/from\s+['"]([^'"]+)['"]/g),
    ].map((m) => m[1])
    // only ../../nav (value) and ../../routes (type)
    for (const s of specs) {
      expect(['../../nav', '../../routes']).toContain(s)
    }
    expect(tabBarSource).not.toMatch(/useLiveQuery|\/db\/|queries|mutate/)
    expect(tabBarSource).not.toMatch(/addEventListener|onKeyDown|keydown/)

    render(<TabBar route={{ kind: 'app' }} />)
    expect(screen.getAllByRole('button')).toHaveLength(5)
    expect(screen.queryByText(/^\d+$/)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// screen verbs keep working with GlobalKeys mounted
// ---------------------------------------------------------------------------

describe('GlobalKeys — screen verbs still fire', () => {
  it('engageNumberKeysStillToggleContexts', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'n1', title: 'next one', status: 'next_action' })

    // Not a test of the default view: ask for Next explicitly (1.6.1).
    renderAppAt('/engage?list=next')
    await waitForFull()
    await screen.findByText('next one')
    ;(document.activeElement as HTMLElement | null)?.blur()

    fireKey('1')

    await waitFor(() => expect(window.location.search).toContain('ctx=home'))
    await settle()
  })

  it('documentedScreenKeysAllHaveAnEffect', async () => {
    const tokenToKey = (t: string): string =>
      t === 'Space' ? ' ' : t === '1–9' ? '1' : t

    async function dbSig(): Promise<string> {
      const items = await db.items.toArray()
      const projects = await db.projects.toArray()
      const links = await db.item_contexts.toArray()
      return JSON.stringify([
        items
          .map((i) => [i.id, i.status, i.sort_key, i.completed_at, i.live])
          .sort(),
        projects.map((p) => [p.id, p.status, p.live]).sort(),
        links.map((l) => [l.id, l.live]).sort(),
        await db.outbox.count(),
      ])
    }
    const activeSig = () => {
      const el = document.activeElement
      return el
        ? `${el.tagName}:${el.getAttribute('aria-label') ?? ''}:${el.getAttribute('role') ?? ''}`
        : 'none'
    }

    // clarify — every key handled by Clarify's own handler, with GlobalKeys
    // mounted alongside so a regression that let the capture-phase layer swallow
    // a non-owned key would fail here. (`before/after.html` inequality is the
    // weakest of the three signals — a late useLiveQuery repaint could satisfy
    // it — so the db and active-element signals carry the real weight.)
    const clarifyPrereq: Record<string, string[]> = {
      u: ['s'],
      d: ['a'],
      w: ['a'],
      n: ['a'],
      p: ['a'],
      x: ['a'],
      Backspace: ['a'],
    }
    for (const entry of KEYMAP.screen.clarify) {
      await db.items.clear()
      await seedItem({ id: 'c1', title: 'first item' })
      await seedItem({ id: 'c2', title: 'second item' })
      render(
        <PrimaryInputProvider>
          <GlobalKeys route={{ kind: 'clarify' }} />
          <Clarify />
        </PrimaryInputProvider>,
      )
      await screen.findByDisplayValue('first item')
      for (const p of clarifyPrereq[entry.keys] ?? []) {
        fireKey(p)
        await settle()
      }
      const before = { html: document.body.innerHTML, db: await dbSig(), active: activeSig() }
      fireKey(tokenToKey(entry.keys))
      await settle()
      const after = { html: document.body.innerHTML, db: await dbSig(), active: activeSig() }
      expect(
        after.html !== before.html || after.db !== before.db || after.active !== before.active,
        `clarify key "${entry.keys}" produced no observable effect`,
      ).toBe(true)
      cleanup()
    }

    // engage
    const engagePrereq: Record<string, string[]> = { k: ['j'] }
    for (const entry of KEYMAP.screen.engage) {
      await db.items.clear()
      await db.contexts.clear()
      await seedItem({ id: 'e1', title: 'engage a', status: 'next_action', sort_key: 1 })
      await seedItem({ id: 'e2', title: 'engage b', status: 'next_action', sort_key: 2 })
      await seedContext('ctx', '@ctx')
      render(
        <PrimaryInputProvider>
          <GlobalKeys route={ENGAGE_ROUTE} />
          <Engage filters={ENGAGE_FILTERS} />
        </PrimaryInputProvider>,
      )
      await screen.findByText('engage a')
      ;(document.activeElement as HTMLElement | null)?.blur()
      for (const p of engagePrereq[entry.keys] ?? []) {
        fireKey(p)
        await settle()
      }
      const before = {
        html: document.body.innerHTML,
        db: await dbSig(),
        active: activeSig(),
        search: window.location.search,
      }
      fireKey(tokenToKey(entry.keys))
      await settle()
      const after = {
        html: document.body.innerHTML,
        db: await dbSig(),
        active: activeSig(),
        search: window.location.search,
      }
      expect(
        after.html !== before.html ||
          after.db !== before.db ||
          after.active !== before.active ||
          after.search !== before.search,
        `engage key "${entry.keys}" produced no observable effect`,
      ).toBe(true)
      window.history.replaceState(null, '', '/engage')
      cleanup()
    }

    // project detail
    const projPrereq: Record<string, string[]> = {
      '[': ['j'],
      ']': ['j'],
      Enter: ['j'],
      k: ['j'],
    }
    for (const entry of KEYMAP.screen.project) {
      await db.items.clear()
      await db.projects.clear()
      await seedProject({ id: 'P', title: 'Proj' })
      await seedItem({ id: 'p1', title: 'act 1', status: 'next_action', project_id: 'P', sort_key: 1 })
      await seedItem({ id: 'p2', title: 'act 2', status: 'next_action', project_id: 'P', sort_key: 2 })
      await seedItem({ id: 'p3', title: 'act 3', status: 'next_action', project_id: 'P', sort_key: 3 })
      render(
        <PrimaryInputProvider>
          <GlobalKeys route={{ kind: 'project', id: 'P' }} />
          <ProjectDetail projectId="P" />
        </PrimaryInputProvider>,
      )
      await screen.findByLabelText('Current next action')
      for (const p of projPrereq[entry.keys] ?? []) {
        fireKey(p)
        await settle()
      }
      const before = { html: document.body.innerHTML, db: await dbSig(), active: activeSig() }
      fireKey(tokenToKey(entry.keys))
      await settle()
      const after = { html: document.body.innerHTML, db: await dbSig(), active: activeSig() }
      expect(
        after.html !== before.html || after.db !== before.db || after.active !== before.active,
        `project key "${entry.keys}" produced no observable effect`,
      ).toBe(true)
      cleanup()
    }
  }, 60_000)
})
