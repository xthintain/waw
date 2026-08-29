import type { SessionGoal } from '@waw/shared-types'

/**
 * 前端 goal 缓存：权威状态在 agent-service，经 goal_updated / memory_sync 同步。
 * 按 sessionId 分键存储，避免多会话间 goal 互相覆盖（切会话不串 goal）。
 */
const cachedGoals = new Map<string, SessionGoal>()

export function readGoal(sessionId?: string | null): SessionGoal | null {
  // 无指定会话（slash get 等历史调用）：返回最近一次同步的任一会话 goal（以 goal_updated 权威纠正）
  if (!sessionId || sessionId === 'new') {
    const last = [...cachedGoals.values()].pop()
    return last ? { ...last } : null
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
    cachedGoals.set(sessionId, { ...goal })
  } else {
    cachedGoals.delete(sessionId)
  }
}

/** 仅清理指定会话的缓存（会话删除/归档时用）。 */
export function clearGoalCache(sessionId: string | null | undefined): void {
  if (sessionId && sessionId !== 'new') cachedGoals.delete(sessionId)
}

export function formatGoalStatusMessage(goal: SessionGoal | null): string {
  if (!goal || goal.status === 'cleared') return '当前无活跃目标'
  const status =
    goal.status === 'complete'
      ? '已达成'
      : goal.status === 'paused'
        ? '已暂停'
        : goal.status === 'active'
          ? '进行中'
          : '未激活'
  const budget =
    goal.tokenBudget != null
      ? `\nToken：${goal.tokensUsed} / ${goal.tokenBudget}`
      : `\nToken：${goal.tokensUsed}`
  return [
    `目标：${goal.objective}`,
    `状态：${status}`,
    `耗时：${goal.timeUsedSeconds}s · 续跑 ${goal.iterationCount} 轮${budget}`,
  ].join('\n')
}
