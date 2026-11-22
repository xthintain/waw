import { describe, expect, it } from 'vitest'
import { fuzzyMatch, highlightParts, matchNodeIds, nodeSearchText } from './node-tree-search'

const nodes = [
  { id: 'a', branch: 'main', seq: 1, message: '工程树初始化' },
  { id: 'b', branch: 'feat/merge', seq: 7, message: '冲突检测与基点查找' },
  { id: 'c', branch: 'fix/sync', seq: 9, message: '同步重试退避' },
]

describe('node-tree search', () => {
  it('matches text, #seq, branch and id', () => {
    expect([...matchNodeIds(nodes, '冲突')]).toEqual(['b'])
    expect([...matchNodeIds(nodes, '#7')]).toEqual(['b'])
    expect([...matchNodeIds(nodes, 'fix/sync')]).toEqual(['c'])
    expect([...matchNodeIds(nodes, 'a')]).toEqual(['a', 'b'])
  })

  it('falls back to in-order characters but keeps an empty query open', () => {
    expect(fuzzyMatch(nodeSearchText(nodes[1]), '冲突基点')).toBe(true)
    expect(matchNodeIds(nodes, '   ').size).toBe(3)
    expect(matchNodeIds(nodes, 'zzz').size).toBe(0)
  })

  it('marks only the literal hit', () => {
    expect(highlightParts('冲突检测与基点查找', '基点')).toEqual([
      { text: '冲突检测与', hit: false },
      { text: '基点', hit: true },
      { text: '查找', hit: false },
    ])
    expect(highlightParts('abc', '')).toEqual([{ text: 'abc', hit: false }])
    expect(highlightParts('abc', 'z')).toEqual([{ text: 'abc', hit: false }])
  })
})
