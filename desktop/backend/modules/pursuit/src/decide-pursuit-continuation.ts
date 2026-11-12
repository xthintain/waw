// Run 结束后续跑决策：Goal 优先（仅 active），否则 Plan（仅 active + 未完成 must-do）。
import type { SessionGoal, SessionPlan } from '@desktop/shared-types'
import { buildPlanClosePrompt, buildPlanIdleRetryPrompt, mustTodos } from '@waw/plan-core'
import { layerLogger } from '@desktop/shared/logger'
import {
  buildGoalAuditPrompt,
  buildGoalContinuePrompt,
  shouldContinueGoalPursuit,
} from '@desktop/goals/session-goal.service'
import {
  buildPlanContinuationPrompt,
  shouldContinuePlanPursuit,
} from '@desktop/plans/session-plan.service'

const log = layerLogger('decide-pursuit-continuation', 'run', 'basic')

export type PursuitContinue =
  | { kind: 'goal'; prompt: string; updatedGoal: SessionGoal | null }
  | { kind: 'plan'; prompt: string; plan: SessionPlan; retry?: boolean }
  /**
   * Every must todo is closed but the plan is still active: the only work left
   * is the explicit close (`cmd::plan::update status=done`).
   */
  | { kind: 'plan_close'; prompt: string; plan: SessionPlan }
  /** `notice` explains a deliberate stop while the plan is still open. */
  | { kind: 'stop'; notice?: string }

export function decidePursuitContinuation(opts: {
  goal: SessionGoal | null
  plan: SessionPlan | null
  iteration: number
  /** 仅 Plan 续跑使用；Goal 不限轮数，也不因 0 tool 停轮询 */
  roundToolCalls: number
  /** Plan 已花掉的「只说不做」纠正次数（见 MAX_IDLE_RETRIES） */
  idleRetries?: number
  goalCompleted: boolean
  aborted: boolean
  recordGoalIteration: () => SessionGoal | null
  setGoalPursuitPhase: (phase: 'audit' | 'continue') => SessionGoal | null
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
    goalCompleted: opts.goalCompleted,
    aborted: opts.aborted,
  })

  if (goalDecision.continue && opts.goal) {
    const afterIter = opts.recordGoalIteration()
    const g = afterIter ?? opts.goal
    const nextPhase = g.pursuitPhase === 'audit' ? 'continue' : 'audit'
    const updatedGoal = opts.setGoalPursuitPhase(nextPhase) ?? afterIter
    const prompt =
      nextPhase === 'audit' ? buildGoalAuditPrompt(updatedGoal ?? g) : buildGoalContinuePrompt()
    log.debug(
      { kind: 'goal', phase: nextPhase, event: 'pursuit.decide.done' },
      'pursuit continue via goal',
    )
    return {
      kind: 'goal',
      prompt,
      updatedGoal,
    }
  }

  const planDecision = shouldContinuePlanPursuit({
    plan: opts.plan,
    iteration: opts.iteration,
    roundToolCalls: opts.roundToolCalls,
    idleRetries: opts.idleRetries,
    aborted: opts.aborted,
  })

  if (planDecision.continue && opts.plan) {
    if (planDecision.close) {
      log.debug({ kind: 'plan_close', event: 'pursuit.decide.done' }, 'pursuit asks to close plan')
      return {
        kind: 'plan_close',
        prompt: buildPlanClosePrompt(opts.plan),
        plan: opts.plan,
      }
    }
    log.debug(
      { kind: 'plan', retry: planDecision.retry === true, event: 'pursuit.decide.done' },
      'pursuit continue via plan',
    )
    return {
      kind: 'plan',
      prompt: planDecision.retry
        ? `${buildPlanIdleRetryPrompt(opts.plan)}\n\n${buildPlanContinuationPrompt(opts.plan)}`
        : buildPlanContinuationPrompt(opts.plan),
      plan: opts.plan,
      ...(planDecision.retry ? { retry: true } : {}),
    }
  }

  log.debug({ kind: 'stop', event: 'pursuit.decide.done' }, 'pursuit stops')
  // An idle stop with the plan still open must not look like a crash. The
  // caller turns this into a visible notice; the text mirrors the TUI's.
  if (planDecision.reason === 'idle' && opts.plan) {
    const must = mustTodos(opts.plan.todos)
    const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
    return {
      kind: 'stop',
      notice: `计划「${opts.plan.title}」仍在进行（${done}/${must.length}）。模型连续两轮只输出文字、没有调用工具，运行已停止以免空转。发送「继续」恢复执行。`,
    }
  }
  return { kind: 'stop' }
}
