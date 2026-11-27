// runShell：子进程执行，支持超时、AbortSignal、输出截断。
// Windows 走 PowerShell 原生执行（argv 直启 + -EncodedCommand + windowsHide，不弹窗；pwsh 7 优先、
// 回退内置 5.1）；POSIX 保持 /bin/sh 原逻辑。
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { attachPidToCgroup } from './cgroup'
import { layerLogger } from './logger'
import { pickWindowsShell, probeOnPath } from './windows-shell'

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
 * 平台自带的 curl 可执行名。Windows 上必须点名 `curl.exe`：Windows PowerShell 5.1 里裸
 * `curl` 是 `Invoke-WebRequest` 的别名（`-sS -L --max-time` 一个都不认），而 Win10 1803+
 * 的 System32 自带真正的 curl.exe。显式写 `.exe` 让同一行命令在 5.1 与 7.x 下都成立。
 */
export function curlBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'curl.exe' : 'curl'
}

/**
 * 探测结果按「WAW_PWSH_PATH + PATH」缓存：每条命令都 readdir 一遍 PATH 不值得，
 * 而这两者不变时答案不变。
 */
const windowsShellCache = new Map<string, string>()

/**
 * Windows 下选择 shell 执行器（env 优先；默认按本机实际安装的 PowerShell）：
 * - `WAW_SHELL_EXECUTABLE`：'pwsh' | 'cmd' | 'bash' 或可执行文件绝对路径（来自 vscode 侧 settings.shell）；
 *   显式指定就是钉住，不探测；
 * - `WAW_PWSH_PATH`：pwsh 可执行文件绝对路径（排空 PATH 依赖场景）；
 * - 都未指定时探测 `pwsh.exe` → `powershell.exe`（原装 Windows 只有 5.1，见 windows-shell.ts）。
 */
function resolveWindowsShell(env: NodeJS.ProcessEnv): string {
  const preferred = (env.WAW_SHELL_EXECUTABLE ?? '').trim()
  if (preferred === 'cmd') return process.env.ComSpec ?? 'cmd.exe'
  if (preferred === 'bash') return 'bash.exe'
  if (preferred && preferred !== 'pwsh') return preferred
  if (preferred === 'pwsh') return env.WAW_PWSH_PATH?.trim() || 'pwsh.exe'
  const key = `${env.WAW_PWSH_PATH ?? ''}\u0000${env.PATH ?? env.Path ?? ''}`
  const cached = windowsShellCache.get(key)
  if (cached) return cached
  const shell = pickWindowsShell(env, (exe) => probeOnPath(exe, env))
  windowsShellCache.set(key, shell)
  return shell
}

/**
 * PowerShell 脚本包裹（实测行为，见 memory pwsh-spawn-windows-gotchas）：
 * - `[Console]::OutputEncoding=UTF8`：中文 Windows 下管道输出默认 GBK，须显式转 UTF-8；
 * - `$ProgressPreference='SilentlyContinue'`：内置 5.1 在重定向 stderr 上把进度写成一整段
 *   `#< CLIXML`（连 `echo hi` 都有「Preparing modules for first use」），pwsh 7 不会；
 *   不抑制的话每条成功的 cmdlet 命令都被模型读成「有错误输出」；
 * - `$ErrorActionPreference='Stop'`：cmdlet 错误终止脚本（退出码 1），对齐 bash 非零语义；
 * - `exit $LASTEXITCODE`：保真最后一条原生命令的退出码（显式 `exit 3` 语义不变）。
 */
function wrapPwshCommand(command: string): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    command,
    'exit $LASTEXITCODE',
  ].join('\n')
}

/** pwsh `-EncodedCommand` 参数：UTF-16LE Base64（官方推荐复杂命令形态，无引号歧义/注入面）。 */
function encodePwshCommand(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64')
}

/**
 * 模型看到的那句「执行环境」提示。必须说真正会跑的那个 PowerShell：钉死说 pwsh 7+，
 * 而机器上回退到内置 5.1 时，模型会写出 5.1 直接解析失败的语法（`&&` / 三元 / `??`）。
 */
export function shellKindHint(env: NodeJS.ProcessEnv = process.env): string {
  if (!isWin) return 'Linux 走 POSIX sh'
  const shell = resolveWindowsShell(env).toLowerCase()
  if (shell === 'cmd' || shell.endsWith('cmd.exe')) return 'Windows 走 cmd'
  if (shell === 'bash' || shell.endsWith('bash.exe')) return 'Windows 走 Git Bash'
  if (shell === 'powershell' || shell.endsWith('powershell.exe')) {
    return 'Windows 走 Windows PowerShell 5.1（无窗口；不支持 && / || / 三元 / ??）'
  }
  return 'Windows 走 pwsh 7+（无窗口）'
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
    // cmd 兜底（用户显式选择）：/d /s /c，与 Node 的 shell:true 同形——命令整串再套一层引号，
    // 因为 /s 规则会剥掉命令串的首尾引号：命令本身以 `"C:\Program Files\node.exe" -e …` 开头时，
    // 不套外层就被剥掉它自己的引号，只剩 `C:\Program` 去执行。套上后 /s 剥掉的正是这对外层。
    // 同时命令必须原样传给 cmd（windowsVerbatimArguments）：让 libuv 再转义一遍会把
    // `"C:\Program Files\x"` 改成 `\"C:\Program Files\x\"`，cmd 不认反斜杠转义，引号里的路径直接坏掉。
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
      cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: true,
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
