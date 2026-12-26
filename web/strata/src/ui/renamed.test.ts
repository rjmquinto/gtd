import { describe, expect, it } from 'vitest'
import { noteRename, renamedTo } from './renamed'

describe('renamed (M42)', () => {
  it('keys by title key and resolves a chain in one step', () => {
    noteRename('Ideas', 'Project Ideas')
    expect(renamedTo('ideas')).toBe('Project Ideas')
    noteRename('Project Ideas', 'Big Ideas')
    expect(renamedTo('Ideas')).toBe('Big Ideas')
    expect(renamedTo('Project Ideas')).toBe('Big Ideas')
    expect(renamedTo('Big Ideas')).toBeUndefined()
  })

  it('a title renamed back to is no longer an old title', () => {
    noteRename('A', 'B')
    noteRename('B', 'A')
    expect(renamedTo('A')).toBeUndefined()
    expect(renamedTo('B')).toBe('A')
  })
})
