// echo 工具：原样返回输入文本。最小验证工具，确认 harness 注册→执行→结果链路通畅。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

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
