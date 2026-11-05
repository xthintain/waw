/**
 * Plan 面板的纯展示逻辑：阶段分组、嵌套树、子项进度。
 *
 * 组件只画结果，规则都在这里，因为「一个 group 算不算完成」「这行还能不能再
 * 加子项」是同一批问题，散进 JSX 后就没有单测能覆盖。数据本身仍以 host 的
 * `plan_updated` / `/plan` 响应为准，这里不缓存、不写回。
 */
import type { PlanStage, PlanTodoItem } from '@waw/shared-types'

export const PLAN_STAGE_ORDER: readonly PlanStage[] = ['locate', 'implement', 'verify']

export const PLAN_STAGE_LABELS: Record<PlanStage, string> = {
  locate: '理解',
  implement: '修改',
  verify: '验证',
}

export const MAX_PLAN_DEPTH = 2

/** Old plans predate `stage`; mirror the TUI's scaffold fallback. */
const STAGE_BY_SCAFFOLD: Record<string, PlanStage> = {
  'gather-requirements': 'locate',
  'freeze-decisions': 'locate',
  'write-principles': 'implement',
  'scaffold-dirs': 'implement',
  'logging-baseline': 'implement',
  verify: 'verify',
  'clarify-scope': 'locate',
  'blast-radius': 'locate',
  'write-plan': 'locate',
  implement: 'implement',
  'test-verify': 'verify',
  'docs-sync': 'verify',
  reproduce: 'locate',
  hypothesize: 'locate',
  evidence: 'locate',
  fix: 'implement',
  regression: 'verify',
  postmortem: 'verify',
}

export interface PlanNode {
  todo: PlanTodoItem
  children: PlanNode[]
}

const byOrder = (a: PlanTodoItem, b: PlanTodoItem): number => a.order - b.order

export function stageOf(todo: PlanTodoItem): PlanStage {
  if (todo.stage === 'locate' || todo.stage === 'implement' || todo.stage === 'verify') {
    return todo.stage
  }
  return STAGE_BY_SCAFFOLD[todo.scaffoldStep] ?? 'locate'
}

export function todoKind(todo: PlanTodoItem): 'task' | 'group' {
  return todo.kind === 'group' ? 'group' : 'task'
}

export function childrenOf(todos: PlanTodoItem[], parentId?: string): PlanTodoItem[] {
  const key = parentId ?? null
  return todos.filter((todo) => (todo.parentId ?? null) === key).sort(byOrder)
}

export function hasChildren(todos: PlanTodoItem[], id: string): boolean {
  return todos.some((todo) => todo.parentId === id)
}

export function isLeaf(todos: PlanTodoItem[], todo: PlanTodoItem): boolean {
  return !hasChildren(todos, todo.id)
}

export function depthOf(todos: PlanTodoItem[], todo: PlanTodoItem): number {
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

/** A parent can still take a child while the resulting row would be ≤ depth 2. */
export function canAddChild(todos: PlanTodoItem[], todo: PlanTodoItem): boolean {
  return depthOf(todos, todo) < MAX_PLAN_DEPTH
}

/** Subtree leaves — what a group's `2/5` counter is allowed to count. */
export function subtreeLeaves(todos: PlanTodoItem[], id: string): PlanTodoItem[] {
  const out: PlanTodoItem[] = []
  const walk = (parentId: string): void => {
    for (const child of childrenOf(todos, parentId)) {
      if (isLeaf(todos, child)) out.push(child)
      else walk(child.id)
    }
  }
  walk(id)
  return out
}

export function progressOf(
  todos: PlanTodoItem[],
  id: string,
): { done: number; total: number } {
  const leaves = subtreeLeaves(todos, id).filter((todo) => todo.mustComplete)
  const done = leaves.filter(
    (todo) => todo.status === 'completed' || todo.status === 'skipped',
  ).length
  return { done, total: leaves.length }
}

export function buildNodes(todos: PlanTodoItem[], parentId?: string): PlanNode[] {
  return childrenOf(todos, parentId).map((todo) => ({
    todo,
    children: buildNodes(todos, todo.id),
  }))
}

export interface PlanStageGroup {
  stage: PlanStage
  label: string
  roots: PlanNode[]
}

/** Roots grouped by stage; children stay nested under their root. */
export function stageGroups(todos: PlanTodoItem[]): PlanStageGroup[] {
  const roots = buildNodes(todos)
  return PLAN_STAGE_ORDER.map((stage) => ({
    stage,
    label: PLAN_STAGE_LABELS[stage],
    roots: roots.filter((node) => stageOf(node.todo) === stage),
  })).filter((group) => group.roots.length > 0)
}

export function isClosed(todo: PlanTodoItem): boolean {
  return todo.status === 'completed' || todo.status === 'skipped'
}
