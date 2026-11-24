import { afterEach, describe, expect, it } from 'vitest'
import indexHtml from '../index.html?raw'
import { readBootState, removeBootShell } from './boot'
import { readRoute } from './routes'

function mountShell(value = '', focus = false): HTMLInputElement {
  document.body.innerHTML = `
    <div id="boot">
      <form id="gtd-boot-form">
        <input id="gtd-boot-input" type="text" aria-label="Capture" />
      </form>
    </div>
    <div id="root"></div>`
  const input = document.getElementById('gtd-boot-input') as HTMLInputElement
  input.value = value
  if (focus) input.focus()
  return input
}

afterEach(() => {
  document.body.innerHTML = ''
  delete (window as unknown as { __gtdBootSubmit?: boolean }).__gtdBootSubmit
})

describe('TestReadBootStateWithNoShell', () => {
  it('returns an empty state and does not throw when there is no shell', () => {
    document.body.innerHTML = '<div id="root"></div>'
    expect(readBootState()).toEqual({ value: '', submitted: false, hadFocus: false })
  })
})

describe('readBootState', () => {
  it('carries the typed value and focus flag', () => {
    mountShell('half typed', true)
    const s = readBootState()
    expect(s.value).toBe('half typed')
    expect(s.hadFocus).toBe(true)
    expect(s.submitted).toBe(false)
  })

  it('reports submitted when the boot form set the flag', () => {
    mountShell('quick thought')
    ;(window as unknown as { __gtdBootSubmit?: boolean }).__gtdBootSubmit = true
    expect(readBootState().submitted).toBe(true)
  })
})

describe('TestBootShellRemovalIsIdempotent', () => {
  it('removes #boot and is safe to call twice', () => {
    mountShell()
    removeBootShell()
    expect(document.getElementById('boot')).toBeNull()
    expect(() => removeBootShell()).not.toThrow()
    expect(document.getElementById('boot')).toBeNull()
  })
})

// index.html's #gtd-screen-guard decides, before any module loads, whether the
// boot shell may paint. It cannot import routes.ts, so it restates which paths
// are screens. These pin the copy to the source of truth.
describe('the boot shell guard in index.html', () => {
  const guard = indexHtml.match(
    /<script id="gtd-screen-guard">([\s\S]*?)<\/script>/,
  )?.[1]

  // Runs the guard's real source against a given path; true = shell hidden.
  function guardHides(path: string): boolean {
    const url = new URL(path, 'https://gtd.test')
    let hidden = false
    const fakeDoc = {
      documentElement: {
        setAttribute: (name: string) => {
          if (name === 'data-screen') hidden = true
        },
      },
    }
    new Function('location', 'document', guard!)(
      { pathname: url.pathname },
      fakeDoc,
    )
    return hidden
  }

  it('bootShellGuardMatchesReadRoute', () => {
    expect(guard, 'index.html must carry #gtd-screen-guard').toBeDefined()
    const captureKinds = new Set(['app', 'capture', 'share'])
    const paths = [
      '/', '/capture', '/share', '/share?text=hello', '/nope', '/inboxes',
      '/inbox', '/inbox/', '/inbox/x', '/clarify', '/engage',
      '/engage?list=waiting', '/projects', '/projects/', '/projects/abc',
      '/more', '/more/x',
    ]
    for (const p of paths) {
      const url = new URL(p, 'https://gtd.test')
      const kind = readRoute({ pathname: url.pathname, search: url.search }).kind
      expect(guardHides(p), `${p} (readRoute: ${kind})`).toBe(!captureKinds.has(kind))
    }
  })

  it('bootShellGuardRunsBeforeTheShellIsParsedAndHidesIt', () => {
    // In <head>: it must mark <html> before #boot exists, or the shell paints.
    const guardAt = indexHtml.indexOf('<script id="gtd-screen-guard">')
    expect(guardAt).toBeGreaterThan(-1)
    expect(guardAt).toBeLessThan(indexHtml.indexOf('</head>'))
    expect(guardAt).toBeLessThan(indexHtml.indexOf('<div id="boot">'))
    // …and the mark actually hides the shell, from the critical CSS.
    expect(indexHtml).toMatch(/html\[data-screen\]\s+#boot\s*\{\s*display:\s*none;?\s*\}/)
  })
})
