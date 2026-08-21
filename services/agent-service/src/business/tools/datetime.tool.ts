// current_time 工具：返回当前 UTC 时间（ISO 8601）。agent 常用工具，无外部依赖。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler } from './tool-registry'

export const datetimeTool: ToolDefinition = {
  name: 'misc::now',
  description: '返回当前 UTC 时间，ISO 8601 格式',
  inputSchema: { type: 'object', properties: {} },
  usage: '返回当前 UTC 时间（ISO 8601）。',
  source: 'builtin',
}

export const datetimeHandler: ToolHandler = async (): Promise<CallToolResult> => {
  return { content: [{ type: 'text', text: new Date().toISOString() }] }
}
