// commit 树布局算法测试：分叉/合并 lane 分配与连线正确性。
import { describe, expect, it } from 'vitest'
import { graphWidth, laneX, layoutCommitGraph } from '../src/lib/commit-graph-layout'

describe('layoutCommitGraph', () => {
  it('线性历史：单 lane，全部同列', () => {
    const rows = layoutCommitGraph([
      { id: 'c1', parentId: null },
      { id: 'c2', parentId: 'c1' },
      { id: 'c3', parentId: 'c2' },
    ])
    // 输入旧->新；输出新->旧
    expect(rows.map((r) => r.nodeId)).toEqual(['c3', 'c2', 'c1'])
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0])
    // c3 -> c2 -> c1 同列连线
    expect(rows[0]?.parentLane).toBe(0)
  })

  it('分叉：父未遇到时开新 lane，父继承子 lane', () => {
    // 旧->新：c1 -> c2; c1 -> c3（c2 与 c3 分叉自 c1）
    const rows = layoutCommitGraph([
      { id: 'c1', parentId: null },
      { id: 'c2', parentId: 'c1' },
      { id: 'c3', parentId: 'c1' },
    ])
    // 输出新->旧：c3, c2, c1
    expect(rows[0]?.nodeId).toBe('c3')
    expect(rows[1]?.nodeId).toBe('c2')
    // c3 与 c2 各占一条 lane（分叉）
    expect(rows[0]?.lane).not.toBe(rows[1]?.lane)
    // c1 继承先出现的第一条链 c2 的 lane（分叉的另一条 c3 开新 lane）
    expect(rows[2]?.lane).toBe(rows[1]?.lane)
    // c3（分叉）开新 lane 且连线回父 c1 的 lane
    expect(rows[0]?.lane).not.toBe(rows[1]?.lane)
    expect(rows[0]?.parentLane).toBe(rows[2]?.lane)
  })

  it('合并：两个父 lane 汇入同一节点', () => {
    const rows = layoutCommitGraph([
      { id: 'a', parentId: null },
      { id: 'b', parentId: null },
      { id: 'c', parentId: 'a' },
      { id: 'm', parentId: 'c' }, // merge：父 c 已出现
    ])
    expect(rows.length).toBeGreaterThanOrEqual(3)
    // m 的 parentLane 指向 c 的 lane
    const m = rows.find((r) => r.nodeId === 'm')
    const c = rows.find((r) => r.nodeId === 'c')
    expect(m?.parentLane).toBe(c?.lane)
  })

  it('laneX / graphWidth 单调递增', () => {
    expect(laneX(2)).toBeGreaterThan(laneX(1))
    const rows = layoutCommitGraph([
      { id: 'c1', parentId: null },
      { id: 'c2', parentId: 'c1' },
      { id: 'c3', parentId: 'c2' },
    ])
    expect(graphWidth(rows)).toBeGreaterThan(0)
  })
})
