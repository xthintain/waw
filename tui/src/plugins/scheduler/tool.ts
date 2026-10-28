/**
 * `cmd::scheduler` — the tool the scheduler mechanism offers.
 *
 * Kept beside the plugin rather than in the desktop tool family because the tool
 * IS the plugin's public face: with the mechanism unloaded the tool does not
 * exist, and with its module off the generic tool gate stops advertising it.
 * Splitting the definition from the mechanism would let the two disagree about
 * when it is available.
 */
import type { Scheduler } from '../../agent/scheduler.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'

export const SCHEDULER_TOOL_NAME = 'cmd::scheduler'

export function schedulerDefinition(): ToolDefinition {
  return {
    name: SCHEDULER_TOOL_NAME,
    category: 'cmd',
    description:
      '设置定时器与目标任务：到时间自动唤醒创建任务的会话执行目标任务。action=schedule（默认）登记定时任务；action=cancel 取消；action=list 列出当前定时任务。到点若该会话已有运行中的对话，任务会自动入队排队（绝不覆盖、不丢失），等当前对话处理完再执行。desktop 在 TUI host 进程内用定时器实现，host 关闭后不再触发。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['schedule', 'cancel', 'list'],
          description: 'schedule（默认）登记定时任务；cancel 取消（需 id）；list 列出全部。',
        },
        id: { type: 'string', description: '任务 id（自定义；缺省自动生成）。cancel 时必填。' },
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
        task: { type: 'string', description: '到点唤醒对话执行的目标任务描述。' },
      },
      required: [],
    },
    usage:
      '设置定时器与目标任务：每次到时间自动唤醒创建任务的会话执行目标任务。到点若该会话有 run 在跑则入队排队、绝不覆盖。action=schedule/cancel/list。desktop 为进程内定时器，host 关闭即失效。',
    source: 'builtin',
  }
}

/**
 * The handler.
 *
 * `ctx.sessionId` is the conversation that created the job — the wake-up belongs
 * to it, not to whatever the UI happens to be showing when the timer fires.
 */
export function schedulerHandler(jobs: Scheduler): ToolHandler {
  return async (args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> => {
    const action = String(args.action ?? 'schedule').trim() || 'schedule'
    if (action === 'cancel') {
      const id = String(args.id ?? '').trim()
      if (!id) return textResult('scheduler cancel: id required', true)
      return jsonResult({ action: 'cancel', id, removed: jobs.cancel(id) })
    }
    if (action === 'list') {
      const listed = jobs.list()
      return jsonResult({ action: 'list', count: listed.length, jobs: listed })
    }
    const task = String(args.task ?? '').trim()
    if (!task) return textResult('scheduler: task required', true)
    let runAt: number | undefined
    if (typeof args.delayMs === 'number' && args.delayMs > 0) {
      runAt = Date.now() + args.delayMs
    } else if (typeof args.runAt === 'string' && args.runAt.trim()) {
      const raw = args.runAt.trim()
      const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)
      if (!Number.isFinite(ms)) {
        return textResult('scheduler: 无法解析 runAt，需 ISO 8601 或 epoch ms', true)
      }
      runAt = ms
    }
    if (runAt === undefined) {
      return textResult('scheduler: 需要 task + runAt(ISO/epoch) 或 delayMs', true)
    }
    const intervalMs =
      typeof args.intervalMs === 'number' && args.intervalMs > 0 ? args.intervalMs : undefined
    try {
      const job = jobs.schedule({
        ...(args.id ? { id: String(args.id) } : {}),
        task,
        runAt,
        ...(intervalMs ? { intervalMs } : {}),
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      })
      return jsonResult({ action: 'schedule', job })
    } catch (err) {
      return textResult(err instanceof Error ? err.message : String(err), true)
    }
  }
}
