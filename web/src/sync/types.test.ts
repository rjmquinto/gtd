// M10 — the wire type for an item loses due_date entirely.

import { describe, expect, it } from 'vitest'
import typesSource from './types.ts?raw'

describe('sync/types — M10', () => {
  it('wireItemTypeHasNoDueDate', () => {
    expect(typesSource).not.toContain('due_date')
  })
})
