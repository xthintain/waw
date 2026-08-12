// 插件槽位挤出与启动选载逻辑。
import { describe, expect, it } from 'vitest'
import {
  pickEvictionId,
  selectDefaultLoadedIds,
  bumpUsage,
} from '../src/business/plugin-hub/plugin-load-slots'

describe('plugin-load-slots', () => {
  it('挤出使用频率最低者', () => {
    expect(pickEvictionId(['a', 'b', 'c'], { a: 5, b: 1, c: 3 })).toBe('b')
  })

  it('同频按队列顺序挤出最后一个', () => {
    expect(pickEvictionId(['a', 'b', 'c', 'd'], { a: 1, b: 5, c: 1, d: 1 })).toBe('d')
  })

  it('启动按频率降序选默认加载', () => {
    const ids = selectDefaultLoadedIds(
      ['a', 'b', 'c', 'd'],
      { a: 1, b: 10, c: 10, d: 0 },
      ['c', 'a', 'b'],
      2,
    )
    // b 与 c 同为 10，c 在上一轮队列更靠前
    expect(ids).toEqual(['c', 'b'])
  })

  it('bumpUsage', () => {
    expect(bumpUsage({ a: 2 }, 'a').a).toBe(3)
    expect(bumpUsage({}, 'x').x).toBe(1)
  })
})
