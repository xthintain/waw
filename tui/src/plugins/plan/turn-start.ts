/**
 * What the model sees about its plan before every turn.
 *
 * Two jobs, both about state the model cannot otherwise see:
 *
 * 1. A SNAPSHOT of the todo list. The plan's authoritative copy is on disk and
 *    the Plan UI is the detailed view, so after a compaction (or a resume in a
 *    new process) the model could be blind to items it still owes. One compact
 *    copy lives in the conversation and is refreshed only when the plan changes.
 *
 * 2. The END REMINDER. Closing a plan is an explicit step
 *    (`cmd::plan::update status=done`), and a model that finishes the last todo
 *    and then answers in prose leaves the plan active forever — the conversation
 *    keeps being driven by it. While every must-complete item is closed and the
 *    plan is still active, this reminder is injected every turn.
 *
 * Injected as ordinary user messages, the same way the runner injects pursuit
 * nudges: they are model context, not transcript blocks, so no chat bubble is
 * fabricated. Both messages are replaced rather than accumulated, so a long run
 * carries exactly one of each.
 */
import type { TurnStartInput } from '../../agent/pipelines.js'
import type { LlmMessage } from '../../agent/types.js'
import type { ChainStage } from '../../plugin/module-handle.js'
import { allMustDone, mustTodos } from './mutations.js'
import { readPlan, type Plan } from './store.js'

export const PLAN_SNAPSHOT_TAG = '[系统·计划快照]'
export const PLAN_END_REMINDER_TAG = '[系统·计划结束提醒]'

/** A plan can be long; the snapshot is context, not the full UI list. */
const MAX_SNAPSHOT_TODOS = 30

export interface PlanTurnStart {
  stage: ChainStage<TurnStartInput, TurnStartInput | Promise<TurnStartInput>>
}

function textOf(message: LlmMessage): string {
  if (!('content' in message) || message.content === undefined) return ''
  const content = message.content
  if (typeof content === 'string') return content
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('')
}

function progress(plan: Plan): { done: number; total: number } {
  const must = mustTodos(plan.todos)
  return {
    done: must.filter((todo) => todo.status === 'completed' || todo.status === 'skipped').length,
    total: must.length,
  }
}

function snapshotText(plan: Plan, fingerprint: string): string {
  const { done, total } = progress(plan)
  const shown = plan.todos.slice(0, MAX_SNAPSHOT_TODOS)
  const lines = [
    `${PLAN_SNAPSHOT_TAG} ${plan.title}`,
    `快照: ${fingerprint}`,
    `进度: ${done}/${total} must todo 已完成 · 状态 ${plan.status}`,
    'TODO:',
    ...shown.map(
      (todo) => `- ${todo.id} [${todo.status}]${todo.mustComplete ? '' : '（可选）'} ${todo.title}`,
    ),
  ]
  if (plan.todos.length > shown.length) {
    lines.push(`- …（另有 ${plan.todos.length - shown.length} 项，以 Plan UI 为准）`)
  }
  lines.push('（本快照随对话保存；计划变化时会重新注入。）')
  return lines.join('\n')
}

function endReminder(plan: Plan): string {
  const { done, total } = progress(plan)
  return [
    `${PLAN_END_REMINDER_TAG} 计划的 must todo 已全部完成（${done}/${total}），但计划状态仍是 active。`,
    '若工作确实结束并已验收，立即调用 cmd::plan::update status="done" 结束计划；若发现遗漏，用 cmd::plan::update_todo 把对应项改回 pending/in_progress 并继续。',
    '不要在正文里宣称完成而不更新计划。',
  ].join('\n')
}

export function createPlanTurnStart(
  workspaceRoot: string,
  isEnabled: () => boolean = () => true,
): PlanTurnStart {
  return {
    stage: async (input, next) => {
      if (!isEnabled()) return next(input)
      const plan = await readPlan(workspaceRoot, input.sessionId)
      if (!plan || plan.status !== 'active') return next(input)

      const must = mustTodos(plan.todos)
      const closed = must.length > 0 && allMustDone(plan.todos)
      const fingerprint = `${plan.id}@${plan.updatedAt}`
      const hasCurrentSnapshot = input.messages.some((message) => {
        const text = textOf(message)
        return text.startsWith(PLAN_SNAPSHOT_TAG) && text.includes(`快照: ${fingerprint}`)
      })
      // Nothing changed and nothing is owed: leave the turn exactly as it was.
      if (hasCurrentSnapshot && !closed) return next(input)

      // Rebuild the injection block instead of appending: one snapshot, one
      // reminder, and the reminder (the urgent one) last.
      const messages = input.messages.filter((message) => {
        const text = textOf(message)
        return !text.startsWith(PLAN_SNAPSHOT_TAG) && !text.startsWith(PLAN_END_REMINDER_TAG)
      })
      messages.push({ role: 'user', content: snapshotText(plan, fingerprint) })
      if (closed) messages.push({ role: 'user', content: endReminder(plan) })
      return next({ ...input, messages })
    },
  }
}
