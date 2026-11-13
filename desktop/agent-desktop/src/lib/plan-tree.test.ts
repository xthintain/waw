import { describe, expect, it } from 'vitest'
import type { PlanTodoItem } from '@waw/shared-types'
import { buildNodes, canAddChild, depthOf, progressOf, stageGroups, stageOf } from './plan-tree'

function todo(id: string, order: number, over: Partial<PlanTodoItem> = {}): PlanTodoItem {
  return {
    id,
    order,
    title: id,
    mustComplete: true,
    status: 'pending',
    scaffoldStep: 'manual',
    detailAnchor: `${order}-${id}`,
    ...over,
  }
}

describe('stageOf', () => {
  it('prefers an explicit stage and falls back to the scaffold step', () => {
    expect(stageOf(todo('a', 1, { stage: 'verify' }))).toBe('verify')
    expect(stageOf(todo('b', 2, { scaffoldStep: 'fix' }))).toBe('implement')
    expect(stageOf(todo('c', 3, { scaffoldStep: 'something-new' }))).toBe('locate')
  })

  it('stages spec-kit rows from the shared table, not a local copy', () => {
    // The desktop used to keep its own fallback table and never learned the
    // spec steps P3 made the spec module contribute, so every spec row rendered
    // under locate. The table now comes from @waw/shared-types.
    expect(stageOf(todo('a', 1, { scaffoldStep: 'specify' }))).toBe('locate')
    expect(stageOf(todo('b', 2, { scaffoldStep: 'spec-implement' }))).toBe('implement')
    expect(stageOf(todo('c', 3, { scaffoldStep: 'spec-verify' }))).toBe('verify')
  })
})

describe('stageGroups', () => {
  it('groups roots by stage and keeps children nested', () => {
    const todos = [
      todo('locate', 1, { stage: 'locate' }),
      todo('group', 2, { stage: 'implement', kind: 'group' }),
      todo('child', 3, { stage: 'implement', parentId: 'group' }),
      todo('verify', 4, { stage: 'verify' }),
    ]
    const groups = stageGroups(todos)
    expect(groups.map((g) => g.stage)).toEqual(['locate', 'implement', 'verify'])
    const implement = groups.find((g) => g.stage === 'implement')!
    expect(implement.roots.map((node) => node.todo.id)).toEqual(['group'])
    expect(implement.roots[0]!.children.map((node) => node.todo.id)).toEqual(['child'])
  })

  it('omits a stage with no roots', () => {
    const groups = stageGroups([todo('a', 1, { stage: 'verify' })])
    expect(groups.map((g) => g.stage)).toEqual(['verify'])
  })
})

describe('nesting limits', () => {
  it('allows a child at depth 1 but not at depth 2', () => {
    const todos = [todo('a', 1), todo('b', 2, { parentId: 'a' }), todo('c', 3, { parentId: 'b' })]
    expect(depthOf(todos, todos[0]!)).toBe(0)
    expect(canAddChild(todos, todos[0]!)).toBe(true)
    expect(canAddChild(todos, todos[1]!)).toBe(true)
    expect(canAddChild(todos, todos[2]!)).toBe(false)
  })
})

describe('progressOf', () => {
  it('counts must-complete leaves under a group', () => {
    const todos = [
      todo('g', 1, { kind: 'group' }),
      todo('a', 2, { parentId: 'g', status: 'completed' }),
      todo('b', 3, { parentId: 'g', status: 'in_progress' }),
      todo('c', 4, { parentId: 'g', mustComplete: false }),
      todo('other', 5),
    ]
    expect(progressOf(todos, 'g')).toEqual({ done: 1, total: 2 })
  })
})

describe('buildNodes', () => {
  it('orders siblings and nests', () => {
    const nodes = buildNodes([todo('a', 2), todo('b', 1), todo('a1', 3, { parentId: 'a' })])
    expect(nodes.map((n) => n.todo.id)).toEqual(['b', 'a'])
    expect(nodes[1]!.children.map((n) => n.todo.id)).toEqual(['a1'])
  })
})
