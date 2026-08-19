import { describe, expect, it } from 'vitest'
import { isCursorOnFirstLine, isCursorOnLastLine, pushInputHistory } from '../src/lib/input-history'

describe('input-history', () => {
  it('去重末条并截断', () => {
    expect(pushInputHistory(['a'], 'a')).toEqual(['a'])
    expect(pushInputHistory(['a'], 'b')).toEqual(['a', 'b'])
    expect(pushInputHistory(['/goal x'], '/plan y')).toEqual(['/goal x', '/plan y'])
  })

  it('首末行判定供上下键使用', () => {
    expect(isCursorOnFirstLine('ab\ncd', 1)).toBe(true)
    expect(isCursorOnFirstLine('ab\ncd', 4)).toBe(false)
    expect(isCursorOnLastLine('ab\ncd', 4)).toBe(true)
    expect(isCursorOnLastLine('ab\ncd', 1)).toBe(false)
  })
})
