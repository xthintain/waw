import { describe, expect, it } from 'vitest'
import {
  buildGoalContinuationPrompt,
  shouldContinueGoalPursuit,
  validateGoalObjective,
} from '../src/business/goals/session-goal.service'

describe('session-goal', () => {
  it('validateGoalObjective 拒绝空目标', () => {
    expect(() => validateGoalObjective('  ')).toThrow(/empty/)
  })

  it('continuation prompt 含 objective 与 audit 指引', () => {
    const prompt = buildGoalContinuationPrompt({
      objective: 'ship feature',
      status: 'active',
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 100,
      timeUsedSeconds: 30,
      iterationCount: 1,
    })
    expect(prompt).toContain('ship feature')
    expect(prompt).toContain('cmd::goal::update')
    expect(prompt).toContain('completion audit')
  })

  it('shouldContinueGoalPursuit 无 tool call 时不续跑', () => {
    const goal = {
      objective: 'x',
      status: 'active' as const,
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 1,
    }
    expect(
      shouldContinueGoalPursuit({
        goal,
        iteration: 1,
        roundToolCalls: 0,
        goalCompleted: false,
        aborted: false,
      }).continue,
    ).toBe(false)
  })

  it('shouldContinueGoalPursuit complete 后停止', () => {
    const goal = {
      objective: 'x',
      status: 'active' as const,
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    }
    expect(
      shouldContinueGoalPursuit({
        goal,
        iteration: 0,
        roundToolCalls: 2,
        goalCompleted: true,
        aborted: false,
      }).continue,
    ).toBe(false)
  })
})
