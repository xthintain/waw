import { describe, expect, it } from 'vitest'
import { recentCommitWindow, windowParentId } from '../src/lib/recent-commits'
import type { TreeSnapshotNode } from '../src/stores/tree-types'

function node(
  partial: Partial<TreeSnapshotNode> & Pick<TreeSnapshotNode, 'id' | 'seq'>,
): TreeSnapshotNode {
  return {
    parentId: null,
    branch: 'main',
    message: partial.id,
    timeLabel: '',
    timeMs: partial.seq * 1000,
    ...partial,
  }
}

describe('recentCommitWindow', () => {
  it('按时间取最新 N 个', () => {
    const nodes = [1, 2, 3, 4, 5, 6, 7].map((seq) => node({ id: `c${seq}`, seq, timeMs: seq }))
    const recent = recentCommitWindow(nodes, 5)
    expect(recent.map((n) => n.id)).toEqual(['c7', 'c6', 'c5', 'c4', 'c3'])
  })

  it('窗口外的父节点不连线', () => {
    const a = node({ id: 'a', seq: 1, timeMs: 1 })
    const b = node({ id: 'b', seq: 2, timeMs: 2, parentId: 'a' })
    const ids = new Set(['b'])
    expect(windowParentId(b, ids)).toBeNull()
    expect(windowParentId(a, ids)).toBeNull()
  })
})
