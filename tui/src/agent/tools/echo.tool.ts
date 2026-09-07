// 复制自 agent-service@8cce5c34 business/tools/echo.tool.ts（fork，剪除面无）。
// echo 工具：原样返回输入文本。最小验证工具，确认注册→执行→结果链路通畅
//（stub-llm 无 key 演示模式据此走完整工具循环）。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('echo', 'tool', 'basic')

export const echoTool: ToolDefinition = {
  name: 'misc::echo',
  description: '原样返回输入文本，用于验证工具链路是否通畅',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', description: '要原样返回的文本' } },
    required: ['text'],
  },
  usage: '原样返回输入文本，用于验证工具链路是否通畅。',
  source: 'builtin',
}

export const echoHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  const text = String(args.text ?? '')
  log.info({ requestId: ctx.requestId, event: 'echo.start', len: text.length }, 'misc::echo start')
  return { content: [{ type: 'text', text }] }
}

export function registerEchoTool(registry: ToolRegistry): void {
  registry.register(
    {
      ...echoTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    echoHandler,
  )
}
