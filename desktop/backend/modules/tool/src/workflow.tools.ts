// 工作流内置工具：让模型按 ComfyUI 节点目录直接建图 / 存模板 / 跑 Run。
import type { CallToolResult, ToolDefinition, WorkflowPrompt } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { listNodeDefinitions, getNodeDefinition } from '@desktop/workflow/nodes/catalog'
import { toObjectInfoEntry } from '@desktop/workflow/nodes/comfy-schema'
import { validateWorkflowPrompt } from '@desktop/workflow/graph/validate'
import { applyFills, extractFillSlots } from '@desktop/workflow/graph/fill-slots'
import { applyWorkflowPatch, type PatchOp } from '@desktop/workflow/graph/patch'
import type { WorkflowRunnerService } from '@desktop/workflow/runner/workflow-runner.service'
import type { WorkflowTemplateService } from '@desktop/workflow/templates/workflow-template.service'
import type { SessionStore } from '@desktop/session/session-store'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-tools', 'tool', 'basic')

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

  wrap(
    {
      name: 'workflow::validate',
      usage:
        '校验 ComfyUI API format 的 prompt 图（拓扑/必填/槽位类型）。提交 run / 存模板前应调用；也可传 templateId 免回填整图。',
      description:
        '校验 ComfyUI API format 的 prompt 图（拓扑、必填输入、槽位类型兼容）。提交 run / 存模板前应调用。支持两种方式：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图校验，免回填整图）。既无 prompt 也无 templateId 时请先用 workflow::list_templates + workflow::get_template 取得图，或用 workflow::list_nodes 建图；禁止传空串/空对象，二次校验失败后不要重复空调用。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: {
            type: 'string',
            description:
              '可选。传模板 id 时自动读取该模板的 prompt 图进行校验，免回填整图（二选一，优先于 prompt）。',
          },
          prompt: {
            type: 'object',
            description:
              '要校验的整张 prompt 图：nodeId → { class_type, inputs } 的对象。必须是对象，不可传空串/空对象。与 templateId 二选一。',
          },
        },
      },
    },
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.validate.start',
          templateId: args.templateId ?? undefined,
        },
        'workflow::validate start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      if (!userId) return fail('workflow_validate requires userId in tool context')
      const templateId = String(args.templateId ?? '').trim()
      const raw = args.prompt

      // 二选一：传了 templateId 则自动读取模板图校验（免回填整图）
      if (templateId) {
        const t = await deps.templates.get(userId, templateId)
        if (!t) return fail(`template not found: ${templateId}`)
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.validate.done',
            ms: Date.now() - t0,
            templateId,
          },
          'workflow::validate done',
        )
        return ok(validateWorkflowPrompt(t.prompt))
      }

      const empty =
        raw == null ||
        typeof raw === 'boolean' ||
        typeof raw === 'number' ||
        (typeof raw === 'string' && !raw.trim()) ||
        (typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0) ||
        (Array.isArray(raw) && raw.length === 0)
      if (empty) {
        log.warn(
          {
            requestId: ctx.requestId,
            event: 'workflow.validate.failed',
            ms: Date.now() - t0,
            reason: 'empty',
          },
          'workflow::validate empty prompt',
        )
        return fail(
          'workflow::validate 需要传入要校验的整张 prompt 图（nodeId → {class_type, inputs} 的对象），或传 templateId 自动读取模板图；不能为空/空白。' +
            '若你是在修改某个现有工作流，请先调用 workflow::list_templates + workflow::get_template 拿到该模板的图，' +
            '再用 workflow::patch_template 增量修改，最后可用 workflow::validate 传 templateId 校验（免回填整图），' +
            '或把改后的完整图传给 workflow::validate；不要用空字符串或空对象反复调用本工具。',
        )
      }
      if (typeof raw === 'string') {
        let parsed
        try {
          parsed = JSON.parse(raw)
        } catch (e) {
          log.warn(
            {
              requestId: ctx.requestId,
              event: 'workflow.validate.failed',
              ms: Date.now() - t0,
              reason: 'parse',
            },
            'workflow::validate non-json string',
          )
          return fail(
            'workflow::validate 的 prompt 必须是对象图（nodeId → {class_type, inputs}），你传的是字符串且非 JSON：' +
              (e instanceof Error ? e.message : String(e)),
          )
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          log.info(
            { requestId: ctx.requestId, event: 'workflow.validate.done', ms: Date.now() - t0 },
            'workflow::validate done',
          )
          return ok(validateWorkflowPrompt(parsed))
        }
        log.info(
          { requestId: ctx.requestId, event: 'workflow.validate.done', ms: Date.now() - t0 },
          'workflow::validate done',
        )
        return ok({
          ok: false,
          errors: ['prompt 解析后不是对象图，请传 nodeId → { class_type, inputs } 的对象'],
        })
      }
      if (typeof raw === 'object' && !Array.isArray(raw)) {
        log.info(
          { requestId: ctx.requestId, event: 'workflow.validate.done', ms: Date.now() - t0 },
          'workflow::validate done',
        )
        return ok(validateWorkflowPrompt(raw))
      }
      log.info(
        { requestId: ctx.requestId, event: 'workflow.validate.done', ms: Date.now() - t0 },
        'workflow::validate done',
      )
      return ok({ ok: false, errors: ['prompt 类型不受支持，请传对象图'] })
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::save_template',
      usage: '将合法 prompt 图保存为用户工作流模板。',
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
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.save_template.start',
          name: args.name ?? undefined,
        },
        'workflow::save_template start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      if (!userId) return fail('workflow_save_template requires userId in tool context')
      try {
        const t = await deps.templates.create(userId, {
          name: String(args.name ?? ''),
          description: typeof args.description === 'string' ? args.description : '',
          prompt: args.prompt as WorkflowPrompt,
        })
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.save_template.done',
            ms: Date.now() - t0,
            templateId: t.id,
          },
          'workflow::save_template done',
        )
        return ok(t)
      } catch (e) {
        log.error(
          {
            requestId: ctx.requestId,
            event: 'workflow.save_template.failed',
            ms: Date.now() - t0,
            err: e instanceof Error ? e.message : String(e),
          },
          'workflow::save_template failed',
        )
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::list_templates',
      usage: '列出当前用户已保存的工作流模板。',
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
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.list_templates.start',
          q: args.q ?? undefined,
        },
        'workflow::list_templates start',
      )
      const t0 = Date.now()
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
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.list_templates.done',
          ms: Date.now() - t0,
          count: list.length,
        },
        'workflow::list_templates done',
      )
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
      name: 'workflow::get_template',
      usage: '读取单个工作流模板的完整内容，用于在原文上修改。',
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
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.get_template.start',
          templateId: args.templateId ?? undefined,
        },
        'workflow::get_template start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      if (!userId) return fail('workflow_get_template requires userId in tool context')
      const id = String(args.templateId ?? '').trim()
      if (!id) return fail('templateId is required')
      const t = await deps.templates.get(userId, id)
      if (!t) {
        log.warn(
          {
            requestId: ctx.requestId,
            event: 'workflow.get_template.failed',
            templateId: id,
            ms: Date.now() - t0,
          },
          'workflow::get_template not found',
        )
        return fail(`template not found: ${id}`)
      }
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.get_template.done',
          templateId: id,
          ms: Date.now() - t0,
        },
        'workflow::get_template done',
      )
      return ok(t)
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::update_template',
      usage: '直接修改已有工作流模板（名称/说明/prompt 图）。',
      description:
        '直接修改已有工作流模板（名称 / 说明 / prompt 图）。改图前建议先 workflow_get_template，再 workflow::validate，最后调用本工具写回。属于内置工具。',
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
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.update_template.start',
          templateId: args.templateId ?? undefined,
        },
        'workflow::update_template start',
      )
      const t0 = Date.now()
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
        if (!updated) {
          log.warn(
            {
              requestId: ctx.requestId,
              event: 'workflow.update_template.failed',
              templateId: id,
              ms: Date.now() - t0,
              reason: 'not found',
            },
            'workflow::update_template not found',
          )
          return fail(`template not found: ${id}`)
        }
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.update_template.done',
            templateId: id,
            ms: Date.now() - t0,
          },
          'workflow::update_template done',
        )
        return ok(updated)
      } catch (e) {
        log.error(
          {
            requestId: ctx.requestId,
            event: 'workflow.update_template.failed',
            templateId: id,
            ms: Date.now() - t0,
            err: e instanceof Error ? e.message : String(e),
          },
          'workflow::update_template failed',
        )
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::patch_template',
      usage:
        '【批量/增量编辑】对已有工作流模板逐点打补丁（addNode/removeNode/renameNode/setInput/setLink/removeInput/updateNode），无需重建整张图。',
      description:
        '增量批量修改工作流模板的 prompt 图：以 ops 数组表达一系列逐点操作（addNode 增节点、removeNode 删节点、renameNode 改节点 id、setInput 设字面量、setLink 连边、removeInput 删输入、updateNode 批量改节点），一次调用可提交多个操作，模型无需每次传整张 prompt 图，避免空格占位与一次性全量改写。返回 applied/skipped/errors 与校验结果。',
      inputSchema: {
        type: 'object',
        properties: {
          templateId: { type: 'string', description: '要修改的模板 id' },
          ops: {
            type: 'array',
            description:
              '一组顺序执行的补丁操作。op 字段取值：addNode / removeNode / renameNode / setInput / setLink / removeInput / updateNode。',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  description:
                    '操作类型：addNode / removeNode / renameNode / setInput / setLink / removeInput / updateNode',
                },
                nodeId: { type: 'string', description: '目标节点 id（如 "1"）' },
                class_type: {
                  type: 'string',
                  description:
                    'addNode 用：节点 class_type，如 InputText / Agent / TextCombine / Output',
                },
                inputs: {
                  type: 'object',
                  description: 'addNode/updateNode 用：节点 inputs（字面量或边引用）',
                },
                title: { type: 'string', description: 'addNode/updateNode 用：可选节点标题' },
                onExists: {
                  type: 'string',
                  description: 'addNode 用：nodeId 已存在时 error(默认)/overwrite',
                },
                strict: {
                  type: 'boolean',
                  description: 'removeNode 用：true 则下游仍引用时报错；默认自动清除引用',
                },
                newId: { type: 'string', description: 'renameNode 用：新节点 id' },
                updateLinks: {
                  type: 'boolean',
                  description: 'renameNode 用：同时更新指向旧 id 的边引用（默认 true）',
                },
                field: {
                  type: 'string',
                  description: 'setInput/setLink/removeInput 用：字段名，如 text/value/prompt',
                },
                value: { description: 'setInput 用：字面量值' },
                src: { type: 'string', description: 'setLink 用：源节点 id' },
                slot: { type: 'number', description: 'setLink 用：源输出槽位，默认 0' },
                replaceAll: {
                  type: 'boolean',
                  description: 'updateNode 用：true 则先清空全部 inputs 再写入',
                },
              },
              required: ['op', 'nodeId'],
            },
          },
          validateAfter: {
            type: 'boolean',
            description: '可选：补丁后是否立即校验整图（默认 true）',
          },
        },
        required: ['templateId', 'ops'],
      },
    },
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.patch_template.start',
          templateId: args.templateId ?? undefined,
          opCount: Array.isArray(args.ops) ? args.ops.length : 0,
        },
        'workflow::patch_template start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      if (!userId) return fail('workflow_patch_template requires userId in tool context')
      const id = String(args.templateId ?? '').trim()
      if (!id) return fail('templateId is required')
      const ops = args.ops
      if (!Array.isArray(ops) || ops.length === 0) return fail('ops 必须是非空数组')
      const template = await deps.templates.get(userId, id)
      if (!template) {
        log.warn(
          {
            requestId: ctx.requestId,
            event: 'workflow.patch_template.failed',
            templateId: id,
            ms: Date.now() - t0,
            reason: 'not found',
          },
          'workflow::patch_template not found',
        )
        return fail(`template not found: ${id}`)
      }
      try {
        const result = applyWorkflowPatch({ prompt: template.prompt, ops: ops as PatchOp[] })
        if (result.validation && !result.validation.ok) {
          log.info(
            {
              requestId: ctx.requestId,
              event: 'workflow.patch_template.done',
              templateId: id,
              ms: Date.now() - t0,
              applied: result.applied ?? 0,
              validationOk: false,
            },
            'workflow::patch_template done',
          )
          return ok({
            ...result,
            note: '补丁已应用但校验未通过（见 validation），建议修正后重新 patch。',
          })
        }
        if (result.prompt) {
          await deps.templates.update(userId, id, { prompt: result.prompt })
        }
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.patch_template.done',
            templateId: id,
            ms: Date.now() - t0,
            applied: result.applied ?? 0,
          },
          'workflow::patch_template done',
        )
        return ok(result)
      } catch (e) {
        log.error(
          {
            requestId: ctx.requestId,
            event: 'workflow.patch_template.failed',
            templateId: id,
            ms: Date.now() - t0,
            err: e instanceof Error ? e.message : String(e),
          },
          'workflow::patch_template failed',
        )
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::run',
      usage: '提交工作流 Run：图为 ComfyUI API prompt，或传 templateId 用其图运行。返回 run 摘要。',
      description:
        '提交工作流 Run：Agent 节点对话写入绑定会话。可用两种方式指定图：① 传 prompt（整张图对象）；② 传 templateId（自动读取该模板的图运行，免回填整图，推荐用于模型修改模板后运行）。sessionId 可省略，默认绑定当前对话会话。返回 run 摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '可选。省略时自动使用当前对话 sessionId',
          },
          templateId: {
            type: 'string',
            description:
              '可选。传模板 id 时自动读取该模板的 prompt 图运行，免回填整图（与 prompt 二选一，优先）。',
          },
          prompt: {
            type: 'object',
            description: '可选。整张 prompt 图对象（与 templateId 二选一）。',
          },
          memoryMb: { type: 'number' },
          timeoutSec: { type: 'number' },
          maxConcurrent: {
            type: 'number',
            description:
              '可选。全局并发上限：>0 时启用动态排队（就绪节点在额度内逐个放行，适合 input 扇出到多个 Collect 时错峰，避免一次性打满）；0/缺省=同一层全并发。',
          },
        },
      },
    },
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.run.start',
          templateId: args.templateId ?? undefined,
          sessionId: args.sessionId ?? undefined,
        },
        'workflow::run start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      if (!userId) return fail('workflow::run requires userId in tool context')
      const sessionId = String(args.sessionId ?? '').trim() || String(ctx.sessionId ?? '').trim()
      if (!sessionId) {
        return fail('workflow::run: no sessionId in args and no current session in tool context')
      }
      const templateId = String(args.templateId ?? '').trim()
      let prompt = args.prompt as WorkflowPrompt | undefined

      // 二选一：传了 templateId 则自动读取模板图（免回填整图）
      if (templateId) {
        const template = await deps.templates.get(userId, templateId)
        if (!template) {
          log.warn(
            {
              requestId: ctx.requestId,
              event: 'workflow.run.failed',
              templateId,
              ms: Date.now() - t0,
              reason: 'not found',
            },
            'workflow::run template not found',
          )
          return fail(`template not found: ${templateId}`)
        }
        prompt = template.prompt
      }
      if (prompt == null) {
        log.warn(
          {
            requestId: ctx.requestId,
            event: 'workflow.run.failed',
            ms: Date.now() - t0,
            reason: 'no prompt',
          },
          'workflow::run no prompt provided',
        )
        return fail(
          'workflow::run 需要提供图：传 prompt（整张 prompt 图对象），或传 templateId（自动读取模板图，免回填整图）。' +
            '二选一，不能都没有。',
        )
      }
      try {
        const summary = await deps.runner.createRun(userId, {
          sessionId,
          prompt,
          resources: {
            memoryMb: typeof args.memoryMb === 'number' ? args.memoryMb : undefined,
            timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : undefined,
            maxConcurrent: typeof args.maxConcurrent === 'number' ? args.maxConcurrent : undefined,
          },
        })
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.run.done',
            ms: Date.now() - t0,
            sessionId,
            runId: summary.id,
          },
          'workflow::run done',
        )
        return ok(summary)
      } catch (e) {
        log.error(
          {
            requestId: ctx.requestId,
            event: 'workflow.run.failed',
            ms: Date.now() - t0,
            err: e instanceof Error ? e.message : String(e),
          },
          'workflow::run failed',
        )
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::fill_run',
      usage: '【模板填参专用】只填可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。',
      description:
        '【模板填参专用】当前会话已从工作流页绑定模板时使用：只填写可编辑入参 fills（key 为 nodeId.field），系统用模板图提交 Run。不要传完整 prompt，不要调用 workflow::run / workflow::validate。',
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
      log.info(
        { requestId: ctx.requestId, event: 'workflow.fill_run.start' },
        'workflow::fill_run start',
      )
      const t0 = Date.now()
      const userId = ctx.userId
      const sessionId = String(ctx.sessionId ?? '').trim()
      if (!userId) return fail('workflow::fill_run requires userId in tool context')
      if (!sessionId) return fail('workflow::fill_run requires sessionId in tool context')

      const session = await deps.sessions.get(userId, sessionId)
      const templateId = session?.boundWorkflowTemplateId?.trim()
      if (!templateId) {
        return fail(
          'workflow::fill_run: 当前会话未绑定工作流模板。请到「工作流」页对模板点击「运行」。',
        )
      }
      const template = await deps.templates.get(userId, templateId)
      if (!template) return fail(`workflow::fill_run: 绑定的模板不存在: ${templateId}`)

      const fillsRaw = args.fills
      if (!fillsRaw || typeof fillsRaw !== 'object' || Array.isArray(fillsRaw)) {
        return fail('workflow::fill_run: fills 必须是对象')
      }
      const fills = fillsRaw as Record<string, unknown>
      const prompt = await applyFills(template.prompt, fills)
      const slots = await extractFillSlots(template.prompt)
      try {
        const summary = await deps.runner.createRun(userId, {
          sessionId,
          prompt,
          resources: template.resources,
        })
        log.info(
          {
            requestId: ctx.requestId,
            event: 'workflow.fill_run.done',
            ms: Date.now() - t0,
            templateId,
            fillCount: Object.keys(fills).length,
            runId: summary.id,
          },
          'workflow::fill_run done',
        )
        return ok({
          ...summary,
          templateId: template.id,
          templateName: template.name,
          appliedFills: fills,
          availableSlots: slots.map((s) => s.key),
        })
      } catch (e) {
        log.error(
          {
            requestId: ctx.requestId,
            event: 'workflow.fill_run.failed',
            ms: Date.now() - t0,
            templateId,
            err: e instanceof Error ? e.message : String(e),
          },
          'workflow::fill_run failed',
        )
        return fail(e instanceof Error ? e.message : String(e))
      }
    },
    registry,
  )

  wrap(
    {
      name: 'workflow::build_link',
      usage: '构造 ComfyUI 风格边引用 [srcNodeId, outputSlot]，用于组装 prompt.inputs。',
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
    async (args, ctx) => {
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.build_link.start',
          src_node_id: args.src_node_id ?? undefined,
          slot: args.slot ?? undefined,
        },
        'workflow::build_link start',
      )
      const t0 = Date.now()
      const src = String(args.src_node_id ?? '').trim()
      const slot = Number(args.slot)
      if (!src || !Number.isInteger(slot) || slot < 0) {
        log.warn(
          { requestId: ctx.requestId, event: 'workflow.build_link.failed', ms: Date.now() - t0 },
          'workflow::build_link invalid args',
        )
        return fail('invalid src_node_id or slot')
      }
      log.info(
        {
          requestId: ctx.requestId,
          event: 'workflow.build_link.done',
          ms: Date.now() - t0,
          src,
          slot,
        },
        'workflow::build_link done',
      )
      return ok({ link: [src, slot], hint: '将 link 写入目标节点 inputs 某字段' })
    },
    registry,
  )
}
