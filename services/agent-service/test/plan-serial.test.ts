import { describe, expect, it } from 'vitest'
import type { SessionPlan } from '@waw/shared-types'
import {
  buildPlanContinuationPrompt,
  currentMustTodo,
  shouldContinuePlanPursuit,
} from '../src/business/plans/session-plan.service'

function samplePlan(overrides?: Partial<SessionPlan>): SessionPlan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: 'T',
    objective: '做功能',
    status: 'active',
    planDir: '.waw/plans/p1',
    createdAt: 't',
    updatedAt: 't',
    todos: [
      {
        id: 't1',
        order: 1,
        title: '第一步',
        mustComplete: true,
        status: 'in_progress',
        scaffoldStep: 'clarify-scope',
        detailAnchor: '1-第一步',
      },
      {
        id: 't2',
        order: 2,
        title: '第二步',
        mustComplete: true,
        status: 'pending',
        scaffoldStep: 'implement',
        detailAnchor: '2-第二步',
      },
    ],
    ...overrides,
  }
}

describe('plan serial pursuit', () => {
  it('currentMustTodo 取进行中项', () => {
    expect(currentMustTodo(samplePlan())?.id).toBe('t1')
  })

  it('continuation prompt 只含当前项', () => {
    const prompt = buildPlanContinuationPrompt(samplePlan())
    expect(prompt).toContain('第一步')
    expect(prompt).toContain('t1')
    expect(prompt).not.toContain('第二步')
  })

  it('shouldContinuePlanPursuit 在活跃未完成时续跑', () => {
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan(),
        iteration: 0,
        roundToolCalls: 1,
        aborted: false,
      }).continue,
    ).toBe(true)
  })

  it('清除或全部完成后停止', () => {
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan({ status: 'cleared' }),
        iteration: 0,
        roundToolCalls: 1,
        aborted: false,
      }).continue,
    ).toBe(false)
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan({
          todos: samplePlan().todos.map((t) => ({ ...t, status: 'completed' as const })),
        }),
        iteration: 1,
        roundToolCalls: 1,
        aborted: false,
      }).continue,
    ).toBe(false)
  })
})
