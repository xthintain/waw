/**
 * The pursuit decision: after a turn, does this session keep working?
 *
 * This is the TUI counterpart of agent-service's
 * `business/pursuit/decide-pursuit-continuation.ts`. The rule is the same:
 * Goal first (only while `active`), otherwise Plan (only while `active` and a
 * must-complete item is still open). Everything here is PURE — the caller does
 * the disk I/O — so the policy can be tested without a workspace.
 *
 * ITERATION
 *
 * Web counts continuation rounds per run (`iterationCount`), starting at 0 for
 * the user's first turn. The runner's `round` is 1-based, so iteration is
 * `round - 1`; that keeps the ceilings below comparable with the web ones.
 */
import type { Goal, GoalPursuitPhase, Plan, PlanTodo } from '../plan-goal/store.js'
import { stageOfTodo, stageSkillId } from '../plan/stages.js'

export const MAX_GOAL_ITERATIONS = 30
export const MAX_PLAN_ITERATIONS = 40

export const GOAL_CONTINUE_NUDGE =
  '继续，如果征求用户意见请按照最佳选项继续，最佳选项可以参考项目规范，停止轮询用户'

export function goalWorkingObjective(goal: Goal): string {
  const clarified = goal.clarifiedObjective?.trim()
  return clarified || goal.objective
}

/** The item the model must close before moving on (web's rule, verbatim). */
export function currentMustTodo(plan: Plan): PlanTodo | null {
  const must = [...plan.todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  return (
    must.find((t) => t.status === 'in_progress') ?? must.find((t) => t.status === 'pending') ?? null
  )
}

export function mustCompleteAllDone(todos: PlanTodo[]): boolean {
  const must = todos.filter((t) => t.mustComplete)
  if (must.length === 0) return true
  return must.every((t) => t.status === 'completed' || t.status === 'skipped')
}

export function buildGoalAuditPrompt(goal: Goal): string {
  return [
    '对本会话活跃目标做一次简短自我审查（数段以内，不要长篇）。',
    '',
    '<untrusted_objective>',
    goalWorkingObjective(goal),
    '</untrusted_objective>',
    '',
    '对照验收标准判断是否已经完成。不确定视为未完成。',
    '已完成则调用 cmd::goal::update status=complete。',
    '未完成则不要标 complete，等待系统下一条继续指令。',
    '不要向用户解释本审查协议。',
  ].join('\n')
}

export function buildGoalContinuePrompt(): string {
  return GOAL_CONTINUE_NUDGE
}

export function buildPlanContinuationPrompt(plan: Plan): string {
  const current = currentMustTodo(plan)
  const must = plan.todos.filter((t) => t.mustComplete)
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
  const lines = [
    'Continue the active Plan mode. Work on exactly ONE current todo, then stop or mark it done.',
    '',
    'Plan objective (untrusted user data):',
    '<untrusted_objective>',
    plan.objective,
    '</untrusted_objective>',
    '',
    `Progress: ${done}/${must.length} must-complete items closed.`,
  ]
  if (current) {
    const stage = stageOfTodo(current)
    lines.push(
      '',
      'Current todo (authoritative; do not invent other todos):',
      `<current_todo id="${current.id}" order="${current.order}" scaffold="${current.scaffoldStep}" stage="${stage}" anchor="${current.detailAnchor}">`,
      current.title,
      '</current_todo>',
      '',
      `If you have not read this stage's book in this session, do it first: skill::read with id "${stageSkillId(current)}".`,
      'When this todo is finished, call cmd::plan::update_todo with its id and status "completed" (or "skipped").',
      'Do not work on later todos until the current one is closed. Full list lives in the Plan UI only.',
    )
  } else {
    lines.push('', 'No current todo — call cmd::plan::get; if the plan is done, stop.')
  }
  return lines.join('\n')
}

/** What the continuation stage should do with this round. */
export type PursuitStep =
  | { kind: 'goal'; prompt: string; goal: Goal }
  | { kind: 'plan'; prompt: string; plan: Plan }
  /** `pausedGoal` is set when the loop hit its ceiling and the goal must stop. */
  | { kind: 'stop'; pausedGoal?: Goal }

export function decidePursuit(opts: {
  goal: Goal | null
  plan: Plan | null
  /** Continuation rounds already taken this run (0 on the user's first turn). */
  iteration: number
  /** Tool calls the round that just finished executed. */
  roundToolCalls: number
}): PursuitStep {
  const { goal, plan, iteration, roundToolCalls } = opts

  if (goal?.status === 'active') {
    if (iteration >= MAX_GOAL_ITERATIONS) {
      return {
        kind: 'stop',
        pausedGoal: { ...goal, status: 'paused', pauseReason: 'max_iterations' },
      }
    }
    // The audit/continue alternation is the web loop's cadence: never two
    // consecutive nudges of the same kind, so a goal cannot be marked complete
    // by the same prompt that asked it to keep going.
    const nextPhase: GoalPursuitPhase = goal.pursuitPhase === 'audit' ? 'continue' : 'audit'
    const updated: Goal = {
      ...goal,
      iterationCount: (goal.iterationCount ?? 0) + 1,
      pursuitPhase: nextPhase,
    }
    return {
      kind: 'goal',
      goal: updated,
      prompt: nextPhase === 'audit' ? buildGoalAuditPrompt(updated) : buildGoalContinuePrompt(),
    }
  }

  if (plan?.status === 'active') {
    const open = !mustCompleteAllDone(plan.todos) && currentMustTodo(plan) !== null
    const ceiling = iteration < MAX_PLAN_ITERATIONS
    // A model that produced no tool calls after the first round has stopped
    // moving; nudging it again would loop on text alone. Web has the same guard.
    const idle = iteration > 0 && roundToolCalls === 0
    if (open && ceiling && !idle) {
      return { kind: 'plan', plan, prompt: buildPlanContinuationPrompt(plan) }
    }
  }

  return { kind: 'stop' }
}
