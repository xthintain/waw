import { describe, expect, it } from 'vitest'
import { MAX_CLOSE_REMINDERS } from '@waw/plan-core'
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

  it('清除后停止', () => {
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan({ status: 'cleared' }),
        iteration: 0,
        roundToolCalls: 1,
        aborted: false,
      }).continue,
    ).toBe(false)
  })

  it('全部完成但未显式结束：继续跑一次「结束计划」提醒，不自动完成', () => {
    const allDone = samplePlan({
      todos: samplePlan().todos.map((t) => ({ ...t, status: 'completed' as const })),
    })
    const d = shouldContinuePlanPursuit({
      plan: allDone,
      iteration: 1,
      roundToolCalls: 1,
      aborted: false,
    })
    expect(d.continue).toBe(true)
    expect(d.close).toBe(true)
    expect(allDone.status).toBe('active')
  })

  it('只说不做的 Plan 续跑先纠正一次', () => {
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan(),
        iteration: 1,
        roundToolCalls: 0,
        aborted: false,
      }),
    ).toMatchObject({ continue: true, retry: true })
    expect(
      shouldContinuePlanPursuit({
        plan: samplePlan(),
        iteration: 2,
        roundToolCalls: 0,
        idleRetries: 1,
        aborted: false,
      }).continue,
    ).toBe(false)
  })

  it(`结束提醒最多 ${MAX_CLOSE_REMINDERS} 次后停止，避免无限空转`, () => {
    const allDone = samplePlan({
      todos: samplePlan().todos.map((t) => ({ ...t, status: 'completed' as const })),
    })
    expect(
      shouldContinuePlanPursuit({
        plan: allDone,
        iteration: MAX_CLOSE_REMINDERS - 1,
        roundToolCalls: 0,
        aborted: false,
      }).continue,
    ).toBe(true)
    expect(
      shouldContinuePlanPursuit({
        plan: allDone,
        iteration: MAX_CLOSE_REMINDERS,
        roundToolCalls: 0,
        aborted: false,
      }).continue,
    ).toBe(false)
  })
})
