/**
 * `cmd::task` — the model's handle on background tasks.
 *
 * The tool exists because detaching is only half a feature. A model that sees
 * "moved to the background, task id …" needs a way to read the result, wait for
 * it, or stop it — otherwise its only move is to run the command again, which
 * is exactly what the foreground budget was introduced to stop.
 */
import type { TaskRegistry, TaskSummary } from '../../agent/task-registry.js'
import { formatTaskLine } from '../../agent/task-notice.js'
import { getRemoteWorkspace } from '../../agent/session-workspace.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'

export const TASK_TOOL_NAME = 'cmd::task'

const DEFAULT_WAIT_MS = 30_000
const MAX_WAIT_MS = 50_000
const DEFAULT_OUTPUT_BYTES = 8_000
const MAX_OUTPUT_BYTES = 64_000
const POLL_MS = 300

export function taskDefinition(): ToolDefinition {
  return {
    name: TASK_TOOL_NAME,
    category: 'cmd',
    description:
      '后台任务管理。桌面端 shell 调用有前台等待预算（默认 2 分钟）：到点进程不杀，自动转入后台任务并立即返回 taskId，结束后自动通知本会话（空闲则唤醒一轮，正忙则排队）。' +
      'action=start 直接把长命令挂到后台（不等待）；list 列出本会话任务；status 查状态；output 读输出尾部；wait 等待结束（上限 50s）并返回输出；kill 终止。' +
      '宿主进程退出会一并终止这些任务；重启后旧任务记为 lost，不会复活。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'list', 'status', 'output', 'wait', 'kill'],
          description:
            'start 立即挂后台；list 列出任务；status 查单个；output 读输出；wait 等结束；kill 终止。缺省 list。',
        },
        command: { type: 'string', description: 'start 时必填：原样 shell 命令' },
        cwd: { type: 'string', description: '可选工作目录（须在工作区根内）' },
        timeoutMs: {
          type: 'number',
          description: 'start 时可选：前台等待毫秒；省略则立即挂后台（本工具语义即不等待）',
        },
        notify: { type: 'boolean', description: 'default true：结束时是否通知本会话' },
        taskId: { type: 'string', description: 'status / output / wait / kill 时必填' },
        maxBytes: { type: 'number', description: 'output 字节上限，默认 8000，最大 64000' },
        waitMs: { type: 'number', description: 'wait 的等待上限，默认 30000，最大 50000' },
      },
      required: [],
    },
    usage:
      '后台任务：构建/测试/安装/部署/巡检等长命令用 action=start 挂起后继续别的工作，结束会自动通知；用 output/wait 取结果，kill 终止。' +
      '不要用 shell::exec 的大 timeoutMs 在前台等——timeoutMs 只是等待上限，超过前台预算照样转后台。' +
      'shell::exec 超预算也会自动转后台并给出 taskId。',
    source: 'builtin',
  }
}

type CallTool = (
  name: string,
  args: Record<string, unknown>,
  opts?: {
    sessionId?: string
    signal?: AbortSignal
    requestId?: string
    bypassShellBlacklist?: boolean
  },
) => Promise<CallToolResult>

export function taskHandler(tasks: TaskRegistry, callTool: CallTool): ToolHandler {
  return async (args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> => {
    const action = String(args.action ?? 'list').trim() || 'list'
    switch (action) {
      case 'start':
        return start(tasks, callTool, args, ctx)
      case 'list': {
        const rows = tasks.list(ctx.sessionId)
        return jsonResult({
          action: 'list',
          count: rows.length,
          tasks: rows.map((task) => summarize(task)),
          lines: rows.map(formatTaskLine),
        })
      }
      case 'status':
        return withTask(tasks, args, (task) => {
          if (task.status !== 'running') tasks.markDelivered(task.id)
          return jsonResult({ action: 'status', task: summarize(task) })
        })
      case 'output':
        return withTask(tasks, args, async (task) =>
          readOutput(tasks, task, 'output', byteBudget(args.maxBytes)),
        )
      case 'wait':
        return withTask(tasks, args, async (task) => {
          const budget = waitBudget(args.waitMs)
          const settled = await waitForSettle(task.id, tasks, budget, ctx.signal)
          const current = tasks.get(task.id) ?? task
          if (current.status !== 'running') tasks.markDelivered(current.id)
          const tail = await readOutput(tasks, current, 'wait', byteBudget(args.maxBytes))
          return jsonResult({ ...parseJson(tail), settled, waitMs: budget })
        })
      case 'kill': {
        const id = String(args.taskId ?? '').trim()
        if (!id) return textResult('cmd::task kill: taskId required', true)
        const killed = tasks.kill(id)
        return jsonResult({
          action: 'kill',
          taskId: id,
          ok: killed.ok,
          ...(killed.reason ? { reason: killed.reason } : {}),
          task: killed.task ? summarize(killed.task) : undefined,
        })
      }
      default:
        return textResult(
          `cmd::task: unknown action ${action} (expected start|list|status|output|wait|kill)`,
          true,
        )
    }
  }
}

async function start(
  tasks: TaskRegistry,
  callTool: CallTool,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<CallToolResult> {
  const command = String(args.command ?? '').trim()
  if (!command) return textResult('cmd::task start: command required', true)
  // A detached process lives on THIS machine. In a remote-bound session the
  // shell runs on the other side of the RPC, and a task id here would be a lie.
  // A LOCAL binding is still this machine, so it keeps background tasks.
  if (getRemoteWorkspace(ctx.sessionId)) {
    return textResult(
      'cmd::task start 仅支持本机 shell：当前会话绑定远程工作区，远端工具调用不会产生本地后台任务。请直接运行命令，或改用远端自己的长时间方式。',
      true,
    )
  }
  const inner = await callTool(
    'shell::exec',
    {
      command,
      ...(args.cwd != null ? { cwd: args.cwd } : {}),
      ...(typeof args.timeoutMs === 'number' ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.notify === false ? { notify: false } : {}),
      background: true,
    },
    {
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      signal: ctx.signal,
      requestId: ctx.requestId,
      ...(ctx.bypassShellBlacklist ? { bypassShellBlacklist: true } : {}),
    },
  )
  // No task means the call never reached the detach path: an approval prompt,
  // a policy refusal, or an error. Those results are the shell tool's own
  // language (the approval marker in particular), so they pass through intact.
  if (!inner.task) return inner
  const task = tasks.get(inner.task.id)
  return jsonResult({
    action: 'start',
    ok: true,
    taskId: inner.task.id,
    status: inner.task.status,
    command,
    ...(task ? { task: summarize(task) } : {}),
    hint: `已挂到后台。结束后会自动通知本会话；用 cmd::task action=output|wait|kill taskId=${inner.task.id} 取结果或终止。不要再重复执行同一条命令。`,
  })
}

/** Resolve `taskId` and hand the summary to `fn`, or say why it could not. */
async function withTask(
  tasks: TaskRegistry,
  args: Record<string, unknown>,
  fn: (task: TaskSummary) => Promise<CallToolResult> | CallToolResult,
): Promise<CallToolResult> {
  const id = String(args.taskId ?? '').trim()
  if (!id) return textResult('cmd::task: taskId required', true)
  const task = tasks.get(id)
  if (!task) {
    const known = tasks.list()
    const hint = known.length
      ? `已知任务：${known
          .slice(0, 10)
          .map((t) => t.id)
          .join(', ')}`
      : '当前没有任务'
    return textResult(`cmd::task: unknown task ${id}（${hint}）`, true)
  }
  return fn(task)
}

async function readOutput(
  tasks: TaskRegistry,
  task: TaskSummary,
  action: 'output' | 'wait',
  maxBytes: number,
): Promise<CallToolResult> {
  const out = await tasks.output(task.id, maxBytes)
  return jsonResult({
    action,
    taskId: task.id,
    status: tasks.get(task.id)?.status ?? task.status,
    exitCode: tasks.get(task.id)?.exitCode ?? task.exitCode,
    stdout: out?.stdout ?? '',
    stderr: out?.stderr ?? '',
    truncated: out?.truncated ?? false,
  })
}

function summarize(task: TaskSummary) {
  return {
    id: task.id,
    kind: task.kind,
    status: task.status,
    command: task.command,
    cwd: task.cwd,
    pid: task.pid,
    exitCode: task.exitCode,
    timedOut: task.timedOut,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    durationMs: task.durationMs,
    notify: task.notify,
    wake: task.wake,
    delivered: task.delivered,
    bytesOut: task.bytesOut,
    bytesErr: task.bytesErr,
    logTruncated: task.logTruncated,
    ...(task.error ? { error: task.error } : {}),
  }
}

function byteBudget(value: unknown): number {
  const n =
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : DEFAULT_OUTPUT_BYTES
  return Math.min(MAX_OUTPUT_BYTES, Math.max(512, n))
}

function waitBudget(value: unknown): number {
  const n =
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : DEFAULT_WAIT_MS
  return Math.min(MAX_WAIT_MS, Math.max(0, n))
}

/**
 * Poll until the task settles, the budget runs out, or the run is stopped.
 *
 * Polling rather than a promise because the registry is the source of truth: a
 * task can also be settled by `kill`, by the hard ceiling, or by the process
 * dying under us, and a waiter that only listened to one of those would hang.
 */
async function waitForSettle(
  id: string,
  tasks: TaskRegistry,
  budgetMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    const task = tasks.get(id)
    if (!task || task.status !== 'running') return true
    if (signal.aborted) return false
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  return (tasks.get(id)?.status ?? 'running') !== 'running'
}

function parseJson(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0]
  if (first && 'text' in first) {
    try {
      return JSON.parse(first.text) as Record<string, unknown>
    } catch {
      return { text: first.text }
    }
  }
  return {}
}
