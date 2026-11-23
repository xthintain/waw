import { describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import { buildExecutionPlan, executionUnits } from './plan.js'
import { addNode, completeNode, confirmNodes, createDesignTree, startNode } from '../tree.js'

const AT = '2026-01-01T00:00:00.000Z'

function treeWithLeaves(): DesignTree {
  const tree = createDesignTree({ id: 'tree', sessionId: 's1', title: '项目', at: AT })
  if (!tree.ok) throw new Error(tree.error)
  let current = tree.tree
  const add = (input: Parameters<typeof addNode>[1]): void => {
    const result = addNode(current, input)
    if (!result.ok) throw new Error(result.error)
    current = result.tree
  }
  add({ id: 'm', parentId: null, kind: 'module', title: '模块', tag: 'tag', at: AT })
  add({ id: 'f', parentId: 'm', kind: 'feature', title: '功能', tag: 'tag', at: AT })
  add({ id: 'a', parentId: 'f', kind: 'capability', title: 'A', tag: 'tag', at: AT })
  add({
    id: 'b',
    parentId: 'f',
    kind: 'capability',
    title: 'B',
    tag: 'tag',
    dependsOn: ['a'],
    at: AT,
  })
  add({ id: 'done', parentId: 'f', kind: 'description', title: '已确认', tag: 'tag', at: AT })
  return current
}

function finish(tree: DesignTree, nodeId: string): DesignTree {
  const started = startNode(tree, { nodeId, at: AT })
  if (!started.ok) throw new Error(started.error)
  const awaiting = completeNode(started.tree, { nodeId, at: AT })
  if (!awaiting.ok) throw new Error(awaiting.error)
  const confirmed = confirmNodes(awaiting.tree, { nodeIds: [nodeId], at: AT })
  if (!confirmed.ok) throw new Error(confirmed.error)
  return confirmed.tree
}

describe('executionUnits', () => {
  it('selects executable leaves that still need work', () => {
    let tree = finish(treeWithLeaves(), 'done')
    expect(executionUnits(tree).map((node) => node.id)).toEqual(['a', 'b'])
    tree = finish(tree, 'a')
    expect(executionUnits(tree).map((node) => node.id)).toEqual(['b'])
  })
})

describe('buildExecutionPlan', () => {
  it('snapshots dependencies and satisfied ids', () => {
    const tree = finish(treeWithLeaves(), 'done')
    const plan = buildExecutionPlan(tree)
    if (!plan.ok) throw new Error(plan.error)
    expect(plan.entries.map((entry) => [entry.nodeId, entry.dependsOn, entry.state])).toEqual([
      ['a', [], 'waiting'],
      ['b', ['a'], 'waiting'],
    ])
    expect(plan.satisfied).toEqual(['done'])
    expect(plan.integrationOnly).toBe(false)
  })

  it('allows an integration-only run when every leaf is implemented', () => {
    let tree = finish(treeWithLeaves(), 'done')
    tree = finish(tree, 'a')
    const started = startNode(tree, { nodeId: 'b', at: AT })
    if (!started.ok) throw new Error(started.error)
    const awaiting = completeNode(started.tree, { nodeId: 'b', at: AT })
    if (!awaiting.ok) throw new Error(awaiting.error)
    const plan = buildExecutionPlan(awaiting.tree)
    if (!plan.ok) throw new Error(plan.error)
    expect(plan.entries).toEqual([])
    expect(plan.integrationOnly).toBe(true)
  })

  it('refuses dependencies that no runnable node will ever satisfy', () => {
    const base = treeWithLeaves()
    const broken: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) => (node.id === 'b' ? { ...node, dependsOn: ['f'] } : node)),
    }
    const plan = buildExecutionPlan(broken)
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.error).toContain('不是可执行叶子')
  })

  it('refuses missing and cyclic dependencies written into the file', () => {
    const base = treeWithLeaves()
    const missing: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) => (node.id === 'b' ? { ...node, dependsOn: ['gone'] } : node)),
    }
    expect(buildExecutionPlan(missing).ok).toBe(false)

    const cyclic: DesignTree = {
      ...base,
      nodes: base.nodes.map((node) => {
        if (node.id === 'a') return { ...node, dependsOn: ['b'] }
        return node
      }),
    }
    const plan = buildExecutionPlan(cyclic)
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.error).toContain('成环')
  })

  it('refuses a tree without executable leaves', () => {
    const tree = createDesignTree({ id: 't', sessionId: 's', title: '空', at: AT })
    if (!tree.ok) throw new Error(tree.error)
    const plan = buildExecutionPlan(tree.tree)
    expect(plan.ok).toBe(false)
  })
})
