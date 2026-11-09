/**
 * Plan TODO 的纯不变量：嵌套、分组、推进、级联删除。
 *
 * 这些规则曾被三处各实现一遍（TUI mutations、web SessionPlanService、pursuit
 * decide），于是同一份 `todos.json` 在三个入口得到不同的「当前项」与「是否
 * 完成」。现在它们只在这里定义一次；调用方负责读写与广播。
 *
 * 本文件不碰文件系统、不 emit 事件；所有函数返回新对象，输入 plan 不被修改。
 */
import { randomUUID } from 'node:crypto'
import type { Plan, PlanStage, PlanTodo, PlanTodoKind, PlanTodoStatus } from './types.js'

/** 顶层 → 子项 → 孙项。再深就不适合在一个面板里读了。 */
export const MAX_PLAN_DEPTH = 2

export type PlanMutation = { ok: true; plan: Plan; deleted?: number } | { ok: false; error: string }

export interface AddTodoInput {
  title: string
  /** 省略 = 顶层；提供时必须在同一份 plan 里存在。 */
  parentId?: string
  /** 默认 task；group 是不可推进的子计划分组。 */
  kind?: PlanTodoKind
  /** 省略时继承父项阶段。 */
  stage?: PlanStage
  mustComplete?: boolean
}

export interface UpdateTodoInput {
  todoId: string
  title?: string
  status?: PlanTodoStatus
  stage?: PlanStage
}

const byOrder = (a: PlanTodo, b: PlanTodo): number => a.order - b.order

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
}

/** 旧计划没有 kind；缺失按 task 读。 */
export function todoKind(todo: PlanTodo): PlanTodoKind {
  return todo.kind === 'group' ? 'group' : 'task'
}

/** 某一层直接子项，按 order 排序。 */
export function childrenOf(todos: PlanTodo[], parentId?: string): PlanTodo[] {
  const key = parentId ?? null
  return todos.filter((todo) => (todo.parentId ?? null) === key).sort(byOrder)
}

export function hasChildren(todos: PlanTodo[], id: string): boolean {
  return todos.some((todo) => todo.parentId === id)
}

export function isLeaf(todos: PlanTodo[], todo: PlanTodo): boolean {
  return !hasChildren(todos, todo.id)
}

/** 由上溯链计算深度；环形/断链的脏数据按 0 处理，不让一次读取失败。 */
export function todoDepth(todos: PlanTodo[], todo: PlanTodo): number {
  const seen = new Set<string>([todo.id])
  let depth = 0
  let parentId = todo.parentId
  while (parentId) {
    if (seen.has(parentId)) return depth
    const parent = todos.find((row) => row.id === parentId)
    if (!parent) return depth
    seen.add(parentId)
    depth += 1
    parentId = parent.parentId
    if (depth > MAX_PLAN_DEPTH + 8) return depth
  }
  return depth
}

/**
 * 参与推进的项：必须是 must-complete 的叶子任务。
 * 子计划分组和「有子项的 task」都不是叶子，不能被标成 current。
 */
export function mustTodos(todos: PlanTodo[]): PlanTodo[] {
  return todos.filter((todo) => todo.mustComplete && isLeaf(todos, todo)).sort(byOrder)
}

export function currentTodo(todos: PlanTodo[]): PlanTodo | null {
  const must = mustTodos(todos)
  return must.find((todo) => todo.status === 'in_progress') ?? null
}

/**
 * The item a continuation should name: the current leaf, else the first open
 * must-complete leaf.
 *
 * The summary reports only an explicitly current item. A persisted plan can
 * lack one (a hand edit, a crash between writes, a plan written by another
 * surface), yet the runner still needs exactly one next step — and it must be a
 * leaf, or the model would be told to close a group it is forbidden to close.
 */
export function nextMustTodo(todos: PlanTodo[]): PlanTodo | null {
  return currentTodo(todos) ?? mustTodos(todos).find((todo) => todo.status === 'pending') ?? null
}

export function allMustDone(todos: PlanTodo[]): boolean {
  const must = mustTodos(todos)
  if (must.length === 0) return false
  return must.every((todo) => todo.status === 'completed' || todo.status === 'skipped')
}

function isClosed(status: PlanTodoStatus): boolean {
  return status === 'completed' || status === 'skipped'
}

function renumber(todos: PlanTodo[]): PlanTodo[] {
  const sorted = [...todos].sort(byOrder)
  const orderById = new Map(sorted.map((todo, index) => [todo.id, index + 1]))
  return todos.map((todo) => {
    const order = orderById.get(todo.id) ?? todo.order
    return { ...todo, order, detailAnchor: slugify(`${order}-${todo.title}`) }
  })
}

/**
 * 分组状态由直接子项推导：全部关闭 → completed，否则 pending。
 * 分组永远不处于 in_progress；深层分组先算，父分组才能看到它的最终状态。
 */
function rollupGroups(todos: PlanTodo[]): PlanTodo[] {
  const statusById = new Map(todos.map((todo) => [todo.id, todo.status]))
  const deepestFirst = [...todos].sort((a, b) => todoDepth(todos, b) - todoDepth(todos, a))
  for (const todo of deepestFirst) {
    if (todoKind(todo) !== 'group' && !hasChildren(todos, todo.id)) continue
    const children = childrenOf(todos, todo.id)
    if (children.length === 0) {
      statusById.set(todo.id, 'pending')
      continue
    }
    const allClosed = children.every((child) => isClosed(statusById.get(child.id) ?? child.status))
    statusById.set(todo.id, allClosed ? 'completed' : 'pending')
  }
  return todos.map((todo) => {
    const status = statusById.get(todo.id) ?? todo.status
    return status === todo.status ? todo : { ...todo, status }
  })
}

/** 保证只有一个叶子任务处于 in_progress；非叶子上的 in_progress 一律收回。 */
function ensureCurrent(todos: PlanTodo[]): PlanTodo[] {
  const leaves = new Set(todos.filter((todo) => isLeaf(todos, todo)).map((todo) => todo.id))
  let next = todos.map((todo) =>
    !leaves.has(todo.id) && todo.status === 'in_progress'
      ? { ...todo, status: 'pending' as PlanTodoStatus }
      : todo,
  )
  if (next.some((todo) => leaves.has(todo.id) && todo.status === 'in_progress')) return next
  const candidate = next
    .filter((todo) => leaves.has(todo.id) && todo.mustComplete && todo.status === 'pending')
    .sort(byOrder)[0]
  if (!candidate) return next
  next = next.map((todo) =>
    todo.id === candidate.id ? { ...todo, status: 'in_progress' as PlanTodoStatus } : todo,
  )
  return next
}

/** 所有 must-complete 叶子完成后把活跃计划标为 done；从 done 回到 active 由调用方决定。 */
function closeIfDone(plan: Plan): Plan {
  if (plan.status !== 'active') return plan
  if (!allMustDone(plan.todos)) return plan
  return { ...plan, status: 'done' }
}

/** 每次写回前的统一收口：分组状态、current 归属、计划完成态。 */
export function normalizePlan(plan: Plan): Plan {
  const todos = ensureCurrent(rollupGroups(plan.todos))
  return closeIfDone({ ...plan, todos })
}

function newTodoId(todos: PlanTodo[]): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `t${randomUUID().replace(/-/g, '').slice(0, 8)}`
    if (!todos.some((todo) => todo.id === id)) return id
  }
  return `t${Date.now().toString(36)}`
}

export function addTodo(plan: Plan, input: AddTodoInput): PlanMutation {
  if (plan.status === 'cleared') return { ok: false, error: 'plan is cleared' }
  const title = input.title.trim()
  if (!title) return { ok: false, error: 'title required' }

  const parent = input.parentId ? plan.todos.find((todo) => todo.id === input.parentId) : undefined
  if (input.parentId && !parent) return { ok: false, error: 'parent todo not found' }
  if (parent && todoDepth(plan.todos, parent) + 1 > MAX_PLAN_DEPTH) {
    return { ok: false, error: `plan nesting is limited to ${MAX_PLAN_DEPTH + 1} levels` }
  }

  const kind = input.kind === 'group' ? 'group' : 'task'
  const stage = input.stage ?? parent?.stage
  const order = plan.todos.reduce((max, todo) => Math.max(max, todo.order), 0) + 1
  const todo: PlanTodo = {
    id: newTodoId(plan.todos),
    order,
    title,
    mustComplete: input.mustComplete ?? true,
    status: 'pending',
    scaffoldStep: 'manual',
    detailAnchor: slugify(`${order}-${title}`),
    ...(stage ? { stage } : {}),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(kind === 'group' ? { kind } : {}),
  }

  // A task that gains a child becomes a group: otherwise it would stay
  // "current" while its own children also compete for the slot.
  const todos = plan.todos.map((row) =>
    row.id === input.parentId && todoKind(row) !== 'group'
      ? { ...row, kind: 'group' as const }
      : row,
  )
  // Adding work to a finished plan reopens it; a paused plan stays paused.
  const status = plan.status === 'done' ? 'active' : plan.status
  return { ok: true, plan: normalizePlan({ ...plan, status, todos: [...todos, todo] }) }
}

export function updateTodo(plan: Plan, input: UpdateTodoInput): PlanMutation {
  if (plan.status === 'cleared') return { ok: false, error: 'plan is cleared' }
  const target = plan.todos.find((todo) => todo.id === input.todoId)
  if (!target) return { ok: false, error: 'plan todo not found' }
  if (input.title === undefined && input.status === undefined && input.stage === undefined) {
    return { ok: false, error: 'provide title, status and/or stage' }
  }

  if (input.status === 'in_progress' && !isLeaf(plan.todos, target)) {
    return { ok: false, error: 'a plan group cannot be current; work on its children' }
  }
  if ((input.status === 'completed' || input.status === 'skipped') && !isLeaf(plan.todos, target)) {
    return { ok: false, error: 'close the child todos first' }
  }

  const title = input.title?.trim()
  if (input.title !== undefined && !title) return { ok: false, error: 'title required' }

  let todos = plan.todos.map((todo) => {
    if (todo.id !== target.id) {
      // Only one leaf may be in progress; a manual "start" clears the old one.
      if (input.status === 'in_progress' && todo.status === 'in_progress') {
        return { ...todo, status: 'pending' as PlanTodoStatus }
      }
      return todo
    }
    return {
      ...todo,
      ...(title ? { title, detailAnchor: slugify(`${todo.order}-${title}`) } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.stage ? { stage: input.stage } : {}),
    }
  })

  todos = ensureCurrent(todos)
  return { ok: true, plan: normalizePlan({ ...plan, todos }) }
}

export function deleteTodo(plan: Plan, todoId: string): PlanMutation {
  if (plan.status === 'cleared') return { ok: false, error: 'plan is cleared' }
  if (!plan.todos.some((todo) => todo.id === todoId)) {
    return { ok: false, error: 'plan todo not found' }
  }

  // Cascade: deleting a group removes every descendant, not just the row.
  const removed = new Set<string>([todoId])
  let changed = true
  while (changed) {
    changed = false
    for (const todo of plan.todos) {
      if (todo.parentId && removed.has(todo.parentId) && !removed.has(todo.id)) {
        removed.add(todo.id)
        changed = true
      }
    }
  }

  const todos = renumber(plan.todos.filter((todo) => !removed.has(todo.id)))
  return {
    ok: true,
    plan: normalizePlan({ ...plan, todos }),
    deleted: removed.size,
  }
}

export function setPlanStatus(plan: Plan, status: Plan['status']): PlanMutation {
  if (status === 'cleared') return { ok: true, plan: { ...plan, status } }
  return { ok: true, plan: normalizePlan({ ...plan, status }) }
}
