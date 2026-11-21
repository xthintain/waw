/**
 * TODO 轨的纯展示逻辑：阶段刻度、当前项、分组行状态与可见性。
 *
 * 组件只画结果；「这一行算完成没有」「刻度按什么顺序排」「全做完之后标题
 * 写什么」都在这里，便于单测。数据权威仍是 host 的 plan（`plan_updated` /
 * `/plan` 响应），本文件不缓存、不写回。
 */
import {
  PLAN_STAGE_ORDER,
  type PlanStage,
  type PlanTodoItem,
  type PlanTodoStatus,
  type PlanWeight,
} from '@waw/shared-types'
import { buildNodes, PLAN_STAGE_LABELS, isClosed, stageOf, type PlanNode } from './plan-tree'

export const PLAN_WEIGHT_LABELS: Record<PlanWeight, string> = {
  quick: '快速',
  standard: '标准',
  deep: '深入',
}

export function planWeightLabel(weight: PlanWeight | undefined): string {
  return PLAN_WEIGHT_LABELS[weight ?? 'standard']
}

/** Leaves in stage order, depth-first inside a stage, required items only. */
export function railLeaves(todos: PlanTodoItem[]): PlanTodoItem[] {
  const roots = buildNodes(todos)
  const out: PlanTodoItem[] = []
  for (const stage of PLAN_STAGE_ORDER) {
    for (const root of roots) {
      if (stageOf(root.todo) !== stage) continue
      for (const leaf of leavesOf(root)) {
        if (leaf.mustComplete) out.push(leaf)
      }
    }
  }
  return out
}

function leavesOf(node: PlanNode): PlanTodoItem[] {
  return node.children.length > 0 ? node.children.flatMap(leavesOf) : [node.todo]
}

export interface RailStage {
  stage: PlanStage
  label: string
  roots: PlanNode[]
  leaves: PlanTodoItem[]
  done: number
  total: number
}

/** Roots grouped by stage, each with the leaves its counter and ticks count. */
export function railStages(todos: PlanTodoItem[]): RailStage[] {
  const roots = buildNodes(todos)
  return PLAN_STAGE_ORDER.map((stage) => {
    const stageRoots = roots.filter((node) => stageOf(node.todo) === stage)
    const leaves = stageRoots.flatMap(leavesOf).filter((todo) => todo.mustComplete)
    return {
      stage,
      label: PLAN_STAGE_LABELS[stage],
      roots: stageRoots,
      leaves,
      done: leaves.filter(isClosed).length,
      total: leaves.length,
    }
  }).filter((row) => row.roots.length > 0)
}

/**
 * A group's own status is its children's: every leaf closed → completed, any
 * leaf in progress → in progress, otherwise pending. A leaf just reports its
 * own status.
 */
export function derivedStatus(node: PlanNode): PlanTodoStatus {
  if (node.children.length === 0) return node.todo.status
  const statuses = node.children.map(derivedStatus)
  if (statuses.every((status) => status === 'completed' || status === 'skipped')) {
    return 'completed'
  }
  if (statuses.some((status) => status === 'in_progress')) return 'in_progress'
  return 'pending'
}

/** Closed leaves drop out of the list until the drawer asks to show them. */
export function nodeVisible(node: PlanNode, showCompleted: boolean): boolean {
  if (node.children.length === 0) return showCompleted || !isClosed(node.todo)
  return node.children.some((child) => nodeVisible(child, showCompleted))
}

export interface RailHeadline {
  leaves: PlanTodoItem[]
  current: PlanTodoItem | null
  next: PlanTodoItem | null
  allDone: boolean
  stage: PlanStage
  stageLabel: string
  title: string
}

/** What the closed rail says: the stage being worked through and the item. */
export function railHeadline(todos: PlanTodoItem[], planTitle: string): RailHeadline {
  const leaves = railLeaves(todos)
  const current = leaves.find((todo) => todo.status === 'in_progress') ?? null
  const next =
    current ??
    leaves.find((todo) => todo.status !== 'completed' && todo.status !== 'skipped') ??
    null
  const allDone = leaves.length > 0 && leaves.every(isClosed)
  const stage = next ? stageOf(next) : 'locate'
  return {
    leaves,
    current,
    next,
    allDone,
    stage,
    stageLabel: allDone ? '完成' : PLAN_STAGE_LABELS[stage],
    title: allDone ? `${planTitle} · 全部完成` : (next?.title ?? '暂无待办'),
  }
}
