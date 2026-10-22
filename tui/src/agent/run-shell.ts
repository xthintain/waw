// agent/run-shell.ts — subprocess shell exec (pwsh-native on Windows, POSIX shell elsewhere).
// Fork-adapted from agent-service's shared/run-shell, minus cgroup/systemd/logger.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { capHeadTail, decodeShellOutput } from './shell-output.js'
import { resolveShellTarget, type ShellFlavor, type ShellTarget } from './shell-target.js'

export interface RunShellOptions {
  command: string
  cwd?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
  env?: Record<string, string>
  /** Shell to run under. Defaults to the one the environment resolves to. */
  shell?: ShellTarget
  /**
   * This call is a background tool. An interrupt detaches it and leaves the
   * process running. A foreground call is killed; jobs it already put in the
   * background stay.
   */
  background?: boolean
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

/**
 * Commands that do not finish on their own.
 *
 * These get a short timeout so `tail -f` or a dev server returns what it printed
 * instead of blocking the UI for the full 30s. The names in it are the ones that
 * appear on both platforms (`npm run dev`, `pnpm dev`, `sleep`) plus each shell's own
 * followers — `tail -f` and `watch` are POSIX, `Get-Content -Wait` is the pwsh
 * spelling of the same idea, and leaving it out meant a pwsh `Get-Content -Wait`
 * hung for the entire default timeout.
 */
const COMMON_WATCH =
  'npm\\s+run\\s+(dev|start|serve)|pnpm\\s+(dev|start|serve)|yarn\\s+(dev|start|serve)|sleep\\s+(\\d+|\\S)|nodemon|ts-node-dev|vite'
const POSIX_WATCH = 'tail\\s+(-f|--follow|\\d)|watch\\s|less\\s|journalctl\\s+-f'
const PWSH_WATCH = 'Get-Content[^|]*-Wait|Wait-Event|Wait-Process|while\\s*\\(\\s*\\$true'

/**
 * A shell line that only launches background jobs and then exits.
 *
 * The last command must itself end with `&` (`sleep 30 &`). A later foreground
 * command (`sleep 30 & echo started`) is still the running tool: an interrupt
 * kills that shell, and the job it already put in the background stays.
 * `&&` and redirections (`2>&1`) are not job control.
 */
export function isBackgroundShellCommand(command: string): boolean {
  const segments = command
    .split(/[;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
  const last = segments[segments.length - 1] ?? ''
  const stripped = last
    .replace(/\d*>&?\d*/g, '')
    .replace(/&>/g, '')
    .trim()
  return /[^&]&$/.test(stripped) || stripped === '&'
}

export function isWatchCommand(command: string, flavor: ShellFlavor = 'posix'): boolean {
  const extra = flavor === 'pwsh' ? PWSH_WATCH : POSIX_WATCH
  return new RegExp(`(?:^|\\s)(?:${COMMON_WATCH}|${extra})(?:\\s|$)`, 'i').test(command)
}

const isWin = process.platform === 'win32'

/**
 * Quote one argument for the target shell.
 *
 * One character differs (`'` → `''` in pwsh, `'` → `'\''` in POSIX) but it is the
 * character that decides whether an argument survives, so it is asked of the target
 * rather than of the platform the process happens to run on.
 */
export function shellQuote(value: string, flavor: ShellFlavor = isWin ? 'pwsh' : 'posix'): string {
  if (flavor === 'pwsh') return `'${value.replace(/'/g, `''`)}'`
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

/**
 * Start the shell for one command, without a shell-in-the-middle.
 *
 * Both branches spawn an explicit program with an explicit argv. That is the point:
 * `spawn(cmd, { shell: true })` delegates the choice to `/bin/sh` and makes
 * `WAW_SHELL_EXECUTABLE` a lie on Linux — the setting existed, the panel offered it,
 * and the command ran under `sh` regardless. Naming the executable here is what makes
 * the switch real on both platforms.
 */
function spawnInShell(
  command: string,
  target: ShellTarget,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): ChildProcess {
  if (target.flavor === 'posix') {
    return spawn(target.executable, [...target.argv, command], {
      cwd,
      env,
      windowsHide: true,
      // Its own process group, so a timeout can kill the whole tree: without it, an
      // orphan (a `tail -f` the command left behind) holds the stdout pipe and
      // `close` never fires, hanging the promise until the timeout that already ran.
      detached: true,
    })
  }
  return spawn(
    target.executable,
    [...target.argv, '-EncodedCommand', encodePwshCommand(wrapPwshCommand(command))],
    { cwd, env, windowsHide: true },
  )
}

export function runShell(options: RunShellOptions): Promise<RunShellResult> {
  const env = { ...process.env, ...options.env }
  // Resolved per call, which is what makes `/config → shell` take effect on the very
  // next tool call rather than the next run. Resolved BEFORE the watch check, because
  // what counts as a follower depends on which shell is running.
  const target = options.shell ?? resolveShellTarget(env)
  const background = options.background === true || isBackgroundShellCommand(options.command)
  const watch = options.timeoutMs == null && isWatchCommand(options.command, target.flavor)
  const timeoutMs = options.timeoutMs ?? (watch ? 5_000 : DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  return new Promise((resolve) => {
    const child = spawnInShell(options.command, target, env, options.cwd)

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
      // Windows kills by parent/child relationship (taskkill /T), POSIX by process
      // group (the negative pid) — the group exists because the spawn above asked for
      // `detached`. Same goal, two mechanisms, decided by the shell target rather than
      // by re-deriving the platform.
      if (target.flavor === 'pwsh' || isWin) {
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
        // The group can be gone already (or the kill raced its exit); the process
        // itself is the narrower fallback, not a second attempt at the same thing.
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

    // Drop our pipe ends so a background child that inherited them cannot hold
    // `close` open after the shell itself is gone.
    const releasePipes = (): void => {
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.stdin?.destroy()
    }

    /**
     * Interrupt kills the shell process only.
     *
     * The shell takes its foreground job with it. A job it already started with
     * `&` is a different process and is left running — that is a background
     * tool, not the one this call is blocked on. Timeout still uses `killTree`,
     * because an orphan holding the pipe would otherwise hang the call.
     */
    const killForeground = (): void => {
      if (background) {
        child.unref()
        releasePipes()
        finish(null)
        return
      }
      try {
        child.kill('SIGTERM')
      } catch {
        /* already gone */
      }
      releasePipes()
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }, 500).unref()
    }

    const onAbort = (): void => {
      timedOut = true
      killForeground()
    }

    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      if (background) {
        child.unref()
        releasePipes()
        finish(null)
        return
      }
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
