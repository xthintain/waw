import { describe, expect, it } from 'vitest'
import type { SessionGoal } from '@waw/shared-types'
import { formatGoalStatusLabel, shouldShowGoalStatusBar } from './goal-store'

const NOW = '2026-01-01T00:00:00.000Z'

function goal(patch: Partial<SessionGoal> = {}): SessionGoal {
  return {
    objective: '把构建轮询到通过',
    status: 'paused',
    startedAt: NOW,
    updatedAt: NOW,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    iterationCount: 0,
    ...patch,
  }
}

describe('formatGoalStatusLabel', () => {
  it('says why an automatically paused goal stopped', () => {
    // Goal rounds are capped at 256; the capsule must not read like the person
    // paused it, or 「恢复」 looks meaningless.
    expect(formatGoalStatusLabel(goal({ pauseReason: 'max_iterations' }))).toBe('已达轮数上限')
    expect(formatGoalStatusLabel(goal({ pauseReason: 'user' }))).toBe('已暂停')
    expect(formatGoalStatusLabel(goal({ status: 'paused' }))).toBe('已暂停')
  })

  it('keeps the rest of the lifecycle labels', () => {
    expect(formatGoalStatusLabel(goal({ status: 'active' }))).toBe('进行中')
    expect(formatGoalStatusLabel(goal({ status: 'awaiting_confirm' }))).toBe('待确认')
    expect(formatGoalStatusLabel(goal({ status: 'complete' }))).toBe('已达成')
    expect(shouldShowGoalStatusBar(goal())).toBe(true)
    expect(shouldShowGoalStatusBar(goal({ status: 'cleared' }))).toBe(false)
  })
})
