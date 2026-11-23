import { describe, expect, it, vi } from 'vitest'

// Mocks for the four startup steps, each recording call order into a shared list.
const { calls, ensureClock, requestPersistence, registerServiceWorker, startSync, renderSpy } =
  vi.hoisted(() => {
    const calls: string[] = []
    return {
      calls,
      ensureClock: vi.fn(async () => {
        calls.push('ensureClock')
      }),
      requestPersistence: vi.fn(async () => {
        calls.push('requestPersistence')
      }),
      registerServiceWorker: vi.fn(async () => {
        calls.push('registerServiceWorker')
        return null
      }),
      startSync: vi.fn(() => {
        calls.push('startSync')
      }),
      renderSpy: vi.fn(),
    }
  })

vi.mock('react-dom/client', () => ({
  createRoot: vi.fn(() => ({ render: renderSpy, unmount: vi.fn() })),
}))
vi.mock('./App', () => ({ App: () => null }))
vi.mock('./db/meta', async (orig) => ({ ...(await orig<object>()), ensureClock }))
vi.mock('./storage/persist', () => ({ requestPersistence }))
vi.mock('./pwa/register', () => ({ registerServiceWorker }))
vi.mock('./sync/loop', () => ({ startSync, scheduleSync: vi.fn() }))

describe('TestRenderHappensBeforeStartup', () => {
  it('renders before any startup step, then runs them in order after first paint', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    window.history.replaceState(null, '', '/')
    calls.length = 0

    await vi.resetModules()
    await import('./main')

    // Immediately after the module's top level: render done, nothing else.
    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([])

    await vi.waitFor(() => {
      expect(startSync).toHaveBeenCalled()
    })

    expect(calls).toEqual([
      'ensureClock',
      'requestPersistence',
      'registerServiceWorker',
      'startSync',
    ])
  })

  it('startupStepsZeroForDeepLink', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    window.history.replaceState(null, '', '/engage?list=waiting&ctx=abc')
    calls.length = 0

    await vi.resetModules()
    await import('./main')

    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([])

    await vi.waitFor(() => {
      expect(startSync).toHaveBeenCalled()
    })
    expect(calls).toEqual([
      'ensureClock',
      'requestPersistence',
      'registerServiceWorker',
      'startSync',
    ])

    window.history.replaceState(null, '', '/')
  })
})
