import type { SessionPlan } from '@waw/shared-types'
import { isOlderUpdate } from './updated-at'

/**
 * 前端 plan 缓存：权威在 agent-service，经 plan_updated / memory_sync 同步。
 * 按 sessionId 分键存储，避免多会话间 plan 互相覆盖（切会话不串 plan）。
 */
const cachedPlans = new Map<string, SessionPlan>()
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribePlans(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getPlanStoreVersion(): number {
  return version
}

export function readPlan(sessionId?: string | null): SessionPlan | null {
  // 无指定会话（slash get 等历史调用）：返回最近一次同步的任一会话 plan。
  // Map 的插入顺序不是更新时间——切换过的会话可能最后写入却是旧 plan；按
  // updatedAt 取最新，缺时间戳时以插入顺序兜底（面板还会被 plan_updated 纠正）。
  if (!sessionId || sessionId === 'new') {
    let latest: SessionPlan | null = null
    for (const plan of cachedPlans.values()) {
      if (!latest || isOlderUpdate(latest.updatedAt, plan.updatedAt)) latest = plan
    }
    return latest ? structuredClone(latest) : null
  }
  const plan = cachedPlans.get(sessionId)
  return plan ? structuredClone(plan) : null
}

export function syncPlanFromServer(
  sessionId: string | undefined | null,
  plan: SessionPlan | null | undefined,
): void {
  if (!sessionId || sessionId === 'new') {
    return
  }
  if (plan) {
    // A connect snapshot and a replayed frame race; the plan's own timestamp
    // decides, not arrival order.
    if (isOlderUpdate(plan.updatedAt, cachedPlans.get(sessionId)?.updatedAt)) return
    cachedPlans.set(sessionId, structuredClone(plan))
  } else {
    cachedPlans.delete(sessionId)
  }
  emit()
}

export function formatPlanStatusMessage(plan: SessionPlan | null): string {
  if (!plan || plan.status === 'cleared') return '当前无活跃 Plan'
  const must = plan.todos.filter((t) => t.mustComplete)
  const done = must.filter((t) => t.status === 'completed').length
  const status =
    plan.status === 'done'
      ? '已完成'
      : plan.status === 'paused'
        ? '已暂停'
        : plan.status === 'active'
          ? '进行中'
          : plan.status
  return [
    `Plan：${plan.title}`,
    `类型：${plan.kind} · ${status}`,
    `必须完成：${done}/${must.length}`,
    `目录：${plan.planDir}`,
  ].join('\n')
}
