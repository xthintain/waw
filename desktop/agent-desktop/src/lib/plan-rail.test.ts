import { describe, expect, it } from 'vitest'
import type { PlanTodoItem, PlanTodoStatus } from '@waw/shared-types'
import {
  derivedStatus,
  nodeVisible,
  planWeightLabel,
  railHeadline,
  railLeaves,
  railStages,
} from './plan-rail'
import { buildNodes } from './plan-tree'

let seq = 0

function todo(
  title: string,
  patch: Partial<PlanTodoItem> & { status?: PlanTodoStatus } = {},
): PlanTodoItem {
  seq += 1
  return {
    id: patch.id ?? `t${seq}`,
    order: patch.order ?? seq,
    title,
    mustComplete: patch.mustComplete ?? true,
    status: patch.status ?? 'pending',
    scaffoldStep: 'gather-requirements',
    detailAnchor: title,
    stage: patch.stage ?? 'locate',
    ...(patch.parentId ? { parentId: patch.parentId } : {}),
    ...(patch.kind ? { kind: patch.kind } : {}),
  }
}

function nodeFor(todos: PlanTodoItem[], id: string) {
  const find = (
    nodes: ReturnType<typeof buildNodes>,
  ): ReturnType<typeof buildNodes>[number] | null => {
    for (const node of nodes) {
      if (node.todo.id === id) return node
      const hit = find(node.children)
      if (hit) return hit
    }
    return null
  }
  const node = find(buildNodes(todos))
  if (!node) throw new Error(`missing ${id}`)
  return node
}

describe('railLeaves', () => {
  it('walks stage order, depth-first, and keeps required items only', () => {
    const verify = todo('验证', { stage: 'verify', status: 'completed' })
    const implement = todo('实现', { stage: 'implement' })
    const group = todo('分组', { stage: 'implement', kind: 'group', status: 'completed' })
    const childA = todo('子 A', { stage: 'implement', parentId: group.id })
    const childB = todo('子 B', { stage: 'implement', parentId: group.id, mustComplete: false })
    const locate = todo('理解', { stage: 'locate' })
    const todos = [verify, implement, group, childA, childB, locate]

    expect(railLeaves(todos).map((row) => row.title)).toEqual(['理解', '实现', '子 A', '验证'])
  })

  it('counts each stage against its own leaves', () => {
    const done = todo('已完成', { stage: 'implement', status: 'completed' })
    const pending = todo('待办', { stage: 'implement' })
    const verify = todo('验证', { stage: 'verify' })
    const stages = railStages([done, pending, verify])

    expect(stages.map((stage) => stage.stage)).toEqual(['implement', 'verify'])
    expect(stages[0]).toMatchObject({ label: '修改', done: 1, total: 2 })
    expect(stages[1]).toMatchObject({ label: '验证', done: 0, total: 1 })
  })
})

describe('derivedStatus', () => {
  it('takes the group status from its leaves', () => {
    const group = todo('分组', { kind: 'group', status: 'pending' })
    const a = todo('A', { parentId: group.id, status: 'completed' })
    const b = todo('B', { parentId: group.id, status: 'skipped' })
    expect(derivedStatus(nodeFor([group, a, b], group.id))).toBe('completed')

    const running = todo('C', { parentId: group.id, status: 'in_progress' })
    expect(derivedStatus(nodeFor([group, a, running], group.id))).toBe('in_progress')

    const waiting = todo('D', { parentId: group.id, status: 'pending' })
    expect(derivedStatus(nodeFor([group, a, waiting], group.id))).toBe('pending')
  })
})

describe('nodeVisible', () => {
  it('hides closed leaves until asked, and hides groups without visible children', () => {
    const group = todo('分组', { kind: 'group', status: 'completed' })
    const done = todo('已完成', { parentId: group.id, status: 'completed' })
    const groups = [group, done]

    expect(nodeVisible(nodeFor(groups, group.id), false)).toBe(false)
    expect(nodeVisible(nodeFor(groups, done.id), false)).toBe(false)
    expect(nodeVisible(nodeFor(groups, group.id), true)).toBe(true)
  })

  it('keeps a group whose open child is still listed', () => {
    const group = todo('分组', { kind: 'group' })
    const done = todo('已完成', { parentId: group.id, status: 'completed' })
    const open = todo('待办', { parentId: group.id })
    expect(nodeVisible(nodeFor([group, done, open], group.id), false)).toBe(true)
  })
})

describe('railHeadline', () => {
  it('prefers the running item and reports its stage', () => {
    const locate = todo('理解', { stage: 'locate', status: 'completed' })
    const running = todo('改登录', { stage: 'implement', status: 'in_progress' })
    const head = railHeadline([locate, running], '登录改造')

    expect(head.current?.title).toBe('改登录')
    expect(head.stage).toBe('implement')
    expect(head.stageLabel).toBe('修改')
    expect(head.title).toBe('改登录')
    expect(head.allDone).toBe(false)
  })

  it('falls back to the first open item, then to the done title', () => {
    const first = todo('还在等', { stage: 'verify' })
    expect(railHeadline([first], '改造').title).toBe('还在等')

    const closed = todo('完成', { stage: 'verify', status: 'completed' })
    const done = railHeadline([closed], '改造')
    expect(done.allDone).toBe(true)
    expect(done.stageLabel).toBe('完成')
    expect(done.title).toBe('改造 · 全部完成')
  })

  it('says 暂无待办 when the plan has no required items', () => {
    const head = railHeadline([], '空的')
    expect(head.title).toBe('暂无待办')
    expect(head.allDone).toBe(false)
  })
})

describe('planWeightLabel', () => {
  it('defaults to 标准 for old plans', () => {
    expect(planWeightLabel(undefined)).toBe('标准')
    expect(planWeightLabel('deep')).toBe('深入')
  })
})
