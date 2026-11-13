import { describe, expect, it, vi } from 'vitest'
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import { decidePursuitContinuation } from '../src/business/pursuit/decide-pursuit-continuation'
import { GOAL_CONTINUE_NUDGE } from '../src/business/goals/session-goal.service'

const goal: SessionGoal = {
  objective: 'g',
  status: 'active',
  startedAt: 't',
  updatedAt: 't',
  tokensUsed: 0,
  timeUsedSeconds: 0,
  iterationCount: 0,
}

const plan: SessionPlan = {
  id: 'p1',
  sessionId: 's1',
  kind: 'feature',
  title: 'T',
  objective: 'o',
  status: 'active',
  planDir: '.waw/plans/p1',
  createdAt: 't',
  updatedAt: 't',
  todos: [
    {
      id: 't1',
      order: 1,
      title: '一步',
      mustComplete: true,
      status: 'in_progress',
      scaffoldStep: 'clarify-scope',
      detailAnchor: '1',
    },
  ],
}

describe('decidePursuitContinuation', () => {
  it('Goal 优先于 Plan，首轮注入审查', () => {
    const record = vi.fn(() => ({ ...goal, iterationCount: 1 }))
    const setPhase = vi.fn((phase: 'audit' | 'continue') => ({
      ...goal,
      iterationCount: 1,
      pursuitPhase: phase,
    }))
    const d = decidePursuitContinuation({
      goal,
      plan,
      iteration: 0,
      roundToolCalls: 0,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: record,
      setGoalPursuitPhase: setPhase,
    })
    expect(d.kind).toBe('goal')
    expect(record).toHaveBeenCalled()
    expect(setPhase).toHaveBeenCalledWith('audit')
    if (d.kind === 'goal') expect(d.prompt).toContain('简短自我审查')
  })

  it('审查轮之后注入继续文案', () => {
    const active: SessionGoal = { ...goal, pursuitPhase: 'audit', iterationCount: 1 }
    const d = decidePursuitContinuation({
      goal: active,
      plan: null,
      iteration: 1,
      roundToolCalls: 0,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => ({ ...active, iterationCount: 2 }),
      setGoalPursuitPhase: (phase) => ({ ...active, pursuitPhase: phase, iterationCount: 2 }),
    })
    expect(d.kind).toBe('goal')
    if (d.kind === 'goal') expect(d.prompt).toBe(GOAL_CONTINUE_NUDGE)
  })

  it('active goal 不因 iteration 大而停止', () => {
    const active: SessionGoal = { ...goal, iterationCount: 5000 }
    const d = decidePursuitContinuation({
      goal: active,
      plan: null,
      iteration: 5000,
      roundToolCalls: 0,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => ({ ...active, iterationCount: 5001 }),
      setGoalPursuitPhase: (phase) => ({ ...active, pursuitPhase: phase, iterationCount: 5001 }),
    })
    expect(d.kind).toBe('goal')
  })

  it('无 Goal 时续跑 Plan', () => {
    const d = decidePursuitContinuation({
      goal: null,
      plan,
      iteration: 0,
      roundToolCalls: 1,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => null,
      setGoalPursuitPhase: () => null,
    })
    expect(d.kind).toBe('plan')
    if (d.kind === 'plan') expect(d.prompt).toContain('一步')
  })

  it('Plan 续跑遇到只说不做：先纠正一次，再停', () => {
    const first = decidePursuitContinuation({
      goal: null,
      plan,
      iteration: 1,
      roundToolCalls: 0,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => null,
      setGoalPursuitPhase: () => null,
    })
    expect(first.kind).toBe('plan')
    if (first.kind === 'plan') {
      expect(first.retry).toBe(true)
      expect(first.prompt).toContain('MUST emit a tool call')
    }

    const second = decidePursuitContinuation({
      goal: null,
      plan,
      iteration: 2,
      roundToolCalls: 0,
      idleRetries: 1,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => null,
      setGoalPursuitPhase: () => null,
    })
    expect(second.kind).toBe('stop')
    if (second.kind === 'stop') expect(second.notice).toContain('仍在进行')
  })

  it('Plan 全部完成但未结束：注入结束提醒而不是继续文案', () => {
    const allDone: SessionPlan = {
      ...plan,
      todos: plan.todos.map((t) => ({ ...t, status: 'completed' as const })),
    }
    const d = decidePursuitContinuation({
      goal: null,
      plan: allDone,
      iteration: 1,
      roundToolCalls: 1,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => null,
      setGoalPursuitPhase: () => null,
    })
    expect(d.kind).toBe('plan_close')
    if (d.kind === 'plan_close') {
      expect(d.prompt).toContain('cmd::plan::update')
      expect(d.prompt).toContain('1/1')
    }
  })

  it('paused Plan 不续跑', () => {
    const d = decidePursuitContinuation({
      goal: null,
      plan: { ...plan, status: 'paused' },
      iteration: 0,
      roundToolCalls: 1,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: () => null,
      setGoalPursuitPhase: () => null,
    })
    expect(d.kind).toBe('stop')
  })
})
