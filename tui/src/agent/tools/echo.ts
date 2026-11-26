// agent/tools/echo.ts — misc::echo, the no-side-effect round trip.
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
  usage:
    '怀疑工具链路本身有问题（参数没送达、结果没回传）时做一次无副作用往返；不要拿它代替真实读写或计算。',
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
