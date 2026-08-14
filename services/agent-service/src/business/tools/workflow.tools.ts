// 工作流内置工具：让模型按 ComfyUI 节点目录直接建图 / 存模板 / 跑 Run。
import type { CallToolResult, ToolDefinition, WorkflowPrompt } from '@waw/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { listNodeDefinitions, getNodeDefinition } from '../../workflow/nodes/catalog'
import { toObjectInfoEntry } from '../../workflow/nodes/comfy-schema'
import { validateWorkflowPrompt } from '../../workflow/graph/validate'
import { applyFills, extractFillSlots } from '../../workflow/graph/fill-slots'
import type { WorkflowRunnerService } from '../../workflow/runner/workflow-runner.service'
import type { WorkflowTemplateService } from '../../workflow/templates/workflow-template.service'
import type { SessionStore } from '../session-store'

export interface WorkflowToolDeps {
  runner: WorkflowRunnerService
  templates: WorkflowTemplateService
  sessions: SessionStore
}

function ok(data: unknown): CallToolResult {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
  }
}

function fail(msg: string): CallToolResult {
  return { content: [{ type: 'text', text: msg }], isError: true }
}

function wrap(def: ToolDefinition, handler: ToolHandler, registry: ToolRegistry): void {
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

export function registerWorkflowTools(registry: ToolRegistry, deps: WorkflowToolDeps): void {
  wrap(
    {
      name: 'workflow_list_nodes',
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
    async (args) => {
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
      name: 'workflow_get_node_info',
      description: '获取单个节点的完整 INPUT_TYPES / RETURN_TYPES（对齐 ComfyUI object_info）。',
      inputSchema: {
        type: 'object',
        properties: {
          class_type: { type: 'string', description: '节点 class_type，如 Agent、TextCombine' },
        },
        required: ['class_type'],
      },
    },
    async (args) => {
      const ct = String(args.class_type ?? '').trim()
      const def = getNodeDefinition(ct)
      if (!def) return fail(`unknown class_type: ${ct}`)
      return ok(toObjectInfoEntry(def))
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_validate',
      description:
        '校验 ComfyUI API format 的 prompt 图（拓扑、必填输入、槽位类型兼容）。提交 run / 存模板前应调用。',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'object', description: 'nodeId → { class_type, inputs }' },
        },
        required: ['prompt'],
      },
    },
    async (args) => ok(validateWorkflowPrompt(args.prompt)),
    registry,
  )

  wrap(
    {
      name: 'workflow_save_template',
      description: '将合法 prompt 图保存为用户工作流模板（出现在「工作流」页）。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          prompt: { type: 'object' },
        },
        required: ['name', 'prompt'],
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      if (!userId) return fail('workflow_save_template requires userId in tool context')
      try {
        const t = await deps.templates.create(userId, {
          name: String(args.name ?? ''),
          description: typeof args.description === 'string' ? args.description : '',
          prompt: args.prompt as WorkflowPrompt,
        })
        return ok(t)
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_list_templates',
      description:
        '列出当前用户已保存的工作流模板（id / 名称 / 说明 / 更新时间）。修改模板前先调用以确认 templateId。',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '可选：按名称或说明关键词过滤' },
        },
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      if (!userId) return fail('workflow_list_templates requires userId in tool context')
      const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : ''
      let list = await deps.templates.list(userId)
      if (q) {
        list = list.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            (t.description ?? '').toLowerCase().includes(q) ||
            t.id.toLowerCase().includes(q),
        )
      }
      return ok(
        list.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          updatedAt: t.updatedAt,
          nodeCount: Object.keys(t.prompt ?? {}).length,
        })),
      )
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_get_template',
      description: '读取单个工作流模板的完整内容（含 prompt 图），用于在原模板上修改。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '模板 id（来自 workflow_list_templates）' },
        },
        required: ['templateId'],
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      if (!userId) return fail('workflow_get_template requires userId in tool context')
      const id = String(args.templateId ?? '').trim()
      if (!id) return fail('templateId is required')
      const t = await deps.templates.get(userId, id)
      if (!t) return fail(`template not found: ${id}`)
      return ok(t)
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_update_template',
      description:
        '直接修改已有工作流模板（名称 / 说明 / prompt 图）。改图前建议先 workflow_get_template，再 workflow_validate，最后调用本工具写回。属于内置工具。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '要修改的模板 id' },
          name: { type: 'string', description: '可选：新名称' },
          description: { type: 'string', description: '可选：新说明' },
          prompt: { type: 'object', description: '可选：完整替换的 ComfyUI API prompt 图' },
        },
        required: ['templateId'],
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      if (!userId) return fail('workflow_update_template requires userId in tool context')
      const id = String(args.templateId ?? '').trim()
      if (!id) return fail('templateId is required')
      if (args.name === undefined && args.description === undefined && args.prompt === undefined) {
        return fail('至少提供 name / description / prompt 之一')
      }
      try {
        const updated = await deps.templates.update(userId, id, {
          name: typeof args.name === 'string' ? args.name : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
          prompt: args.prompt !== undefined ? (args.prompt as WorkflowPrompt) : undefined,
        })
        if (!updated) return fail(`template not found: ${id}`)
        return ok(updated)
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_run',
      description:
        '提交工作流 Run：图为 ComfyUI API prompt；Agent 节点对话写入绑定会话。sessionId 可省略，默认绑定当前对话会话。返回 run 摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '可选。省略时自动使用当前对话 sessionId',
          },
          prompt: { type: 'object' },
          memoryMb: { type: 'number' },
          timeoutSec: { type: 'number' },
        },
        required: ['prompt'],
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      if (!userId) return fail('workflow_run requires userId in tool context')
      const sessionId = String(args.sessionId ?? '').trim() || String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return fail('workflow_run: no sessionId in args and no current session in tool context')
      }
      try {
        const summary = await deps.runner.createRun(userId, {
          sessionId,
          prompt: args.prompt as WorkflowPrompt,
          resources: {
            memoryMb: typeof args.memoryMb === 'number' ? args.memoryMb : undefined,
            timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : undefined,
          },
        })
        return ok(summary)
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_fill_run',
      description:
        '【模板填参专用】当前会话已从工作流页绑定模板时使用：只填写可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。不要传完整 prompt，不要调用 workflow_run / workflow_validate。',
      inputSchema: {
        type: 'object',
        properties: {
          fills: {
            type: 'object',
            description: '槽位键 → 值。键格式 nodeId.field，例如 "1.text"',
            additionalProperties: true,
          },
          note: { type: 'string', description: '可选：填参说明（不写入图）' },
        },
        required: ['fills'],
      },
    },
    async (args, ctx) => {
      const userId = ctx.userId
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!userId) return fail('workflow_fill_run requires userId in tool context')
      if (!sessionId) return fail('workflow_fill_run requires sessionId in tool context')

      const session = await deps.sessions.get(userId, sessionId)
      const templateId = session?.boundWorkflowTemplateId?.trim()
      if (!templateId) {
        return fail(
          'workflow_fill_run: 当前会话未绑定工作流模板。请到「工作流」页对模板点击「运行」。',
        )
      }
      const template = await deps.templates.get(userId, templateId)
      if (!template) return fail(`workflow_fill_run: 绑定的模板不存在: ${templateId}`)

      const fillsRaw = args.fills
      if (!fillsRaw || typeof fillsRaw !== 'object' || Array.isArray(fillsRaw)) {
        return fail('workflow_fill_run: fills 必须是对象')
      }
      const fills = fillsRaw as Record<string, unknown>
      const prompt = applyFills(template.prompt, fills)
      const slots = extractFillSlots(template.prompt)
      try {
        const summary = await deps.runner.createRun(userId, {
          sessionId,
          prompt,
          resources: template.resources,
        })
        return ok({
          ...summary,
          templateId: template.id,
          templateName: template.name,
          appliedFills: fills,
          availableSlots: slots.map((s) => s.key),
        })
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow_build_link',
      description:
        '构造一条 ComfyUI 风格边引用 [srcNodeId, outputSlot]。用于组装 prompt.inputs 字段。',
      inputSchema: {
        type: 'object',
        properties: {
          src_node_id: { type: 'string' },
          slot: { type: 'number', description: '源节点输出槽位，从 0 起' },
        },
        required: ['src_node_id', 'slot'],
      },
    },
    async (args) => {
      const src = String(args.src_node_id ?? '').trim()
      const slot = Number(args.slot)
      if (!src || !Number.isInteger(slot) || slot < 0) return fail('invalid src_node_id or slot')
      return ok({ link: [src, slot], hint: '将 link 写入目标节点 inputs 某字段' })
    },
    registry,
  )
}
