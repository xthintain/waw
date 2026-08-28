// runShell：子进程执行，支持超时、AbortSignal、输出截断。
import { spawn } from 'node:child_process'
import { attachPidToCgroup } from './cgroup'
import { layerLogger } from './logger'

const log = layerLogger('run-shell', 'tool', 'basic')

export interface RunShellOptions {
  command: string
  cwd?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
  env?: Record<string, string>
  /** 若提供，将子进程 PID 挂入该 cgroup（仅在可写时有效） */
  cgroupPath?: string
  /**
   * systemd --user 瞬时 slice 名（如 waw-run-<uuid>.slice）。
   * 有值时经 systemd-run 在 slice 内启动，获得物理 MemoryMax/CPUQuota 隔离。
   */
  systemdSlice?: string
}

export interface RunShellResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
}

/** 长驻/跟随命令的较短超时（避免 tail -f / dev server 等阻塞 UI 到 30s） */
const DEFAULT_WATCH_TIMEOUT_MS = 5_000

/**
 * 检测可能阻塞的长驻/跟随命令（tail -f、dev server、watch、sleep 等）。
 * 命中则用较短超时，快速返回已收集输出。
 */
const WATCH_COMMAND_RE: RegExp =
  /(?:^|\s)(tail\s+(-f|--follow|\d)|npm\s+run\s+(dev|start|serve)|pnpm\s+(dev|start|serve)|yarn\s+(dev|start|serve)|sleep\s+(\d+|\S)|watch\s|nodemon|ts-node-dev|nest\s+start|vite)(?:\s|$)/

export function isWatchCommand(command: string): boolean {
  return WATCH_COMMAND_RE.test(command)
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_OUTPUT = 32_768

/** POSIX 单引号转义，供拼进 shell 命令的参数。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function runShell(options: RunShellOptions): Promise<RunShellResult> {
  const startedAt = Date.now()
  log.info({ cmdLen: options.command.length, cwd: options.cwd }, 'run shell start')
  const watch = options.timeoutMs == null && isWatchCommand(options.command)
  const timeoutMs =
    options.timeoutMs ??
    (watch
      ? Number(process.env.SHELL_EXEC_WATCH_TIMEOUT_MS ?? DEFAULT_WATCH_TIMEOUT_MS)
      : Number(process.env.SHELL_EXEC_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS))
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  return new Promise((resolve) => {
    const env = { ...process.env, ...options.env }
    const child = options.systemdSlice
      ? spawn(
          'systemd-run',
          [
            '--user',
            '--pipe',
            '--wait',
            '--collect',
            `--slice=${options.systemdSlice}`,
            ...(options.cwd ? [`--working-directory=${options.cwd}`] : []),
            '/bin/bash',
            '-lc',
            options.command,
          ],
          { env },
        )
      : spawn(options.command, {
          shell: true,
          cwd: options.cwd,
          env,
          // 独立进程组：超时/中断时可整组 kill，避免 sh 的孤儿子进程（如 tail -f）持有管道导致 close 永不触发
          detached: true,
        })

    if (!options.systemdSlice && typeof child.pid === 'number') {
      attachPidToCgroup(options.cgroupPath, child.pid)
    }

    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let settled = false

    // 终止整个进程组（detached 后 child.pid 为组长）；systemd-run 路径由其自身管理
    const killTree = (sig: NodeJS.Signals): void => {
      if (options.systemdSlice || typeof child.pid !== 'number') {
        child.kill(sig)
        return
      }
      try {
        process.kill(-child.pid, sig)
      } catch {
        child.kill(sig)
      }
    }

    const append = (chunk: Buffer, target: 'out' | 'err'): void => {
      if (truncated) return
      const text = chunk.toString('utf8')
      const current = target === 'out' ? stdout : stderr
      const combined = current + text
      if (Buffer.byteLength(combined, 'utf8') > maxOutputBytes) {
        const slice = combined.slice(0, maxOutputBytes)
        if (target === 'out') stdout = slice
        else stderr = slice
        truncated = true
      } else if (target === 'out') {
        stdout = combined
      } else {
        stderr = combined
      }
    }

    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      log.debug(
        {
          cmdLen: options.command.length,
          exitCode,
          timedOut,
          truncated,
          ms: Date.now() - startedAt,
        },
        'run shell done',
      )
      resolve({ stdout, stderr, exitCode, timedOut, truncated })
    }

    const onAbort = (): void => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }

    if (options.signal?.aborted) {
      onAbort()
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }, timeoutMs)

    child.stdout?.on('data', (c: Buffer) => append(c, 'out'))
    child.stderr?.on('data', (c: Buffer) => append(c, 'err'))
    child.on('error', (err) => {
      stderr = `${stderr}\n${err.message}`.trim()
      log.error({ cmdLen: options.command.length, err: err.message }, 'run shell spawn error')
      finish(1)
    })
    child.on('close', (code) => finish(code))
  })
}
