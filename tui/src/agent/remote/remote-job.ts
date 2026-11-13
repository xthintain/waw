/**
 * A background command running on the remote host, shaped like a local shell job.
 *
 * `exec` is request/response and the worker kills the command at the deadline.
 * A job is the same command started detached, with output written to log files
 * the host reads by offset. Implementing `ShellJob` means the foreground budget,
 * `TaskRegistry.adopt`, the task panel, the wake notice and `cmd::task` all work
 * unchanged — the only difference is where the process lives.
 */
import type { RunShellResult, ShellJob, ShellTail } from '../run-shell.js'
import type { RemoteJobChunk } from './routing.js'

const POLL_MS = 150
const TAIL_KEEP = 65_536
/** Consecutive failed polls before the job is declared unreachable. */
const MAX_POLL_FAILURES = 20

export interface RemoteJobPort {
  jobOutput(
    jobId: string,
    offsets: { out: number; err: number },
    maxBytes?: number,
  ): Promise<RemoteJobChunk>
  jobKill(jobId: string): Promise<void>
}

interface OutputListener {
  (stream: 'out' | 'err', chunk: Buffer): void
}

export class RemoteShellJob implements ShellJob {
  readonly pid: number | undefined
  readonly done: Promise<RunShellResult>
  /** There is no "foreground" distinction here; the budget race uses `done`. */
  readonly foreground: Promise<RunShellResult>
  settled = false
  detached = false

  private readonly jobId: string
  private readonly port: RemoteJobPort
  private readonly listeners = new Set<OutputListener>()
  private stdout = ''
  private stderr = ''
  private totalOut = 0
  private totalErr = 0
  private dropped = false
  private outOffset = 0
  private errOffset = 0
  private timer: NodeJS.Timeout | undefined
  private failures = 0
  private killRequested = false
  private resolveDone!: (result: RunShellResult) => void
  private abortCleanup: (() => void) | undefined

  constructor(
    port: RemoteJobPort,
    started: { jobId: string; pid?: number },
    opts?: { signal?: AbortSignal },
  ) {
    this.port = port
    this.jobId = started.jobId
    this.pid = started.pid
    this.done = new Promise<RunShellResult>((resolve) => {
      this.resolveDone = resolve
    })
    this.foreground = this.done
    const signal = opts?.signal
    if (signal) {
      const onAbort = (): void => this.kill()
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.abortCleanup = () => signal.removeEventListener('abort', onAbort)
      }
    }
    this.schedule(0)
  }

  onOutput(listener: OutputListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  tail(maxBytes = TAIL_KEEP): ShellTail {
    return {
      stdout: tailChars(this.stdout, maxBytes),
      stderr: tailChars(this.stderr, maxBytes),
      truncated: this.dropped,
      totalOut: this.totalOut,
      totalErr: this.totalErr,
    }
  }

  /** Stop waiting on the run's interrupt; the job keeps running (background task). */
  detach(): void {
    this.detached = true
    this.abortCleanup?.()
    this.abortCleanup = undefined
  }

  kill(): void {
    if (this.settled) return
    this.killRequested = true
    void this.port.jobKill(this.jobId).catch(() => undefined)
  }

  private schedule(ms = POLL_MS): void {
    if (this.settled) return
    this.timer = setTimeout(() => void this.poll(), ms)
    this.timer.unref?.()
  }

  private async poll(): Promise<void> {
    if (this.settled) return
    let chunk: RemoteJobChunk
    try {
      chunk = await this.port.jobOutput(this.jobId, {
        out: this.outOffset,
        err: this.errOffset,
      })
      this.failures = 0
    } catch (err) {
      this.failures += 1
      if (this.failures >= MAX_POLL_FAILURES) {
        this.stderr = `${this.stderr}${this.stderr ? '\n' : ''}[remote job unreachable: ${
          err instanceof Error ? err.message : String(err)
        }]`
        this.finish('failed', null)
        return
      }
      this.schedule()
      return
    }
    this.append(chunk)
    if (chunk.state !== 'running') {
      await this.drain()
      this.finish(chunk.state, chunk.exitCode)
      return
    }
    this.schedule()
  }

  /** One last read after the process settles, so the tail is complete. */
  private async drain(): Promise<void> {
    for (let i = 0; i < 20; i += 1) {
      try {
        const chunk = await this.port.jobOutput(this.jobId, {
          out: this.outOffset,
          err: this.errOffset,
        })
        this.append(chunk)
        if (!chunk.stdout && !chunk.stderr) return
      } catch {
        return
      }
    }
  }

  private append(chunk: RemoteJobChunk): void {
    this.outOffset = chunk.outNext
    this.errOffset = chunk.errNext
    if (chunk.stdout) {
      this.totalOut += Buffer.byteLength(chunk.stdout, 'utf8')
      this.stdout = this.keepTail(`${this.stdout}${chunk.stdout}`)
      const buf = Buffer.from(chunk.stdout, 'utf8')
      for (const listener of this.listeners) listener('out', buf)
    }
    if (chunk.stderr) {
      this.totalErr += Buffer.byteLength(chunk.stderr, 'utf8')
      this.stderr = this.keepTail(`${this.stderr}${chunk.stderr}`)
      const buf = Buffer.from(chunk.stderr, 'utf8')
      for (const listener of this.listeners) listener('err', buf)
    }
  }

  private finish(state: RemoteJobChunk['state'], exitCode: number | null): void {
    if (this.settled) return
    this.settled = true
    if (this.timer) clearTimeout(this.timer)
    this.abortCleanup?.()
    this.abortCleanup = undefined
    const killed = this.killRequested || state === 'killed'
    this.resolveDone({
      stdout: this.stdout,
      stderr: this.stderr,
      exitCode: killed ? null : exitCode,
      timedOut: false,
      truncated: this.dropped,
    })
  }

  private keepTail(next: string): string {
    if (next.length <= TAIL_KEEP) return next
    this.dropped = true
    return next.slice(-TAIL_KEEP)
  }
}

function tailChars(text: string, maxBytes: number): string {
  if (!text) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const buf = Buffer.from(text, 'utf8')
  return buf.subarray(buf.length - maxBytes).toString('utf8')
}
