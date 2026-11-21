import { describe, expect, it } from 'vitest'
import type { DesignNode, DesignNodeKind, DesignTree } from '@waw/shared-types'
import { designTreeRows } from './design-tree-rows'

const AT = '2026-01-01T00:00:00.000Z'

function node(
  id: string,
  parentId: string | null,
  kind: DesignNodeKind,
  order: number,
  title = id,
): DesignNode {
  return {
    id,
    parentId,
    kind,
    title,
    tag: `tag ${id}`,
    status: 'pending',
    order,
    createdAt: AT,
    updatedAt: AT,
  }
}

function tree(nodes: DesignNode[], over: Partial<DesignTree> = {}): DesignTree {
  return {
    id: 't',
    sessionId: 's',
    title: '项目',
    status: 'active',
    nodes,
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  }
}

describe('design tree rows', () => {
  it('lists every node in display order when the tree is small', () => {
    const t = tree([
      node('m', null, 'module', 0),
      node('f1', 'm', 'feature', 0),
      node('c1', 'f1', 'capability', 0),
      node('f2', 'm', 'feature', 1),
    ])
    const result = designTreeRows(t)
    expect(result.focused).toBe(false)
    expect(result.rows.map((row) => row.id)).toEqual(['m', 'f1', 'c1', 'f2'])
    expect(result.rows.map((row) => row.depth)).toEqual([0, 1, 2, 1])
  })

  it('shows the whole tree when asked, even past the budget', () => {
    const nodes = [node('m', null, 'module', 0)]
    let parent = 'm'
    for (let i = 0; i < 7; i += 1) {
      nodes.push(node(`n${i}`, parent, i === 0 ? 'feature' : 'capability', 0))
      parent = `n${i}`
    }
    const result = designTreeRows(tree(nodes, { currentNodeId: 'n6' }), { mode: 'all' })
    expect(result.focused).toBe(false)
    expect(result.rows).toHaveLength(nodes.length)
  })

  it('focuses the current branch when depth exceeds five', () => {
    const nodes = [node('m', null, 'module', 0), node('f', 'm', 'feature', 0)]
    let parent = 'f'
    for (let i = 0; i < 6; i += 1) {
      nodes.push(node(`c${i}`, parent, 'capability', 0))
      parent = `c${i}`
    }
    // A second branch that must fold away.
    nodes.push(node('side', 'm', 'feature', 1))
    nodes.push(node('side-cap', 'side', 'capability', 0))

    const result = designTreeRows(tree(nodes, { currentNodeId: 'c5' }))
    expect(result.focused).toBe(true)
    expect(result.rows.map((row) => row.id)).toEqual([
      'm',
      'f',
      'c0',
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
      'hidden:m',
    ])
    const fold = result.rows.find((row) => row.id === 'hidden:m')
    expect(fold?.hiddenBranches).toBe(1)
    expect(result.hidden).toBe(2)
  })

  it('focuses when any parent has more than five children', () => {
    const nodes = [node('m', null, 'module', 0)]
    for (let i = 0; i < 6; i += 1) nodes.push(node(`f${i}`, 'm', 'feature', i))
    for (let i = 0; i < 6; i += 1) nodes.push(node(`c${i}`, 'f2', 'capability', i))

    const result = designTreeRows(tree(nodes, { currentNodeId: 'c1' }))
    expect(result.focused).toBe(true)
    // The focused feature's siblings fold into one row labelled on the module.
    const rootFold = result.rows.find((row) => row.id === 'hidden:m')
    expect(rootFold?.hiddenBranches).toBe(5)
    expect(result.rows.some((row) => row.id === 'f2')).toBe(true)
    expect(result.rows.some((row) => row.id === 'c1')).toBe(true)
    expect(result.rows.some((row) => row.id === 'f0')).toBe(false)
  })

  it('falls back to the first branch when nothing is current yet', () => {
    const nodes = [node('m', null, 'module', 0)]
    for (let i = 0; i < 6; i += 1) nodes.push(node(`f${i}`, 'm', 'feature', i))
    nodes.push(node('c0', 'f0', 'capability', 0))
    const result = designTreeRows(tree(nodes))
    expect(result.focused).toBe(true)
    expect(result.rows[0]?.id).toBe('m')
    expect(result.rows.some((row) => row.id === 'f0')).toBe(true)
    expect(result.rows.some((row) => row.id === 'c0')).toBe(true)
  })
})
