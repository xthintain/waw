import { describe, expect, it } from 'vitest'
import type { DesignExecution, DesignNode, DesignTree } from '@waw/shared-types'
import {
  controlFor,
  controlLabel,
  executionCounts,
  executionDetail,
  executionLabel,
  isExecutableLeaf,
  runnableLeaves,
} from './design-tree-execution'

function node(
  id: string,
  kind: DesignNode['kind'],
  status: DesignNode['status'],
  parentId: string | null = null,
): DesignNode {
  return {
    id,
    parentId,
    kind,
    title: id,
    tag: '## 概述\n一个节点。',
    status,
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function tree(nodes: DesignNode[], patch: Partial<DesignTree> = {}): DesignTree {
  return {
    id: 't',
    sessionId: 's',
    title: '示例',
    status: 'active',
    nodes,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

function execution(patch: Partial<DesignExecution> = {}): DesignExecution {
  return {
    id: 'run',
    status: 'running',
    phase: 'implementing',
    startedAt: '2026-01-01T00:00:00.000Z',
    maxConcurrent: 3,
    entries: [
      { nodeId: 'a', state: 'implemented', dependsOn: [], attempts: 1 },
      { nodeId: 'b', state: 'running', dependsOn: ['a'], attempts: 1 },
      { nodeId: 'c', state: 'waiting', dependsOn: ['b'], attempts: 0 },
      { nodeId: 'd', state: 'blocked', dependsOn: ['missing'], attempts: 1, note: '依赖未完成' },
    ],
    ...patch,
  }
}

describe('runnableLeaves', () => {
  it('keeps only executable leaves the run still owns', () => {
    const leaves = runnableLeaves(
      tree([
        node('m', 'module', 'pending'),
        node('f', 'feature', 'pending', 'm'),
        node('a', 'capability', 'pending', 'f'),
        node('b', 'capability', 'done', 'f'),
        node('c', 'description', 'awaiting_confirmation', 'f'),
        node('d', 'capability', 'blocked', 'f'),
      ]),
    )
    expect(leaves.map((leaf) => leaf.id)).toEqual(['a', 'd'])
  })

  it('does not treat a grouping capability/description with children as a leaf', () => {
    const value = tree([
      node('m', 'module', 'pending'),
      node('f', 'feature', 'pending', 'm'),
      node('p', 'capability', 'pending', 'f'),
      node('child', 'capability', 'pending', 'p'),
      node('desc', 'description', 'pending', 'p'),
      node('d', 'description', 'pending', 'p'),
    ])
    expect(isExecutableLeaf(value, value.nodes[2]!)).toBe(false)
    expect(isExecutableLeaf(value, value.nodes[3]!)).toBe(true)
    expect(isExecutableLeaf(value, value.nodes[4]!)).toBe(true)
    expect(runnableLeaves(value).map((leaf) => leaf.id)).toEqual(['child', 'desc', 'd'])
  })

  it('does not count a grouping parent awaiting confirmation as an implemented leaf', () => {
    const value = tree([
      node('p', 'capability', 'awaiting_confirmation'),
      node('child', 'capability', 'pending', 'p'),
    ])
    expect(controlFor(value)).toBe('start')
    const onlyParent = tree([
      node('p', 'capability', 'awaiting_confirmation'),
      node('child', 'capability', 'skipped', 'p'),
    ])
    expect(controlFor(onlyParent)).toBe('none')
  })
})

describe('controlFor', () => {
  it('starts when pending leaves exist', () => {
    const value = tree([node('a', 'capability', 'pending')])
    expect(controlFor(value)).toBe('start')
    expect(controlLabel(controlFor(value))).toBe('并行实现')
  })

  it('reruns when every leaf is already implemented', () => {
    const value = tree([
      node('a', 'capability', 'awaiting_confirmation'),
      node('b', 'capability', 'done'),
    ])
    expect(controlFor(value)).toBe('rerun')
  })

  it('offers stop while an execution is running', () => {
    const value = tree([node('a', 'capability', 'in_progress')], { execution: execution() })
    expect(controlFor(value)).toBe('stop')
  })

  it('does nothing on a finished tree or without one', () => {
    expect(controlFor(null)).toBe('none')
    expect(controlFor(tree([node('a', 'capability', 'pending')], { status: 'done' }))).toBe('none')
    expect(controlFor(tree([node('m', 'module', 'pending')]))).toBe('none')
  })
})

describe('execution labels', () => {
  it('counts entries by state', () => {
    expect(executionCounts(execution())).toEqual({
      implemented: 1,
      failed: 0,
      blocked: 1,
      running: 1,
      waiting: 1,
      total: 4,
    })
  })

  it('reports implementation progress and blocked nodes', () => {
    expect(executionLabel(execution())).toBe('实现 1/4 · 阻塞 1')
  })

  it('switches to phase names', () => {
    expect(executionLabel(execution({ phase: 'integrating' }))).toBe('集成中')
    expect(executionLabel(execution({ phase: 'testing' }))).toBe('测试中')
  })

  it('reports terminal states', () => {
    expect(executionLabel(execution({ status: 'passed', phase: undefined }))).toBe('测试通过')
    expect(executionLabel(execution({ status: 'failed', phase: undefined }))).toContain('失败')
    expect(executionLabel(execution({ status: 'cancelled', phase: undefined }))).toBe('已停止')
    expect(executionLabel(execution({ status: 'interrupted', phase: undefined }))).toBe('已中断')
  })

  it('joins the error and test summary for the tooltip', () => {
    const detail = executionDetail(
      execution({
        status: 'failed',
        error: '测试未通过',
        test: { status: 'failed', command: 'pnpm test', summary: '2 failing' },
      }),
    )
    expect(detail).toBe('测试未通过\n测试：pnpm test\n2 failing')
  })
})
