import type { WorkflowTemplate } from '@desktop/shared-types'
import { AGENT_SYSTEM_PROMPT } from '@desktop/agent/agent-system-prompt'
import {
  extractFillSlots,
  fillSlotsToJsonSchemaProperties,
  type WorkflowFillSlot,
} from '@desktop/workflow/graph/fill-slots'
import type { OpenAiTool } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-session-tools', 'tool', 'basic')

/** 绑定模板会话下隐藏的建图类工具 */
export const WORKFLOW_GRAPH_TOOL_NAMES = new Set([
  'workflow::list_nodes',
  'workflow::get_node_info',
  'workflow::validate',
  'workflow::save_template',
  'workflow::list_templates',
  'workflow::get_template',
  'workflow::update_template',
  'workflow::patch_template',
  'workflow::run',
  'workflow::build_link',
])

export const WORKFLOW_FILL_TOOL_NAME = 'workflow::fill_run'

export function workflowFillSystemOverlay(
  template: WorkflowTemplate,
  slots: WorkflowFillSlot[],
): string {
  const slotLines =
    slots.length === 0
      ? '- （无入口字面量槽位；直接调用 workflow::fill_run，fills 可为 {}）'
      : slots
          .map((s) => `- \`${s.key}\` (${s.classType}) 当前=${JSON.stringify(s.current)}`)
          .join('\n')

  return [
    '',
    '## 已绑定工作流模板（填参模式）',
    `模板：「${template.name}」（id=${template.id}）`,
    template.description ? `说明：${template.description}` : '',
    '- 只允许使用工具 `workflow::fill_run` 提交运行；禁止重建图，禁止调用 workflow::run / workflow::validate / workflow::list_nodes 等建图工具。',
    '- 根据用户意图填写 fills（键为 nodeId.field），然后调用 `workflow::fill_run`。',
    '- 可编辑槽位：',
    slotLines,
  ]
    .filter(Boolean)
    .join('\n')
}

export async function buildSystemPromptForSession(opts: {
  boundTemplate?: WorkflowTemplate | null
  fillSlots?: WorkflowFillSlot[]
}): Promise<string> {
  if (!opts.boundTemplate) return AGENT_SYSTEM_PROMPT
  const slots = opts.fillSlots ?? (await extractFillSlots(opts.boundTemplate.prompt))
  log.debug({
    event: 'workflow_session.build_overlay',
    templateId: opts.boundTemplate.id,
    slotCount: slots.length,
  })
  return AGENT_SYSTEM_PROMPT + workflowFillSystemOverlay(opts.boundTemplate, slots)
}

/** 按会话绑定态裁剪 / 收紧工具面。 */
export function filterToolsForSession(
  tools: OpenAiTool[],
  opts: { bound: boolean; fillSlots?: WorkflowFillSlot[]; templateName?: string },
): OpenAiTool[] {
  if (!opts.bound) {
    return tools.filter((t) => t.function.name !== WORKFLOW_FILL_TOOL_NAME)
  }

  const slots = opts.fillSlots ?? []
  const slotProps = fillSlotsToJsonSchemaProperties(slots)
  const slotHint = slots.length > 0 ? slots.map((s) => s.key).join(', ') : '（无槽位，fills 传 {}）'

  return tools
    .filter((t) => !WORKFLOW_GRAPH_TOOL_NAMES.has(t.function.name))
    .map((t) => {
      if (t.function.name !== WORKFLOW_FILL_TOOL_NAME) return t
      return {
        ...t,
        function: {
          ...t.function,
          description: [
            `【模板填参】已绑定「${opts.templateName ?? '工作流'}」。`,
            `只填 fills 后提交。可用键：${slotHint}。不要传 prompt 图。`,
          ].join(' '),
          parameters: {
            type: 'object',
            properties: {
              fills: {
                type: 'object',
                description: '槽位键 → 值',
                properties: slotProps,
                additionalProperties: true,
              },
              note: { type: 'string', description: '可选说明' },
            },
            required: ['fills'],
          },
        },
      }
    })
}
