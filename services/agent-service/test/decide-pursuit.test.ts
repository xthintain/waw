import { describe, expect, it, vi } from 'vitest'
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import { decidePursuitContinuation } from '../src/business/pursuit/decide-pursuit-continuation'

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
  it('Goal 优先于 Plan', () => {
    const record = vi.fn(() => ({ ...goal, iterationCount: 1 }))
    const d = decidePursuitContinuation({
      goal,
      plan,
      iteration: 0,
      roundToolCalls: 1,
      goalCompleted: false,
      aborted: false,
      recordGoalIteration: record,
    })
    expect(d.kind).toBe('goal')
    expect(record).toHaveBeenCalled()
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
    })
    expect(d.kind).toBe('plan')
    if (d.kind === 'plan') expect(d.prompt).toContain('一步')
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
    })
    expect(d.kind).toBe('stop')
  })
})
