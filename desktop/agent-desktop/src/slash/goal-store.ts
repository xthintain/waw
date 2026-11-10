import type { SessionGoal } from '@waw/shared-types'
import { isOlderUpdate } from './updated-at'

/**
 * 前端 goal 缓存：权威状态在 agent-service，经 goal_updated / memory_sync 同步。
 * 按 sessionId 分键存储，避免多会话间 goal 互相覆盖（切会话不串 goal）。
 */
const cachedGoals = new Map<string, SessionGoal>()
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const l of listeners) l()
}

export function subscribeGoals(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getGoalStoreVersion(): number {
  return version
}

export function readGoal(sessionId?: string | null): SessionGoal | null {
  // Same rule as the plan cache: Map insertion order is not update order.
  if (!sessionId || sessionId === 'new') {
    let latest: SessionGoal | null = null
    for (const goal of cachedGoals.values()) {
      if (!latest || isOlderUpdate(latest.updatedAt, goal.updatedAt)) latest = goal
    }
    return latest ? { ...latest } : null
  }
  const goal = cachedGoals.get(sessionId)
  return goal ? { ...goal } : null
}

export function syncGoalFromServer(
  sessionId: string | undefined | null,
  goal: SessionGoal | null | undefined,
): void {
  if (!sessionId || sessionId === 'new') {
    return
  }
  if (goal) {
    // Same race as plans: a connect snapshot and a replayed frame may arrive in
    // either order; the goal's timestamp breaks the tie.
    if (isOlderUpdate(goal.updatedAt, cachedGoals.get(sessionId)?.updatedAt)) return
    cachedGoals.set(sessionId, { ...goal })
  } else {
    cachedGoals.delete(sessionId)
  }
  emit()
}

export function goalWorkingObjective(goal: SessionGoal): string {
  const clarified = goal.clarifiedObjective?.trim()
  return clarified || goal.objective
}

export function formatGoalStatusLabel(goal: SessionGoal): string {
  if (goal.status === 'complete') return '已达成'
  if (goal.status === 'paused') {
    // Goal rounds are capped; say why the loop stopped so 「恢复」 is not a mystery.
    return goal.pauseReason === 'max_iterations' ? '已达轮数上限' : '已暂停'
  }
  if (goal.status === 'interrupted') return '异常暂停'
  if (goal.status === 'cleared') return '已清除'
  if (goal.status === 'clarifying') return '澄清中'
  if (goal.status === 'awaiting_confirm') return '待确认'
  return '进行中'
}

export function formatGoalStatusMessage(goal: SessionGoal | null): string {
  if (!goal || goal.status === 'cleared') return '当前无活跃目标'
  const budget =
    goal.tokenBudget != null
      ? `\nToken：${goal.tokensUsed} / ${goal.tokenBudget}`
      : `\nToken：${goal.tokensUsed}`
  return [
    `目标：${goalWorkingObjective(goal)}`,
    `状态：${formatGoalStatusLabel(goal)}`,
    `耗时：${goal.timeUsedSeconds}s · 续跑 ${goal.iterationCount} 轮${budget}`,
  ].join('\n')
}

export function shouldShowGoalStatusBar(goal: SessionGoal | null): boolean {
  if (!goal) return false
  return (
    goal.status === 'clarifying' ||
    goal.status === 'awaiting_confirm' ||
    goal.status === 'active' ||
    goal.status === 'paused' ||
    goal.status === 'interrupted'
  )
}
