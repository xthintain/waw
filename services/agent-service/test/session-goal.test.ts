import { describe, expect, it } from 'vitest'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import {
  buildGoalAuditPrompt,
  buildGoalClarifyPrompt,
  buildGoalContinuePrompt,
  GOAL_CONTINUE_NUDGE,
  SessionGoalService,
  shouldContinueGoalPursuit,
  validateGoalObjective,
} from '../src/business/goals/session-goal.service'

describe('session-goal', () => {
  it('validateGoalObjective 拒绝空目标', () => {
    expect(() => validateGoalObjective('  ')).toThrow(/empty/)
  })

  it('审查 prompt 含 objective 且要求简短', () => {
    const prompt = buildGoalAuditPrompt({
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
    expect(prompt).toContain('简短')
  })

  it('继续文案为固定中文 nudge', () => {
    expect(buildGoalContinuePrompt()).toBe(GOAL_CONTINUE_NUDGE)
  })

  it('shouldContinueGoalPursuit 无 tool 仍续跑（active）', () => {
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
        goalCompleted: false,
        aborted: false,
      }).continue,
    ).toBe(true)
  })

  it('active goal 不受轮数上限约束', () => {
    const goal = {
      objective: 'x',
      status: 'active' as const,
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 5000,
    }
    expect(
      shouldContinueGoalPursuit({
        goal,
        goalCompleted: false,
        aborted: false,
      }).continue,
    ).toBe(true)
  })

  it('澄清 prompt 不指派子 agent 向用户提问', () => {
    const prompt = buildGoalClarifyPrompt('ship feature')
    // A nested run has no human channel (ask_human is denied), so the parent
    // must own the question instead of delegating it.
    expect(prompt).toContain('misc::ask_human 在子代理中不可用')
    expect(prompt).toContain('由你在主对话调用 misc::ask_human')
  })

  it('clarifying 不走追求轮询', () => {
    const goal = {
      objective: 'x',
      status: 'clarifying' as const,
      startedAt: 't',
      updatedAt: 't',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    }
    expect(
      shouldContinueGoalPursuit({
        goal,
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
        goalCompleted: true,
        aborted: false,
      }).continue,
    ).toBe(false)
  })

  it('markInterrupted 只把 active/clarifying 标成 interrupted', () => {
    const mem = new InMemoryConversationMemory()
    const goals = new SessionGoalService(mem)
    goals.setObjective('s1', 'u1', '收口商城')
    goals.patchStatus('s1', 'u1', 'active')
    expect(goals.markInterrupted('s1', 'u1', 'interrupt')?.status).toBe('interrupted')
    expect(goals.markInterrupted('s1', 'u1', 'interrupt')?.status).toBe('interrupted')
    goals.patchStatus('s1', 'u1', 'complete')
    expect(goals.markInterrupted('s1', 'u1', 'interrupt')?.status).toBe('complete')
  })
})
