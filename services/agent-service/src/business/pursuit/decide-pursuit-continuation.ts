// Run 结束后续跑决策：Goal 优先，否则 Plan（仅 active + 未完成 must-do）。
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import { layerLogger } from '../../shared/logger'
import {
  buildGoalContinuationPrompt,
  shouldContinueGoalPursuit,
} from '../goals/session-goal.service'
import {
  buildPlanContinuationPrompt,
  shouldContinuePlanPursuit,
} from '../plans/session-plan.service'

const log = layerLogger('decide-pursuit-continuation', 'run', 'basic')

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
  log.debug(
    {
      iteration: opts.iteration,
      goalCompleted: opts.goalCompleted,
      aborted: opts.aborted,
      event: 'pursuit.decide.start',
    },
    'decide pursuit continuation',
  )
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
    log.debug({ kind: 'goal', event: 'pursuit.decide.done' }, 'pursuit continue via goal')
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
    log.debug({ kind: 'plan', event: 'pursuit.decide.done' }, 'pursuit continue via plan')
    return {
      kind: 'plan',
      prompt: buildPlanContinuationPrompt(opts.plan),
      plan: opts.plan,
    }
  }

  log.debug({ kind: 'stop', event: 'pursuit.decide.done' }, 'pursuit stops')
  return { kind: 'stop' }
}
