import { describe, expect, it } from 'vitest'
import { hasLocalWorkspace, projectKindLabel } from './project-kind'

/**
 * `hasLocalWorkspace` is the single decision the timeline, the netdisk panel
 * and the command palette share. A tree project lives on this machine exactly
 * like a local one; missing it here makes those features silently treat the
 * project as "no project".
 */
describe('hasLocalWorkspace', () => {
  it('counts local and tree projects with a location', () => {
    expect(hasLocalWorkspace({ kind: 'local', location: '/w' })).toBe(true)
    expect(hasLocalWorkspace({ kind: 'tree', location: '~/projects/demo' })).toBe(true)
  })

  it('excludes remote projects and anything without a usable location', () => {
    expect(hasLocalWorkspace({ kind: 'remote', location: 'ssh://edge/data' })).toBe(false)
    expect(hasLocalWorkspace({ kind: 'local', location: '   ' })).toBe(false)
    expect(hasLocalWorkspace({ kind: 'tree', location: '' })).toBe(false)
    expect(hasLocalWorkspace(null)).toBe(false)
    expect(hasLocalWorkspace(undefined)).toBe(false)
  })
})

describe('projectKindLabel', () => {
  it('names each kind in the sidebar’s words', () => {
    expect(projectKindLabel('local')).toBe('本地工作区')
    expect(projectKindLabel('remote')).toBe('远程工作区')
    expect(projectKindLabel('tree')).toBe('工程树项目')
  })
})
