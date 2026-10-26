// agent/tools/echo.ts — misc::echo, the stub/demo loop tool.
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ECHO_TOOL = 'misc::echo'

export const echoDefinition: ToolDefinition = {
  name: ECHO_TOOL,
  description: '原样返回输入文本，用于验证工具链路是否通畅',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', description: '要原样返回的文本' } },
    required: ['text'],
  },
  usage: '原样返回输入文本，用于验证工具链路是否通畅。',
  source: 'builtin',
  category: 'misc',
}

export const echoHandler: ToolHandler = async (args) => {
  const text = String(args.text ?? '')
  return { content: [{ type: 'text', text }] }
}

export function registerEchoTool(registry: ToolRegistry): void {
  registry.register(echoDefinition, echoHandler)
}
