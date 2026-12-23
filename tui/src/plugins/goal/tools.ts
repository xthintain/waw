/**
 * The session's thread goal: what the run is for, and where it stands.
 *
 * Split from plan mode because they are two switches: a program can want goals
 * (the `/goal` loop) without plan mode, and the web runtime has the same pair.
 */
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import { PLAN_OBJECTIVE_MAX } from '@waw/plan-core'
import { sessionKey } from '../session-file.js'
import { readGoal, withGoalLock, writeGoal, type Goal } from './store.js'

export const GOAL_TOOL_NAMES: readonly string[] = [
  'cmd::goal::get',
  'cmd::goal::update',
  'cmd::goal::control',
]

/** The goal changed on disk. The plugin turns this into `goal_updated`. */
export type GoalChange = (goal: Goal | null, sessionId?: string) => void

export function goalTools(
  workspaceRoot: string,
  onChange?: GoalChange,
): Array<[ToolDefinition, ToolHandler]> {
  const readLocked = (id?: string) => readGoal(workspaceRoot, id, { locked: true })
  const write = (goal: Goal, id?: string) => writeGoal(workspaceRoot, goal, id)
  const changed = (goal: Goal, ctx: { sessionId?: string }): void => onChange?.(goal, ctx.sessionId)

  return [
    [
      {
        name: 'cmd::goal::get',
        description: 'Return the active thread goal for this session, if any.',
        inputSchema: { type: 'object', properties: {} },
        usage: '返回当前会话活跃的 thread goal（若有）。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) =>
        withGoalLock(workspaceRoot, ctx.sessionId, async () => {
          const stored = await readLocked(ctx.sessionId)
          const goal = stored && stored.status !== 'cleared' ? stored : null
          const remainingTokens =
            goal?.tokenBudget != null
              ? Math.max(0, goal.tokenBudget - (goal.tokensUsed ?? 0))
              : undefined
          return jsonResult({ goal, remainingTokens })
        }),
    ],
    [
      {
        name: 'cmd::goal::update',
        description:
          'Update the thread goal: awaiting_confirm with a clarified objective, or complete after an audit. Cannot pause or clear.',
        inputSchema: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['awaiting_confirm', 'complete'],
              description:
                'awaiting_confirm after clarify; complete after a real completion audit.',
            },
            clarifiedObjective: {
              type: 'string',
              description: 'Required when status is awaiting_confirm.',
            },
            // Desktop extension: desktop has no separate goal-creation path, so a
            // caller may seed the objective on first update. Web has no such field.
            objective: {
              type: 'string',
              description: 'desktop 扩展：首次创建 goal 时的目标描述',
            },
          },
          required: ['status'],
        },
        usage:
          '澄清后标 awaiting_confirm（含 clarifiedObjective）；审计通过后标 complete。不可 pause/clear。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) =>
        withGoalLock(workspaceRoot, ctx.sessionId, async () => {
          const status = String(args.status ?? '')
          const stored = await readLocked(ctx.sessionId)
          const current = stored && stored.status !== 'cleared' ? stored : null
          const now = new Date().toISOString()
          if (status === 'awaiting_confirm') {
            const clarified = String(args.clarifiedObjective ?? args.objective ?? '').trim()
            if (!clarified) return textResult('awaiting_confirm requires clarifiedObjective', true)
            if (clarified.length > PLAN_OBJECTIVE_MAX) {
              return textResult(
                `clarifiedObjective must be at most ${PLAN_OBJECTIVE_MAX} characters`,
                true,
              )
            }
            if (!current) {
              // Desktop extension: no service creates goals here, so allow the
              // first update to seed one when an objective was supplied.
              const seeded = String(args.objective ?? '').trim()
              if (!seeded) return textResult('no clarifying goal to confirm', true)
              const next: Goal = {
                objective: seeded,
                status: 'awaiting_confirm',
                startedAt: now,
                updatedAt: now,
                tokensUsed: 0,
                timeUsedSeconds: 0,
                iterationCount: 0,
                clarifiedObjective: clarified,
              }
              await write(next, sessionKey(ctx.sessionId))
              changed(next, ctx)
              return jsonResult({ goal: next })
            }
            if (current.status !== 'clarifying' && current.status !== 'active') {
              return textResult('no clarifying goal to confirm', true)
            }
            const next: Goal = {
              ...current,
              status: 'awaiting_confirm',
              clarifiedObjective: clarified,
            }
            await write(next, ctx.sessionId)
            changed(next, ctx)
            return jsonResult({ goal: next })
          }
          if (status !== 'complete') {
            return textResult(`invalid status: ${status} (use awaiting_confirm|complete)`, true)
          }
          if (!current || current.status !== 'active') {
            return textResult('no active goal to complete', true)
          }
          const next: Goal = { ...current, status: 'complete' }
          await write(next, ctx.sessionId)
          changed(next, ctx)
          return jsonResult({ goal: next })
        }),
    ],
    [
      {
        name: 'cmd::goal::control',
        description:
          'User-initiated goal control: pause (stop auto-continuation), resume/activate (enter or re-enter the pursuit loop), clear (remove the goal).',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['pause', 'resume', 'activate', 'clear'],
            },
          },
          required: ['action'],
        },
        usage: '用户侧目标控制：pause 暂停续跑 / resume|activate 进入或恢复续跑 / clear 清除目标。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) =>
        withGoalLock(workspaceRoot, ctx.sessionId, async () => {
          const action = String(args.action ?? '')
          const stored = await readLocked(ctx.sessionId)
          const current = stored && stored.status !== 'cleared' ? stored : null
          if (action === 'clear') {
            if (!current) return jsonResult({ goal: null })
            const cleared: Goal = { ...current, status: 'cleared' }
            await write(cleared, ctx.sessionId)
            changed(cleared, ctx)
            return jsonResult({ goal: null, cleared: true })
          }
          if (action === 'pause') {
            if (!current || current.status === 'paused' || current.status === 'complete') {
              return textResult('no running goal to pause', true)
            }
            const paused: Goal = { ...current, status: 'paused', pauseReason: 'user' }
            await write(paused, ctx.sessionId)
            changed(paused, ctx)
            return jsonResult({ goal: paused })
          }
          // resume | activate
          if (action !== 'resume' && action !== 'activate') {
            return textResult(`invalid action: ${action} (use pause|resume|activate|clear)`, true)
          }
          if (!current) {
            if (action === 'resume') return textResult('no goal to resume', true)
            return textResult('activate requires an existing goal (clarify first)', true)
          }
          if (current.status === 'complete' || current.status === 'cleared') {
            return textResult('goal already complete', true)
          }
          const resumed: Goal = {
            ...current,
            status: 'active',
            pursuitPhase: current.pursuitPhase ?? 'audit',
          }
          delete resumed.pauseReason
          await write(resumed, ctx.sessionId)
          changed(resumed, ctx)
          return jsonResult({ goal: resumed })
        }),
    ],
  ]
}
