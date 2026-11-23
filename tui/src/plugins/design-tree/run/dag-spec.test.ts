import { describe, expect, it } from 'vitest'
import type { DesignNode, DesignTree } from '@waw/shared-types'
import { IMPLEMENT_SYSTEM, INTEGRATE_SYSTEM } from './prompt.js'
import { buildExecutionPlan } from './plan.js'
import { buildDesignDag } from './dag-spec.js'

const AT = '2026-01-01T00:00:00.000Z'

function node(patch: Partial<DesignNode> & Pick<DesignNode, 'id' | 'kind' | 'title'>): DesignNode {
  return {
    parentId: null,
    tag: `${patch.title} 的设计`,
    status: 'pending',
    order: 0,
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  }
}

function treeOf(nodes: DesignNode[]): DesignTree {
  return {
    id: 'tree-1',
    sessionId: 's1',
    title: '演示项目',
    objective: '证明它能跑',
    status: 'active',
    nodes,
    revision: 3,
    createdAt: AT,
    updatedAt: AT,
  }
}

describe('buildDesignDag', () => {
  it('maps executable leaves to units and keeps only this-run dependency edges', () => {
    const tree = treeOf([
      node({ id: 'm', kind: 'module', title: '核心' }),
      node({ id: 'f', kind: 'feature', title: '登录', parentId: 'm' }),
      node({
        id: 'c0',
        kind: 'capability',
        title: '已有能力',
        parentId: 'f',
        status: 'done',
      }),
      node({
        id: 'c1',
        kind: 'capability',
        title: '表单校验',
        parentId: 'f',
        dependsOn: ['c0'],
      }),
      node({
        id: 'c2',
        kind: 'capability',
        title: '提交接口',
        parentId: 'f',
        dependsOn: ['c1'],
      }),
    ])
    const plan = buildExecutionPlan(tree)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return

    const built = buildDesignDag({
      tree,
      entries: plan.entries,
      satisfied: plan.satisfied,
      maxConcurrent: 12,
      testCommand: 'pnpm test',
    })

    expect(built.label).toBe('并行实现 · 演示项目')
    expect(built.spec.maxConcurrent).toBe(6)
    expect(built.spec.units.map((unit) => unit.id)).toEqual(['c1', 'c2'])
    expect(built.spec.units[0]?.dependsOn).toEqual([])
    expect(built.spec.units[1]?.dependsOn).toEqual(['c1'])
    expect(built.spec.units[0]).toMatchObject({
      title: '表单校验',
      maxAttempts: 2,
      requireVerdict: true,
    })
    expect(built.spec.context).toContain('演示项目')
    expect(built.spec.allowEmpty).toBeUndefined()

    // Satisfied dependencies are context in the prompt, not scheduling edges.
    expect(built.spec.units[0]?.prompt).toContain('已有能力')
    expect(built.spec.units[0]?.prompt).toContain('此前已完成/待确认')

    expect(Object.keys(built.fills).sort()).toEqual(['1.value', '2.text', '3.text', '4.text'])
    expect(built.fills['1.value']).toBe(built.spec)
    expect(built.fills['2.text']).toBe(IMPLEMENT_SYSTEM)
    expect(built.fills['4.text']).toBe(INTEGRATE_SYSTEM)
    expect(String(built.fills['3.text'])).toContain('{{reports}}')
    expect(String(built.fills['3.text'])).toContain('pnpm test')
  })

  it('marks an integrate-only run as allowEmpty', () => {
    const tree = treeOf([
      node({
        id: 'c1',
        kind: 'capability',
        title: '已完成',
        status: 'awaiting_confirmation',
        order: 1,
      }),
    ])
    const plan = buildExecutionPlan(tree)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.entries).toEqual([])

    const built = buildDesignDag({
      tree,
      entries: plan.entries,
      satisfied: plan.satisfied,
      maxConcurrent: 2,
    })
    expect(built.spec.units).toEqual([])
    expect(built.spec.allowEmpty).toBe(true)
    expect(built.spec.maxConcurrent).toBe(2)
    expect(String(built.fills['3.text'])).not.toContain('pnpm test')
  })
})
