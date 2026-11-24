import { Profiler, StrictMode, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import appSource from './App.tsx?raw'
import captureSource from './ui/Capture.tsx?raw'
import itemListSource from './ui/ItemList.tsx?raw'
import actionRowSource from './ui/project/ActionRow.tsx?raw'
import actionListSource from './ui/engage/ActionList.tsx?raw'
import rowLayoutSource from './ui/item/rowLayout.ts?raw'
import {
  ROW_HEAD,
  ROW_LINE,
  ROW_MAIN,
  ROW_META,
  ROW_STATUS,
  ROW_TITLE,
  ROW_TITLE_BOX,
  ROW_TITLE_LINE,
} from './ui/item/rowLayout'
import validateSource from './domain/validate.ts?raw'
import { countRunes } from './domain/validate'
import { db } from './db/schema'
import { setMeta } from './db/meta'
import { __resetShareTargetForTests } from './ui/ShareTarget'
import type { BootState } from './boot'
import type { Route } from './routes'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

interface Commit {
  capture: boolean
  syncStatus: boolean
  login: boolean
}

// Records the DOM state at each commit so a test can inspect the FIRST commit
// (before App's useEffect flips it to the full layout).
function withProfiler(node: ReactNode, sink: Commit[]): ReactNode {
  const onRender = () => {
    sink.push({
      capture: !!document.querySelector('input[aria-label="Capture"]'),
      syncStatus: !!document.querySelector('header'),
      login: !!document.querySelector('input[aria-label="Password"]'),
    })
  }
  return (
    <Profiler id="app" onRender={onRender}>
      {node}
    </Profiler>
  )
}

afterEach(() => {
  __resetShareTargetForTests()
  document.body.innerHTML = ''
})

// Wait until App's deferred children (SyncStatus, ItemList) have rendered and
// their Dexie liveQueries have resolved to a stable value, so no state update
// lands after the test returns (which React flags as "not wrapped in act").
async function settleApp(hasItem: boolean, signedOut = true): Promise<void> {
  await screen.findByRole('button', { name: 'Sync now' })
  await screen.findByText(hasItem ? 'pending' : 'Nothing captured yet.')
  // App's auth liveQuery is the last async update. When signed out, Login's
  // Password field only mounts once it has resolved.
  if (signedOut) await screen.findByLabelText('Password')
}

describe('E24 App.test.tsx / capture never awaits the network', () => {
  it('persists the item and clears the input before any fetch settles', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)

    await setMeta('token', 'test-token')
    await setMeta('auth_state', 'active')

    const { unmount } = render(<App route={{ kind: 'app' }} boot={emptyBoot} />)

    const input = await screen.findByLabelText('Capture')
    await userEvent.type(input, 'buy milk')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(input).toHaveValue('')
    await screen.findByText('buy milk')

    const rows = await db.items.where('live').equals(1).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].title).toBe('buy milk')
    expect(fetchMock.mock.calls.length).toBe(0)

    await settleApp(true, false)
    unmount()
  })
})

describe('App.test.tsx / cold start and ordering', () => {
  it('TestCaptureInputIsInTheFirstCommit', async () => {
    const commits: Commit[] = []
    render(withProfiler(<App route={{ kind: 'app' }} boot={emptyBoot} />, commits))

    expect(commits[0].capture).toBe(true)
    expect(commits[0].syncStatus).toBe(false)

    // after a flush, SyncStatus and ItemList are present
    await settleApp(false)
    expect(screen.getByLabelText('Capture')).toBeInTheDocument()
  })

  it('TestNoLoginFlashWhileTokenIsUnresolved', async () => {
    const commits: Commit[] = []
    render(withProfiler(<App route={{ kind: 'app' }} boot={emptyBoot} />, commits))

    expect(commits[0].capture).toBe(true)
    expect(commits[0].login).toBe(false)

    // Once the token liveQuery resolves falsy, Login appears — below Capture.
    await screen.findByLabelText('Password')
    expect(screen.getByLabelText('Capture')).toBeInTheDocument()
    await settleApp(false)

    // In the commit where the full layout first appears (header/SyncStatus
    // mounts), Login must already be absent — never a frame with a spurious
    // login form while the auth liveQuery is still unresolved.
    const firstFull = commits.find((c) => c.syncStatus)
    expect(firstFull).toBeDefined()
    expect(firstFull!.login).toBe(false)
  })

  it('TestCaptureWorksWhileSignedOut', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    render(<App route={{ kind: 'app' }} boot={emptyBoot} />)

    const input = await screen.findByLabelText('Capture')
    await userEvent.type(input, 'signed out thought')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    await screen.findByText('signed out thought')
    expect(await db.items.count()).toBe(1)
    expect(await db.outbox.count()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    await settleApp(true)
  })

  it('TestCaptureAdoptsBootShellValue', async () => {
    const bootInput = document.createElement('input')
    bootInput.id = 'gtd-boot-input'
    bootInput.value = 'half typed'
    const bootDiv = document.createElement('div')
    bootDiv.id = 'boot'
    bootDiv.appendChild(bootInput)
    document.body.appendChild(bootDiv)
    bootInput.focus()
    expect(document.activeElement).toBe(bootInput)

    render(
      <App
        route={{ kind: 'app' }}
        boot={{ value: 'half typed', submitted: false, hadFocus: true }}
      />,
    )

    const input = await screen.findByLabelText('Capture')
    expect(input).toHaveValue('half typed')
    expect(input).toHaveFocus()
    expect(document.getElementById('boot')).toBeNull()
    await settleApp(false)
  })

  it('TestBootSubmitFlagCapturesOnce', async () => {
    render(
      <StrictMode>
        <App
          route={{ kind: 'app' }}
          boot={{ value: 'quick thought', submitted: true, hadFocus: false }}
        />
      </StrictMode>,
    )

    await screen.findByText('quick thought')
    expect(await db.items.count()).toBe(1)
    const rows = await db.items.toArray()
    expect(rows[0].title).toBe('quick thought')

    const input = await screen.findByLabelText('Capture')
    await waitFor(() => expect(input).toHaveValue(''))
    await settleApp(true)
  })
})

describe('App.test.tsx / M4 boot budget — first commit and lazy screens', () => {
  interface M4Commit {
    capture: boolean
    tabBar: boolean
    syncStatus: boolean
    engage: boolean
  }

  function m4Profiler(node: ReactNode, sink: M4Commit[]): ReactNode {
    const onRender = () => {
      sink.push({
        capture: !!document.querySelector('input[aria-label="Capture"]'),
        tabBar: !!document.querySelector('nav[aria-label="Primary"]'),
        syncStatus: !!document.querySelector('header'),
        engage: !!screen.queryByRole('heading', { name: 'Engage', level: 1 }),
      })
    }
    return (
      <Profiler id="app" onRender={onRender}>
        {node}
      </Profiler>
    )
  }

  const engageRoute: Route = {
    kind: 'engage',
    filters: { list: 'next', contextIds: [], untagged: false },
  }

  it('firstCommitIsCaptureAloneAtRoot', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const commits: M4Commit[] = []
    render(m4Profiler(<App route={{ kind: 'app' }} boot={emptyBoot} />, commits))

    expect(commits[0].capture).toBe(true)
    expect(commits[0].tabBar).toBe(false)
    expect(commits[0].syncStatus).toBe(false)
    expect(commits[0].engage).toBe(false)

    await settleApp(false)
  })

  it('tabBarNotInFirstCommit', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const commits: M4Commit[] = []
    render(m4Profiler(<App route={{ kind: 'app' }} boot={emptyBoot} />, commits))

    expect(commits[0].tabBar).toBe(false)
    await screen.findByRole('navigation', { name: 'Primary' })
    expect(commits.some((c) => c.tabBar)).toBe(true)

    await settleApp(false)
  })

  it('firstCommitIsEmptyForDeepLink', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    await setMeta('token', 'test-token')
    await setMeta('auth_state', 'active')
    const commits: M4Commit[] = []
    render(m4Profiler(<App route={engageRoute} boot={emptyBoot} />, commits))

    expect(commits[0]).toEqual({
      capture: false,
      tabBar: false,
      syncStatus: false,
      engage: false,
    })

    // the screen arrives on the `full` tick
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByRole('button', { name: 'Sync now' })
  })

  it('bootShellIsGoneByTheFirstCommitOnAScreenRoute', async () => {
    // A discarded PWA reopens at its last tab. There Capture never mounts, so
    // before this fix nothing removed the shell: a dead capture field sat
    // above the screen for the life of the page.
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    await setMeta('token', 'test-token')
    await setMeta('auth_state', 'active')
    const bootDiv = document.createElement('div')
    bootDiv.id = 'boot'
    bootDiv.innerHTML =
      '<form id="gtd-boot-form"><input id="gtd-boot-input" aria-label="Capture" /><button type="submit">Add</button></form>'
    document.body.appendChild(bootDiv)

    const shellAtCommit: boolean[] = []
    render(
      <Profiler
        id="app"
        onRender={() => shellAtCommit.push(!!document.getElementById('boot'))}
      >
        <App route={{ kind: 'projects' }} boot={emptyBoot} />
      </Profiler>,
    )

    expect(shellAtCommit[0]).toBe(false)
    await screen.findByRole('heading', { name: 'Projects' })
    // Exactly one Capture field or none — never the dead shell's.
    expect(screen.queryByLabelText('Capture')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
    await screen.findByRole('button', { name: 'Sync now' })
  })

  it('screensAreLazyLoaded', () => {
    // App.tsx must not statically import any screen module.
    expect(appSource).not.toMatch(
      /^\s*import\s[^\n]*from\s+['"]\.\/ui\/(clarify|engage|project|inbox|more)\//m,
    )
    expect(appSource).toMatch(/lazy\(\(\)\s*=>\s*import\(/)
  })

  it('syncStatusRendersExactlyOncePerScreen', async () => {
    // App renders <SyncStatus /> once for every route. A screen that also
    // rendered its own got two of them stacked on that tab and nowhere else —
    // which is exactly what More did. Assert the count, not the presence: a
    // duplicate still satisfies every findBy* in this file.
    await setMeta('token', 'test-token')
    await setMeta('auth_state', 'active')
    render(<App route={{ kind: 'more' }} boot={emptyBoot} />)

    await screen.findByRole('heading', { name: 'More', level: 1 })
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Sync now' })).toHaveLength(1)
    })
    expect(document.querySelectorAll('header')).toHaveLength(1)
  })

  it('recurrenceNotOnTheCapturePath', () => {
    // The M5 date/recurrence code must not reach the entry chunk — App.tsx and
    // Capture.tsx statically import none of domain/recurrence, domain/dates or
    // ui/dates/. Every consumer is inside an already-lazy screen.
    for (const src of [appSource, captureSource]) {
      expect(src).not.toMatch(
        /^\s*import\s[^\n]*from\s+['"][^'"]*\/(domain\/(recurrence|dates)|ui\/dates)\//m,
      )
    }
  })

  it('captureFirstCommitIsUnchanged', async () => {
    // M8's two new modules (UndoBar, useUndo) reach the entry chunk only through
    // ItemList (already static). App.tsx and Capture.tsx gain NO import, and the
    // first commit at `/` is still <Capture> alone.
    for (const src of [appSource, captureSource]) {
      expect(src).not.toMatch(/from\s+['"][^'"]*\/(UndoBar|useUndo)['"]/)
    }
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const commits: M4Commit[] = []
    render(m4Profiler(<App route={{ kind: 'app' }} boot={emptyBoot} />, commits))

    expect(commits[0]).toEqual({
      capture: true,
      tabBar: false,
      syncStatus: false,
      engage: false,
    })

    await settleApp(false)
  })

  it('statusBadgeIsNotOnTheCapturePath', () => {
    // M7 §8.9 — the StatusBadge chip must not reach the entry chunk. Neither
    // App.tsx nor Capture.tsx imports ui/StatusBadge; its two consumers
    // (project/ActionRow, engage/ActionList) sit inside already-lazy screens.
    for (const src of [appSource, captureSource]) {
      expect(src).not.toMatch(
        /^\s*import\s[^\n]*from\s+['"][^'"]*StatusBadge['"]/m,
      )
    }
    expect(actionRowSource).toMatch(/from '\.\.\/StatusBadge'/)
    expect(actionListSource).toMatch(/from '\.\.\/StatusBadge'/)
  })

  it('bothRowsUseTheSharedRowLayout', () => {
    // M11 §2.9/§7.10 — one row-line class-string set, shared by both screens.
    // R1 gap 6: pin the LITERAL class strings (a rowLayout.ts edit that drops
    // `truncate` / `whitespace-nowrap` / `min-h` would otherwise pass this
    // test silently), and require every name to appear INSIDE the import
    // braces — not merely somewhere in the file, which a stray comment could
    // satisfy. Comments are stripped first for the same reason. R3.4 replaced
    // ROW_YIELD and the old ROW_META with the protected-head/droppable-tail
    // structure (ROW_HEAD, ROW_STATUS).
    expect(ROW_LINE).toBe('flex min-h-[2.75rem] items-center gap-2')
    expect(ROW_MAIN).toBe('flex min-w-0 flex-1 flex-col')
    expect(ROW_TITLE).toBe('block truncate text-base')
    expect(ROW_META).toBe(
      'relative flex h-4 flex-wrap items-center gap-x-1 overflow-hidden whitespace-nowrap text-xs',
    )
    expect(ROW_HEAD).toBe('flex min-w-0 items-center gap-1 overflow-hidden')
    expect(ROW_STATUS).toBe('min-w-0 grow basis-[3rem] max-w-max truncate empty:hidden')
    // M12 §3.5 — the title line, new literal pins.
    expect(ROW_TITLE_LINE).toBe('flex h-6 min-w-0 items-center gap-2 overflow-hidden')
    expect(ROW_TITLE_BOX).toBe('min-w-0 flex-auto')

    const stripComments = (src: string): string =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')

    for (const raw of [actionListSource, actionRowSource]) {
      const src = stripComments(raw)
      const rowLayoutImport = src.match(
        /import\s*\{([^}]*)\}\s*from\s*['"]\.\.\/item\/rowLayout['"]/,
      )
      expect(rowLayoutImport, 'no rowLayout import found').not.toBeNull()
      const names = rowLayoutImport![1]
      for (const name of [
        'ROW_LINE',
        'ROW_MAIN',
        'ROW_TITLE',
        'ROW_META',
        'ROW_HEAD',
        'ROW_STATUS',
        'ROW_TITLE_LINE',
        'ROW_TITLE_BOX',
      ]) {
        expect(names, `${name} missing from the rowLayout import braces`).toMatch(
          new RegExp(`\\b${name}\\b`),
        )
      }
      expect(src).toMatch(
        /import\s*\{\s*ContextChips\s*\}\s*from\s*['"]\.\.\/item\/ContextChips['"]/,
      )
      expect(src).toMatch(
        /import\s*\{\s*WhoChip\s*\}\s*from\s*['"]\.\.\/item\/WhoChip['"]/,
      )
    }
    expect(rowLayoutSource).not.toMatch(/^\s*import\s/m)
    expect(rowLayoutSource).not.toMatch(/\bROW_YIELD\b/)
  })

  it('itemEditorIsNotOnTheCapturePath', () => {
    // M11 §4.13/§7.10 — ui/item/ is reached only from the lazy clarify/,
    // engage/ and project/ screens, never from the capture-path modules.
    for (const src of [appSource, captureSource, itemListSource]) {
      expect(src).not.toMatch(/from\s+['"][^'"]*\bui\/item\//)
      expect(src).not.toMatch(/from\s+['"]\.\/item\//)
    }
  })
})

describe('App.test.tsx / M9 validation parity — capture path', () => {
  it('captureAcceptsAnOverlongPasteWithoutAnError', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    render(<App route={{ kind: 'app' }} boot={emptyBoot} />)

    const input = await screen.findByLabelText('Capture')
    input.focus()
    await userEvent.paste('a'.repeat(600))
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(input).toHaveValue('')
    expect(screen.queryByRole('alert')).toBeNull()

    await waitFor(async () =>
      expect(await db.items.where('live').equals(1).count()).toBe(1),
    )
    const row = (await db.items.where('live').equals(1).toArray())[0]
    expect(countRunes(row.title)).toBe(500)
    expect(row.note).toBe('a'.repeat(600))

    await settleApp(true, false)
  })

  it('validateIsSmallEnoughForTheCapturePath', () => {
    const nonBlank = validateSource.split('\n').filter((l) => l.trim() !== '')
    expect(nonBlank.length).toBeLessThan(150)
    expect(validateSource).not.toMatch(/^\s*import\s/m)
    expect(validateSource).not.toMatch(/\bIntl\./)
    expect(validateSource).not.toMatch(/\.normalize\(/)
    expect(validateSource).not.toMatch(/\bRegExp\b/)
    expect(validateSource).not.toMatch(/\/[^\n*/][^\n]*\/[gimsuy]*\.(test|exec)\(/)
    // the space set is built exactly once, at module scope (not inside any fn)
    const setMatches = validateSource.match(/new Set/g) ?? []
    expect(setMatches).toHaveLength(1)
    expect(validateSource).toMatch(/^export const GO_SPACE[^\n]*new Set/m)
  })

  // M10 — the removal is genuinely complete, not a dead branch: zero
  // mentions anywhere under src/, excluding test files.
  it('noDueDateAnywhereInTheClient', () => {
    const files = import.meta.glob('./**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const forbidden = [
      'due_date',
      'dueDate',
      'isOverdue',
      'isDueToday',
      'overdueCount',
      'RepeatFields',
      'RecurrenceValue',
    ]
    const offenders: string[] = []
    for (const [path, src] of Object.entries(files)) {
      if (path.includes('.test.')) continue
      for (const term of forbidden) {
        const matchingLines = src.split('\n').filter((l) => l.includes(term))
        if (matchingLines.length === 0) continue
        // db/schema.ts is the Dexie migration file, on the same terms as the
        // Go migrations: its v3 upgrade legitimately still backfills
        // due_date (a real v2/v3 install has the column) and its v4
        // upgrade's whole job is deleting it. EXACTLY those two lines are
        // permitted to name it — not the whole file — so a reintroduced type
        // field or a stray third mention is still caught.
        if (path === './db/schema.ts' && term === 'due_date') {
          if (matchingLines.length !== 2) {
            offenders.push(
              `${path}: due_date appears on ${matchingLines.length} lines, want exactly 2`,
            )
          }
          continue
        }
        offenders.push(`${path}: ${term}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
