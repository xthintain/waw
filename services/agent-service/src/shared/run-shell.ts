// runShell：子进程执行，支持超时、AbortSignal、输出截断。
// Windows 走 pwsh 7.5+ 原生执行（argv 直启 + -EncodedCommand + windowsHide，不弹窗）；POSIX 保持 /bin/sh 原逻辑。
import { spawn, execFile, type ChildProcess } from 'node:child_process'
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

// Windows 走 pwsh 原生执行路径（见 spawnWindowsShell）；POSIX 分支保持原样
const isWin = process.platform === 'win32'

/**
 * 参数单引号转义（按目标 shell 语义）：
 * - win32/pwsh：`'` → `''`（pwsh 单引号内不插值，`$`/反引号无需处理）
 * - POSIX：保持原转义（`'` → `'\''`）。注意 ssh-remote 拼远端 bash 命令用其本地 quote，与此无关。
 */
export function shellQuote(value: string): string {
  if (isWin) {
    return `'${value.replace(/'/g, `''`)}'`
  }
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Windows 下选择 shell 执行器（env 优先；默认 pwsh 7.5+）：
 * - `WAW_SHELL_EXECUTABLE`：'pwsh' | 'cmd' | 'bash' 或可执行文件绝对路径（来自 vscode 侧 settings.shell）；
 * - `WAW_PWSH_PATH`：pwsh 可执行文件绝对路径（排空 PATH 依赖场景）。
 */
function resolveWindowsShell(env: NodeJS.ProcessEnv): string {
  const preferred = (env.WAW_SHELL_EXECUTABLE ?? '').trim()
  if (preferred === 'cmd') return process.env.ComSpec ?? 'cmd.exe'
  if (preferred === 'bash') return 'bash.exe'
  if (preferred && preferred !== 'pwsh') return preferred
  return env.WAW_PWSH_PATH?.trim() || 'pwsh.exe'
}

/**
 * pwsh 脚本包裹（实测行为，见 memory pwsh-spawn-windows-gotchas）：
 * - `[Console]::OutputEncoding=UTF8`：中文 Windows 下 pwsh 管道输出默认 GBK，须显式转 UTF-8；
 * - `$ErrorActionPreference='Stop'`：cmdlet 错误终止脚本（退出码 1），对齐 bash 非零语义；
 * - `exit $LASTEXITCODE`：保真最后一条原生命令的退出码（显式 `exit 3` 语义不变）。
 */
function wrapPwshCommand(command: string): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    command,
    'exit $LASTEXITCODE',
  ].join('\n')
}

/** pwsh `-EncodedCommand` 参数：UTF-16LE Base64（官方推荐复杂命令形态，无引号歧义/注入面）。 */
function encodePwshCommand(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64')
}

/**
 * Windows 执行器 spawn：argv 直启（无 shell 拼接层），-EncodedCommand 承载完整脚本，windowsHide 隐藏控制台窗口。
 * 不可用 detached：实测 pwsh + detached 会丢管道输出；进程树终止由 taskkill /T 承担（不依赖进程组）。
 */
function spawnWindowsShell(command: string, env: NodeJS.ProcessEnv, cwd?: string): ChildProcess {
  const shell = resolveWindowsShell(env)
  const name = shell.toLowerCase()
  if (
    name === 'cmd' ||
    name === 'cmd.exe' ||
    name.endsWith('\\cmd.exe') ||
    name.endsWith('/cmd.exe')
  ) {
    // cmd 兜底（用户显式选择）：/d /s /c 与原 shell:true 行为一致
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd,
      env,
      windowsHide: true,
    })
  }
  if (
    name === 'bash' ||
    name === 'bash.exe' ||
    name.endsWith('\\bash.exe') ||
    name.endsWith('/bash.exe')
  ) {
    // Git Bash 兜底（用户显式选择；MSYS 参数转换是已知取舍）
    return spawn('bash.exe', ['-c', command], { cwd, env, windowsHide: true })
  }
  return spawn(
    shell,
    [
      '-NoProfile',
      '-NoLogo',
      '-NonInteractive',
      '-EncodedCommand',
      encodePwshCommand(wrapPwshCommand(command)),
    ],
    { cwd, env, windowsHide: true },
  )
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
      : isWin
        ? spawnWindowsShell(options.command, env, options.cwd)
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
      if (isWin) {
        // Windows 树杀（taskkill /T 基于父子关系，不依赖进程组）。实测铁律（见 memory pwsh-spawn-windows-gotchas）：
        // ① 无窗口控制台进程（windowsHide）对优雅段 taskkill /T（无 /F）必报"只能强制终止"——优雅信号在
        //    Windows 本就不存在（Node kill 即 TerminateProcess），故直接 /T /F；
        // ② /T /F 必须先于 child.kill——根进程一死即枚举不到子树，孙进程（如 ping/tail）存活并继续持有
        //    stdout 管道，导致 close 永不触发、Promise 挂死；
        // ③ child.kill 仅作 taskkill 失败后的兜底。
        const pid = child.pid
        const force = sig === 'SIGKILL'
        execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], (err) => {
          if (err) child.kill('SIGKILL')
        })
        if (force) {
          setTimeout(() => {
            try {
              child.kill('SIGKILL')
            } catch {
              /* 已退出 */
            }
          }, 100).unref()
        }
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
