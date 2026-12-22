// M38 — NumberField: a whole-number input that can be cleared and retyped,
// reverting silently on blur when left blank or out of range.

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { NumberField } from './NumberField'

let unmountCurrent: (() => void) | null = null

// Controlled the way WhenFields uses it: the parent stores what onChange
// reports and passes it back as value.
function mount(initial = 1, min = 1, max = 366) {
  unmountCurrent?.()
  const spy = vi.fn<(n: number) => void>()
  function Host() {
    const [v, setV] = useState(initial)
    return (
      <>
        <NumberField
          aria-label="N"
          value={v}
          min={min}
          max={max}
          onChange={(n) => {
            spy(n)
            setV(n)
          }}
        />
        <output aria-label="stored">{v}</output>
        <button type="button" onClick={() => setV(30)}>
          outside
        </button>
      </>
    )
  }
  const { unmount } = render(<Host />)
  unmountCurrent = unmount
  return { spy, input: screen.getByLabelText('N') as HTMLInputElement }
}

const stored = () => screen.getByLabelText('stored').textContent

describe('NumberField', () => {
  it('clearThenTypeReplacesTheValue', async () => {
    const { spy, input } = mount(1)
    await userEvent.clear(input)
    expect(input.value).toBe('')
    expect(spy).not.toHaveBeenCalled()
    await userEvent.type(input, '7')
    expect(input.value).toBe('7')
    expect(spy).toHaveBeenLastCalledWith(7)
    expect(stored()).toBe('7')
  })

  it('blankOnBlurRevertsSilently', async () => {
    const { spy, input } = mount(4)
    await userEvent.clear(input)
    fireEvent.blur(input)
    expect(input.value).toBe('4')
    expect(spy).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('zeroOnBlurReverts', async () => {
    const { spy, input } = mount(3)
    await userEvent.clear(input)
    await userEvent.type(input, '0')
    expect(input.value).toBe('0')
    fireEvent.blur(input)
    expect(input.value).toBe('3')
    expect(spy).not.toHaveBeenCalled()
  })

  it('outOfRangeRevertsToTheValueBeforeTheEdit', async () => {
    const { spy, input } = mount(1)
    await userEvent.clear(input)
    await userEvent.type(input, '400') // "4" and "40" commit live; 400 > 366
    expect(input.value).toBe('400')
    expect(stored()).toBe('40')
    fireEvent.blur(input)
    expect(input.value).toBe('1')
    expect(spy).toHaveBeenLastCalledWith(1)
    expect(stored()).toBe('1')
  })

  it('aValidEditSurvivesBlur', async () => {
    const { input } = mount(1, 1, 31)
    await userEvent.clear(input)
    await userEvent.type(input, '12')
    fireEvent.blur(input)
    expect(input.value).toBe('12')
    expect(stored()).toBe('12')
  })

  it('nonDigitKeysAreBlocked', async () => {
    const { input } = mount(5)
    for (const key of ['e', 'E', '+', '-', '.', ',']) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      input.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
    }
    const digit = new KeyboardEvent('keydown', { key: '4', bubbles: true, cancelable: true })
    input.dispatchEvent(digit)
    expect(digit.defaultPrevented).toBe(false)
    // A non-digit change (a paste) is ignored outright.
    fireEvent.change(input, { target: { value: '1.5' } })
    expect(input.value).toBe('5')
    expect(stored()).toBe('5')
  })

  it('spinnerStepStillWorks', async () => {
    const { spy, input } = mount(1)
    expect(input.type).toBe('number')
    expect(input.step).toBe('1')
    expect(input.min).toBe('1')
    expect(input.max).toBe('366')
    // A spinner step arrives as a change to the next whole number.
    fireEvent.change(input, { target: { value: '2' } })
    expect(spy).toHaveBeenLastCalledWith(2)
    expect(input.value).toBe('2')
  })

  it('externalValueChangeResyncsDraft', async () => {
    const { input } = mount(7)
    await userEvent.click(screen.getByRole('button', { name: 'outside' }))
    expect(input.value).toBe('30')
    // A half-typed form of the same number is left alone. (fireEvent, not
    // userEvent: user-event drops a number input's leading zero, a browser
    // does not.)
    for (const v of ['', '0', '03', '030']) fireEvent.change(input, { target: { value: v } })
    expect(input.value).toBe('030')
    expect(stored()).toBe('30')
  })
})
