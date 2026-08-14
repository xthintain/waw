// 插件激活队列：全量选载（无挤出上限）。
import { describe, expect, it } from 'vitest'
import {
  selectDefaultLoadedIds,
  bumpUsage,
  getMaxLoadedPlugins,
} from '../src/business/plugin-hub/plugin-load-slots'

describe('plugin-load-slots', () => {
  it('getMaxLoadedPlugins 已废弃为无上限', () => {
    expect(getMaxLoadedPlugins()).toBe(Number.POSITIVE_INFINITY)
  })

  it('selectDefaultLoadedIds 返回全部已安装（按频率排序）', () => {
    const ids = selectDefaultLoadedIds(['a', 'b', 'c', 'd'], { a: 1, b: 10, c: 10, d: 0 }, [
      'c',
      'a',
      'b',
    ])
    // b 与 c 同为 10，c 在上一轮队列更靠前；其后 a、d
    expect(ids).toEqual(['c', 'b', 'a', 'd'])
  })

  it('bumpUsage', () => {
    expect(bumpUsage({ a: 2 }, 'a').a).toBe(3)
    expect(bumpUsage({}, 'x').x).toBe(1)
  })
})
