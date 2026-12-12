// agent/tools/shell-budget.ts — how long a shell call WAITS before it becomes a task.
//
// This is the one place the foreground budget lives, because there are two
// shell::exec implementations (the plain built-in and the desktop one that wraps
// it to inject a proxy). Giving only one of them a budget is how a proxy-enabled
// session would quietly go back to blocking a conversation for twenty minutes.
import {
  spawnShellJob,
  runShell,
  isWatchCommand,
  DEFAULT_MAX_OUTPUT,
  type ShellJob,
  type SpawnShellJobOptions,
} from '../run-shell.js'
import { resolveShellTarget, type ShellTarget } from '../shell-target.js'
import type { TaskRegistry, TaskStatus } from '../task-registry.js'
import { getParallelBridge } from '../parallel-bridge.js'
import { RemoteShellJob, type RemoteJobPort } from '../remote/remote-job.js'
import type { RemoteShellChoice } from '../remote/routing.js'
import type { TuiTaskOrigin } from '@waw/shared-types'

/** A command that never exits still has to hand back its startup output. */
const WATCH_FOREGROUND_MS = 5_000

export interface ShellTaskRuntime {
  tasks: TaskRegistry
  /** Default wait before detaching, from `config.tasks.foregroundMs`. */
  foregroundMs: number
  /**
   * Where the process actually lives. The Rust sidecar owns it when the host
   * wired a native shell port; the TS runner remains the reference.
   */
  spawnJob?: (options: SpawnShellJobOptions) => ShellJob
}

export interface ShellBudgetRequest {
  command: string
  cwd: string
  /** The model's own wait: overrides the default budget, never the process. */
  timeoutMs?: number
  /** Detach immediately instead of waiting. */
  background?: boolean
  signal: AbortSignal
  sessionId?: string
  /** The workflow run that owns this command, when it is a nested unit. */
  origin?: TuiTaskOrigin
  /** Wake the session when it settles (default true). */
  notify?: boolean
  env?: Record<string, string>
  shell?: ShellTarget
  /**
   * Run this command on the remote host instead of here.
   *
   * The job is the remote agent's detached command; everything downstream —
   * budget race, adoption, wake, kill — stays the local task machinery.
   */
  remote?: RemoteShellRuntime
  /**
   * Which remote shell the command was written for (Windows remotes may offer
   * PowerShell and Git Bash). Ignored for local runs.
   */
  remoteShell?: RemoteShellChoice
}

export interface RemoteShellRuntime extends RemoteJobPort {
  startJob(
    command: string,
    opts: { cwd: string; shell?: RemoteShellChoice },
  ): Promise<{ jobId: string; pid?: number }>
}

export interface ShellTaskMark {
  id: string
  status: TaskStatus
}

export interface ShellExecution {
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
  stdout: string
  stderr: string
  /** Present when the call was detached into a task. */
  task?: ShellTaskMark
  /** The budget that was in force, when this call was subject to one. */
  foregroundMs?: number
  /** What the model should do about a detached call. */
  hint?: string
}

export interface ShellExecutionOutcome {
  execution: ShellExecution
  isError: boolean
}

/**
 * Run a shell command under the foreground budget.
 *
 * Without a runtime this is the old `runShell`: the timeout KILLS. With one, the
 * timeout DETACHES — the process is adopted by a task and keeps running, and the
 * tool call returns at once so the conversation is free. That difference is the
 * whole point of the feature and the reason the two modes share this function
 * rather than each keeping its own idea of what `timeoutMs` means.
 */
export async function execShellWithBudget(
  request: ShellBudgetRequest,
  runtime?: ShellTaskRuntime,
): Promise<ShellExecutionOutcome> {
  const target = request.shell ?? resolveShellTarget()
  const env = request.env
  // Build/test/install share one workspace-wide lock. Every conversation takes
  // it through this function (including the proxy-wrapped desktop shell), so a
  // child cannot race the main run's build. Detached commands keep the lease
  // until their task settles.
  const bridge = getParallelBridge()
  const toolchain = bridge
    ? await bridge.acquireToolchain(request.sessionId, request.command, request.signal)
    : null
  let transferred = false
  try {
    const outcome = await execShellLocked(request, runtime, target, env)
    if (outcome.execution.task && toolchain) {
      toolchain.holdUntilTask(outcome.execution.task.id)
      transferred = true
    }
    return outcome
  } finally {
    if (!transferred) toolchain?.release()
  }
}

async function execShellLocked(
  request: ShellBudgetRequest,
  runtime: ShellTaskRuntime | undefined,
  target: ShellTarget,
  env: Record<string, string> | undefined,
): Promise<ShellExecutionOutcome> {
  if (!runtime) {
    const result = await runShell({
      command: request.command,
      cwd: request.cwd,
      ...(request.timeoutMs != null ? { timeoutMs: request.timeoutMs } : {}),
      signal: request.signal,
      maxOutputBytes: DEFAULT_MAX_OUTPUT,
      ...(env ? { env } : {}),
      shell: target,
    })
    return {
      execution: result,
      isError: result.timedOut || (result.exitCode !== 0 && result.exitCode !== null),
    }
  }

  const budget = foregroundBudget(request, target, runtime.foregroundMs)
  let job: ShellJob
  if (request.remote) {
    try {
      const started = await request.remote.startJob(request.command, {
        cwd: request.cwd,
        ...(request.remoteShell ? { shell: request.remoteShell } : {}),
      })
      job = new RemoteShellJob(request.remote, started, { signal: request.signal })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        execution: {
          exitCode: null,
          timedOut: false,
          truncated: false,
          stdout: '',
          stderr: `远端命令没有启动：${message}`,
        },
        isError: true,
      }
    }
  } else {
    job = (runtime.spawnJob ?? spawnShellJob)({
      command: request.command,
      cwd: request.cwd,
      signal: request.signal,
      // The budget belongs to this function: a second timer inside the job would
      // be a second, differently-worded answer to "what happens at the deadline".
      onDeadline: 'none',
      maxOutputBytes: DEFAULT_MAX_OUTPUT,
      ...(env ? { env } : {}),
      shell: target,
    })
  }

  // An explicit background call must not be killable by the run's interrupt:
  // the user asked for it to survive the turn. Detaching before the race also
  // clears the abort listener, which is exactly the intent.
  if (budget <= 0) {
    job.detach('background')
    return adoptTask(request, runtime, job, request.command, request.cwd, 0)
  }

  const winner = await Promise.race([
    job.done.then((result) => ({ kind: 'done' as const, result })),
    delay(budget).then(() => ({ kind: 'budget' as const })),
  ])

  if (winner.kind === 'done') {
    return {
      execution: winner.result,
      isError:
        winner.result.timedOut || (winner.result.exitCode !== 0 && winner.result.exitCode !== null),
    }
  }
  // The process may have exited between the timer firing and this line.
  if (job.settled) {
    const result = await job.done
    return {
      execution: result,
      isError: result.timedOut || (result.exitCode !== 0 && result.exitCode !== null),
    }
  }
  job.detach('deadline')
  return adoptTask(request, runtime, job, request.command, request.cwd, budget)
}

/**
 * The wait in force: a ceiling, not a suggestion.
 *
 * The model may ask for LESS than `foregroundMs` (a query it knows is quick),
 * but never for more. Observed sessions passed `timeoutMs` values of five to
 * thirty minutes to "give the build time", which is precisely the blocking the
 * budget exists to remove — the number was being read as the command's
 * lifetime. Anything above the configured budget now detaches on schedule; the
 * process keeps running either way, so nothing is lost.
 */
function foregroundBudget(
  request: ShellBudgetRequest,
  target: ShellTarget,
  foregroundMs: number,
): number {
  if (request.background) return 0
  const ceiling = Math.max(0, foregroundMs)
  const override = request.timeoutMs
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.min(Math.floor(override), ceiling)
  }
  if (isWatchCommand(request.command, target.flavor)) {
    return Math.min(ceiling, WATCH_FOREGROUND_MS)
  }
  return ceiling
}

async function adoptTask(
  request: ShellBudgetRequest,
  runtime: ShellTaskRuntime,
  job: ShellJob,
  command: string,
  cwd: string,
  budget: number,
): Promise<ShellExecutionOutcome> {
  const tail = job.tail(DEFAULT_MAX_OUTPUT)
  const task = await runtime.tasks.adopt({
    job,
    command,
    cwd,
    ...(request.sessionId ? { sessionId: request.sessionId } : {}),
    ...(request.origin ? { origin: request.origin } : {}),
    ...(request.notify != null ? { notify: request.notify } : {}),
  })
  return {
    execution: {
      exitCode: null,
      // `timedOut` is about the PROCESS. It is still running, so the honest
      // answer is "not timed out" — the caller says `task` instead.
      timedOut: false,
      truncated: tail.truncated,
      stdout: tail.stdout,
      stderr: tail.stderr,
      task: { id: task.id, status: 'running' },
      foregroundMs: budget,
      hint:
        `命令已转入后台任务 ${task.id}（前台等待 ${Math.round(budget / 1000)}s）。` +
        `进程继续运行，结束后会自动通知本会话；也可用 cmd::task action=output|status|kill ` +
        `taskId=${task.id} 查看进度或终止。不要再重复执行同一条命令。`,
    },
    // A detached call is not a failure. Reporting it as one made models retry
    // the long build immediately, which is the behaviour this feature removes.
    isError: false,
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}
