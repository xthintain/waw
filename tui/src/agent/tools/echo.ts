// agent/tools/echo.ts — misc::echo, the stub/demo loop tool.
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ECHO_TOOL = 'misc::echo'

export const echoDefinition: ToolDefinition = {
  name: ECHO_TOOL,
  description: '返回给定文本（stub 演示工具循环用；真实模型下无实际作用）。',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  source: 'builtin',
  category: 'misc',
}

export const echoHandler: ToolHandler = async (args) => {
  const text = typeof args.text === 'string' ? args.text : ''
  return { content: [{ type: 'text', text: `echo: ${text}` }] }
}

export function registerEchoTool(registry: ToolRegistry): void {
  registry.register(echoDefinition, echoHandler)
}
