// scheduler：内置工具（族系 cmd::scheduler）。设置定时器与目标任务，
// 每次到时间自动唤醒对话执行目标任务（经 gateway 接口直接发送，不使用用户气泡）。
// action: schedule（默认）/ cancel / list。
// 到点若目标会话已有活跃 run → 入队 ActionQueue 排队插队（绝不覆盖），等当前 run 轮次消费。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { SchedulerService } from '@desktop/scheduler/scheduler.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('scheduler-tool', 'tool', 'basic')

export interface SchedulerToolDeps {
  scheduler: SchedulerService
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

export const schedulerTool: ToolDefinition = {
  name: 'cmd::scheduler',
  category: 'cmd',
  description:
    '设置定时器与目标任务：到时间自动唤醒当前对话执行目标任务（经服务端接口直接发送，不使用用户气泡）。action=schedule（默认）登记定时任务；action=cancel 取消；action=list 列出当前定时任务。到点若该会话已有运行中的对话，任务会自动入队排队（绝不覆盖、不丢失），等当前对话处理完再执行。',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['schedule', 'cancel', 'list'],
        description: 'schedule（默认）登记定时任务；cancel 取消（需 id）；list 列出全部。',
      },
      id: {
        type: 'string',
        description: '任务 id（自定义；缺省自动生成）。cancel 时必填。',
      },
      /** 触发时间（ISO 8601 或 epoch ms）。与 delayMs 二选一。 */
      runAt: {
        type: 'string',
        description:
          'ISO 8601 触发时间（如 2026-08-29T13:30:00+08:00）或 epoch 毫秒字符串。与 delayMs 二选一。',
      },
      delayMs: {
        type: 'number',
        description: '相对延时毫秒（如 60000 = 1 分钟后）。与 runAt 二选一。',
      },
      intervalMs: {
        type: 'number',
        description: '重复间隔毫秒（可选；缺省一次性任务）。',
      },
      task: {
        type: 'string',
        description: '到点唤醒对话执行的目标任务描述。',
      },
    },
    required: [],
  },
  usage:
    '设置定时器与目标任务：每次到时间自动唤醒对话执行目标任务（不用用户气泡，经服务端接口直接发送）。到点若该会话有 run 在跑则入队排队、绝不覆盖。action=schedule/cancel/list。',
  source: 'builtin',
}

function parseRunAt(runAt: unknown, delayMs: unknown): { runAt: number } | { error: string } {
  if (typeof delayMs === 'number' && delayMs > 0) {
    return { runAt: Date.now() + delayMs }
  }
  if (typeof runAt === 'string' && runAt.trim()) {
    const raw = runAt.trim()
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)
    if (!Number.isFinite(ms)) return { error: 'scheduler: 无法解析 runAt，需 ISO 8601 或 epoch ms' }
    return { runAt: ms }
  }
  return { error: 'scheduler: 需要 task + runAt(ISO/epoch) 或 delayMs' }
}

export function createSchedulerHandler(deps: SchedulerToolDeps): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const action = String(args.action ?? 'schedule').trim() || 'schedule'
    const sessionId = ctx.sessionId
    const userId = ctx.userId
    log.info({ requestId, event: 'scheduler.start', action, sessionId }, 'cmd::scheduler start')
    const t0 = Date.now()

    if (action === 'cancel') {
      const id = String(args.id ?? '').trim()
      if (!id) return fail('scheduler cancel: id required')
      const removed = deps.scheduler.cancel(id)
      log.info({ requestId, id, removed, ms: Date.now() - t0 }, 'cmd::scheduler cancel')
      return ok({ action: 'cancel', id, removed })
    }

    if (action === 'list') {
      const jobs = deps.scheduler.list()
      log.info({ requestId, count: jobs.length, ms: Date.now() - t0 }, 'cmd::scheduler list')
      return ok({ action: 'list', count: jobs.length, jobs })
    }

    // action=schedule（默认）
    const task = String(args.task ?? '').trim()
    if (!task) return fail('scheduler: task required')
    if (!sessionId || !userId) {
      return fail('scheduler: 需要会话上下文（sessionId/userId），仅限在会话对话中调用')
    }
    const parsed = parseRunAt(args.runAt, args.delayMs)
    if ('error' in parsed) return fail(parsed.error)
    let job
    try {
      job = deps.scheduler.schedule({
        id: args.id ? String(args.id) : undefined,
        userId,
        sessionId,
        task,
        runAt: parsed.runAt,
        intervalMs:
          typeof args.intervalMs === 'number' && args.intervalMs > 0 ? args.intervalMs : undefined,
      })
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err))
    }
    log.info(
      {
        requestId,
        id: job.id,
        sessionId,
        runAt: job.runAt,
        intervalMs: job.intervalMs,
        ms: Date.now() - t0,
      },
      'cmd::scheduler scheduled',
    )
    return ok({
      action: 'schedule',
      id: job.id,
      sessionId,
      task: job.task,
      runAt: new Date(job.runAt).toISOString(),
      intervalMs: job.intervalMs ?? null,
    })
  }
}

export function registerSchedulerTool(registry: ToolRegistry, deps: SchedulerToolDeps): void {
  registry.register(
    {
      ...schedulerTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSchedulerHandler(deps),
  )
}
