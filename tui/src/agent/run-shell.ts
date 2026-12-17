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

/**
 * What the deadline does when it fires.
 *
 * `kill` and `legacy-background` are the pin the old `runShell` promise settled
 * on. `detach` keeps the process alive for a task to adopt; `none` leaves the
 * deadline to the caller (the shell tool's foreground budget, which is about
 * how long the conversation waits, not how long the process may live).
 */
export type ShellDeadlineAction = 'kill' | 'legacy-background' | 'detach' | 'none'

export type ShellDetachReason = 'deadline' | 'background' | 'requested'

export interface ShellTail {
  stdout: string
  stderr: string
  truncated: boolean
  totalOut: number
  totalErr: number
}

/**
 * One running shell, addressed by its owner rather than by a promise.
 *
 * The promise form (`runShell`) can only answer "did it finish"; a background
 * task needs to ask "what has it printed so far", "stop waiting but keep it
 * alive" and "kill it" while it is still running. Both forms share this
 * implementation so there is exactly one place that owns pipes and process
 * groups.
 */
export interface ShellJob {
  readonly pid: number | undefined
  /** Settles when the process exits — whether or not anyone is still waiting. */
  readonly done: Promise<RunShellResult>
  /** The conversation-facing wait. A detach resolves it early, leaving `done` running. */
  readonly foreground: Promise<RunShellResult>
  readonly settled: boolean
  readonly detached: boolean
  /** Raw chunks from now on, before they enter the tail ring. Returns an unsubscribe. */
  onOutput(listener: (stream: 'out' | 'err', chunk: Buffer) => void): () => void
  /** Decoded tail of what the process printed so far (bounded, newest end kept). */
  tail(maxBytes?: number): ShellTail
  /** Stop waiting; keep reading pipes and keep the process. */
  detach(reason?: ShellDetachReason): void
  /** Kill the process tree. `abort` keeps today's interrupt rule (shell only). */
  kill(reason?: 'abort' | 'deadline' | 'task-kill' | 'max-runtime' | 'shutdown'): void
}

export interface SpawnShellJobOptions extends RunShellOptions {
  /** Default: legacy-background for `background`, kill otherwise. */
  onDeadline?: ShellDeadlineAction
}

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_OUTPUT = 32_768

/**
 * Raw characters kept per stream for `tail()`.
 *
 * Separate from `RAW_KEEP` (which feeds the foreground result, with its middle
 * folded): a task view is read from the END, so folding its middle would throw
 * away exactly the lines a running build is printing.
 */
export const DEFAULT_TAIL_CHARS = 65_536

/** How long to wait for `close` after `exit` before giving up on the pipes. */
const PIPE_DRAIN_GRACE_MS = 500

/**
 * Commands that do not finish on their own.
 *
 * These get a short timeout so `tail -f` or a dev server returns what it printed
 * instead of blocking the UI for the full 30s. The names in it are the ones that
 * appear on both platforms (`npm run dev`, `pnpm dev`) plus each shell's own
 * followers — `tail -f` and `watch` are POSIX, `Get-Content -Wait` is the pwsh
 * spelling of the same idea, and leaving it out meant a pwsh `Get-Content -Wait`
 * hung for the entire default timeout.
 *
 * `sleep` is deliberately NOT here. A finite sleep ended by itself; treating it
 * as a follower gave `sleep 180` a 5s budget, which is the one shape the
 * foreground-budget feature exists for.
 */
const COMMON_WATCH =
  'npm\\s+run\\s+(dev|start|serve)|pnpm\\s+(dev|start|serve)|yarn\\s+(dev|start|serve)|nodemon|ts-node-dev|vite'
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

const PWSH_SMART_QUOTES = /[‘’‚‛“”„‟]/

/**
 * Quote one argument for the target shell.
 *
 * One character differs (`'` → `''` in pwsh, `'` → `'\''` in POSIX) but it is the
 * character that decides whether an argument survives, so it is asked of the target
 * rather than of the platform the process happens to run on.
 *
 * PowerShell also treats the Unicode smart quotes as quote delimiters (and rewrites
 * them). Inside a single-quoted literal a smart single quote ends the string, so any
 * such character is emitted as `[char]0xXXXX` and concatenated in an expression —
 * no quoting ambiguity and no normalization of the value.
 */
export function shellQuote(value: string, flavor: ShellFlavor = isWin ? 'pwsh' : 'posix'): string {
  if (flavor === 'pwsh') {
    if (!PWSH_SMART_QUOTES.test(value)) return `'${value.replace(/'/g, `''`)}'`
    const parts: string[] = []
    let run = ''
    const flush = (): void => {
      if (!run) return
      parts.push(`'${run.replace(/'/g, `''`)}'`)
      run = ''
    }
    for (const ch of value) {
      if (PWSH_SMART_QUOTES.test(ch)) {
        flush()
        const hex = ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
        parts.push(`[char]0x${hex}`)
      } else {
        run += ch
      }
    }
    flush()
    return `(${parts.length === 0 ? "''" : parts.join(' + ')})`
  }
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The curl to call on this platform.
 *
 * Windows PowerShell 5.1 resolves a bare `curl` to the `Invoke-WebRequest`
 * alias, which understands none of `-sS -L --max-time`. Windows 10 1803+ ships
 * the real thing as `System32\curl.exe`; naming the `.exe` makes one command
 * line work under both 5.1 and 7.x.
 */
export function curlBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'curl.exe' : 'curl'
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
    // cmd's /S rule strips the first and last quote of the command string, so a command
    // that itself starts with a quoted path (`"C:\Program Files\node.exe" -e …`) loses
    // its own quotes and only `C:\Program` gets executed. Adding one outer pair — what
    // Node's own shell:true does — gives /S something to strip.
    const wrapped = target.name === 'cmd' ? `"${command}"` : command
    return spawn(target.executable, [...target.argv, wrapped], {
      cwd,
      env,
      windowsHide: true,
      // cmd.exe /c takes the rest of the line as the command; letting libuv
      // quote/escape it rewrites `"C:\Program Files\x"` into broken quoting. Pass
      // the command verbatim and let cmd parse its own syntax.
      windowsVerbatimArguments: target.name === 'cmd',
      // Its own process group, so a timeout can kill the whole tree: without it, an
      // orphan (a `tail -f` the command left behind) holds the stdout pipe and
      // `close` never fires, hanging the promise until the timeout that already ran.
      //
      // POSIX only: on Windows a detached `cmd.exe` starts without a console, and any
      // program it launches (git, node, where — every external command) then writes
      // to a console instead of the pipe, so the output arrives empty while `echo` and
      // `type` still work. Windows kills the tree with `taskkill /T` instead, which
      // does not need a process group.
      detached: !isWin,
    })
  }
  return spawn(
    target.executable,
    [...target.argv, '-EncodedCommand', encodePwshCommand(wrapPwshCommand(command))],
    { cwd, env, windowsHide: true },
  )
}

/** Keep the NEWEST end of a tail, with a marker saying what was dropped. */
function lastChars(text: string, cap: number): { text: string; cut: boolean } {
  if (text.length <= cap) return { text, cut: false }
  const marker = `… [${text.length - cap} chars dropped] …\n`
  return { text: marker + text.slice(text.length - cap), cut: true }
}

export function spawnShellJob(options: SpawnShellJobOptions): ShellJob {
  const env = { ...process.env, ...options.env }
  // Resolved per call, which is what makes `/config → shell` take effect on the very
  // next tool call rather than the next run. Resolved BEFORE the watch check, because
  // what counts as a follower depends on which shell is running.
  const target = options.shell ?? resolveShellTarget(env)
  const background = options.background === true || isBackgroundShellCommand(options.command)
  const onDeadline = options.onDeadline ?? (background ? 'legacy-background' : 'kill')
  const watch = options.timeoutMs == null && isWatchCommand(options.command, target.flavor)
  const timeoutMs = options.timeoutMs ?? (watch ? 5_000 : DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  const child = spawnInShell(options.command, target, env, options.cwd)

  let stdout = ''
  let stderr = ''
  /** Raw characters the buffer's middle fold discarded, per stream. */
  let outDropped = 0
  let errDropped = 0
  /** Tail rings for `tail()` — newest end kept, decoded only when read. */
  let tailOut = ''
  let tailErr = ''
  let totalOut = 0
  let totalErr = 0
  let timedOut = false
  let state: 'foreground' | 'detached' | 'settled' = 'foreground'
  /** Settling does not un-detach: the task view asks this after the process is gone. */
  let everDetached = false
  let exitCode: number | null = null
  let timer: NodeJS.Timeout | null = null
  let drainTimer: NodeJS.Timeout | null = null
  const listeners = new Set<(stream: 'out' | 'err', chunk: Buffer) => void>()

  let resolveDone!: (r: RunShellResult) => void
  const done = new Promise<RunShellResult>((resolve) => {
    resolveDone = resolve
  })
  let resolveForeground!: (r: RunShellResult) => void
  const foreground = new Promise<RunShellResult>((resolve) => {
    resolveForeground = resolve
  })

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
  const TAIL_KEEP = DEFAULT_TAIL_CHARS * 2
  const fold = (raw: string, chunk: string): { text: string; dropped: number } => {
    const combined = raw + chunk
    if (combined.length <= RAW_KEEP) return { text: combined, dropped: 0 }
    const half = Math.floor(RAW_KEEP / 2)
    const text = combined.slice(0, half) + combined.slice(combined.length - half)
    return { text, dropped: combined.length - text.length }
  }
  /** Tail rings keep the newest end; the old end is what a reader never wants. */
  const appendTail = (raw: string, chunk: string): string => {
    const combined = raw + chunk
    return combined.length <= TAIL_KEEP ? combined : combined.slice(combined.length - TAIL_KEEP)
  }
  const append = (chunk: Buffer, target: 'out' | 'err'): void => {
    const text = chunk.toString('utf8')
    if (target === 'out') {
      const r = fold(stdout, text)
      stdout = r.text
      outDropped += r.dropped
      tailOut = appendTail(tailOut, text)
      totalOut += chunk.byteLength
    } else {
      const r = fold(stderr, text)
      stderr = r.text
      errDropped += r.dropped
      tailErr = appendTail(tailErr, text)
      totalErr += chunk.byteLength
    }
    for (const listener of listeners) listener(target, chunk)
  }

  const result = (code: number | null): RunShellResult => {
    // Decode first, then cap: the budget is about what the READER gets, and a cut
    // applied to the wire form would count escape noise as content.
    const out = capHeadTail(decodeShellOutput(stdout), maxOutputBytes)
    const err = capHeadTail(decodeShellOutput(stderr), maxOutputBytes)
    // The fold's marker goes on AFTER decoding: a marker inside the raw text
    // would sit outside any <S> element of a CLIXML document and be unwrapped
    // away, leaving a silent cut.
    const note = (dropped: number) => (dropped > 0 ? `… [${dropped} chars dropped] …\n` : '')
    return {
      stdout: note(outDropped) + out.text,
      stderr: note(errDropped) + err.text,
      exitCode: code,
      timedOut,
      truncated: outDropped > 0 || errDropped > 0 || out.cut || err.cut,
    }
  }

  const finish = (code: number | null): void => {
    if (state === 'settled') return
    state = 'settled'
    if (timer) clearTimeout(timer)
    if (drainTimer) clearTimeout(drainTimer)
    options.signal?.removeEventListener('abort', onAbort)
    listeners.clear()
    const settled = result(code)
    resolveDone(settled)
    if (!everDetached) resolveForeground(settled)
  }

  // Drop our pipe ends so a background child that inherited them cannot hold
  // `close` open after the shell itself is gone.
  const releasePipes = (): void => {
    child.stdout?.destroy()
    child.stderr?.destroy()
    child.stdin?.destroy()
  }

  /** Resolve the foreground wait now; `done` keeps running for whoever adopted it. */
  const detach = (_reason: ShellDetachReason = 'requested'): void => {
    if (state !== 'foreground') return
    state = 'detached'
    everDetached = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    // Pipes stay attached on purpose: a detached job is still being read (its
    // output is the task's log), and releasing them here would hand the child
    // EPIPE and end the command the user asked to keep running.
    options.signal?.removeEventListener('abort', onAbort)
    resolveForeground(result(null))
  }

  /**
   * Kill the shell process.
   *
   * `abort` (the user stopping the run) stops the command the user is waiting
   * on. On POSIX that is the shell plus its foreground job, and a job started
   * with `&` stays. On Windows there is no such split — killing `pwsh.exe` does
   * not reach the native child it runs — so abort uses the same `taskkill /T`
   * tree kill as the other reasons there, accepting that background jobs die
   * too. Every other reason kills the whole tree on both platforms.
   */
  const kill = (reason: 'abort' | 'deadline' | 'task-kill' | 'max-runtime' | 'shutdown') => {
    if (state === 'settled') return
    if (reason === 'abort') {
      if (isWin) {
        killTree('SIGTERM')
      } else {
        try {
          child.kill('SIGTERM')
        } catch {
          /* already gone */
        }
      }
      releasePipes()
      setTimeout(() => {
        if (isWin) {
          killTree('SIGKILL')
          return
        }
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }, 500).unref()
      return
    }
    killTree('SIGTERM')
    setTimeout(() => killTree('SIGKILL'), 500).unref()
  }

  const onAbort = (): void => {
    if (state !== 'foreground') return
    timedOut = true
    if (onDeadline === 'legacy-background' || background) {
      child.unref()
      releasePipes()
      finish(null)
      return
    }
    kill('abort')
  }

  if (options.signal?.aborted) onAbort()
  else options.signal?.addEventListener('abort', onAbort, { once: true })

  if (onDeadline !== 'none') {
    timer = setTimeout(() => {
      if (state !== 'foreground') return
      if (onDeadline === 'detach') {
        detach('deadline')
        return
      }
      timedOut = true
      if (onDeadline === 'legacy-background') {
        child.unref()
        releasePipes()
        finish(null)
        return
      }
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }, timeoutMs)
  }

  child.stdout?.on('data', (c: Buffer) => append(c, 'out'))
  child.stderr?.on('data', (c: Buffer) => append(c, 'err'))
  child.on('error', (err) => {
    stderr = `${stderr}\n${err.message}`.trim()
    finish(1)
  })
  // A grandchild can inherit stdout and keep it open after the shell exits; without
  // this the job would sit "running" forever with nothing left to print.
  child.on('exit', (code) => {
    exitCode = code
    drainTimer = setTimeout(() => {
      releasePipes()
      finish(code ?? exitCode)
    }, PIPE_DRAIN_GRACE_MS)
    drainTimer.unref()
  })
  child.on('close', (code) => finish(code ?? exitCode))

  return {
    pid: typeof child.pid === 'number' ? child.pid : undefined,
    done,
    foreground,
    get settled() {
      return state === 'settled'
    },
    get detached() {
      return everDetached
    },
    onOutput(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    tail(maxBytes = DEFAULT_MAX_OUTPUT) {
      const out = lastChars(decodeShellOutput(tailOut.slice(-TAIL_KEEP)), maxBytes)
      const err = lastChars(decodeShellOutput(tailErr.slice(-TAIL_KEEP)), maxBytes)
      return {
        stdout: out.text,
        stderr: err.text,
        truncated: out.cut || err.cut,
        totalOut,
        totalErr,
      }
    },
    detach,
    kill,
  }
}

export function runShell(options: RunShellOptions): Promise<RunShellResult> {
  return spawnShellJob(options).foreground
}
