import { afterEach, describe, expect, it } from 'vitest'
import { readBootState, removeBootShell } from './boot'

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
