import type { ToolRegistry } from '../../tool-registry.js'
import { unsupported } from '../_result.js'

const WORKFLOW_TOOLS = [
  'workflow::list_nodes',
  'workflow::get_node_info',
  'workflow::validate',
  'workflow::save_template',
  'workflow::list_templates',
  'workflow::get_template',
  'workflow::update_template',
  'workflow::patch_template',
  'workflow::run',
  'workflow::fill_run',
  'workflow::build_link',
] as const

export function registerDesktopWorkflowTools(registry: ToolRegistry): void {
  for (const name of WORKFLOW_TOOLS) {
    registry.upsert(
      {
        name,
        description: `${name}（desktop：无 Nest WorkflowRunner，返回未启用）。`,
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        category: 'workflow',
      },
      async () =>
        unsupported(
          name,
          '工作流引擎未迁入 TUI desktop 模式。请在 web/agent-service 使用工作流，或后续启用本地图执行。',
        ),
    )
  }
}
