import { describe, expect, it } from 'vitest'
import { projectNameFromRoot, sameRoot } from '../src/components/engineering-tree/tree-display'

describe('sameRoot', () => {
  it('ignores trailing separators', () => {
    expect(sameRoot('/home/me/app/', '/home/me/app')).toBe(true)
    expect(sameRoot('D:\\work\\repo\\', 'D:\\work\\repo')).toBe(true)
  })

  it('treats Windows paths case-insensitively (same directory, same project)', () => {
    expect(sameRoot('D:\\workspace\\waw', 'd:\\workspace\\waw')).toBe(true)
    expect(sameRoot('D:\\Workspace\\WAW', 'd:/workspace/waw')).toBe(true)
  })

  it('accepts mixed separators on Windows', () => {
    expect(sameRoot('D:/work/repo', 'D:\\work\\repo\\')).toBe(true)
  })

  it('keeps POSIX paths case-sensitive', () => {
    expect(sameRoot('/home/me/app', '/home/me/App')).toBe(false)
  })

  it('does not merge different drives or directories', () => {
    expect(sameRoot('D:\\work\\repo', 'D:\\work\\other')).toBe(false)
    expect(sameRoot('C:\\work', 'D:\\work')).toBe(false)
  })
})

describe('projectNameFromRoot', () => {
  it('uses the last segment for POSIX and Windows paths', () => {
    expect(projectNameFromRoot('/home/me/app')).toBe('app')
    expect(projectNameFromRoot('D:\\workspace\\waw')).toBe('waw')
    expect(projectNameFromRoot('D:\\workspace\\waw\\')).toBe('waw')
  })
})
