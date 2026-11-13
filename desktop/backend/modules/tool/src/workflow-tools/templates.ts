import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'

import type { WorkflowPrompt } from '@desktop/shared-types'
import { applyWorkflowPatch, type PatchOp } from '@desktop/workflow/graph/patch'
import { fail, log, ok, wrap, type WorkflowToolDeps } from './shared'

export function registerTemplateTools(registry: ToolRegistry, deps: WorkflowToolDeps): void {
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
        // `validateAfter` is advertised in the inputSchema; honour it instead of
        // always validating (a caller staging several edits wants one check).
        const result = applyWorkflowPatch({
          prompt: template.prompt,
          ops: ops as PatchOp[],
          ...(args.validateAfter === false ? { validate: false } : {}),
        })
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
}
