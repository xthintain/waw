import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'

import { validateWorkflowPrompt } from '@desktop/workflow/graph/validate'
import { fail, log, ok, wrap, type WorkflowToolDeps } from './shared'

export function registerValidateTools(registry: ToolRegistry, deps: WorkflowToolDeps): void {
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
}
