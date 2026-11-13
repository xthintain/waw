import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { rootLogger } from '@desktop/shared/logger'
import { attachPidToCgroup } from '@desktop/shared/cgroup'

const log = rootLogger.child({ module: 'spawn-workflow-worker' })

export interface SpawnWorkflowWorkerOptions {
  jobPath: string
  systemdSlice?: string
  cgroupPath?: string
  signal: AbortSignal
  env?: NodeJS.ProcessEnv
  timeoutMs: number
}

export interface SpawnWorkflowWorkerResult {
  exitCode: number | null
  timedOut: boolean
  pid?: number
  stderr: string
}

/**
 * Transient units do NOT inherit the caller's environment. `--setenv=NAME`
 * forwards the calling process's value over D-Bus without putting secrets in
 * systemd-run's argv.
 */
export function systemdEnvArgs(env: NodeJS.ProcessEnv): string[] {
  // Process environments can carry names systemd rejects (e.g. `SENTRY-TRACE`).
  return Object.keys(env)
    .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map((name) => `--setenv=${name}`)
}

function resolveWorkerScript(): string {
  const candidates = [
    join(__dirname, 'worker-main.js'),
    join(process.cwd(), 'dist/workflow/worker/worker-main.js'),
    join(process.cwd(), 'services/agent-service/dist/workflow/worker/worker-main.js'),
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  throw new Error(`workflow worker script not found; tried: ${candidates.join(', ')}`)
}

/** 在 sandbox slice/cgroup 内拉起完整 worker 进程 */
export function spawnWorkflowWorker(
  options: SpawnWorkflowWorkerOptions,
): Promise<SpawnWorkflowWorkerResult> {
  const workerScript = resolveWorkerScript()
  const env = {
    ...process.env,
    ...options.env,
    WAW_WORKFLOW_WORKER: '1',
    // worker 默认不连 Redis，避免无响应挂起
    REDIS_ENABLED: process.env.WAW_WORKFLOW_WORKER_REDIS === '1' ? process.env.REDIS_ENABLED : '0',
  }

  return new Promise((resolve) => {
    let child: ChildProcess
    if (options.systemdSlice) {
      child = spawn(
        'systemd-run',
        [
          '--user',
          '--pipe',
          '--wait',
          '--collect',
          ...systemdEnvArgs(env),
          `--slice=${options.systemdSlice}`,
          // 必须在 agent-service 根目录，否则 workspace 包解析失败
          `--working-directory=${process.cwd()}`,
          process.execPath,
          workerScript,
          options.jobPath,
        ],
        { env, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    } else {
      child = spawn(process.execPath, [workerScript, options.jobPath], {
        cwd: process.cwd(),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      if (typeof child.pid === 'number') {
        attachPidToCgroup(options.cgroupPath, child.pid)
      }
    }

    let stderr = ''
    let timedOut = false
    let settled = false
    const pid = child.pid

    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal.removeEventListener('abort', onAbort)
      resolve({ exitCode, timedOut, pid, stderr })
    }

    const killTree = (): void => {
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 2000).unref()
    }

    const onAbort = (): void => {
      timedOut = true
      killTree()
    }

    if (options.signal.aborted) {
      onAbort()
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, options.timeoutMs)

    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
    })
    child.stdout?.on('data', (c: Buffer) => {
      // worker 日志走 stderr/pino；stdout 仅透传排障
      const line = c.toString('utf8').trim()
      if (line) log.debug({ pid, line: line.slice(0, 500) }, 'worker stdout')
    })
    child.on('error', (err) => {
      stderr = `${stderr}\n${err.message}`.trim()
      finish(1)
    })
    child.on('close', (code) => finish(code))
  })
}
