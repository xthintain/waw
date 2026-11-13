import { describe, expect, it } from 'vitest'
import { parseProjectKind } from './project-kind.js'

describe('parseProjectKind', () => {
  it('keeps the kinds the sidebar knows', () => {
    expect(parseProjectKind('local')).toBe('local')
    expect(parseProjectKind('remote')).toBe('remote')
    expect(parseProjectKind('tree')).toBe('tree')
  })

  it('treats a value from a newer build as an ordinary local project', () => {
    // Downgrades must not hide a project or route it to a remote host.
    expect(parseProjectKind('workspace')).toBe('local')
    expect(parseProjectKind(undefined)).toBe('local')
    expect(parseProjectKind(null)).toBe('local')
  })
})
