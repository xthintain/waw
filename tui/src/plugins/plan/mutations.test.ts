import { describe, expect, it } from 'vitest'
import type { Plan, PlanTodo } from './store.js'
import {
  MAX_PLAN_DEPTH,
  addTodo,
  currentTodo,
  deleteTodo,
  mustTodos,
  normalizePlan,
  todoDepth,
  updateTodo,
} from './mutations.js'

function todo(id: string, order: number, over: Partial<PlanTodo> = {}): PlanTodo {
  return {
    id,
    order,
    title: `todo ${id}`,
    mustComplete: true,
    status: 'pending',
    scaffoldStep: 'manual',
    detailAnchor: `${order}-todo-${id}`,
    stage: 'implement',
    ...over,
  }
}

function planWith(todos: PlanTodo[], over: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: 'x',
    objective: 'x',
    status: 'active',
    todos,
    planDir: '.waw/plans/p1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

describe('plan nesting', () => {
  it('adding a child turns the parent task into a group and moves current', () => {
    const plan = planWith([todo('a', 1, { status: 'in_progress' }), todo('b', 2)])
    const result = addTodo(plan, { title: 'child', parentId: 'a' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const parent = result.plan.todos.find((row) => row.id === 'a')!
    expect(parent.kind).toBe('group')
    expect(parent.status).toBe('pending')
    expect(result.plan.todos.find((row) => row.parentId === 'a')?.title).toBe('child')
    // The group cannot be current; the next leaf takes over.
    expect(currentTodo(result.plan.todos)?.id).toBe('b')
  })

  it('inherits the parent stage and allows three levels', () => {
    const plan = planWith([todo('a', 1)])
    const child = addTodo(plan, { title: 'child', parentId: 'a' })
    expect(child.ok).toBe(true)
    if (!child.ok) return
    const childId = child.plan.todos.find((row) => row.parentId === 'a')!.id
    expect(child.plan.todos.find((row) => row.id === childId)?.stage).toBe('implement')

    const grandchild = addTodo(child.plan, { title: 'grandchild', parentId: childId })
    expect(grandchild.ok).toBe(true)
    if (!grandchild.ok) return
    const grandchildId = grandchild.plan.todos.find((row) => row.parentId === childId)!.id
    expect(
      todoDepth(
        grandchild.plan.todos,
        grandchild.plan.todos.find((r) => r.id === grandchildId)!,
      ),
    ).toBe(2)

    const tooDeep = addTodo(grandchild.plan, { title: 'great', parentId: grandchildId })
    expect(tooDeep.ok).toBe(false)
    if (tooDeep.ok) return
    expect(tooDeep.error).toContain(String(MAX_PLAN_DEPTH + 1))
  })

  it('rejects an unknown parent and an empty title', () => {
    const plan = planWith([todo('a', 1)])
    expect(addTodo(plan, { title: 'x', parentId: 'nope' }).ok).toBe(false)
    expect(addTodo(plan, { title: '   ' }).ok).toBe(false)
  })
})

describe('group progress', () => {
  it('derives a group status from its direct children', () => {
    const plan = planWith([
      todo('g', 1, { kind: 'group' }),
      todo('c1', 2, { parentId: 'g', status: 'completed' }),
      todo('c2', 3, { parentId: 'g', status: 'in_progress' }),
    ])
    const halfway = normalizePlan(plan)
    expect(halfway.todos.find((row) => row.id === 'g')?.status).toBe('pending')

    const closed = updateTodo(halfway, { todoId: 'c1', status: 'completed' })
    expect(closed.ok).toBe(true)
    if (!closed.ok) return
    const done = updateTodo(closed.plan, { todoId: 'c2', status: 'completed' })
    expect(done.ok).toBe(true)
    if (!done.ok) return
    expect(done.plan.todos.find((row) => row.id === 'g')?.status).toBe('completed')
    // Closing the last item does not end the plan: `cmd::plan::update status=done`
    // (or the UI switch) is the explicit close.
    expect(done.plan.status).toBe('active')
  })

  it('refuses to mark a group current or complete directly', () => {
    const plan = planWith([todo('g', 1, { kind: 'group' }), todo('c', 2, { parentId: 'g' })])
    const current = updateTodo(plan, { todoId: 'g', status: 'in_progress' })
    expect(current.ok).toBe(false)
    const completed = updateTodo(plan, { todoId: 'g', status: 'completed' })
    expect(completed.ok).toBe(false)
  })

  it('counts only leaf must-complete tasks as progress', () => {
    const plan = planWith([
      todo('g', 1, { kind: 'group' }),
      todo('c', 2, { parentId: 'g' }),
      todo('z', 3),
    ])
    expect(mustTodos(plan.todos).map((row) => row.id)).toEqual(['c', 'z'])
  })
})

describe('deleteTodo', () => {
  it('cascades through the subtree and renumbers the rest', () => {
    const plan = planWith([
      todo('a', 1, { kind: 'group' }),
      todo('b', 2, { parentId: 'a' }),
      todo('c', 3, { parentId: 'b' }),
      todo('d', 4),
    ])
    const result = deleteTodo(plan, 'a')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deleted).toBe(3)
    expect(result.plan.todos.map((row) => row.id)).toEqual(['d'])
    expect(result.plan.todos[0]!.order).toBe(1)
    expect(result.plan.todos[0]!.status).toBe('in_progress')
  })
})

describe('legacy plans', () => {
  it('reads rows without kind/parentId as top-level tasks', () => {
    const plan = planWith([
      todo('a', 1),
      // Simulate a plan written before nesting existed.
      { ...todo('b', 2), kind: undefined, parentId: undefined },
    ])
    const normalized = normalizePlan(plan)
    expect(currentTodo(normalized.todos)?.id).toBe('a')
    expect(normalized.todos).toHaveLength(2)
  })
})
