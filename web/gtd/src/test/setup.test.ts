import { describe, expect, it } from 'vitest'
import { __actWarningsForTests } from './setup'

describe('act() warning collector', () => {
  it('actWarningCollectorCapturesAMatchingMessage', () => {
    const collector = __actWarningsForTests()
    expect(collector).toHaveLength(0)

    // A synthetic React-style warning lands in the collector.
    console.error(
      'Warning: An update to X inside a test was not wrapped in act(...).',
    )
    expect(collector).toHaveLength(1)

    // An unrelated console.error does not.
    console.error('some unrelated diagnostic', { detail: true })
    expect(collector).toHaveLength(1)

    // Clear it so the afterEach guard does not then fail this test on the
    // synthetic message we injected ourselves.
    collector.length = 0
  })
})
