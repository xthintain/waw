// Goal 工具：get_goal / update_goal（对齐 Codex goal.rs 契约）。
import type { CallToolResult, SessionGoal, ToolDefinition } from '@waw/shared-types'
import type { ConversationMemory } from '../conversation-memory'
import { SessionGoalService } from '../goals/session-goal.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'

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
    'Mark the existing active thread goal complete after a completion audit. Cannot pause or clear goals.',
  inputSchema: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['complete'],
        description: 'Only "complete" is supported.',
      },
    },
    required: ['status'],
  },
  usage: '完成度审计通过后标记活跃 thread goal 为 complete。不可 pause/clear。',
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
    if (!ctx.sessionId || !ctx.userId) {
      return { content: [{ type: 'text', text: 'session context required' }], isError: true }
    }
    return goalJson(goals.get(ctx.sessionId, ctx.userId))
  })

  wrap(updateGoalTool, async (args, ctx) => {
    if (!ctx.sessionId || !ctx.userId) {
      return { content: [{ type: 'text', text: 'session context required' }], isError: true }
    }
    const status = String(args.status ?? '')
    if (status !== 'complete') {
      return {
        content: [
          {
            type: 'text',
            text: 'update_goal can only mark the existing goal complete; pause/resume/clear are user-controlled.',
          },
        ],
        isError: true,
      }
    }
    const cur = goals.get(ctx.sessionId, ctx.userId)
    if (!cur || cur.status !== 'active') {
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
    return goalJson(completed, report ? { completionBudgetReport: report } : undefined)
  })
}
