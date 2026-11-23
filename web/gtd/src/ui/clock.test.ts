import { hhmm } from './clock'

describe('hhmm', () => {
  it.each([
    [new Date(2026, 10, 15, 0, 5, 59), '00:05'],
    [new Date(2026, 10, 15, 9, 30, 0), '09:30'],
    [new Date(2026, 10, 15, 16, 7, 12), '16:07'],
    [new Date(2026, 10, 15, 23, 59, 59), '23:59'],
  ])('formats %s as %s', (d, want) => {
    expect(hhmm(d)).toBe(want)
  })
})
