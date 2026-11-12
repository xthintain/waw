// Goal 工具：get_goal / update_goal（对齐 Codex goal.rs 契约）。
import type { CallToolResult, SessionGoal, ToolDefinition } from '@desktop/shared-types'
import type { ConversationMemory } from '@desktop/session/conversation-memory'
import { SessionGoalService } from '@desktop/goals/session-goal.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('goal-tools', 'tool', 'basic')

function goalJson(goal: SessionGoal | null, extra?: Record<string, unknown>): CallToolResult {
  const remaining =
    goal?.tokenBudget != null ? Math.max(0, goal.tokenBudget - goal.tokensUsed) : undefined
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ goal, remainingTokens: remaining, ...extra }, null, 2),
      },
    ],
  }
}

export const getGoalTool: ToolDefinition = {
  name: 'cmd::goal::get',
  description: 'Return the active thread goal for this session, if any.',
  inputSchema: { type: 'object', properties: {} },
  usage: '返回当前会话活跃的 thread goal（若有）。',
  source: 'builtin',
}

export const updateGoalTool: ToolDefinition = {
  name: 'cmd::goal::update',
  description:
    'Update the thread goal: awaiting_confirm with a clarified objective, or complete after an audit. Cannot pause or clear.',
  inputSchema: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['awaiting_confirm', 'complete'],
        description: 'awaiting_confirm after clarify; complete after a real completion audit.',
      },
      clarifiedObjective: {
        type: 'string',
        description: 'Required when status is awaiting_confirm.',
      },
    },
    required: ['status'],
  },
  usage:
    '澄清后标 awaiting_confirm（含 clarifiedObjective）；审计通过后标 complete。不可 pause/clear。',
  source: 'builtin',
}

export function registerGoalTools(registry: ToolRegistry, memory: ConversationMemory): void {
  const goals = new SessionGoalService(memory)

  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: 'builtin',
      },
      handler,
    )

  wrap(getGoalTool, async (_args, ctx) => {
    const requestId = ctx.requestId
    log.info({ requestId, event: 'goal.get.start' }, 'cmd::goal::get start')
    const t0 = Date.now()
    if (!ctx.sessionId || !ctx.userId) {
      return { content: [{ type: 'text', text: 'session context required' }], isError: true }
    }
    const r = goalJson(goals.get(ctx.sessionId, ctx.userId))
    log.info({ requestId, event: 'goal.get.done', ms: Date.now() - t0 }, 'cmd::goal::get done')
    return r
  })

  wrap(updateGoalTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'goal.update.start', status: args.status ?? undefined },
      'cmd::goal::update start',
    )
    const t0 = Date.now()
    if (!ctx.sessionId || !ctx.userId) {
      return { content: [{ type: 'text', text: 'session context required' }], isError: true }
    }
    const status = String(args.status ?? '')
    if (status === 'awaiting_confirm') {
      const clarified = String(args.clarifiedObjective ?? args.objective ?? '').trim()
      if (!clarified) {
        return {
          content: [{ type: 'text', text: 'awaiting_confirm requires clarifiedObjective' }],
          isError: true,
        }
      }
      const cur = goals.get(ctx.sessionId, ctx.userId)
      if (!cur || (cur.status !== 'clarifying' && cur.status !== 'active')) {
        return {
          content: [{ type: 'text', text: 'no clarifying goal to confirm' }],
          isError: true,
        }
      }
      const next = goals.markAwaitingConfirm(ctx.sessionId, ctx.userId, clarified)
      log.info(
        { requestId, event: 'goal.update.done', ms: Date.now() - t0, status },
        'cmd::goal::update done',
      )
      return goalJson(next)
    }
    if (status !== 'complete') {
      log.warn(
        { requestId, event: 'goal.update.failed', ms: Date.now() - t0, reason: 'invalid status' },
        'cmd::goal::update invalid status',
      )
      return {
        content: [
          {
            type: 'text',
            text: 'update_goal supports awaiting_confirm or complete; pause/resume/clear are user-controlled.',
          },
        ],
        isError: true,
      }
    }
    const cur = goals.get(ctx.sessionId, ctx.userId)
    if (!cur || cur.status !== 'active') {
      log.warn(
        { requestId, event: 'goal.update.failed', ms: Date.now() - t0, reason: 'no active goal' },
        'cmd::goal::update no active goal',
      )
      return {
        content: [{ type: 'text', text: 'no active goal to complete' }],
        isError: true,
      }
    }
    const completed = goals.markComplete(ctx.sessionId, ctx.userId)
    const report =
      completed && completed.tokenBudget != null
        ? `Goal achieved. Report final budget: tokens ${completed.tokensUsed} of ${completed.tokenBudget}; time ${completed.timeUsedSeconds}s.`
        : completed && completed.timeUsedSeconds > 0
          ? `Goal achieved. Report final time: ${completed.timeUsedSeconds}s.`
          : undefined
    log.info(
      { requestId, event: 'goal.update.done', ms: Date.now() - t0 },
      'cmd::goal::update done',
    )
    return goalJson(completed, report ? { completionBudgetReport: report } : undefined)
  })
}
