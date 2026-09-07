// 复制自 agent-service@8cce5c34 business/tools/human-input.tool.ts（fork，剪除面无）。
// human_input：HITL 工具定义（MCP 标准）。执行不走 ToolExecutor——
// AgentRunner 按工具名拦截，产 human_in_the_loop 事件，等 TUI hitl 回复。
// 注册到 ToolRegistry 仅是为了进入 LLM 的 tools 列表（OpenAI tool_use）。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolContext, ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('human-input', 'tool', 'basic')

export const HITL_TOOL = 'misc::ask_human'

export const humanInputTool: ToolDefinition = {
  name: HITL_TOOL,
  description:
    'Ask the human operator a question and wait for their reply (human-in-the-loop). Use when confirmation or missing information is required.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Question shown to the human' },
    },
    required: ['prompt'],
  },
  usage: '向人工操作者提问并等待回复（human-in-the-loop）。需要确认或缺失信息时使用。',
  source: 'builtin',
}

/** 兜底 handler：正常路径不会被调用（runner 先拦截）；防误调给出明确错误。 */
export const humanInputHandler: ToolHandler = async (
  _args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<CallToolResult> => {
  log.warn(
    { requestId: ctx.requestId, event: 'human_input.fallback_called' },
    'human_input fallback handler invoked (should be intercepted by runner)',
  )
  return {
    content: [
      {
        type: 'text',
        text: 'human_input must be handled via HITL channel (AgentRunner + hitl response)',
      },
    ],
    isError: true,
  }
}

export function registerHumanInputTool(registry: ToolRegistry): void {
  registry.register(
    {
      ...humanInputTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    humanInputHandler,
  )
}
