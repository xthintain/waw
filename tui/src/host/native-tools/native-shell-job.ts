// A `ShellJob` whose process lives in the Rust sidecar.
//
// The sidecar owns the child, its process group and its pipes. This class is
// the TS view: it polls the job, turns new raw chunks into `onOutput` events,
// and lets `execShellWithBudget` detach without killing the process.
import type { NativeShellJobPort } from '../../agent/desktop-ports/types.js'
import type {
  RunShellResult,
  ShellDetachReason,
  ShellJob,
  ShellTail,
  SpawnShellJobOptions,
} from '../../agent/run-shell.js'
import type { WawTools } from './waw-tools.js'

const DEFAULT_MAX_OUTPUT = 32_768
const TAIL_BYTES = 32_768
const POLL_MS = 50
const REQUEST_TIMEOUT_MS = 30_000
const MAX_CONSECUTIVE_POLL_ERRORS = 5
const FATAL_POLL_ERROR = /unknown shell job:|waw-tools rpc closed|waw-tools exited/i

type JobPoll = {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
  settled: boolean
  tail: { stdout: string; stderr: string; truncated: boolean }
  out: Array<{ o: number; d: string }>
  err: Array<{ o: number; d: string }>
  outReset: boolean
  errReset: boolean
  totalOut: number
  totalErr: number
}

function lastChars(text: string, cap: number): { text: string; cut: boolean } {
  if (text.length <= cap) return { text, cut: false }
  return {
    text: `… [${text.length - cap} chars dropped] …\n${text.slice(text.length - cap)}`,
    cut: true,
  }
}

function defaultTail(): JobPoll['tail'] {
  return { stdout: '', stderr: '', truncated: false }
}

function errorResult(message: string, timedOut = false): RunShellResult {
  return {
    stdout: '',
    stderr: message,
    exitCode: 1,
    timedOut,
    truncated: false,
  }
}

export class NativeShellJob implements ShellJob {
  private jobId: string | null = null
  private pidValue: number | undefined
  private readonly donePromise: Promise<RunShellResult>
  private readonly foregroundPromise: Promise<RunShellResult>
  private resolveDone!: (result: RunShellResult) => void
  private resolveForeground!: (result: RunShellResult) => void
  private finished = false
  private detachedValue = false
  private aborted = false
  private pendingKill: 'abort' | 'deadline' | 'task-kill' | 'max-runtime' | 'shutdown' | null = null
  private polling = false
  private consecutivePollErrors = 0
  private outSince = 0
  private errSince = 0
  private timer: NodeJS.Timeout | null = null
  private latest: JobPoll | null = null
  private readonly listeners = new Set<(stream: 'out' | 'err', chunk: Buffer) => void>()
  private readonly pending: Array<{ stream: 'out' | 'err'; chunk: Buffer }> = []
  private readonly abortListener: () => void

  constructor(
    private readonly tools: WawTools,
    private readonly options: SpawnShellJobOptions,
  ) {
    this.donePromise = new Promise((resolve) => {
      this.resolveDone = resolve
    })
    this.foregroundPromise = new Promise((resolve) => {
      this.resolveForeground = resolve
    })
    this.abortListener = () => {
      if (this.detachedValue || this.finished) return
      this.aborted = true
      this.kill('abort')
    }
    options.signal?.addEventListener('abort', this.abortListener, { once: true })
    void this.start()
  }

  get pid(): number | undefined {
    return this.pidValue
  }

  get done(): Promise<RunShellResult> {
    return this.donePromise
  }

  get foreground(): Promise<RunShellResult> {
    return this.foregroundPromise
  }

  get settled(): boolean {
    return this.finished
  }

  get detached(): boolean {
    return this.detachedValue
  }

  onOutput(listener: (stream: 'out' | 'err', chunk: Buffer) => void): () => void {
    this.listeners.add(listener)
    for (const item of this.pending.splice(0)) listener(item.stream, item.chunk)
    return () => this.listeners.delete(listener)
  }

  tail(maxBytes = DEFAULT_MAX_OUTPUT): ShellTail {
    // The caller is about to seed its log from this snapshot. Chunks held for a
    // not-yet-attached listener are already represented here; replaying them
    // after the seed would duplicate the pre-detach output.
    this.pending.length = 0
    const tail = this.latest?.tail ?? defaultTail()
    const out = lastChars(tail.stdout, maxBytes)
    const err = lastChars(tail.stderr, maxBytes)
    return {
      stdout: out.text,
      stderr: err.text,
      truncated: tail.truncated || out.cut || err.cut,
      totalOut: this.latest?.totalOut ?? 0,
      totalErr: this.latest?.totalErr ?? 0,
    }
  }

  detach(_reason: ShellDetachReason = 'requested'): void {
    if (this.finished || this.detachedValue) return
    this.detachedValue = true
    this.options.signal?.removeEventListener('abort', this.abortListener)
    const tail = this.tail()
    this.resolveForeground({
      exitCode: null,
      timedOut: false,
      truncated: tail.truncated,
      stdout: tail.stdout,
      stderr: tail.stderr,
    })
  }

  kill(
    reason: 'abort' | 'deadline' | 'task-kill' | 'max-runtime' | 'shutdown' = 'task-kill',
  ): void {
    if (this.finished) return
    if (!this.jobId) {
      this.pendingKill = reason
      this.aborted = this.aborted || reason === 'abort'
      return
    }
    void this.tools
      .request('shell.kill', { id: this.jobId, reason }, REQUEST_TIMEOUT_MS)
      .catch(() => {
        // The job may already have settled; polling is the source of truth.
      })
  }

  private async start(): Promise<void> {
    if (this.options.signal?.aborted) {
      this.aborted = true
    }
    try {
      const started = (await this.tools.request(
        'shell.start',
        {
          command: this.options.command,
          cwd: this.options.cwd ?? process.cwd(),
          ...(this.options.env ? { env: this.options.env } : {}),
          ...(this.options.shell ? { shell: this.options.shell.executable } : {}),
          maxOutputBytes: this.options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT,
        },
        REQUEST_TIMEOUT_MS,
      )) as { id?: unknown; pid?: unknown }
      if (typeof started.id !== 'string') throw new Error('shell.start returned no job id')
      this.jobId = started.id
      this.pidValue = typeof started.pid === 'number' ? started.pid : undefined
      if (this.pendingKill) {
        const reason = this.pendingKill
        this.pendingKill = null
        this.kill(reason)
      } else if (this.aborted) {
        this.kill('abort')
      }
      this.timer = setInterval(() => {
        void this.pollOnce()
      }, POLL_MS)
      this.timer.unref?.()
      void this.pollOnce()
    } catch (error) {
      this.finish(errorResult(error instanceof Error ? error.message : String(error)))
    }
  }

  private async pollOnce(): Promise<void> {
    if (this.polling || this.finished || !this.jobId) return
    this.polling = true
    try {
      const poll = (await this.tools.request(
        'shell.poll',
        {
          id: this.jobId,
          outSince: this.outSince,
          errSince: this.errSince,
          maxOutputBytes: this.options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT,
          tailBytes: TAIL_BYTES,
        },
        REQUEST_TIMEOUT_MS,
      )) as JobPoll
      this.consecutivePollErrors = 0
      this.latest = poll
      this.consume('out', poll.out)
      this.consume('err', poll.err)
      if (poll.outReset && poll.out.length === 0) {
        this.outSince = Math.max(this.outSince, poll.totalOut)
      }
      if (poll.errReset && poll.err.length === 0) {
        this.errSince = Math.max(this.errSince, poll.totalErr)
      }
      if (poll.settled) {
        this.finish({
          stdout: poll.stdout,
          stderr: poll.stderr,
          exitCode: poll.exitCode,
          timedOut: poll.timedOut || this.aborted,
          truncated: poll.truncated,
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.consecutivePollErrors += 1
      if (
        FATAL_POLL_ERROR.test(message) ||
        this.consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS
      ) {
        this.finish(errorResult(message))
      }
    } finally {
      this.polling = false
    }
  }

  private consume(stream: 'out' | 'err', chunks: Array<{ o: number; d: string }>): void {
    for (const chunk of chunks) {
      const buffer = Buffer.from(chunk.d, 'base64')
      if (chunk.o + buffer.byteLength <= (stream === 'out' ? this.outSince : this.errSince)) {
        continue
      }
      if (stream === 'out') this.outSince = chunk.o + buffer.byteLength
      else this.errSince = chunk.o + buffer.byteLength
      if (this.listeners.size === 0) {
        this.pending.push({ stream, chunk: buffer })
        if (this.pending.length > 256) this.pending.shift()
        continue
      }
      for (const listener of this.listeners) listener(stream, buffer)
    }
  }

  private finish(result: RunShellResult): void {
    if (this.finished) return
    this.finished = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.options.signal?.removeEventListener('abort', this.abortListener)
    this.resolveDone(result)
    if (!this.detachedValue) this.resolveForeground(result)
  }
}

/** Host adapter: one sidecar, many jobs. */
export class WawToolsShellJobs implements NativeShellJobPort {
  constructor(private readonly tools: WawTools) {}

  available(): boolean {
    // The job RPC is POSIX-verified; Windows keeps the TS pwsh/cmd runner until
    // its process-tree and quoting behavior has parity coverage.
    return this.tools.available() && process.platform !== 'win32'
  }

  spawn(options: SpawnShellJobOptions): ShellJob {
    return new NativeShellJob(this.tools, options)
  }
}
