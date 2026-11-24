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
      'action=start 直接把长命令挂到后台（不等待）；list 列出本会话任务；status 查状态；output 读输出尾部；wait 等待结束（单次上限 50s，且一轮内累计等待有限，用完立即返回——不要轮询）；kill 终止。' +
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
        shell: {
          type: 'string',
          enum: ['auto', 'powershell', 'gitbash', 'posix'],
          description:
            'start 时可选，仅远端：命令用哪种 shell 执行（Windows 默认 PowerShell；POSIX 语法设 gitbash）。',
        },
        taskId: { type: 'string', description: 'status / output / wait / kill 时必填' },
        maxBytes: { type: 'number', description: 'output 字节上限，默认 8000，最大 64000' },
        waitMs: { type: 'number', description: 'wait 的等待上限，默认 30000，最大 50000' },
      },
      required: [],
    },
    usage:
      '后台任务：构建/测试/安装/部署/巡检等长命令用 action=start 挂起后继续别的工作，结束会自动通知；用 output 看进度、kill 终止。' +
      'wait 只用于几秒内会结束的任务；长任务不要用 wait 连续轮询占住本轮——结束会自动唤醒，到时再读 output。' +
      '不要用 shell::exec 的大 timeoutMs 在前台等——timeoutMs 只是等待上限，超过前台预算照样转后台。' +
      'shell::exec 超预算也会自动转后台并给出 taskId。远端会话里任务在远端主机上运行；Windows 远端可用 shell 参数选 powershell / gitbash。',
    source: 'builtin',
    scope: 'workspace',
    remoteHandler: true,
  }
}

type CallTool = (
  name: string,
  args: Record<string, unknown>,
  opts?: {
    sessionId?: string
    signal?: AbortSignal
    requestId?: string
    origin?: import('@waw/shared-types').TuiTaskOrigin
    bypassShellBlacklist?: boolean
  },
) => Promise<CallToolResult>

export interface TaskToolOptions {
  /**
   * How long one run may spend blocked in `wait`, across all its calls.
   *
   * Background tasks exist so a conversation can keep moving. `wait` is only
   * for a task expected to settle within seconds; observed sessions turned it
   * into a polling loop (four 50 s waits in a row) that held the turn for the
   * whole life of the task — the blocking the foreground budget removed, just
   * through another tool. Once this budget is spent, `wait` answers at once and
   * the run ends; the task's own wake brings the result back.
   */
  waitTotalMs?: number
}

export function taskHandler(
  tasks: TaskRegistry,
  callTool: CallTool,
  options: TaskToolOptions = {},
): ToolHandler {
  const waitTotalMs = Math.max(0, options.waitTotalMs ?? MAX_WAIT_MS)
  // Spent per run, not per task: three tasks waited one after another block the
  // conversation exactly as much as three waits on the same task.
  const waitedByRun = new Map<string, number>()

  function runKey(ctx: ToolContext): string {
    return ctx.requestId || ctx.sessionId || 'anonymous'
  }

  function spendWait(ctx: ToolContext, ms: number): number {
    const key = runKey(ctx)
    const total = (waitedByRun.get(key) ?? 0) + ms
    waitedByRun.set(key, total)
    // A run leaves its entry behind; bound the map rather than leaking one
    // entry per run for the lifetime of the host process.
    if (waitedByRun.size > 500) {
      const oldest = waitedByRun.keys().next().value
      if (oldest !== undefined && oldest !== key) waitedByRun.delete(oldest)
    }
    return total
  }

  return async (args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> => {
    const action = String(args.action ?? 'list').trim() || 'list'
    switch (action) {
      case 'start':
        return start(tasks, callTool, args, ctx)
      case 'list': {
        const rows = tasks.list(ctx.sessionId, {
          ...(ctx.origin ? { origin: ctx.origin } : {}),
        })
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
          const spent = waitedByRun.get(runKey(ctx)) ?? 0
          const remaining = Math.max(0, waitTotalMs - spent)
          // An exhausted run still gets an answer, immediately: the task's own
          // wake delivers the result once the assistant yields the turn.
          const budget = remaining > 0 ? Math.min(waitBudget(args.waitMs), remaining) : 0
          // A task that settled between calls is reported as settled even when
          // this run has no wait budget left; only an unfinished one can be
          // "still running".
          const running = (tasks.get(task.id)?.status ?? task.status) === 'running'
          const settled = running
            ? remaining > 0 && budget > 0
              ? await waitForSettle(task.id, tasks, budget, ctx.signal)
              : false
            : true
          spendWait(ctx, budget)
          const current = tasks.get(task.id) ?? task
          if (current.status !== 'running') tasks.markDelivered(current.id)
          const tail = await readOutput(tasks, current, 'wait', byteBudget(args.maxBytes))
          return jsonResult({
            ...parseJson(tail),
            settled,
            waitMs: budget,
            ...(settled ? {} : { hint: waitHint(remaining - budget <= 0) }),
          })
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
  // A remote-bound session starts the command as a JOB on the other host; the
  // shell handler returns the same `task` shape, and TaskRegistry adopts the
  // remote job like a local one. One task surface, two process locations.
  const inner = await callTool(
    'shell::exec',
    {
      command,
      ...(args.cwd != null ? { cwd: args.cwd } : {}),
      ...(typeof args.timeoutMs === 'number' ? { timeoutMs: args.timeoutMs } : {}),
      ...(typeof args.shell === 'string' ? { shell: args.shell } : {}),
      ...(args.notify === false ? { notify: false } : {}),
      background: true,
    },
    {
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      ...(ctx.origin ? { origin: ctx.origin } : {}),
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

/**
 * What the model should do after a wait that did not settle.
 *
 * An exhausted budget is a hard stop, not advice: further waits return at once,
 * so the only useful move is to finish the turn and let the wake resume it.
 */
function waitHint(exhausted: boolean): string {
  return exhausted
    ? '本轮等待额度已用完：之后再 wait 会立即返回，不要继续轮询。结束本轮，任务结束会自动唤醒本会话。'
    : '任务仍在运行，不要连续 wait 占住本轮；结束本轮等自动唤醒，或用 cmd::task action=output 查看进度。'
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
