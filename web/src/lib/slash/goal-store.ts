import type { SessionGoal } from '@waw/shared-types'

/** 前端 goal 缓存：权威状态在 agent-service，经 goal_updated / memory_sync 同步 */
let cachedGoal: SessionGoal | null = null

export function readGoal(): SessionGoal | null {
  return cachedGoal ? { ...cachedGoal } : null
}

export function syncGoalFromServer(goal: SessionGoal | null | undefined): void {
  cachedGoal = goal ? { ...goal } : null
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
