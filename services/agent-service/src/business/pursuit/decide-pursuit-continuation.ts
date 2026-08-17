// Run 结束后续跑决策：Goal 优先，否则 Plan（仅 active + 未完成 must-do）。
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import {
  buildGoalContinuationPrompt,
  shouldContinueGoalPursuit,
} from '../goals/session-goal.service'
import {
  buildPlanContinuationPrompt,
  shouldContinuePlanPursuit,
} from '../plans/session-plan.service'

export type PursuitContinue =
  | { kind: 'goal'; prompt: string; updatedGoal: SessionGoal | null }
  | { kind: 'plan'; prompt: string; plan: SessionPlan }
  | { kind: 'stop' }

export function decidePursuitContinuation(opts: {
  goal: SessionGoal | null
  plan: SessionPlan | null
  iteration: number
  roundToolCalls: number
  goalCompleted: boolean
  aborted: boolean
  recordGoalIteration: () => SessionGoal | null
}): PursuitContinue {
  const goalDecision = shouldContinueGoalPursuit({
    goal: opts.goal,
    iteration: opts.iteration,
    roundToolCalls: opts.roundToolCalls,
    goalCompleted: opts.goalCompleted,
    aborted: opts.aborted,
  })

  if (goalDecision.continue && opts.goal) {
    const updatedGoal = opts.recordGoalIteration()
    const g = updatedGoal ?? opts.goal
    return {
      kind: 'goal',
      prompt: buildGoalContinuationPrompt(g),
      updatedGoal,
    }
  }

  const planDecision = shouldContinuePlanPursuit({
    plan: opts.plan,
    iteration: opts.iteration,
    roundToolCalls: opts.roundToolCalls,
    aborted: opts.aborted,
  })

  if (planDecision.continue && opts.plan) {
    return {
      kind: 'plan',
      prompt: buildPlanContinuationPrompt(opts.plan),
      plan: opts.plan,
    }
  }

  return { kind: 'stop' }
}
