import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'

import { getNodeDefinition, listNodeDefinitions } from '@desktop/workflow/nodes/catalog'
import { toObjectInfoEntry } from '@desktop/workflow/nodes/comfy-schema'
import { fail, log, ok, wrap, type WorkflowToolDeps } from './shared'

export function registerNodeTools(registry: ToolRegistry, _deps: WorkflowToolDeps): void {
  wrap(
    {
      name: 'workflow::list_nodes',
      usage:
        '列出工作流可用节点类型（ComfyUI 风格 class_type/输入输出类型/分类）。创建图之前先调用。',
      description:
        '列出工作流可用节点类型（ComfyUI 风格 class_type / 输入输出类型 / 分类）。创建图之前先调用以了解可连线类型。',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '可选：按 category 过滤，如 input/agent/text' },
          q: { type: 'string', description: '可选：关键词搜索 display_name / aliases' },
        },
      },
    },
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.list_nodes.start',
          category: args.category ?? undefined,
          q: args.q ?? undefined,
        },
        'workflow::list_nodes start',
      )
      const t0 = Date.now()
      let list = listNodeDefinitions()
      const cat = typeof args.category === 'string' ? args.category.trim() : ''
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : ''
      if (cat) list = list.filter((d) => d.category === cat)
      if (q) {
        list = list.filter(
          (d) =>
            d.class_type.toLowerCase().includes(q) ||
            d.display_name.toLowerCase().includes(q) ||
            d.description.toLowerCase().includes(q) ||
            (d.search_aliases ?? []).some((a) => a.toLowerCase().includes(q)),
        )
      }
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.list_nodes.done',
          ms: Date.now() - t0,
          count: list.length,
        },
        'workflow::list_nodes done',
      )
      return ok(
        list.map((d) => ({
          class_type: d.class_type,
          display_name: d.display_name,
          category: d.category,
          description: d.description,
          return_types: d.return_types,
          inputs: Object.keys({
            ...(d.input_types.required ?? {}),
            ...(d.input_types.optional ?? {}),
          }),
        })),
      )
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::get_node_info',
      usage: '获取单个节点的完整 INPUT_TYPES/RETURN_TYPES。',
      description: '获取单个节点的完整 INPUT_TYPES / RETURN_TYPES（对齐 ComfyUI object_info）。',
      inputSchema: {
        type: 'object',
        properties: {
          class_type: { type: 'string', description: '节点 class_type，如 Agent、TextCombine' },
        },
        required: ['class_type'],
      },
    },
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.get_node_info.start',
          class_type: args.class_type ?? undefined,
        },
        'workflow::get_node_info start',
      )
      const t0 = Date.now()
      const ct = String(args.class_type ?? '').trim()
      const def = getNodeDefinition(ct)
      if (!def) {
        log.warn(
          {
            requestId: ctx.requestId,
            event: 'workflow.get_node_info.failed',
            class_type: ct,
            ms: Date.now() - t0,
          },
          'workflow::get_node_info unknown class_type',
        )
        return fail(`unknown class_type: ${ct}`)
      }
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.get_node_info.done',
          class_type: ct,
          ms: Date.now() - t0,
        },
        'workflow::get_node_info done',
      )
      return ok(toObjectInfoEntry(def))
    },
    registry,
  )
}
