// agent/run-shell.ts — subprocess shell exec (pwsh-native on Windows, /bin/sh elsewhere).
// Fork-adapted from agent-service's shared/run-shell, minus cgroup/systemd/logger.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { capHeadTail, decodeShellOutput } from './shell-output.js'

export interface RunShellOptions {
  command: string
  cwd?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
  env?: Record<string, string>
}

export interface RunShellResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
}

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_OUTPUT = 32_768

const WATCH_COMMAND_RE =
  /(?:^|\s)(tail\s+(-f|--follow|\d)|npm\s+run\s+(dev|start|serve)|pnpm\s+(dev|start|serve)|yarn\s+(dev|start|serve)|sleep\s+(\d+|\S)|watch\s|nodemon|ts-node-dev|vite)(?:\s|$)/

export function isWatchCommand(command: string): boolean {
  return WATCH_COMMAND_RE.test(command)
}

const isWin = process.platform === 'win32'

/** Quote args per target shell (pwsh: `'` → `''`; POSIX: `'` → `'\''`). */
export function shellQuote(value: string): string {
  if (isWin) return `'${value.replace(/'/g, `''`)}'`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** pwsh prelude: UTF-8 output, stop on cmdlet error, keep last native exit code. */
function wrapPwshCommand(command: string): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    command,
    'exit $LASTEXITCODE',
  ].join('\n')
}

/** pwsh -EncodedCommand: UTF-16LE Base64 (no quoting ambiguity / injection surface). */
function encodePwshCommand(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64')
}

function resolveWindowsShell(env: NodeJS.ProcessEnv): string {
  const preferred = (env.WAW_SHELL_EXECUTABLE ?? '').trim()
  if (preferred === 'cmd') return process.env.ComSpec ?? 'cmd.exe'
  if (preferred === 'bash') return 'bash.exe'
  if (preferred && preferred !== 'pwsh') return preferred
  return env.WAW_PWSH_PATH?.trim() || 'pwsh.exe'
}

function spawnWindowsShell(command: string, env: NodeJS.ProcessEnv, cwd?: string): ChildProcess {
  const shell = resolveWindowsShell(env)
  const name = shell.toLowerCase()
  if (
    name === 'cmd' ||
    name === 'cmd.exe' ||
    name.endsWith('\\cmd.exe') ||
    name.endsWith('/cmd.exe')
  ) {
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
  const watch = options.timeoutMs == null && isWatchCommand(options.command)
  const timeoutMs = options.timeoutMs ?? (watch ? 5_000 : DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  return new Promise((resolve) => {
    const env = { ...process.env, ...options.env }
    const child = isWin
      ? spawnWindowsShell(options.command, env, options.cwd)
      : spawn(options.command, { shell: true, cwd: options.cwd, env, detached: true })

    let stdout = ''
    let stderr = ''
    /** Raw characters the buffer's middle fold discarded, per stream. */
    let outDropped = 0
    let errDropped = 0
    let timedOut = false
    let settled = false

    const killTree = (sig: NodeJS.Signals): void => {
      if (typeof child.pid !== 'number') {
        child.kill(sig)
        return
      }
      if (isWin) {
        const pid = child.pid
        // taskkill /T /F must precede child.kill — killing the root first leaves
        // grandchildren (e.g. ping/tail) holding the stdout pipe and hanging close().
        execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], (err) => {
          if (err) child.kill('SIGKILL')
        })
        if (sig === 'SIGKILL') {
          setTimeout(() => {
            try {
              child.kill('SIGKILL')
            } catch {
              /* already gone */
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

    /**
     * Accumulate RAW output, folding the middle when it grows past the cap.
     *
     * Raw, because decoding happens at the end: an escape sequence can straddle
     * two chunks, so sanitizing here would leave half-decoded fragments.
     *
     * Folding the MIDDLE is what keeps a long failure diagnosable: stopping at the
     * cap (the first version) discarded the last bytes at capture time, which for a
     * failing command is exactly the line that says what went wrong. Memory stays
     * bounded either way; the difference is which end survives.
     */
    const RAW_KEEP = Math.max(4096, maxOutputBytes * 4)
    const fold = (raw: string, chunk: string): { text: string; dropped: number } => {
      const combined = raw + chunk
      if (combined.length <= RAW_KEEP) return { text: combined, dropped: 0 }
      const half = Math.floor(RAW_KEEP / 2)
      const text = combined.slice(0, half) + combined.slice(combined.length - half)
      return { text, dropped: combined.length - text.length }
    }
    const append = (chunk: Buffer, target: 'out' | 'err'): void => {
      if (target === 'out') {
        const r = fold(stdout, chunk.toString('utf8'))
        stdout = r.text
        outDropped += r.dropped
      } else {
        const r = fold(stderr, chunk.toString('utf8'))
        stderr = r.text
        errDropped += r.dropped
      }
    }

    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      // Decode first, then cap: the budget is about what the READER gets, and a cut
      // applied to the wire form would count escape noise as content.
      const out = capHeadTail(decodeShellOutput(stdout), maxOutputBytes)
      const err = capHeadTail(decodeShellOutput(stderr), maxOutputBytes)
      // The fold's marker goes on AFTER decoding: a marker inside the raw text
      // would sit outside any <S> element of a CLIXML document and be unwrapped
      // away, leaving a silent cut.
      const note = (dropped: number) => (dropped > 0 ? `… [${dropped} chars dropped] …\n` : '')
      resolve({
        stdout: note(outDropped) + out.text,
        stderr: note(errDropped) + err.text,
        exitCode,
        timedOut,
        truncated: outDropped > 0 || errDropped > 0 || out.cut || err.cut,
      })
    }

    const onAbort = (): void => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }

    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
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
