// Plan 内置工具：create / update（含 edit）/ delete / clear / get。仅 cmd::plan::create 需 HITL 确认；todo 的更新/删除/清除直接执行。
import type {
  CallToolResult,
  PlanStage,
  PlanTodoStatus,
  PlanWeight,
  SessionPlanKind,
  ToolDefinition,
} from '@desktop/shared-types'
import { PLAN_WEIGHTS } from '@desktop/shared-types'
import { mustTodos } from '@waw/plan-core'
import type { ConversationMemory } from '@desktop/session/conversation-memory'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { SessionPlanService } from '@desktop/plans/session-plan.service'
import { planApprovalRequired } from '@desktop/plans/plan-approval-policy'
import type { ToolContext, ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plan-tools', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

export const PLAN_MUTATING_TOOL_NAMES = [
  'cmd::plan::create',
  'cmd::plan::update_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::update',
  'cmd::plan::clear',
] as const

export const PLAN_TOOL_NAMES = [...PLAN_MUTATING_TOOL_NAMES, 'cmd::plan::get'] as const

export const planCreateTool: ToolDefinition = {
  name: 'cmd::plan::create',
  description:
    'Enter plan mode: create an ordered must-complete TODO plan (project|feature|problem) with locate → implement → verify stages. Requires HITL (30s auto-approve). Only currentTodo advances one-at-a-time; read the stage book named in its `skill` field. TODOs live on disk/UI — not in model context.',
  inputSchema: {
    type: 'object',
    properties: {
      objective: { type: 'string', description: 'What to plan for' },
      kind: { type: 'string', enum: ['project', 'feature', 'problem'] },
      weight: {
        type: 'string',
        enum: ['quick', 'standard', 'deep'],
        description:
          'quick：一两处文件、可逆、一条命令可验收；standard：默认；deep：跨层/协议/数据/发布/不可逆',
      },
      title: { type: 'string' },
    },
    required: ['objective'],
  },
  usage:
    '进入 plan 模式：创建有序必须完成 TODO 计划（project|feature|problem），weight 选规模（quick|standard|deep），含 locate → implement → verify 三阶段。需 HITL（30s 自动同意）。一次只推进 currentTodo；阶段书见其 skill 字段（skill::read）。',
  source: 'builtin',
}

export const planUpdateTodoTool: ToolDefinition = {
  name: 'cmd::plan::update_todo',
  description:
    'Patch a plan TODO: title, status and/or stage. Completing current auto-assigns next. A group cannot be current; close its children instead.',
  inputSchema: {
    type: 'object',
    properties: {
      todoId: { type: 'string' },
      title: { type: 'string', description: 'Optional new title' },
      status: {
        type: 'string',
        enum: ['pending', 'in_progress', 'completed', 'skipped'],
      },
      stage: { type: 'string', enum: ['locate', 'implement', 'verify'] },
    },
    required: ['todoId'],
  },
  usage: '更新计划 TODO：标题、状态与/或阶段。完成 current 会自动分配下一个。',
  source: 'builtin',
}

export const planDeleteTodoTool: ToolDefinition = {
  name: 'cmd::plan::delete_todo',
  description: 'Delete one plan TODO.',
  inputSchema: {
    type: 'object',
    properties: { todoId: { type: 'string' } },
    required: ['todoId'],
  },
  usage: '删除一个计划 TODO。',
  source: 'builtin',
}

export const planUpdateStatusTool: ToolDefinition = {
  name: 'cmd::plan::update',
  description:
    'End or reopen the active plan. status "done" is the explicit close and requires every must-complete TODO to be closed (call update_todo for the remaining ones first). status "active" reopens a finished plan. A plan left active keeps the conversation running.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['done', 'active'], description: 'done ends the plan' },
    },
    required: ['status'],
  },
  usage: '结束或重新打开计划：done=显式结束（要求 must todo 全部关闭）；active=重新打开。',
  source: 'builtin',
}

export const planClearTool: ToolDefinition = {
  name: 'cmd::plan::clear',
  description: 'Clear the active plan and exit plan mode.',
  inputSchema: { type: 'object', properties: {} },
  usage: '清空活跃计划并退出 plan 模式。',
  source: 'builtin',
}

export const planGetTool: ToolDefinition = {
  name: 'cmd::plan::get',
  description: 'Short summary: progress + currentTodo only.',
  inputSchema: { type: 'object', properties: {} },
  usage: '返回计划简要：进度 + currentTodo。',
  source: 'builtin',
}

export function registerPlanTools(
  registry: ToolRegistry,
  memory: ConversationMemory,
  workspace: WorkspaceSettingsService,
): void {
  const plans = new SessionPlanService(memory, workspace)

  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: def.source ?? 'builtin',
      },
      handler,
    )

  const requireSession = (ctx: ToolContext) => {
    if (!ctx.sessionId || !ctx.userId) {
      return textResult({ error: 'sessionId/userId required' }, true)
    }
    return null
  }

  wrap(planCreateTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'plan.create.start', kind: args.kind ?? undefined },
      'cmd::plan::create start',
    )
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    if (!ctx.planApproved) {
      log.warn(
        { requestId, event: 'plan.create.pending_approval', ms: Date.now() - t0 },
        'cmd::plan::create pending approval',
      )
      return textResult(
        planApprovalRequired('create', args as Record<string, unknown>, {
          title: typeof args.title === 'string' ? args.title : undefined,
        }),
      )
    }
    try {
      const kindRaw = String(args.kind ?? '')
      const kind: SessionPlanKind | undefined =
        kindRaw === 'project' || kindRaw === 'feature' || kindRaw === 'problem'
          ? kindRaw
          : undefined
      const weightRaw = String(args.weight ?? '')
      const weight: PlanWeight | undefined = (PLAN_WEIGHTS as readonly string[]).includes(weightRaw)
        ? (weightRaw as PlanWeight)
        : undefined
      const plan = plans.create({
        sessionId: ctx.sessionId!,
        userId: ctx.userId!,
        objective: String(args.objective ?? ''),
        ...(kind ? { kind } : {}),
        ...(weight ? { weight } : {}),
        title: typeof args.title === 'string' ? args.title : undefined,
      })
      log.info(
        { requestId, event: 'plan.create.done', ms: Date.now() - t0, planId: plan.id },
        'cmd::plan::create done',
      )
      return textResult({ ok: true, ...plans.summaryForModel(plan), created: true })
    } catch (e) {
      log.error(
        {
          requestId,
          event: 'plan.create.failed',
          ms: Date.now() - t0,
          err: e instanceof Error ? e.message : String(e),
        },
        'cmd::plan::create failed',
      )
      return textResult({ error: e instanceof Error ? e.message : String(e) }, true)
    }
  })

  wrap(planUpdateTodoTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'plan.update_todo.start', todoId: args.todoId ?? undefined },
      'cmd::plan::update_todo start',
    )
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    // todo 更新无需用户确认（仅创建 plan 需确认）
    const title = typeof args.title === 'string' ? args.title : undefined
    const status = args.status as PlanTodoStatus | undefined
    const stageRaw = String(args.stage ?? '')
    const stage: PlanStage | undefined =
      stageRaw === 'locate' || stageRaw === 'implement' || stageRaw === 'verify'
        ? stageRaw
        : undefined
    if (!title && !status && !stage) {
      return textResult({ error: 'provide title, status and/or stage' }, true)
    }
    const plan = plans.editTodo(ctx.sessionId!, ctx.userId!, String(args.todoId ?? ''), {
      ...(title ? { title } : {}),
      ...(status ? { status } : {}),
      ...(stage ? { stage } : {}),
    })
    if (!plan) {
      log.warn(
        {
          requestId,
          event: 'plan.update_todo.failed',
          ms: Date.now() - t0,
          reason: 'no active plan or todo',
        },
        'cmd::plan::update_todo no active plan or todo',
      )
      return textResult({ error: 'no active plan or todo' }, true)
    }
    log.info(
      {
        requestId,
        event: 'plan.update_todo.done',
        ms: Date.now() - t0,
        todoId: args.todoId ?? undefined,
      },
      'cmd::plan::update_todo done',
    )
    return textResult({ ok: true, ...plans.summaryForModel(plan) })
  })

  wrap(planDeleteTodoTool, async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      { requestId, event: 'plan.delete_todo.start', todoId: args.todoId ?? undefined },
      'cmd::plan::delete_todo start',
    )
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    // todo 删除无需用户确认
    const plan = plans.deleteTodo(ctx.sessionId!, ctx.userId!, String(args.todoId ?? ''))
    if (!plan) {
      log.warn(
        {
          requestId,
          event: 'plan.delete_todo.failed',
          ms: Date.now() - t0,
          reason: 'no active plan or todo',
        },
        'cmd::plan::delete_todo no active plan or todo',
      )
      return textResult({ error: 'no active plan or todo' }, true)
    }
    log.info(
      {
        requestId,
        event: 'plan.delete_todo.done',
        ms: Date.now() - t0,
        todoId: args.todoId ?? undefined,
      },
      'cmd::plan::delete_todo done',
    )
    return textResult({ ok: true, ...plans.summaryForModel(plan) })
  })

  wrap(planUpdateStatusTool, async (args, ctx) => {
    const requestId = ctx.requestId
    const status = String(args.status ?? '')
    log.info({ requestId, event: 'plan.update_status.start', status }, 'cmd::plan::update start')
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    if (status !== 'done' && status !== 'active') {
      return textResult({ error: 'status must be "done" or "active"' }, true)
    }
    const current = plans.get(ctx.sessionId!, ctx.userId!)
    if (!current) return textResult({ error: 'no active plan' }, true)
    // 结束前必须没有遗留项：模型不能靠「宣布完成」把计划关掉。
    if (status === 'done') {
      const open = mustTodos(current.todos).filter(
        (todo) => todo.status !== 'completed' && todo.status !== 'skipped',
      )
      if (open.length > 0) {
        return textResult(
          {
            error: `${open.length} must-complete todo(s) are still open; close or skip them before ending the plan`,
            openTodos: open.map((todo) => ({
              id: todo.id,
              title: todo.title,
              status: todo.status,
            })),
          },
          true,
        )
      }
    }
    const plan = plans.patchStatus(ctx.sessionId!, ctx.userId!, status)
    if (!plan) return textResult({ error: 'no active plan' }, true)
    log.info(
      { requestId, event: 'plan.update_status.done', ms: Date.now() - t0, status },
      'cmd::plan::update done',
    )
    return textResult({ ok: true, ...plans.summaryForModel(plan), ended: status === 'done' })
  })

  wrap(planClearTool, async (_args, ctx) => {
    const requestId = ctx.requestId
    log.info({ requestId, event: 'plan.clear.start' }, 'cmd::plan::clear start')
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    // 清除 plan 无需用户确认
    plans.clear(ctx.sessionId!, ctx.userId!)
    log.info({ requestId, event: 'plan.clear.done', ms: Date.now() - t0 }, 'cmd::plan::clear done')
    return textResult({ ok: true, plan: null, cleared: true })
  })

  wrap(planGetTool, async (_args, ctx) => {
    const requestId = ctx.requestId
    log.info({ requestId, event: 'plan.get.start' }, 'cmd::plan::get start')
    const t0 = Date.now()
    const err = requireSession(ctx)
    if (err) return err
    const plan = plans.get(ctx.sessionId!, ctx.userId!)
    log.info({ requestId, event: 'plan.get.done', ms: Date.now() - t0 }, 'cmd::plan::get done')
    return textResult(plans.summaryForModel(plan))
  })
}

export type { ToolContext }
