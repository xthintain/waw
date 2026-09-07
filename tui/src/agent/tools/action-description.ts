// 复制自 agent-service@8cce5c34 business/tools/tool-action-description.ts（fork，剪除面无）。
// 工具调用 UI 用操作简述：LLM 在 args.description 填说明，执行前从参数剥离。
import type { ToolDefinition } from '@waw/shared-types'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('tool-action-description', 'tool', 'basic')

export const TOOL_ACTION_DESCRIPTION = 'description'

export const toolActionDescriptionProperty = {
  type: 'string' as const,
  description: '执行前必填：用简短完整的中文说明本次操作（勿半截；长度不限）',
}

/** 暴露给 LLM 的 schema：注入 description 必填项（若已存在则保留原字段）。 */
export function withActionDescription(
  schema: ToolDefinition['inputSchema'],
): ToolDefinition['inputSchema'] {
  const required = [...(schema.required ?? [])]
  if (!required.includes(TOOL_ACTION_DESCRIPTION)) {
    required.unshift(TOOL_ACTION_DESCRIPTION)
  }
  const out = {
    ...schema,
    properties: {
      ...(schema.properties ?? {}),
      [TOOL_ACTION_DESCRIPTION]: toolActionDescriptionProperty,
    },
    required,
  }
  log.debug({ event: 'tool_action_desc.inject' }, 'action description injected into schema')
  return out
}

/** 执行工具前剥离 UI 简述，避免传入内置 handler。 */
export function stripActionDescription(args: Record<string, unknown>): Record<string, unknown> {
  const { [TOOL_ACTION_DESCRIPTION]: _omit, ...rest } = args
  return rest
}
