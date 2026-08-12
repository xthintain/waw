// 工具调用 UI 用操作简述：LLM 在 args.description 填 ≤6 个汉字，执行前从参数剥离。
import type { ToolDefinition } from '@waw/shared-types'

export const TOOL_ACTION_DESCRIPTION = 'description'

export const toolActionDescriptionProperty = {
  type: 'string' as const,
  description: '执行前必填：用不超过6个汉字简短说明本次操作',
  maxLength: 6,
}

/** 暴露给 LLM 的 schema：注入 description 必填项（若已存在则保留原字段）。 */
export function withActionDescription(
  schema: ToolDefinition['inputSchema'],
): ToolDefinition['inputSchema'] {
  const required = [...(schema.required ?? [])]
  if (!required.includes(TOOL_ACTION_DESCRIPTION)) {
    required.unshift(TOOL_ACTION_DESCRIPTION)
  }
  return {
    ...schema,
    properties: {
      ...(schema.properties ?? {}),
      [TOOL_ACTION_DESCRIPTION]: toolActionDescriptionProperty,
    },
    required,
  }
}

/** 执行工具前剥离 UI 简述，避免传入 MCP / 内置 handler。 */
export function stripActionDescription(args: Record<string, unknown>): Record<string, unknown> {
  const { [TOOL_ACTION_DESCRIPTION]: _omit, ...rest } = args
  return rest
}
