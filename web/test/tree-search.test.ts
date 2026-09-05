import { describe, expect, it } from 'vitest'
import { fuzzyMatch, searchTree, walkTree } from '../src/lib/tree-search'
import type { TreeSnapshotNode } from '../src/stores/tree-types'

function n(
  id: string,
  parentId: string | null,
  seq: number,
  message: string,
  branch = 'main',
): TreeSnapshotNode {
  return { id, parentId, seq, message, branch, timeLabel: '' }
}

/**
 *      r
 *     / \
 *    a   b
 *   / \
 *  c   d
 */
const TREE: TreeSnapshotNode[] = [
  n('r', null, 1, 'root snapshot'),
  n('a', 'r', 2, 'alpha branch note'),
  n('b', 'r', 3, 'beta sibling'),
  n('c', 'a', 4, 'child of alpha'),
  n('d', 'a', 5, 'delta leaf'),
]

describe('fuzzyMatch', () => {
  it('忽略大小写与空白的整段包含', () => {
    expect(fuzzyMatch('feat: 快照时间线', '快照')).toBe(true)
    expect(fuzzyMatch('WorkTree Render', 'work  tree')).toBe(true)
    expect(fuzzyMatch('abc', 'z')).toBe(false)
  })

  it('允许中间夹字的字符子序列', () => {
    expect(fuzzyMatch('feat: 快照时间线 timeline', '快线')).toBe(true)
    expect(fuzzyMatch('snapshot', 'spt')).toBe(true)
  })
})

describe('walkTree', () => {
  it('DFS 先走完左子树再右兄弟', () => {
    expect(walkTree(TREE, 'dfs').map((x) => x.id)).toEqual(['r', 'a', 'c', 'd', 'b'])
  })

  it('BFS 按层从左到右', () => {
    expect(walkTree(TREE, 'bfs').map((x) => x.id)).toEqual(['r', 'a', 'b', 'c', 'd'])
  })
})

describe('searchTree', () => {
  it('空查询不返回节点', () => {
    expect(searchTree(TREE, '  ', 'dfs')).toEqual([])
  })

  it('匹配快照说明，结果顺序跟随 DFS/BFS', () => {
    expect(searchTree(TREE, 'snapshot', 'dfs').map((x) => x.id)).toEqual(['r'])
    expect(searchTree(TREE, 'e', 'dfs').map((x) => x.id)).toEqual(['a', 'd', 'b'])
    expect(searchTree(TREE, 'e', 'bfs').map((x) => x.id)).toEqual(['a', 'b', 'd'])
  })
})
