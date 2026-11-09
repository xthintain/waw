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
 * Web counts CONTINUATION PROMPTS per run (`iterationCount`), starting at 0 for
 * the user's first turn, and `roundToolCalls` accumulates work since the last
 * one. Both are supplied by the runner; counting model rounds instead made every
 * plan stop after a prose-only round, because `round - 1` was already > 0 and
 * the round itself had no tool calls.
 */
import type { Goal, GoalPursuitPhase, Plan, PlanTodo } from '../plan-goal/store.js'
import { mustTodos, nextMustTodo } from '../plan/mutations.js'
import { SPEC_TOOL_BY_SCAFFOLD, stageOfTodo, stageSkillId } from '../plan/stages.js'

// A goal has no round ceiling: it is one objective that runs until the model
// marks it complete or the user pauses/clears it. Tool rounds were never the
// unit here — and capping continuation prompts would pause a goal that is still
// making progress, which is exactly the “异常暂停” the loop must not produce.
export const MAX_PLAN_ITERATIONS = 40

export const GOAL_CONTINUE_NUDGE =
  '继续，如果征求用户意见请按照最佳选项继续，最佳选项可以参考项目规范，停止轮询用户'

export function goalWorkingObjective(goal: Goal): string {
  const clarified = goal.clarifiedObjective?.trim()
  return clarified || goal.objective
}

/**
 * The item the model must close before moving on.
 *
 * Delegated to the plan module's leaf-aware rule: pursuit used to filter
 * `mustComplete` alone, so a group could be named as the current item while the
 * plan module (and its tools) refused to advance it.
 */
export function currentMustTodo(plan: Plan): PlanTodo | null {
  return nextMustTodo(plan.todos)
}

/**
 * "Nothing left to do" — vacuously true for a plan with no must items, unlike
 * the plan module's `allMustDone`, which answers "did this plan complete?". A
 * plan with nothing to do must not keep the run alive.
 */
export function mustCompleteAllDone(todos: PlanTodo[]): boolean {
  const must = mustTodos(todos)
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

/**
 * The turn that runs right after the user confirms a clarified goal (web's
 * `buildGoalPursueAfterConfirmPrompt`). The confirmation happens in a UI click,
 * not a chat turn, so without this the goal becomes `active` and nothing ever
 * asks the model to start.
 */
export function buildGoalPursueAfterConfirmPrompt(goal: Goal): string {
  return [
    '用户已同意澄清后的目标，开始推进并尽量在本会话内完成。',
    '',
    '<untrusted_objective>',
    goalWorkingObjective(goal),
    '</untrusted_objective>',
    '',
    '未完成前不要调用 cmd::goal::update complete。完成后做简短审计再标记 complete。',
  ].join('\n')
}

/** The clarify turn, for a goal resumed while it is still being clarified. */
export function buildGoalClarifyPrompt(objective: string): string {
  return [
    '# /goal — 澄清目标（必须先完成）',
    '',
    `用户原始目标：${objective}`,
    '',
    '当前处于澄清阶段。在用户同意澄清稿之前：禁止开始实现、禁止 cmd::goal::update complete。',
    '1. 必须先调用 cmd::subagent，让子 agent 把目标澄清为可验收口径（范围、成功标准、歧义）。',
    '2. 子 agent 可用 misc::ask_human 询问用户。',
    '3. 拿到澄清稿后调用 cmd::goal::update，status 为 awaiting_confirm，并传入 clarifiedObjective。',
    '4. 然后结束本轮，等待用户在界面点「同意并开始」或 /goal resume。',
  ].join('\n')
}

export function buildPlanContinuationPrompt(plan: Plan): string {
  const current = currentMustTodo(plan)
  const must = mustTodos(plan.todos)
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
      SPEC_TOOL_BY_SCAFFOLD[current.scaffoldStep]
        ? `This todo is a spec step: call ${SPEC_TOOL_BY_SCAFFOLD[current.scaffoldStep]} — its method book (${stageSkillId(current)}) is attached to the tool result automatically.`
        : `If you have not read this stage's book in this session, do it first: skill::read with id "${stageSkillId(current)}".`,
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
  | { kind: 'stop' }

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
    // No ceiling on the goal loop: every completed audit/continue cycle means
    // the model is still working towards the objective, and a long-running goal
    // must not be paused just because it took many rounds. Only `complete`,
    // `paused`, `clear` or the user's interrupt end it.
    //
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
