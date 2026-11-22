/**
 * The geometry the canvas draws. The two facts a reader checks first: the
 * newest node is the first row, and a branch does not sit on the trunk.
 */
import { describe, expect, it } from 'vitest'
import { nodeTreeLayout, type NodeTreeSourceNode } from './node-tree-layout'

function node(over: Partial<NodeTreeSourceNode> & { id: string }): NodeTreeSourceNode {
  return {
    branch: 'main',
    seq: 1,
    message: over.id,
    timeMs: over.id.length,
    kind: 'native',
    restorable: true,
    sessionId: null,
    ...over,
  }
}

describe('nodeTreeLayout', () => {
  it('puts the newest node first and keeps the trunk on lane 0', () => {
    const layout = nodeTreeLayout(
      [
        node({ id: 'a', timeMs: 1 }),
        node({ id: 'b', parentId: 'a', timeMs: 2 }),
        node({ id: 'c', parentId: 'b', timeMs: 3 }),
      ],
      'b',
      { maxLanes: 4 },
    )
    expect(layout.rows.map((row) => row.node.id)).toEqual(['c', 'b', 'a'])
    expect(layout.rows.every((row) => row.lane === 0)).toBe(true)
    expect(layout.rows.find((row) => row.node.id === 'b')?.isHead).toBe(true)
    expect(layout.edges.map((edge) => edge.kind)).toEqual(['line', 'line'])
  })

  it('gives a branch its own lane and marks the link as a fork', () => {
    const layout = nodeTreeLayout(
      [
        node({ id: 'trunk', timeMs: 1 }),
        node({ id: 'main2', parentId: 'trunk', timeMs: 2 }),
        node({
          id: 'fork',
          parentId: 'trunk',
          branch: 'feature',
          timeMs: 3,
          forkedFrom: { id: 'trunk', branch: 'main' },
        }),
      ],
      'fork',
      { maxLanes: 4 },
    )
    const lane = Object.fromEntries(layout.rows.map((row) => [row.node.id, row.lane]))
    expect(lane.trunk).toBe(0)
    expect(lane.main2).toBe(0)
    expect(lane.fork).toBe(1)
    expect(layout.rows.find((row) => row.node.id === 'fork')?.isFork).toBe(true)
    expect(layout.edges.find((edge) => edge.to === 'fork')).toMatchObject({
      kind: 'fork',
      fromLane: 0,
      toLane: 1,
    })
    expect(layout.laneCount).toBe(2)
  })

  it('keeps later nodes of a branch on that branch lane', () => {
    const layout = nodeTreeLayout(
      [
        node({ id: 'trunk', timeMs: 1 }),
        node({ id: 'f1', parentId: 'trunk', branch: 'feature', timeMs: 2 }),
        node({ id: 'f2', parentId: 'f1', branch: 'feature', timeMs: 3 }),
      ],
      'f2',
      { maxLanes: 4 },
    )
    expect(layout.rows.find((row) => row.node.id === 'f2')?.lane).toBe(
      layout.rows.find((row) => row.node.id === 'f1')?.lane,
    )
    expect(layout.rows.find((row) => row.node.id === 'f2')?.isFork).toBe(false)
  })

  it('shares lanes when there are more branches than lanes, and says how many', () => {
    const layout = nodeTreeLayout(
      [
        node({ id: 't', timeMs: 1 }),
        node({ id: 'a', parentId: 't', branch: 'a', timeMs: 2 }),
        node({ id: 'b', parentId: 't', branch: 'b', timeMs: 3 }),
      ],
      't',
      { maxLanes: 2 },
    )
    expect(layout.laneCount).toBe(2)
    expect(layout.sharedBranches).toBe(1)
    expect(layout.rows.every((row) => row.lane < 2)).toBe(true)
  })

  it('draws a merge source as a dashed second-parent edge and marks the node', () => {
    const layout = nodeTreeLayout(
      [
        node({ id: 'base', timeMs: 1 }),
        node({ id: 'ours', parentId: 'base', timeMs: 2 }),
        node({ id: 'theirs', parentId: 'base', branch: 'feature', timeMs: 3 }),
        node({
          id: 'merge',
          parentId: 'ours',
          timeMs: 4,
          kind: 'merge',
          mergeSources: ['theirs'],
        }),
      ],
      'merge',
      { maxLanes: 4 },
    )
    const mergeEdges = layout.edges.filter((edge) => edge.kind === 'merge')
    expect(mergeEdges).toHaveLength(1)
    expect(mergeEdges[0]).toMatchObject({ from: 'theirs', to: 'merge' })
    expect(layout.rows.find((row) => row.node.id === 'merge')?.isMerge).toBe(true)
    expect(layout.rows.find((row) => row.node.id === 'ours')?.isMerge).toBe(false)
  })

  it('survives a parent that is missing from the list', () => {
    const layout = nodeTreeLayout([node({ id: 'orphan', parentId: 'gone' })], '', { maxLanes: 4 })
    expect(layout.rows[0]?.lane).toBe(0)
    expect(layout.edges).toHaveLength(0)
  })
})
