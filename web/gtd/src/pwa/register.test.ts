import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetRegisterStateForTests, registerServiceWorker } from './register'

class SWStub extends EventTarget {
  register = vi.fn(async () => this.registration)
  registration = { update: vi.fn(async () => {}), scope: '/' }
  listenedFor: string[] = []
  addEventListener(type: string, ...rest: [EventListenerOrEventListenerObject, (boolean | AddEventListenerOptions)?]) {
    this.listenedFor.push(type)
    super.addEventListener(type, ...rest)
  }
}

function navWith(sw: SWStub): Navigator {
  return { serviceWorker: sw } as unknown as Navigator
}

beforeEach(() => {
  __resetRegisterStateForTests()
  vi.stubEnv('DEV', false)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('TestRegisterServiceWorkerCalledOnce', () => {
  it('registers /sw.js exactly once across repeated calls', async () => {
    const sw = new SWStub()
    await registerServiceWorker(navWith(sw))
    await registerServiceWorker(navWith(sw))
    await registerServiceWorker(navWith(sw))

    expect(sw.register).toHaveBeenCalledTimes(1)
    expect(sw.register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    })
  })
})

describe('TestRegisterServiceWorkerNoopWithoutSupport', () => {
  it('resolves null and never touches register', async () => {
    const nav = {} as Navigator
    await expect(registerServiceWorker(nav)).resolves.toBeNull()
  })
})

describe('TestRegisterServiceWorkerSwallowsFailure', () => {
  it('resolves null and warns when register rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sw = new SWStub()
    sw.register.mockRejectedValueOnce(new Error('boom'))

    await expect(registerServiceWorker(navWith(sw))).resolves.toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('TestServiceWorkerUpdateOnVisible', () => {
  it('calls registration.update() at most once per hour on a visible tab', async () => {
    vi.useFakeTimers()
    const sw = new SWStub()
    await registerServiceWorker(navWith(sw))

    document.dispatchEvent(new Event('visibilitychange'))
    expect(sw.registration.update).toHaveBeenCalledTimes(1)

    document.dispatchEvent(new Event('visibilitychange'))
    expect(sw.registration.update).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(61 * 60 * 1000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sw.registration.update).toHaveBeenCalledTimes(2)
  })
})

describe('TestNoAutoReloadOnControllerChange', () => {
  it('never subscribes to controllerchange and does not reload on it', async () => {
    const sw = new SWStub()
    await registerServiceWorker(navWith(sw))

    expect(sw.listenedFor).not.toContain('controllerchange')
    expect(() => sw.dispatchEvent(new Event('controllerchange'))).not.toThrow()
  })
})
