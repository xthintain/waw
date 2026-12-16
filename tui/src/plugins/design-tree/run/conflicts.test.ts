import { describe, expect, it } from 'vitest'
import type { DesignExecutionEntry, DesignNode, DesignTree } from '@waw/shared-types'
import { planLandingConflicts } from './conflicts.js'

const AT = '2026-01-01T00:00:00.000Z'

function node(
  id: string,
  tag: string,
  status: DesignNode['status'] = 'pending',
  dependsOn?: string[],
): DesignNode {
  return {
    id,
    parentId: null,
    kind: 'capability',
    title: id,
    tag,
    status,
    ...(dependsOn ? { dependsOn } : {}),
    order: 0,
    createdAt: AT,
    updatedAt: AT,
  }
}

function archTag(...paths: string[]): string {
  return [
    '## 概述',
    '一件交付。',
    '',
    '## 机制',
    '- 决定：说明。',
    '',
    '## 架构',
    ...paths.map((path) => `- \`${path}\``),
    '',
    '## 验收',
    '单测通过',
  ].join('\n')
}

function treeOf(nodes: DesignNode[]): DesignTree {
  return {
    id: 'tree',
    sessionId: 's1',
    title: '项目',
    status: 'active',
    nodes,
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
  }
}

function entriesOf(nodes: DesignNode[]): DesignExecutionEntry[] {
  return nodes.map((row) => ({
    nodeId: row.id,
    state: 'waiting',
    dependsOn: [...(row.dependsOn ?? [])],
    attempts: 0,
  }))
}

describe('planLandingConflicts', () => {
  it('serializes two unrelated units sharing a landing path', () => {
    const nodes = [node('a', archTag('src/a.ts')), node('b', archTag('src/a.ts'))]
    const tree = treeOf(nodes)
    const conflicts = planLandingConflicts(tree, entriesOf(nodes))
    expect(conflicts).toEqual([
      {
        nodeIds: ['a', 'b'],
        paths: ['src/a.ts'],
        serialized: { nodeId: 'b', dependsOn: 'a' },
      },
    ])
  })

  it('does not treat transitively dependent units as a conflict', () => {
    const nodes = [
      node('a', archTag('src/a.ts')),
      node('mid', archTag('src/mid.ts'), 'pending', ['a']),
      node('b', archTag('src/a.ts'), 'pending', ['mid']),
    ]
    const conflicts = planLandingConflicts(treeOf(nodes), entriesOf(nodes))
    expect(conflicts).toEqual([])
  })

  it('ignores units without architecture landing points', () => {
    const plain = '## 概述\n一件交付。\n\n## 机制\n- 决定：说明。\n\n## 验收\n单测通过'
    const nodes = [node('a', archTag('src/a.ts')), node('b', plain)]
    expect(planLandingConflicts(treeOf(nodes), entriesOf(nodes))).toEqual([])
  })

  it('serializes in topological order respecting existing dependencies', () => {
    // b already waits on x; a waits on nothing. Both declare src/a.ts.
    const nodes = [
      node('x', archTag('src/x.ts')),
      node('b', archTag('src/a.ts'), 'pending', ['x']),
      node('a', archTag('src/a.ts')),
    ]
    const tree = treeOf(nodes)
    const entries: DesignExecutionEntry[] = [
      { nodeId: 'x', state: 'waiting', dependsOn: [], attempts: 0 },
      { nodeId: 'a', state: 'waiting', dependsOn: [], attempts: 0 },
      { nodeId: 'b', state: 'waiting', dependsOn: ['x'], attempts: 0 },
    ]
    const conflicts = planLandingConflicts(tree, entries)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.paths).toEqual(['src/a.ts'])
    // Entry order puts a before b; x is unrelated, so a → b.
    expect(conflicts[0]?.serialized).toEqual({ nodeId: 'b', dependsOn: 'a' })
  })
})
