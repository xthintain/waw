// 工作流工具族的公共件：返回包装、注册包装与依赖/日志。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from '../surface/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '../surface/builtin-ids'
import { layerLogger } from '../../../shared/logger'
import type { SessionStore } from '../../session-store'
import type { WorkflowRunnerPort, WorkflowTemplatePort } from '../ports'

export const log = layerLogger('workflow-tools', 'tool', 'basic')

export interface WorkflowToolDeps {
  runner: WorkflowRunnerPort
  templates: WorkflowTemplatePort
  sessions: SessionStore
}

export function ok(data: unknown): CallToolResult {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
  }
}

export function fail(msg: string): CallToolResult {
  return { content: [{ type: 'text', text: msg }], isError: true }
}

export function wrap(def: ToolDefinition, handler: ToolHandler, registry: ToolRegistry): void {
  registry.register(
    {
      ...def,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    handler,
  )
}
