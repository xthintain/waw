import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'

import type { WorkflowPrompt } from '@desktop/shared-types'
import { applyFillsReport, extractFillSlots } from '@desktop/workflow/graph/fill-slots'
import { fail, log, ok, wrap, type WorkflowToolDeps } from './shared'

export function registerRunTools(registry: ToolRegistry, deps: WorkflowToolDeps): void {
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
      const { prompt, applied, skipped } = await applyFillsReport(template.prompt, fills)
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
          // What the graph actually took, not what the caller sent: unknown
          // nodeIds and link-bound fields are skipped silently otherwise.
          appliedFills: applied,
          ...(skipped.length ? { skippedFills: skipped } : {}),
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
