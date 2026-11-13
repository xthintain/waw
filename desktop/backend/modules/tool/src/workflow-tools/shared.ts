// 工作流工具族的公共件：返回包装、注册包装与依赖/日志。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'
import type { WorkflowRunnerService } from '@desktop/workflow/runner/workflow-runner.service'
import type { WorkflowTemplateService } from '@desktop/workflow/templates/workflow-template.service'
import type { SessionStore } from '@desktop/session/session-store'

export const log = layerLogger('workflow-tools', 'tool', 'basic')

export interface WorkflowToolDeps {
  runner: WorkflowRunnerService
  templates: WorkflowTemplateService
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
