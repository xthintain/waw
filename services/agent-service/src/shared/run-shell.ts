// runShell：子进程执行，支持超时、AbortSignal、输出截断。
import { spawn } from 'node:child_process'
import { attachPidToCgroup } from './cgroup'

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

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_OUTPUT = 32_768

/** POSIX 单引号转义，供拼进 shell 命令的参数。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function runShell(options: RunShellOptions): Promise<RunShellResult> {
  const timeoutMs =
    options.timeoutMs ?? Number(process.env.SHELL_EXEC_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS)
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
        })

    if (!options.systemdSlice && typeof child.pid === 'number') {
      attachPidToCgroup(options.cgroupPath, child.pid)
    }

    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let settled = false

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
      resolve({ stdout, stderr, exitCode, timedOut, truncated })
    }

    const onAbort = (): void => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 500).unref()
    }

    if (options.signal?.aborted) {
      onAbort()
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 500).unref()
    }, timeoutMs)

    child.stdout?.on('data', (c: Buffer) => append(c, 'out'))
    child.stderr?.on('data', (c: Buffer) => append(c, 'err'))
    child.on('error', (err) => {
      stderr = `${stderr}\n${err.message}`.trim()
      finish(1)
    })
    child.on('close', (code) => finish(code))
  })
}
