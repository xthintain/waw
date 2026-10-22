// human_input：HITL 工具定义（MCP 标准）。执行不走 ToolExecutor——
// AgentRunner 按工具名拦截，产 human_in_the_loop 事件，等前端 hitl_response。
// 注册到 ToolRegistry 仅是为了进入 LLM 的 tools 列表（OpenAI tool_use）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolContext, ToolHandler } from './tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('human-input', 'tool', 'basic')

export const humanInputTool: ToolDefinition = {
  name: 'misc::ask_human',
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
        text: 'human_input must be handled via HITL channel (AgentRunner + hitl_response)',
      },
    ],
    isError: true,
  }
}
